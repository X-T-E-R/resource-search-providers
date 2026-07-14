import type { ProviderAPI } from "../../_sdk/types";
import type { Creator, ResourceItem, SearchOptions, SearchResult } from "../../../models/types";

const SEARCH_URL = "https://scholar.google.com/scholar";
const RESULTS_PER_REQUEST = 10;
const DEFAULT_MAX_RESULTS = 10;
const MAX_RESULTS = 20;

export type GoogleScholarProviderErrorCode =
  | "HTTP_ERROR"
  | "BLOCKED"
  | "STRUCTURE_CHANGED"
  | "INVALID_OPTIONS";

export class GoogleScholarProviderError extends Error {
  readonly code: GoogleScholarProviderErrorCode;
  readonly status?: number;

  constructor(
    code: GoogleScholarProviderErrorCode,
    message: string,
    status?: number,
  ) {
    super(message);
    this.name = "GoogleScholarProviderError";
    this.code = code;
    this.status = status;
  }
}

interface ParsedScholarPage {
  items: ResourceItem[];
  rawResultCount: number;
  approximateTotal?: number;
  empty: boolean;
}

export function createProvider(api: ProviderAPI) {
  return {
    async search(query: string, options?: SearchOptions): Promise<SearchResult> {
      const startTime = Date.now();
      const page = Math.max(1, options?.page ?? 1);
      const maxResults = clamp(options?.maxResults ?? DEFAULT_MAX_RESULTS, 1, MAX_RESULTS);
      const language = normalizeLanguage(options?.extra?.language);
      const yearRange = parseYearRange(options);
      const firstStart = (page - 1) * maxResults;
      const maxRequests = Math.ceil(maxResults / RESULTS_PER_REQUEST) + 2;
      const items: ResourceItem[] = [];
      let requestStart = firstStart;
      let requestCount = 0;
      let approximateTotal: number | undefined;
      let lastRawResultCount = 0;
      let lastRequestStart = firstStart;

      while (items.length < maxResults && requestCount < maxRequests) {
        lastRequestStart = requestStart;
        await api.rateLimit.acquire();
        const response = await api.http.get<string>(SEARCH_URL, {
          params: buildSearchParams(query, requestStart, language, yearRange, options),
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": `${language},en;q=0.8`,
          },
          timeout: 10000,
        });

        assertHttpStatus(response.status);
        if (typeof response.data !== "string" || response.data.trim().length === 0) {
          throw new GoogleScholarProviderError(
            "STRUCTURE_CHANGED",
            "Google Scholar returned an empty or non-HTML response",
          );
        }

        const doc = parseDocument(api, response.data);
        assertNotBlocked(doc, response.data);
        const parsed = parseScholarPage(api, doc);
        lastRawResultCount = parsed.rawResultCount;
        approximateTotal ??= parsed.approximateTotal;

        for (const item of parsed.items) {
          if (items.length >= maxResults) break;
          items.push(item);
        }

        requestCount += 1;
        if (parsed.empty || parsed.rawResultCount < RESULTS_PER_REQUEST) break;
        requestStart += RESULTS_PER_REQUEST;
      }

      const totalResults = Math.max(approximateTotal ?? 0, items.length);
      const hasMore =
        approximateTotal !== undefined
          ? lastRequestStart + lastRawResultCount < approximateTotal
          : lastRawResultCount === RESULTS_PER_REQUEST;

      return {
        platform: "googlescholar",
        query,
        totalResults,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore,
      };
    },
  };
}

function buildSearchParams(
  query: string,
  start: number,
  language: string,
  yearRange: { low?: number; high?: number },
  options?: SearchOptions,
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    q: query,
    start,
    hl: language,
    as_sdt: "0,5",
    as_vis: "1",
  };

  if (yearRange.low !== undefined) params.as_ylo = yearRange.low;
  if (yearRange.high !== undefined) params.as_yhi = yearRange.high;
  if (options?.author) params.as_sauthors = options.author;
  return params;
}

function parseDocument(api: ProviderAPI, html: string): Document {
  try {
    return api.dom.parseHTML(html);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GoogleScholarProviderError(
      "STRUCTURE_CHANGED",
      `Google Scholar returned HTML that could not be parsed: ${message}`,
    );
  }
}

function assertHttpStatus(status: number): void {
  if (status >= 200 && status < 300) return;

  if (status === 403 || status === 429 || status === 503) {
    throw new GoogleScholarProviderError(
      "BLOCKED",
      `Google Scholar blocked or throttled the search request (HTTP ${status})`,
      status,
    );
  }

  throw new GoogleScholarProviderError(
    "HTTP_ERROR",
    `Google Scholar search failed with HTTP ${status}`,
    status,
  );
}

