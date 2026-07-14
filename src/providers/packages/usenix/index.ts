import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";
import {
  asDblpArray,
  parseDblpHit,
  type DblpSearchResponse,
} from "../../shared/dblpParse";

const DBLP_SEARCH = "https://dblp.org/search/publ/api";
const USENIX_VENUE_PATTERN =
  /(?:\busenix\b|\bosdi\b|\bfast\b|\bnsdi\b|\busenix\s+atc\b|\busenix\s+security(?:\s+symposium)?\b|\blisa\b|\bsrecon\b|\bhotcloud\b|\bhotstorage\b|\bhotsec\b|\bwoot\b)/i;
const USENIX_DBLP_PATH_PATTERN =
  /\/(?:conf|journals)\/(?:usenix|osdi|fast|nsdi|lisa|srecon|hotcloud|hotstorage|hotsec|woot)(?:\/|\b)/i;

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(
        Math.max(options?.maxResults ?? 10, 1),
        100,
      );
      const page = Math.max(options?.page ?? 1, 1);
      // The frozen view over-fetched DBLP results before locally retaining only
      // USENIX venues and links.
      const requestLimit = Math.min(Math.max(maxResults * 4, 40), 100);
      const params: Record<string, unknown> = {
        q: buildDblpQuery(query, options),
        format: "json",
        h: requestLimit,
        f: (page - 1) * requestLimit,
        c: 0,
      };

      await api.rateLimit.acquire();
      const response = await api.http.get<DblpSearchResponse>(DBLP_SEARCH, {
        params,
      });
      assertHttpSuccess(response.status, response.statusText);
      assertValidResponse(response.data);

      const rawHits = asDblpArray(response.data.result!.hits!.hit);
      const matchingItems = rawHits
        .map((hit) => parseDblpHit(hit, "usenix"))
        .filter((item): item is ResourceItem => Boolean(item))
        .filter(isUsenixItem)
        .map(markDblpBacking);
      const items = matchingItems.slice(0, maxResults);
      const rawTotal = parseCount(
        response.data.result?.hits?.["@total"],
        rawHits.length,
      );

      return {
        platform: "usenix",
        query,
        // DBLP reports the unfiltered candidate count, not the size of this
        // USENIX view. Report the matches observed in this response instead.
        totalResults: matchingItems.length,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore:
          matchingItems.length > maxResults ||
          rawTotal > page * requestLimit,
      };
    },
  };
}

function buildDblpQuery(query: string, options?: SearchOptions): string {
  const parts = [`${query.trim()} USENIX`.trim()];
  if (options?.author?.trim()) {
    parts.push(`author:${options.author.trim()}`);
  }
  const journal = readExtraString(options, "journal");
  const venue = readExtraString(options, "venue");
  if (journal) parts.push(journal);
  if (venue) parts.push(venue);
  const year = options?.year?.trim();
  if (year && /^\d{4}$/.test(year)) parts.push(year);
  return parts.filter(Boolean).join(" ");
}

function isUsenixItem(item: ResourceItem): boolean {
  const venue = item.publicationTitle ?? "";
  const urlAndIdentity = `${item.url ?? ""} ${item.extra ?? ""}`;
  return (
    USENIX_VENUE_PATTERN.test(venue) ||
    USENIX_DBLP_PATH_PATTERN.test(urlAndIdentity) ||
    /\busenix\b/i.test(item.title)
  );
}

function markDblpBacking(item: ResourceItem): ResourceItem {
  return {
    ...item,
    source: "usenix",
    extra: [item.extra, "Backing source: DBLP", "Original source: dblp"]
      .filter(Boolean)
      .join("\n"),
  };
}

function readExtraString(
  options: SearchOptions | undefined,
  key: string,
): string {
  const value = options?.extra?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function assertValidResponse(data: DblpSearchResponse | undefined): asserts data is DblpSearchResponse & {
  result: NonNullable<DblpSearchResponse["result"]> & {
    hits: NonNullable<NonNullable<DblpSearchResponse["result"]>["hits"]>;
  };
} {
  if (!data) throw new Error("USENIX DBLP search returned an empty response");
  const applicationError = stringifyError(data.error);
  if (applicationError) {
    throw new Error(`USENIX DBLP search failed: ${applicationError}`);
  }
  if (!data.result || !data.result.hits) {
    const message = stringifyError(data.message);
    throw new Error(
      `USENIX DBLP search failed: ${message || "invalid response"}`,
    );
  }
}

function stringifyError(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && "message" in value) {
    const message = (value as { message?: unknown }).message;
    return typeof message === "string" ? message.trim() : "";
  }
  return "";
}

function parseCount(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `USENIX DBLP request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}
