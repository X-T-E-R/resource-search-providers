import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const SEARCH = "https://api2.openreview.net/notes/search";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 100);
      const page = Math.max(options?.page ?? 1, 1);
      const params: Record<string, unknown> = {
        term: query,
        limit: maxResults,
        offset: (page - 1) * maxResults,
      };

      await api.rateLimit.acquire();

      let response;
      try {
        response = await api.http.get<OpenReviewSearchResponse>(SEARCH, {
          params,
        });
      } catch (error) {
        api.log.error("OpenReview HTTP request failed", error);
        throw error;
      }

      assertHttpSuccess(response.status, response.statusText);
      const data = response.data;
      const applicationError = readApplicationError(data);
      if (applicationError) {
        throw new Error(`OpenReview search failed: ${applicationError}`);
      }

      const rawNotes = Array.isArray(data?.notes) ? data.notes : [];
      const items = rawNotes
        .map(parseNote)
        .filter((item): item is ResourceItem => Boolean(item))
        .filter((item) => matchesOptions(item, options))
        .slice(0, maxResults);
      const totalResults = normalizeCount(data?.count, rawNotes.length);

      return {
        platform: "openreview",
        query,
        totalResults,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: totalResults > page * maxResults,
      };
    },
  };
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `OpenReview request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}

function parseNote(note: OpenReviewNote): ResourceItem | null {
  const content = note?.content ?? {};
  const title = cleanText(asString(contentValue(content, "title")));
  if (!title) return null;

  const authorNames = asStringArray(contentValue(content, "authors"));
  const authorIds = asStringArray(contentValue(content, "authorids"));
  const abstractNote = cleanText(
    asString(contentValue(content, "abstract")),
  );
  const venue = cleanText(
    asString(contentValue(content, "venue")) ||
      asString(contentValue(content, "venueid")),
  );
  const pdfUrl = resolveOpenReviewUrl(
    asString(contentValue(content, "pdf")),
  );
  const htmlValue = asString(contentValue(content, "html"));
  const doi =
    extractDoi(htmlValue) ||
    extractDoi(asString(contentValue(content, "doi")));
  const timestamp = note.pdate ?? note.cdate ?? note.tcdate ?? note.tmdate;
  const date = toIsoDate(timestamp);
  const forumId = note.forum || note.id || "";
  const url = forumId
    ? `https://openreview.net/forum?id=${forumId}`
    : resolveOpenReviewUrl(htmlValue);
  const invitation = note.invitation || note.invitations?.[0] || "";
  const extra = compactLines([
    note.forum ? `OpenReview forum: ${note.forum}` : "",
    invitation ? `Invitation: ${invitation}` : "",
    note.domain ? `Domain: ${note.domain}` : "",
    authorIds.length > 0 ? `Author IDs: ${authorIds.join(", ")}` : "",
    pdfUrl ? `PDF: ${pdfUrl}` : "",
    htmlValue ? `HTML: ${resolveOpenReviewUrl(htmlValue)}` : "",
  ]);

  return {
    itemType: "conferencePaper",
    title,
    creators: authorNames.map(splitAuthorName),
    abstractNote: abstractNote || undefined,
    date,
    DOI: doi || undefined,
    url: url || undefined,
    publicationTitle: venue || undefined,
    extra: extra || undefined,
    source: "openreview",
    sourceId: note.id || note.forum || title,
  };
}

function matchesOptions(
  item: ResourceItem,
  options: SearchOptions | undefined,
): boolean {
  if (options?.year && item.date) {
    const year = Number(item.date.slice(0, 4));
    if (Number.isFinite(year) && !yearMatches(year, options.year)) return false;
  }

  if (options?.author?.trim()) {
    const authorFilter = options.author.trim().toLowerCase();
    const matchesAuthor = (item.creators ?? []).some((creator) =>
      [creator.firstName, creator.lastName]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(authorFilter),
    );
    if (!matchesAuthor) return false;
  }

  const venueFilter =
    readExtraString(options, "venue") || readExtraString(options, "journal");
  if (
    venueFilter &&
    !(item.publicationTitle ?? "")
      .toLowerCase()
      .includes(venueFilter.toLowerCase())
  ) {
    return false;
  }
  return true;
}

function yearMatches(year: number, filter: string): boolean {
  const match = filter.trim().match(/^(\d{4})(?:-(\d{4})?)?$/);
  if (!match) return true;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  return year >= start && year <= end;
}

function contentValue(
  content: Record<string, unknown>,
  key: string,
): unknown {
  const value = content[key];
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "value" in value
  ) {
    return (value as { value?: unknown }).value;
  }
  return value;
}

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(asString).map(cleanText).filter(Boolean);
  }
  const single = cleanText(asString(value));
  return single ? [single] : [];
}

function splitAuthorName(
  fullName: string,
): NonNullable<ResourceItem["creators"]>[number] {
  const parts = cleanText(fullName).split(/\s+/).filter(Boolean);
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

function resolveOpenReviewUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://openreview.net${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
}

function extractDoi(value: string): string {
  const match = value.match(/10\.\d{4,9}\/[^\s"'<>]+/i);
  return match ? match[0].replace(/[).,;]+$/, "") : "";
}

function toIsoDate(timestamp: number | undefined): string | undefined {
  if (!Number.isFinite(timestamp)) return undefined;
  const date = new Date(timestamp!);
  return Number.isNaN(date.getTime())
    ? undefined
    : date.toISOString().slice(0, 10);
}

function normalizeCount(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && value! >= 0 ? value! : fallback;
}

function readExtraString(
  options: SearchOptions | undefined,
  key: string,
): string {
  const value = options?.extra?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function readApplicationError(
  data: OpenReviewSearchResponse | undefined,
): string {
  if (!data) return "empty response";
  const explicit = stringifyError(data.error);
  if (explicit) return explicit;
  if ((data.status ?? data.code ?? 0) >= 400) {
    return stringifyError(data.message) || `status ${data.status ?? data.code}`;
  }
  if (!Array.isArray(data.notes) && data.count === undefined) {
    return stringifyError(data.message) || "invalid response";
  }
  return "";
}

function stringifyError(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && "message" in value) {
    const message = (value as { message?: unknown }).message;
    return typeof message === "string" ? message.trim() : "";
  }
  return "";
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function compactLines(lines: string[]): string {
  return lines.filter(Boolean).join("\n");
}

interface OpenReviewSearchResponse {
  notes?: OpenReviewNote[];
  count?: number;
  error?: unknown;
  message?: unknown;
  status?: number;
  code?: number;
}

interface OpenReviewNote {
  id?: string;
  forum?: string;
  invitation?: string;
  invitations?: string[];
  domain?: string;
  cdate?: number;
  pdate?: number;
  tcdate?: number;
  tmdate?: number;
  signatures?: string[];
  content?: Record<string, unknown>;
}
