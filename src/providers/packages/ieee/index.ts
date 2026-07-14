import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const SEARCH_URL = "https://ieeexploreapi.ieee.org/api/v1/search/articles";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const apiKey = api.config.getString("apiKey").trim();
      if (!apiKey) {
        throw new Error("IEEE Xplore API key is required");
      }

      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 200);
      const page = Math.max(options?.page ?? 1, 1);
      const configuredStart = Number(options?.extra?.startRecord);
      const startRecord =
        Number.isInteger(configuredStart) && configuredStart > 0
          ? configuredStart
          : (page - 1) * maxResults + 1;

      const params: Record<string, unknown> = {
        apikey: apiKey,
        format: "json",
        querytext: query,
        max_records: maxResults,
        start_record: startRecord,
      };
      if (options?.author?.trim()) params.author = options.author.trim();
      if (options?.year && /^\d{4}$/.test(options.year.trim())) {
        params.publication_year = options.year.trim();
      }

      const articleTitle = stringExtra(options, "articleTitle");
      const journal = stringExtra(options, "journal");
      if (articleTitle) params.article_title = articleTitle;
      if (journal) params.publication_title = journal;

      if (options?.sortBy) {
        params.sort_field = mapSortField(options.sortBy);
        params.sort_order =
          stringExtra(options, "sortOrder") === "asc" ? "asc" : "desc";
      }

      await api.rateLimit.acquire();
      const response = await api.http.get<IEEEResponse>(SEARCH_URL, { params });
      assertHttpSuccess("IEEE Xplore", response.status, response.statusText);
      assertApplicationSuccess(response.data);

      const rawArticles = response.data.articles ?? [];
      const items: ResourceItem[] = [];
      for (const article of rawArticles) {
        const item = parseArticle(article);
        if (item) items.push(item);
      }

      const total = finiteNonNegative(response.data.total_records, items.length);
      return {
        platform: "ieee",
        query,
        totalResults: total,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: startRecord - 1 + rawArticles.length < total,
      };
    },
  };
}

function stringExtra(options: SearchOptions | undefined, key: string): string {
  const value = options?.extra?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function mapSortField(sortBy: NonNullable<SearchOptions["sortBy"]>): string {
  if (sortBy === "date") return "publication_year";
  if (sortBy === "citations") return "citing_paper_count";
  return "article_number";
}

function assertApplicationSuccess(data: IEEEResponse): void {
  if (!data || typeof data !== "object") {
    throw new Error("IEEE Xplore returned an invalid response");
  }
  if (data.error || data.errors || data.status === "error") {
    throw new Error(
      `IEEE Xplore application error: ${errorMessage(data.error ?? data.errors ?? data.message)}`,
    );
  }
  if (!Array.isArray(data.articles) && data.total_records === undefined) {
    throw new Error("IEEE Xplore response did not contain search results");
  }
}

function assertHttpSuccess(
  provider: string,
  status: number,
  statusText: string,
): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `${provider} request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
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

function parseArticle(article: IEEEArticle): ResourceItem | null {
  if (!article?.title) return null;

  const title = cleanText(article.title);
  if (!title) return null;
  const doi = normalizeDoi(article.doi);
  const articleNumber = article.article_number
    ? String(article.article_number)
    : undefined;
  const creators = [...(article.authors?.authors ?? [])]
    .sort((left, right) => (left.author_order ?? 0) - (right.author_order ?? 0))
    .map((author) => splitAuthorName(author.full_name ?? ""))
    .filter((creator): creator is NonNullable<typeof creator> => Boolean(creator));

  const startPage = article.start_page?.trim();
  const endPage = article.end_page?.trim();
  const pages =
    startPage && endPage
      ? `${startPage}-${endPage}`
      : startPage || endPage || undefined;
  const year = finiteYear(article.publication_year, article.publication_date);
  const citations = finiteNonNegative(article.citing_paper_count, 0);
  const keywords = uniqueStrings([
    ...(article.index_terms?.ieee_terms?.terms ?? []),
    ...(article.index_terms?.author_terms?.terms ?? []),
  ]);

  const extra: string[] = [];
  if (articleNumber) extra.push(`IEEE article number: ${articleNumber}`);
  if (article.pdf_url) extra.push(`PDF: ${article.pdf_url}`);
  if (article.content_type) extra.push(`Content type: ${article.content_type}`);
  if (article.publisher) extra.push(`Publisher: ${article.publisher}`);

  return {
    itemType: "journalArticle",
    title,
    creators,
    abstractNote: cleanText(article.abstract ?? "") || undefined,
    date: article.publication_date || (year ? String(year) : undefined),
    DOI: doi,
    url:
      article.html_url ||
      (doi ? `https://doi.org/${doi}` : undefined),
    publicationTitle: article.publication_title || undefined,
    volume: article.volume || undefined,
    issue: article.issue || undefined,
    pages,
    ISSN: article.issn || undefined,
    ISBN: article.isbn || undefined,
    tags: keywords.map((tag) => ({ tag })),
    extra: extra.length > 0 ? extra.join("\n") : undefined,
    source: "ieee",
    sourceId: articleNumber || doi,
    citationCount: citations > 0 ? citations : undefined,
  };
}

function splitAuthorName(
  fullName: string,
): NonNullable<ResourceItem["creators"]>[number] | null {
  const parts = cleanText(fullName).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) {
    return { lastName: parts[0], creatorType: "author" };
  }
  const lastName = parts.pop()!;
  return { firstName: parts.join(" "), lastName, creatorType: "author" };
}

function normalizeDoi(value?: string): string | undefined {
  const doi = value?.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  return doi || undefined;
}

function finiteYear(value: unknown, fallback?: string): number | undefined {
  const parsed = Number(value);
  if (Number.isInteger(parsed) && parsed >= 1000 && parsed <= 9999) return parsed;
  const match = fallback?.match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : undefined;
}

function cleanText(value: string): string {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

interface IEEEResponse {
  articles?: IEEEArticle[];
  total_records?: number | string;
  total_searched?: number | string;
  status?: string;
  message?: unknown;
  error?: unknown;
  errors?: unknown;
}

interface IEEEArticle {
  article_number?: string | number;
  title?: string;
  authors?: {
    authors?: Array<{ full_name?: string; author_order?: number }>;
  };
  abstract?: string;
  doi?: string;
  html_url?: string;
  pdf_url?: string;
  publication_title?: string;
  publication_year?: string | number;
  publication_date?: string;
  volume?: string;
  issue?: string;
  start_page?: string;
  end_page?: string;
  citing_paper_count?: string | number;
  content_type?: string;
  publisher?: string;
  isbn?: string;
  issn?: string;
  index_terms?: {
    ieee_terms?: { terms?: string[] };
    author_terms?: { terms?: string[] };
  };
}