function assertNotBlocked(doc: Document, html: string): void {
  if (doc.querySelector(".gs_ri") !== null || isRecognizedEmptyPage(doc)) return;

  const title = cleanText(doc.querySelector("title")?.textContent ?? "");
  const bodyText = cleanText(doc.body?.textContent ?? "");
  const hasChallengeControl =
    doc.querySelector(
      '#captcha-form, form[action*="/sorry/"], .g-recaptcha, iframe[src*="recaptcha"], [class*="cf-chl"], script[src*="challenge-platform"]',
    ) !== null;
  const hasChallengeText =
    /(?:our systems have detected unusual traffic|verify (?:that )?you are human|before you continue|access denied|checking your browser)/i.test(
      `${title} ${bodyText}`,
    );
  const hasChallengeMarkup =
    /(?:\/sorry\/|consent\.google\.|cf-chl-|challenge-platform|g-recaptcha)/i.test(html);

  if (hasChallengeControl || hasChallengeText || hasChallengeMarkup) {
    throw new GoogleScholarProviderError(
      "BLOCKED",
      "Google Scholar returned a challenge, consent, or access-block page instead of search results",
    );
  }
}

function parseScholarPage(api: ProviderAPI, doc: Document): ParsedScholarPage {
  const resultElements = Array.from(doc.querySelectorAll(".gs_ri"));
  if (resultElements.length === 0) {
    if (isRecognizedEmptyPage(doc)) {
      return { items: [], rawResultCount: 0, approximateTotal: 0, empty: true };
    }
    throw new GoogleScholarProviderError(
      "STRUCTURE_CHANGED",
      "Google Scholar response contained neither .gs_ri results nor the recognized empty-results marker",
    );
  }

  const items: ResourceItem[] = [];
  let filteredBooks = 0;
  let malformed = 0;

  for (const element of resultElements) {
    const parsed = parseScholarResult(element);
    if (parsed.kind === "item") items.push(parsed.item);
    else if (parsed.kind === "book") filteredBooks += 1;
    else malformed += 1;
  }

  if (items.length === 0 && filteredBooks === 0) {
    throw new GoogleScholarProviderError(
      "STRUCTURE_CHANGED",
      "Google Scholar result containers were present but none matched the expected title and metadata structure",
    );
  }

  if (malformed > 0) {
    api.log.warn(`Google Scholar skipped ${malformed} malformed search result(s)`);
  }

  return {
    items,
    rawResultCount: resultElements.length,
    approximateTotal: parseApproximateTotal(doc),
    empty: false,
  };
}

function parseScholarResult(
  element: Element,
):
  | { kind: "item"; item: ResourceItem }
  | { kind: "book" }
  | { kind: "malformed" } {
  const titleElement = element.querySelector("h3.gs_rt");
  if (!titleElement) return { kind: "malformed" };

  const titleLink = titleElement.querySelector<HTMLAnchorElement>("a[href]");
  const rawTitle = cleanText(titleElement.textContent ?? "");
  const url = resolveResultUrl(titleLink?.getAttribute("href") ?? undefined);
  const typeLabel = cleanText(
    titleElement.querySelector(".gs_ct1")?.textContent ?? "",
  );
  const isBook =
    /^\[(?:BOOK|B)\]$/i.test(typeLabel) ||
    /^\s*\[(?:BOOK|B)\]/i.test(rawTitle) ||
    /(?:^|\.)books\.google\./i.test(safeHostname(url));
  if (isBook) return { kind: "book" };

  const title = rawTitle
    .replace(/^\s*(?:\[(?:PDF|HTML|CITATION)\]\s*)+/i, "")
    .trim();
  if (!title) return { kind: "malformed" };

  const infoText = cleanText(element.querySelector(".gs_a")?.textContent ?? "");
  const authors = extractAuthors(infoText).map(toCreator);
  const year = extractYear(infoText);
  const abstractNote = cleanText(element.querySelector(".gs_rs")?.textContent ?? "");
  const citationCount = extractCitationCount(element);
  const scholarId =
    titleLink?.id ||
    element.closest(".gs_r")?.getAttribute("data-cid") ||
    `gs_${simpleHash(title)}_${simpleHash(authors.map((author) => author.lastName).join(""))}`;
  const extra = [`Google Scholar result ID: ${scholarId}`];
  if (infoText) extra.push(`Metadata: ${infoText}`);

  return {
    kind: "item",
    item: {
      itemType: "journalArticle",
      title,
      creators: authors.length > 0 ? authors : undefined,
      abstractNote: abstractNote || undefined,
      date: year !== undefined ? String(year) : undefined,
      url,
      publicationTitle: extractPublicationTitle(infoText),
      extra: extra.join("\n"),
      sourceId: scholarId,
      source: "googlescholar",
      citationCount,
    },
  };
}

