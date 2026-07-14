import type { ProviderAPI } from "../../_sdk/types";
import type {
  Creator,
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const SEARCH_URL = "https://api.elsevier.com/content/search/sciencedirect";

interface ScienceDirectAuthor {
  name?: string;
  order?: number | string;
}

interface ScienceDirectRecord {
  pii?: string;
  title?: string;
  authors?: ScienceDirectAuthor[];
  publicationDate?: string;
  doi?: string;
  uri?: string;
  sourceTitle?: string;
  openAccess?: boolean;
  volumeIssue?: string;
  pages?: string;
}

interface ScienceDirectResponse {
  results?: ScienceDirectRecord[];
  totalResults?: number | string;
  resultsFound?: number | string;
  total?: number | string;
  pagination?: {
    totalResults?: number | string;
  };
  error?: unknown;
  errors?: unknown[];
}

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const apiKey = api.config.getString("apiKey").trim();
      if (!apiKey) {
        throw new Error("ScienceDirect API key is required");
      }

      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 100);
      const page = Math.max(options?.page ?? 1, 1);
      const offset = (page - 1) * maxResults;
      const body: Record<string, unknown> = {
        qs: query,
        display: {
          offset,
          show: maxResults,
          sortBy: options?.sortBy === "date" ? "date" : "relevance",
        },
      };

      if (options?.year) {
        body.date = normalizeYearFilter(options.year);
      }
      if (options?.author) {
        body.authors = options.author;
      }

      await api.rateLimit.acquire();
      const response = await api.http.put<ScienceDirectResponse>(
        SEARCH_URL,
        body,
        {
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-ELS-APIKey": apiKey,
          },
        },
      );
      assertHttpSuccess(response.status, response.statusText);

      const data = response.data;
      if (data?.error || (Array.isArray(data?.errors) && data.errors.length > 0)) {
        throw new Error("ScienceDirect API returned an application error");
      }
      if (!data || !Array.isArray(data.results)) {
        throw new Error("ScienceDirect response did not contain search results");
      }

      const records = data.results;
      const items: ResourceItem[] = [];
      for (const record of records) {
        const item = parseRecord(api, record);
        if (item) items.push(item);
      }

      const totalResults = parseTotal(
        data?.totalResults ??
          data?.resultsFound ??
          data?.total ??
          data?.pagination?.totalResults,
        offset + records.length,
      );

      return {
        platform: "sciencedirect",
        query,
        totalResults,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: offset + records.length < totalResults,
      };
    },
  };
}

function normalizeYearFilter(year: string): string {
  if (!year.includes("-")) return year;
  const [startYear, endYear] = year.split("-", 2);
  return endYear ? `${startYear}-${endYear}` : startYear;
}

function parseRecord(
  api: ProviderAPI,
  record: ScienceDirectRecord,
): ResourceItem | null {
  try {
    const creators = [...(record.authors ?? [])]
      .sort((left, right) => authorOrder(left) - authorOrder(right))
      .map((author) => author.name?.trim() ?? "")
      .filter(Boolean)
      .map(splitAuthorName);

    const doi = record.doi?.trim();
    const pii = record.pii?.trim();
    const extraParts: string[] = [];
    if (pii) extraParts.push(`PII: ${pii}`);
    if (typeof record.openAccess === "boolean") {
      extraParts.push(`Open Access: ${record.openAccess ? "Yes" : "No"}`);
    }
    if (record.volumeIssue) {
      extraParts.push(`Volume/Issue: ${record.volumeIssue}`);
    }

    return {
      itemType: "journalArticle",
      title: record.title?.trim() || "No title",
      creators,
      date: record.publicationDate || undefined,
      DOI: doi || undefined,
      url: record.uri || (doi ? `https://doi.org/${doi}` : undefined),
      publicationTitle: record.sourceTitle || undefined,
      pages: record.pages || undefined,
      extra: extraParts.length > 0 ? extraParts.join("\n") : undefined,
      sourceId: pii || doi || undefined,
      source: "sciencedirect",
    };
  } catch (error) {
    api.log.warn("Failed to parse ScienceDirect record", error);
    return null;
  }
}

function authorOrder(author: ScienceDirectAuthor): number {
  const order = Number(author.order);
  return Number.isFinite(order) ? order : Number.MAX_SAFE_INTEGER;
}

function splitAuthorName(name: string): Creator {
  const commaIndex = name.indexOf(",");
  if (commaIndex > 0) {
    const lastName = name.slice(0, commaIndex).trim();
    const firstName = name.slice(commaIndex + 1).trim();
    return {
      firstName: firstName || undefined,
      lastName,
      creatorType: "author",
    };
  }

  const parts = name.trim().split(/\s+/);
  if (parts.length <= 1) {
    return { lastName: name.trim(), creatorType: "author" };
  }
  const lastName = parts.pop()!;
  return {
    firstName: parts.join(" "),
    lastName,
    creatorType: "author",
  };
}

function parseTotal(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `ScienceDirect request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}
