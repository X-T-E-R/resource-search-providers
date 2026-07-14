import type { ProviderAPI } from "../../_sdk/types";
import type {
  Creator,
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const META_URL = "https://api.springernature.com/meta/v2/json";
const OPEN_ACCESS_URL = "https://api.springernature.com/openaccess/json";

interface SpringerCreator {
  creator?: string;
}

interface SpringerUrl {
  format?: string;
  platform?: string;
  value?: string;
}

interface SpringerRecord {
  identifier?: string;
  title?: string;
  creators?: SpringerCreator[];
  publicationName?: string;
  publicationDate?: string;
  doi?: string;
  url?: SpringerUrl[];
  abstract?: string;
  volume?: string;
  number?: string;
  startingPage?: string;
  endingPage?: string;
  isbn?: string;
  issn?: string;
  genre?: string;
  contentType?: string;
  language?: string;
  openaccess?: string;
  copyright?: string;
}

interface SpringerResultMetadata {
  total?: string | number;
  start?: string | number;
  pageLength?: string | number;
  recordsDisplayed?: string | number;
  title?: string;
}

interface SpringerResponse {
  records?: SpringerRecord[];
  result?: Array<SpringerResultMetadata | SpringerRecord>;
  apiMessage?: unknown;
  error?: unknown;
  errors?: unknown;
}

type LegacySpringerOptions = SearchOptions & {
  journal?: string;
  subject?: string;
  type?: string;
  openAccess?: boolean;
};

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const apiKey = api.config.getString("apiKey").trim();
      if (!apiKey) {
        throw new Error("Springer API key is required");
      }

      const legacyOptions = (options ?? {}) as LegacySpringerOptions;
      const extra = options?.extra ?? {};
      const openAccess =
        legacyOptions.openAccess === true || extra.openAccess === true;
      const requestKey = openAccess
        ? api.config.getString("openAccessApiKey").trim() || apiKey
        : apiKey;
      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 100);
      const page = Math.max(options?.page ?? 1, 1);
      const start = (page - 1) * maxResults + 1;
      const params: Record<string, unknown> = {
        q: buildQuery(query, options, legacyOptions),
        api_key: requestKey,
        s: start,
        p: maxResults,
      };

      await api.rateLimit.acquire();
      const response = await api.http.get<SpringerResponse>(
        openAccess ? OPEN_ACCESS_URL : META_URL,
        { params, headers: { Accept: "application/json" } },
      );
      assertHttpSuccess(response.status, response.statusText);

      const data = response.data;
      assertApplicationSuccess(data);
      const records = getRecords(data);
      const items: ResourceItem[] = [];
      for (const record of records) {
        const item = parseRecord(api, record);
        if (item) items.push(item);
      }

      const totalResults = parseTotal(
        getResultMetadata(data)?.total,
        start - 1 + records.length,
      );

      return {
        platform: "springer",
        query,
        totalResults,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: start - 1 + records.length < totalResults,
      };
    },
  };
}

function buildQuery(
  query: string,
  options: SearchOptions | undefined,
  legacyOptions: LegacySpringerOptions,
): string {
  const parts = [query];
  const extra = options?.extra ?? {};
  const author = options?.author;
  const journal = stringOption(legacyOptions.journal, extra.journal);
  const subject = stringOption(legacyOptions.subject, extra.subject);
  const contentType = stringOption(legacyOptions.type, extra.type);

  if (author) {
    parts.push(`name:"${sanitizeQueryValue(author)}"`);
  }
  if (journal) {
    parts.push(`pub:"${sanitizeQueryValue(journal)}"`);
  }
  if (options?.year) {
    if (options.year.includes("-")) {
      const [startYear, endYear] = options.year.split("-", 2);
      parts.push(`year:${startYear} TO ${endYear || "*"}`);
    } else {
      parts.push(`year:${options.year}`);
    }
  }
  if (subject) {
    parts.push(`subject:"${sanitizeQueryValue(subject)}"`);
  }
  if (contentType) {
    parts.push(`type:${sanitizeQueryValue(contentType)}`);
  }

  return parts.join(" ");
}

