import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const SEARCH_URL =
  "https://api.openaire.eu/graph/v3/research-products";

interface OpenAireResponse {
  header?: {
    numFound?: number;
    page?: number;
    pageSize?: number;
  };
  results?: OpenAireProduct[];
  error?: string | { message?: string };
}

interface OpenAireProduct {
  id?: string;
  mainTitle?: string;
  subTitle?: string;
  type?: string;
  publicationDate?: string;
  publisher?: string;
  descriptions?: unknown;
  authors?: OneOrMany<{ fullName?: string; rank?: number }>;
  pids?: OneOrMany<{ scheme?: string; value?: string }>;
  originalIds?: OneOrMany<string>;
  language?: { code?: string; label?: string };
  bestAccessRight?: { label?: string };
  container?: {
    name?: string;
    issnPrinted?: string;
    issnOnline?: string;
    issnLinking?: string;
    vol?: string;
    iss?: string;
    sp?: string;
    ep?: string;
  };
  instances?: OneOrMany<{
    urls?: OneOrMany<string>;
    accessRight?: { label?: string };
  }>;
  indicators?: {
    citationImpact?: { citationCount?: number };
  };
}

type OneOrMany<T> = T | T[] | null;

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 100);
      const page = Math.max(options?.page ?? 1, 1);
      const apiKey = api.config.getString("apiKey").trim();
      const headers: Record<string, string> = {
        Accept: "application/json",
      };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const params: Record<string, string | number> = {
        search: query,
        type: "publication",
        page,
        pageSize: maxResults,
      };
      const year = options?.year?.trim();
      if (year && /^\d{4}$/.test(year)) params.publicationYear = year;
      const sortBy = mapSort(options?.sortBy);
      if (sortBy) params.sortBy = sortBy;

      await api.rateLimit.acquire();
      const response = await api.http.get<OpenAireResponse>(SEARCH_URL, {
        params,
        headers,
      });
      assertHttpSuccess(response.status, response.statusText);

      const data = response.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("OpenAIRE returned an invalid JSON response");
      }
      if (data.error) {
        const message =
          typeof data.error === "string" ? data.error : data.error.message;
        throw new Error(`OpenAIRE application error: ${message || "unknown error"}`);
      }
      if (!data.header || !Array.isArray(data.results)) {
        throw new Error("OpenAIRE response did not contain search-result metadata");
      }

      const items = data.results
        .map(parseResult)
        .filter((item): item is ResourceItem => item !== null)
        .slice(0, maxResults);
      const total =
        typeof data.header.numFound === "number" && data.header.numFound >= 0
          ? data.header.numFound
          : items.length;

      return {
        platform: "openaire",
        query,
        totalResults: total,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: page * maxResults < total,
      };
    },
  };
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `OpenAIRE request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}

function mapSort(sortBy: SearchOptions["sortBy"]): string | undefined {
  if (sortBy === "date") return "publicationDate DESC";
  if (sortBy === "citations") return "citationCount DESC";
  return undefined;
}

function parseResult(product: OpenAireProduct): ResourceItem | null {
  const title = cleanText(product.mainTitle ?? "");
  if (!title) return null;

  const doi = asArray(product.pids).find(
    (pid) => pid.scheme?.toLowerCase() === "doi" && pid.value,
  )?.value?.trim();
  const urls = uniqueStrings(
    asArray(product.instances).flatMap((instance) => asArray(instance.urls)),
  );
  const landingUrl =
    urls.find((value) => !/(?:\.pdf(?:$|[?#])|\/pdf\/)/i.test(value)) ??
    urls[0] ??
    (doi ? `https://doi.org/${doi}` : undefined);
  const sourceId =
    product.id ||
    asArray(product.originalIds)[0] ||
    `openaire_${stableHash(title)}`;
  const authorNames = asArray(product.authors)
    .sort((left, right) => (left.rank ?? 0) - (right.rank ?? 0))
    .map((author) => cleanText(author.fullName ?? ""))
    .filter(Boolean);
  const accessRight =
    product.bestAccessRight?.label ??
    asArray(product.instances).find((instance) => instance.accessRight?.label)?.accessRight
      ?.label;
  const description = firstDescription(product.descriptions);
  const pages = joinPages(product.container?.sp, product.container?.ep);
  const extra = [`OpenAIRE ID: ${sourceId}`];
  if (accessRight) extra.push(`Access right: ${accessRight}`);

  return {
    itemType: mapItemType(product.type),
    title: product.subTitle
      ? `${title}: ${cleanText(product.subTitle)}`
      : title,
    creators: uniqueStrings(authorNames).map(splitAuthorName),
    abstractNote: description || undefined,
    date: product.publicationDate || undefined,
    DOI: doi || undefined,
    url: landingUrl,
    publicationTitle: product.container?.name || undefined,
    volume: product.container?.vol || undefined,
    issue: product.container?.iss || undefined,
    pages,
    ISSN:
      product.container?.issnLinking ||
      product.container?.issnOnline ||
      product.container?.issnPrinted ||
      undefined,
    language: product.language?.code || product.language?.label || undefined,
    rights: accessRight || undefined,
    extra: extra.join("\n"),
    source: "openaire",
    sourceId,
    citationCount: product.indicators?.citationImpact?.citationCount,
  };
}

function asArray<T>(value: OneOrMany<T> | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function mapItemType(type: string | undefined): string {
  if (type === "dataset") return "dataset";
  if (type === "software") return "computerProgram";
  return "journalArticle";
}

function firstDescription(value: unknown): string {
  if (typeof value === "string") return cleanText(value);
  if (!Array.isArray(value)) return "";
  for (const entry of value) {
    if (typeof entry === "string" && cleanText(entry)) return cleanText(entry);
    if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>;
      for (const key of ["value", "description", "text"]) {
        if (typeof record[key] === "string" && cleanText(record[key])) {
          return cleanText(record[key]);
        }
      }
    }
  }
  return "";
}

function joinPages(start: string | undefined, end: string | undefined): string | undefined {
  if (start && end && start !== end) return `${start}-${end}`;
  return start || end || undefined;
}

function splitAuthorName(
  fullName: string,
): NonNullable<ResourceItem["creators"]>[number] {
  const commaParts = fullName.split(",").map((part) => part.trim());
  if (commaParts.length >= 2 && commaParts[0]) {
    return {
      firstName: commaParts.slice(1).join(" ") || undefined,
      lastName: commaParts[0],
      creatorType: "author",
    };
  }
  const parts = fullName.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { lastName: fullName, creatorType: "author" };
  }
  const lastName = parts.pop()!;
  return { firstName: parts.join(" "), lastName, creatorType: "author" };
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function stableHash(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index++) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return String(Math.abs(hash));
}
