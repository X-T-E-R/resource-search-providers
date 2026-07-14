import type { ProviderAPI } from "../../_sdk/types";
import type { Creator, ResourceItem, SearchOptions, SearchResult } from "../../../models/types";

const BASE = "https://eprint.iacr.org";
const SEARCH_URL = `${BASE}/search`;
const DEFAULT_MAX_RESULTS = 10;
const MAX_RESULTS = 100;
const UPSTREAM_PAGE_SIZE = 100;

export type IACRProviderErrorCode =
  | "HTTP_ERROR"
  | "BLOCKED"
  | "STRUCTURE_CHANGED";

export class IACRProviderError extends Error {
  readonly code: IACRProviderErrorCode;
  readonly status?: number;

  constructor(code: IACRProviderErrorCode, message: string, status?: number) {
    super(message);
    this.name = "IACRProviderError";
    this.code = code;
    this.status = status;
  }
}

export function createProvider(api: ProviderAPI) {
  return {
    async search(query: string, options?: SearchOptions): Promise<SearchResult> {
      const startTime = Date.now();
      const page = Math.max(1, options?.page ?? 1);
      const maxResults = clamp(options?.maxResults ?? DEFAULT_MAX_RESULTS, 1, MAX_RESULTS);
      const requestedOffset = (page - 1) * maxResults;
      let upstreamOffset =
        Math.floor(requestedOffset / UPSTREAM_PAGE_SIZE) * UPSTREAM_PAGE_SIZE;
      let pageOffset = requestedOffset - upstreamOffset;
      let totalResults = 0;
      const items: ResourceItem[] = [];

      while (items.length < maxResults) {
        await api.rateLimit.acquire();
        const response = await api.http.get<string>(SEARCH_URL, {
          params: {
            q: query,
            ...(upstreamOffset > 0 ? { offset: upstreamOffset } : {}),
          },
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
          },
        });

        assertHttpStatus(response.status);
        if (typeof response.data !== "string" || response.data.trim().length === 0) {
          throw new IACRProviderError(
            "STRUCTURE_CHANGED",
            "IACR ePrint returned an empty or non-HTML response",
          );
        }

        const doc = parseDocument(api, response.data);
        assertNotBlocked(doc, response.data);
        const parsed = parseSearchDocument(api, doc);
        totalResults = Math.max(
          totalResults,
          parsed.totalResults ?? upstreamOffset + parsed.items.length,
        );
        items.push(
          ...parsed.items.slice(pageOffset, pageOffset + maxResults - items.length),
        );

        if (
          parsed.items.length < UPSTREAM_PAGE_SIZE ||
          upstreamOffset + parsed.items.length >= totalResults
        ) {
          break;
        }
        upstreamOffset += UPSTREAM_PAGE_SIZE;
        pageOffset = 0;
      }

      return {
        platform: "iacr",
        query,
        totalResults,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: requestedOffset + items.length < totalResults,
      };
    },
  };
}

function parseDocument(api: ProviderAPI, html: string): Document {
  try {
    return api.dom.parseHTML(html);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new IACRProviderError(
      "STRUCTURE_CHANGED",
      `IACR ePrint returned HTML that could not be parsed: ${message}`,
    );
  }
}

function assertHttpStatus(status: number): void {
  if (status >= 200 && status < 300) return;

  if (status === 403 || status === 429 || status === 503) {
    throw new IACRProviderError(
      "BLOCKED",
      `IACR ePrint blocked or throttled the search request (HTTP ${status})`,
      status,
    );
  }

  throw new IACRProviderError(
    "HTTP_ERROR",
    `IACR ePrint search failed with HTTP ${status}`,
    status,
  );
}

function assertNotBlocked(doc: Document, html: string): void {
  const hasResults = doc.querySelector("a.paperlink") !== null;
  const hasEmptyMarker = isRecognizedEmptyPage(doc);
  if (hasResults || hasEmptyMarker) return;

  const title = cleanText(doc.querySelector("title")?.textContent ?? "");
  const bodyText = cleanText(doc.body?.textContent ?? "");
  const hasChallengeControl =
    doc.querySelector(
      '#captcha-form, .g-recaptcha, iframe[src*="recaptcha"], [class*="cf-chl"], script[src*="challenge-platform"]',
    ) !== null;
  const hasChallengeText =
    /(?:verify (?:that )?you are human|attention required|access denied|checking your browser)/i.test(
      `${title} ${bodyText}`,
    );
  const hasChallengeMarkup = /(?:cf-chl-|challenge-platform|g-recaptcha)/i.test(html);

  if (hasChallengeControl || hasChallengeText || hasChallengeMarkup) {
    throw new IACRProviderError(
      "BLOCKED",
      "IACR ePrint returned a challenge or access-block page instead of search results",
    );
  }
}