function stringOption(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

function sanitizeQueryValue(value: string): string {
  return value
    .replace(/[\x00-\x1F\x7F]/g, "")
    .replace(/"/g, '\\"')
    .replace(/[()]/g, "")
    .replace(/;/g, "")
    .replace(/\/\*/g, "")
    .replace(/\*\//g, "")
    .slice(0, 200)
    .trim();
}

function getRecords(data: SpringerResponse | undefined): SpringerRecord[] {
  if (Array.isArray(data?.records)) return data.records;
  if (
    Array.isArray(data?.result) &&
    data.result.length > 0 &&
    typeof data.result[0]?.title === "string"
  ) {
    return data.result as SpringerRecord[];
  }
  return [];
}

function getResultMetadata(
  data: SpringerResponse | undefined,
): SpringerResultMetadata | undefined {
  if (!Array.isArray(data?.result) || data.result.length === 0) {
    return undefined;
  }
  const first = data.result[0];
  return "total" in first ? (first as SpringerResultMetadata) : undefined;
}

function parseRecord(
  api: ProviderAPI,
  record: SpringerRecord,
): ResourceItem | null {
  try {
    const creators = (record.creators ?? [])
      .map((entry) => entry.creator?.trim() ?? "")
      .filter(Boolean)
      .map(splitAuthorName);

    let landingUrl: string | undefined;
    let pdfUrl: string | undefined;
    for (const entry of record.url ?? []) {
      if (!entry.value) continue;
      if (entry.format?.toLowerCase() === "pdf") {
        pdfUrl = entry.value;
      } else if (!landingUrl) {
        landingUrl = entry.value;
      }
    }

    const doi = record.doi?.trim();
    const pages = record.startingPage
      ? record.endingPage
        ? `${record.startingPage}-${record.endingPage}`
        : record.startingPage
      : undefined;
    const extraParts: string[] = [];
    if (record.identifier && record.identifier !== doi) {
      extraParts.push(`Springer ID: ${record.identifier}`);
    }
    if (record.contentType) {
      extraParts.push(`Content Type: ${record.contentType}`);
    }
    if (record.genre) extraParts.push(`Genre: ${record.genre}`);
    if (record.openaccess) {
      extraParts.push(
        `Open Access: ${record.openaccess.toLowerCase() === "true" ? "Yes" : "No"}`,
      );
    }
    if (pdfUrl) extraParts.push(`PDF: ${pdfUrl}`);

    return {
      itemType: mapItemType(record.contentType, record.genre),
      title: record.title?.trim() || "No title",
      creators,
      abstractNote: record.abstract?.trim() || undefined,
      date: record.publicationDate || undefined,
      DOI: doi || undefined,
      url: landingUrl || (doi ? `https://doi.org/${doi}` : undefined),
      publicationTitle: record.publicationName || undefined,
      volume: record.volume || undefined,
      issue: record.number || undefined,
      pages,
      ISSN: record.issn || undefined,
      ISBN: record.isbn || undefined,
      language: record.language || undefined,
      rights: record.copyright || undefined,
      extra: extraParts.length > 0 ? extraParts.join("\n") : undefined,
      sourceId: doi || record.identifier || undefined,
      source: "springer",
    };
  } catch (error) {
    api.log.warn("Failed to parse Springer record", error);
    return null;
  }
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

function mapItemType(contentType?: string, genre?: string): string {
  const type = `${contentType ?? ""} ${genre ?? ""}`.toLowerCase();
  if (type.includes("chapter")) return "bookSection";
  if (type.includes("book")) return "book";
  return "journalArticle";
}

function parseTotal(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `Springer request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}

function assertApplicationSuccess(data: SpringerResponse | undefined): void {
  if (!data || typeof data !== "object") {
    throw new Error("Springer returned an invalid response");
  }
  if (data.error || data.errors) {
    throw new Error("Springer API returned an application error");
  }
  if (!Array.isArray(data.records) && !Array.isArray(data.result)) {
    const detail =
      typeof data.apiMessage === "string" && data.apiMessage.trim()
        ? `: ${data.apiMessage.trim()}`
        : "";
    throw new Error(`Springer response did not contain search results${detail}`);
  }
}
