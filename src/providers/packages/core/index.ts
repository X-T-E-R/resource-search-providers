import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const SEARCH_URL = "https://api.core.ac.uk/v3/search/works/";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 100);
      const page = Math.max(options?.page ?? 1, 1);
      const offset = (page - 1) * maxResults;
      const apiKey = api.config.getString("apiKey").trim();

      const params: Record<string, unknown> = {
        q: query,
        limit: maxResults,
        offset,
      };
      if (options?.year?.trim()) params.year = options.year.trim();

      const headers: Record<string, string> = { Accept: "application/json" };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      await api.rateLimit.acquire();
      const response = await api.http.get<CoreSearchResponse>(SEARCH_URL, {
        params,
        headers,
      });
      assertHttpSuccess(response.status, response.statusText);
      assertApplicationSuccess(response.data);

      const items: ResourceItem[] = [];
      for (const work of response.data.results) {
        const item = parseWork(work);
        if (item) items.push(item);
      }

      const total = finiteNonNegative(
        response.data.totalHits ?? response.data.count,
        items.length,
      );
      return {
        platform: "core",
        query,
        totalResults: total,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: offset + response.data.results.length < total,
      };
    },
  };
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `CORE request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}

function assertApplicationSuccess(data: CoreSearchResponse): void {
  if (!data || typeof data !== "object") {
    throw new Error("CORE returned an invalid response");
  }
  if (data.error || data.status === "error") {
    throw new Error(
      `CORE application error: ${errorMessage(data.error ?? data.message)}`,
    );
  }
  if (!Array.isArray(data.results)) {
    throw new Error("CORE response did not contain a results array");
  }
}

function errorMessage(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  try {
    return JSON.stringify(value) || "unknown error";
  } catch {
    return "unknown error";
  }
}

function finiteNonNegative(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseWork(work: CoreWork): ResourceItem | null {
  if (work?.id === undefined || !work.title) return null;
  const title = cleanText(work.title);
  if (!title) return null;

  const doi = normalizeDoi(work.doi);
  const sourceId = String(work.id);
  const creators = nameList(work.authors).map(splitAuthorName);
  const subjects = uniqueStrings([
    ...nameList(work.subjects),
    ...nameList(work.tags),
  ]);
  const locations = uniqueStrings([
    work.downloadUrl ?? "",
    ...(work.fullTextUrls ?? []),
  ]);

  const extra: string[] = [`CORE ID: ${sourceId}`];
  if (work.repository?.name) {
    extra.push(`Repository: ${work.repository.name}`);
  }
  for (const location of locations) extra.push(`Full-text location: ${location}`);
  const downloadCount = finiteNonNegative(work.downloadCount, 0);
  if (downloadCount > 0) extra.push(`Downloads: ${downloadCount}`);

  const citations = finiteNonNegative(work.citationCount, 0);
  const date =
    work.publishedDate ||
    (Number.isInteger(work.yearPublished) ? String(work.yearPublished) : undefined);

  return {
    itemType: "journalArticle",
    title,
    creators,
    abstractNote: cleanText(work.abstract ?? "") || undefined,
    date,
    DOI: doi,
    url: work.url || (doi ? `https://doi.org/${doi}` : undefined),
    language: work.language || undefined,
    tags: subjects.map((tag) => ({ tag })),
    extra: extra.join("\n"),
    source: "core",
    sourceId,
    citationCount: citations > 0 ? citations : undefined,
  };
}

function nameList(
  values: Array<{ name?: string }> | string[] | undefined,
): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((value) => (typeof value === "string" ? value : value.name ?? ""))
    .map(cleanText)
    .filter(Boolean);
}

function splitAuthorName(
  fullName: string,
): NonNullable<ResourceItem["creators"]>[number] {
  const parts = fullName.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { lastName: fullName, creatorType: "author" };
  }
  const lastName = parts.pop()!;
  return { firstName: parts.join(" "), lastName, creatorType: "author" };
}

function normalizeDoi(value?: string): string | undefined {
  const doi = value?.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  return doi || undefined;
}

function cleanText(value: string): string {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

interface CoreSearchResponse {
  totalHits?: number | string;
  count?: number | string;
  results: CoreWork[];
  status?: string;
  message?: unknown;
  error?: unknown;
}

interface CoreWork {
  id?: string | number;
  title?: string;
  authors?: Array<{ name?: string }> | string[];
  abstract?: string;
  doi?: string;
  publishedDate?: string;
  yearPublished?: number;
  url?: string;
  downloadUrl?: string;
  fullTextUrls?: string[];
  subjects?: Array<{ name?: string }> | string[];
  tags?: Array<{ name?: string }> | string[];
  repository?: { name?: string };
  language?: string;
  citationCount?: number;
  downloadCount?: number;
}