function parseSearchDocument(
  api: ProviderAPI,
  doc: Document,
): { items: ResourceItem[]; totalResults?: number } {
  const resultElements = Array.from(doc.querySelectorAll(".mb-4")).filter(
    (element) => element.querySelector("a.paperlink") !== null,
  );

  if (resultElements.length === 0) {
    if (isRecognizedEmptyPage(doc)) return { items: [], totalResults: 0 };
    throw new IACRProviderError(
      "STRUCTURE_CHANGED",
      "IACR ePrint response contained neither .paperlink results nor the recognized 'No results' marker",
    );
  }

  const items: ResourceItem[] = [];
  for (const element of resultElements) {
    const item = parseResult(element);
    if (item) items.push(item);
  }

  if (items.length === 0) {
    throw new IACRProviderError(
      "STRUCTURE_CHANGED",
      "IACR ePrint result containers were present but none matched the expected title and identifier structure",
    );
  }

  if (items.length !== resultElements.length) {
    api.log.warn(
      `IACR ePrint skipped ${resultElements.length - items.length} malformed search result(s)`,
    );
  }

  return { items, totalResults: parseTotalResults(doc) };
}

function parseTotalResults(doc: Document): number | undefined {
  for (const element of Array.from(doc.querySelectorAll("h1, h2, h3, h4"))) {
    const match = cleanText(element.textContent ?? "").match(
      /\b([\d][\d,.\s]*)\s+results?\b/i,
    );
    if (!match) continue;
    const value = Number(match[1].replace(/[^\d]/g, ""));
    if (Number.isSafeInteger(value) && value >= 0) return value;
  }
  return undefined;
}

function isRecognizedEmptyPage(doc: Document): boolean {
  return Array.from(doc.querySelectorAll("h1, h2, h3, h4, .alert")).some(
    (element) => /^no results\.?$/i.test(cleanText(element.textContent ?? "")),
  );
}

function parseResult(element: Element): ResourceItem | null {
  const paperLink = element.querySelector<HTMLAnchorElement>(".d-flex a.paperlink");
  const content = element.querySelector(".ms-md-4");
  const title = cleanText(content?.querySelector("strong")?.textContent ?? "");
  const paperId = cleanText(paperLink?.textContent ?? "");
  if (!paperLink || !content || !paperId || !title) return null;

  const authorsText = cleanText(
    content.querySelector("span.fst-italic")?.textContent ?? "",
  );
  const creators = splitAuthors(authorsText).map(toCreator);
  const abstractNote = cleanText(
    content.querySelector("p.search-abstract")?.textContent ?? "",
  );
  const category = cleanText(content.querySelector("small.badge")?.textContent ?? "");
  const date = extractIsoDate(
    element.querySelector("small.ms-auto")?.textContent ?? "",
  );
  const landingUrl = resolveIacrUrl(paperLink.getAttribute("href"));
  const pdfUrl = resolveIacrUrl(
    element.querySelector<HTMLAnchorElement>('a[href$=".pdf"]')?.getAttribute("href") ?? null,
  );
  const extra = [`IACR ePrint: ${paperId}`];
  if (pdfUrl) extra.push(`PDF: ${pdfUrl}`);

  return {
    itemType: "preprint",
    title,
    creators: creators.length > 0 ? creators : undefined,
    abstractNote: abstractNote || undefined,
    date,
    url: landingUrl,
    publicationTitle: "Cryptology ePrint Archive",
    tags: category ? [{ tag: category }] : undefined,
    extra: extra.join("\n"),
    sourceId: paperId,
    source: "iacr",
  };
}

function splitAuthors(value: string): string[] {
  if (!value) return [];
  return value
    .split(/\s*,\s*|\s+and\s+/i)
    .map((author) => author.trim())
    .filter(Boolean);
}

function toCreator(fullName: string): Creator {
  const parts = fullName.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { lastName: fullName, creatorType: "author" };
  }
  const lastName = parts.pop()!;
  return {
    firstName: parts.join(" "),
    lastName,
    creatorType: "author",
  };
}

function extractIsoDate(value: string): string | undefined {
  const match = value.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  return match?.[1];
}

function resolveIacrUrl(href: string | null): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href, BASE);
    return url.origin === BASE ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max);
}
