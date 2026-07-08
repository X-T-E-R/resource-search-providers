import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const WORKS = "https://api.openalex.org/works";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(options?.maxResults ?? 10, 200);
      const page = options?.page ?? 1;
      const mailto = api.config.getString("mailto");

      const params: Record<string, unknown> = {
        search: query,
        per_page: maxResults,
        page,
      };
      if (mailto) {
        params.mailto = mailto;
      }

      const filters = buildFilters(options);
      if (filters.length > 0) {
        params.filter = filters.join(",");
      }

      const sort = mapSort(options?.sortBy);
      if (sort) {
        params.sort = sort;
      }

      await api.rateLimit.acquire();

      let response;
      try {
        response = await api.http.get<OpenAlexWorksResponse>(WORKS, {
          params,
        });
      } catch (error) {
        api.log.error("OpenAlex HTTP request failed", error);
        throw error;
      }

      const meta = response.data?.meta;
      const total: number = meta?.count ?? 0;
      const rawResults: OpenAlexWork[] = response.data?.results ?? [];

      const items: ResourceItem[] = [];
      for (const raw of rawResults) {
        const item = parseWork(raw);
        if (item) items.push(item);
      }

      return {
        platform: "openalex",
        query,
        totalResults: total,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: total > page * maxResults,
      };
    },
  };
}

function buildFilters(options?: SearchOptions): string[] {
  const filters: string[] = [];
  if (options?.year) {
    const yearMatch = options.year.match(/^(\d{4})(?:-(\d{4})?)?$/);
    if (yearMatch) {
      const fromYear = yearMatch[1];
      const toYear = yearMatch[2] ?? fromYear;
      if (fromYear === toYear) {
        filters.push(`publication_year:${fromYear}`);
      } else {
        filters.push(
          `from_publication_date:${fromYear}-01-01`,
          `to_publication_date:${toYear}-12-31`,
        );
      }
    }
  }
  if (options?.author?.trim()) {
    const escaped = options.author.trim().replace(/"/g, '\\"');
    filters.push(`raw_author_name.search:${escaped}`);
  }
  return filters;
}

function mapSort(sortBy?: string): string | undefined {
  switch (sortBy) {
    case "date":
      return "publication_date:desc";
    case "citations":
      return "cited_by_count:desc";
    case "relevance":
    default:
      return undefined;
  }
}

function parseWork(raw: OpenAlexWork): ResourceItem | null {
  if (!raw?.title && !raw?.display_name) return null;
  try {
    const title = (raw.title ?? raw.display_name ?? "").trim();
    const creators: ResourceItem["creators"] = [];
    for (const authorship of raw.authorships ?? []) {
      const displayName =
        authorship.author?.display_name ?? authorship.raw_author_name ?? "";
      if (!displayName) continue;
      const parts = displayName.trim().split(/\s+/);
      if (parts.length <= 1) {
        creators.push({ lastName: displayName.trim(), creatorType: "author" });
      } else {
        const lastName = parts.pop()!;
        creators.push({
          firstName: parts.join(" "),
          lastName,
          creatorType: "author",
        });
      }
    }

    let doi: string | undefined;
    const doiRaw = raw.doi ?? raw.ids?.doi;
    if (typeof doiRaw === "string" && doiRaw) {
      doi = doiRaw.replace(/^https?:\/\/doi\.org\//i, "");
    }

    const journal =
      raw.primary_location?.source?.display_name ??
      raw.primary_location?.raw_source_name ??
      undefined;

    const date =
      raw.publication_date ??
      (raw.publication_year ? String(raw.publication_year) : undefined);

    const abstractNote = rebuildAbstract(raw.abstract_inverted_index);

    const openAlexId = raw.id?.replace(/^https:\/\/openalex\.org\//, "") ?? "";
    const url =
      raw.id ?? (openAlexId ? `https://openalex.org/${openAlexId}` : undefined);

    const extraParts: string[] = [];
    if (openAlexId) extraParts.push(`OpenAlex ID: ${openAlexId}`);
    const oa = raw.open_access;
    if (oa?.is_oa) {
      extraParts.push(`Open Access: ${oa.oa_status ?? "yes"}`);
      if (oa.oa_url) extraParts.push(`OA URL: ${oa.oa_url}`);
    }
    const bestOa = raw.best_oa_location;
    if (bestOa?.pdf_url) extraParts.push(`OA PDF: ${bestOa.pdf_url}`);
    if (bestOa?.landing_page_url && bestOa.landing_page_url !== oa?.oa_url) {
      extraParts.push(`OA Landing: ${bestOa.landing_page_url}`);
    }
    const primaryPdf = raw.primary_location?.pdf_url;
    if (primaryPdf && primaryPdf !== bestOa?.pdf_url) {
      extraParts.push(`Primary PDF: ${primaryPdf}`);
    }

    const cited = raw.cited_by_count ?? 0;

    return {
      itemType: "journalArticle",
      title,
      creators,
      abstractNote,
      date,
      DOI: doi,
      url,
      publicationTitle: journal,
      extra: extraParts.length > 0 ? extraParts.join("\n") : undefined,
      source: "openalex",
      citationCount: cited > 0 ? cited : undefined,
      relevanceScore: raw.relevance_score,
    };
  } catch {
    return null;
  }
}

function rebuildAbstract(
  index: Record<string, number[]> | null | undefined,
): string | undefined {
  if (!index || typeof index !== "object") return undefined;
  const tokens: Array<{ pos: number; word: string }> = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number") {
        tokens.push({ pos, word });
      }
    }
  }
  if (tokens.length === 0) return undefined;
  tokens.sort((a, b) => a.pos - b.pos);
  return tokens.map((t) => t.word).join(" ").trim() || undefined;
}

interface OpenAlexWorksResponse {
  meta?: { count?: number; page?: number; per_page?: number };
  results?: OpenAlexWork[];
}

interface OpenAlexWork {
  id?: string;
  doi?: string;
  title?: string;
  display_name?: string;
  relevance_score?: number;
  publication_year?: number;
  publication_date?: string;
  cited_by_count?: number;
  ids?: { doi?: string; openalex?: string };
  language?: string;
  primary_location?: {
    pdf_url?: string | null;
    landing_page_url?: string | null;
    raw_source_name?: string;
    source?: { display_name?: string };
  };
  best_oa_location?: {
    pdf_url?: string | null;
    landing_page_url?: string | null;
  } | null;
  open_access?: {
    is_oa?: boolean;
    oa_status?: string;
    oa_url?: string | null;
  };
  authorships?: Array<{
    raw_author_name?: string;
    author?: { display_name?: string };
  }>;
  abstract_inverted_index?: Record<string, number[]> | null;
}
