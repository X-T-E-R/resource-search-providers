import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const SEARCH = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(options?.maxResults ?? 10, 1000);
      const page = options?.page ?? 1;
      const sort = mapSort(options?.sortBy);
      let cursorMark = "*";
      let data: EuropePmcSearchResponse = {};
      let exhaustedBeforePage = false;

      for (let currentPage = 1; currentPage <= page; currentPage++) {
        const params: Record<string, unknown> = {
          query: buildQuery(query, options),
          format: "json",
          resultType: "core",
          pageSize: maxResults,
          cursorMark,
          synonym: "false",
        };
        if (sort) params.sort = sort;

        await api.rateLimit.acquire();
        try {
          const response = await api.http.get<EuropePmcSearchResponse>(SEARCH, {
            params,
          });
          data = response.data ?? {};
        } catch (error) {
          api.log.error("Europe PMC HTTP request failed", error);
          throw error;
        }

        if (currentPage < page) {
          const nextCursor = data.nextCursorMark;
          if (!nextCursor || nextCursor === cursorMark) {
            exhaustedBeforePage = true;
            break;
          }
          cursorMark = nextCursor;
        }
      }

      const total = data?.hitCount ?? 0;
      const rawResults = exhaustedBeforePage
        ? []
        : (data?.resultList?.result ?? []);

      const items: ResourceItem[] = [];
      for (const raw of rawResults) {
        const item = parseResult(raw);
        if (item) items.push(item);
      }

      const hasMore =
        !exhaustedBeforePage &&
        typeof data?.nextCursorMark === "string" &&
        data.nextCursorMark.length > 0 &&
        data.nextCursorMark !== cursorMark &&
        rawResults.length > 0;

      return {
        platform: "europepmc",
        query,
        totalResults: total,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore,
      };
    },
  };
}

function buildQuery(query: string, options?: SearchOptions): string {
  const parts: string[] = [`(${query})`];
  if (options?.author?.trim()) {
    const escaped = options.author.trim().replace(/"/g, '\\"');
    parts.push(`AUTH:"${escaped}"`);
  }
  if (options?.year) {
    const yearMatch = options.year.match(/^(\d{4})(?:-(\d{4})?)?$/);
    if (yearMatch) {
      const fromYear = yearMatch[1];
      const toYear = yearMatch[2] ?? fromYear;
      if (fromYear === toYear) {
        parts.push(`PUB_YEAR:${fromYear}`);
      } else {
        parts.push(`PUB_YEAR:[${fromYear} TO ${toYear}]`);
      }
    } else {
      parts.push(`PUB_YEAR:${options.year}`);
    }
  }
  return parts.join(" AND ");
}

function mapSort(sortBy?: string): string | undefined {
  switch (sortBy) {
    case "date":
      return "P_PDATE_D desc";
    case "citations":
      return "CITED desc";
    case "relevance":
    default:
      return undefined;
  }
}

function parseResult(raw: EuropePmcResult): ResourceItem | null {
  if (!raw?.title) return null;
  try {
    const creators: ResourceItem["creators"] = [];
    for (const author of raw.authorList?.author ?? []) {
      const lastName = author.lastName ?? author.fullName ?? "";
      if (!lastName) continue;
      creators.push({
        firstName: author.firstName,
        lastName,
        creatorType: "author",
      });
    }

    const journal = raw.journalInfo?.journal?.title ?? undefined;
    const date =
      raw.firstPublicationDate ??
      raw.printPublicationDate ??
      (raw.pubYear ? String(raw.pubYear) : undefined);

    const pmcid = raw.pmcid;
    const pmid = raw.pmid;
    const doi = raw.doi;

    let url: string | undefined;
    if (pmcid) {
      url = `https://europepmc.org/articles/${pmcid}`;
    } else if (doi) {
      url = `https://doi.org/${doi}`;
    } else if (raw.id || pmid) {
      const source = raw.source || "MED";
      const id = raw.id ?? pmid;
      if (id) {
        url = `https://europepmc.org/article/${encodeURIComponent(source)}/${encodeURIComponent(id)}`;
      }
    }

    const extraParts: string[] = [];
    if (pmcid) extraParts.push(`PMCID: ${pmcid}`);
    if (pmid) extraParts.push(`PMID: ${pmid}`);
    if (raw.source) extraParts.push(`Source: ${raw.source}`);
    if (raw.isOpenAccess === "Y") extraParts.push("Open Access: Yes");

    const ftUrls = raw.fullTextUrlList?.fullTextUrl ?? [];
    for (const entry of ftUrls) {
      if (!entry?.url) continue;
      const label = [entry.site, entry.documentStyle, entry.availability]
        .filter(Boolean)
        .join(" ");
      extraParts.push(`Full text${label ? ` (${label})` : ""}: ${entry.url}`);
    }

    const cited = raw.citedByCount ?? 0;

    return {
      itemType: "journalArticle",
      title: raw.title.trim(),
      creators,
      abstractNote: stripHtml(raw.abstractText),
      date,
      DOI: doi,
      url,
      publicationTitle: journal,
      pages: raw.pageInfo,
      ISSN: raw.journalInfo?.journal?.issn,
      extra: extraParts.length > 0 ? extraParts.join("\n") : undefined,
      source: "europepmc",
      citationCount: cited > 0 ? cited : undefined,
    };
  } catch {
    return null;
  }
}

function stripHtml(html?: string): string | undefined {
  if (!html) return undefined;
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim() || undefined;
}

interface EuropePmcSearchResponse {
  hitCount?: number;
  nextCursorMark?: string;
  resultList?: { result?: EuropePmcResult[] };
}

interface EuropePmcResult {
  id?: string;
  source?: string;
  pmid?: string;
  pmcid?: string;
  doi?: string;
  title?: string;
  authorString?: string;
  abstractText?: string;
  pubYear?: string;
  pageInfo?: string;
  citedByCount?: number;
  isOpenAccess?: string;
  firstPublicationDate?: string;
  printPublicationDate?: string;
  authorList?: {
    author?: Array<{
      fullName?: string;
      firstName?: string;
      lastName?: string;
    }>;
  };
  journalInfo?: {
    journal?: { title?: string; issn?: string };
  };
  fullTextUrlList?: {
    fullTextUrl?: Array<{
      url?: string;
      documentStyle?: string;
      site?: string;
      availability?: string;
    }>;
  };
}