function isRecognizedEmptyPage(doc: Document): boolean {
  const bodyText = cleanText(doc.body?.textContent ?? "");
  return /your search\s+-\s+.+?\s+-\s+did not match any articles\.?/i.test(bodyText);
}

function parseApproximateTotal(doc: Document): number | undefined {
  const text = cleanText(doc.querySelector("#gs_ab_md .gs_ab_mdw, #gs_ab_md")?.textContent ?? "");
  const match = text.match(/(?:about\s+)?([\d][\d,.\s]*)\s+results?\b/i);
  if (!match) return undefined;
  const value = Number(match[1].replace(/[^\d]/g, ""));
  return Number.isSafeInteger(value) ? value : undefined;
}

function extractAuthors(infoText: string): string[] {
  const authorPart = splitMetadata(infoText)[0] ?? "";
  return authorPart
    .split(/\s*,\s*/)
    .map((author) => author.replace(/^…\s*/, "").trim())
    .filter(Boolean);
}

function extractYear(infoText: string): number | undefined {
  const match = infoText.match(/\b(?:19|20)\d{2}\b/);
  return match ? Number(match[0]) : undefined;
}

function extractPublicationTitle(infoText: string): string | undefined {
  const publicationPart = splitMetadata(infoText)[1];
  if (!publicationPart) return undefined;
  const value = publicationPart
    .replace(/,?\s*\b(?:19|20)\d{2}\b.*$/, "")
    .trim();
  return value || undefined;
}

function splitMetadata(infoText: string): string[] {
  return infoText.split(/\s+-\s+/).map((part) => part.trim());
}

function extractCitationCount(element: Element): number {
  const citationLink = element.querySelector<HTMLAnchorElement>(
    '.gs_fl a[href*="cites="]',
  );
  const match = citationLink?.textContent?.match(/\d[\d,.\s]*/);
  if (!match) return 0;
  const value = Number(match[0].replace(/[^\d]/g, ""));
  return Number.isSafeInteger(value) ? value : 0;
}

function parseYearRange(options?: SearchOptions): { low?: number; high?: number } {
  if (options?.year) {
    const match = options.year.trim().match(/^(\d{4})(?:\s*-\s*(\d{4}))?$/);
    if (!match) {
      throw new GoogleScholarProviderError(
        "INVALID_OPTIONS",
        "Google Scholar year must be YYYY or YYYY-YYYY",
      );
    }
    const low = Number(match[1]);
    const high = Number(match[2] ?? match[1]);
    if (low > high) {
      throw new GoogleScholarProviderError(
        "INVALID_OPTIONS",
        "Google Scholar year range must be in ascending order",
      );
    }
    return { low, high };
  }

  const low = toOptionalYear(options?.extra?.yearLow);
  const high = toOptionalYear(options?.extra?.yearHigh);
  if (low !== undefined && high !== undefined && low > high) {
    throw new GoogleScholarProviderError(
      "INVALID_OPTIONS",
      "Google Scholar yearLow must not be greater than yearHigh",
    );
  }
  return { low, high };
}

function toOptionalYear(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const year = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new GoogleScholarProviderError(
      "INVALID_OPTIONS",
      "Google Scholar yearLow/yearHigh must be four-digit years",
    );
  }
  return year;
}

function normalizeLanguage(value: unknown): string {
  if (value === undefined || value === null || value === "") return "en";
  if (typeof value !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(value)) {
    throw new GoogleScholarProviderError(
      "INVALID_OPTIONS",
      "Google Scholar extra.language must be a language tag such as en or zh-CN",
    );
  }
  return value;
}

function toCreator(fullName: string): Creator {
  const parts = fullName.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { lastName: fullName, creatorType: "author" };
  const lastName = parts.pop()!;
  return { firstName: parts.join(" "), lastName, creatorType: "author" };
}

function safeHostname(value: string | undefined): string {
  const url = resolveResultUrl(value);
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function resolveResultUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, SEARCH_URL);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function simpleHash(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max);
}
