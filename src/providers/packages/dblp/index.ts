import type { ProviderAPI } from "../../_sdk/types";
import type { SearchOptions, SearchResult } from "../../../models/types";
import {
  asDblpArray,
  parseDblpHit,
  type DblpSearchResponse,
} from "../../shared/dblpParse";

const SEARCH = "https://dblp.org/search/publ/api";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 1000);
      const page = Math.max(options?.page ?? 1, 1);
      const params: Record<string, unknown> = {
        q: buildQuery(query, options),
        format: "json",
        h: maxResults,
        f: (page - 1) * maxResults,
        c: 0,
      };

      await api.rateLimit.acquire();

      let response;
      try {
        response = await api.http.get<DblpSearchResponse>(SEARCH, { params });
      } catch (error) {
        api.log.error("DBLP HTTP request failed", error);
        throw error;
      }

      assertHttpSuccess(response.status, response.statusText);
      const data = response.data;
      const applicationError = readApplicationError(data);
      if (applicationError) {
        throw new Error(`DBLP search failed: ${applicationError}`);
      }
      if (!data?.result?.hits) {
        throw new Error("DBLP search returned an invalid response");
      }

      const rawHits = asDblpArray(data.result.hits.hit);
      const items = rawHits
        .map((hit) => parseDblpHit(hit))
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
      const totalResults = parseCount(
        data.result.hits["@total"],
        items.length,
      );

      return {
        platform: "dblp",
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
      `DBLP request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}

function buildQuery(query: string, options?: SearchOptions): string {
  const parts = [query.trim()];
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

function readExtraString(
  options: SearchOptions | undefined,
  key: string,
): string {
  const value = options?.extra?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function parseCount(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readApplicationError(data: DblpSearchResponse | undefined): string {
  if (!data) return "empty response";
  return stringifyError(data.error) ||
    (!data.result ? stringifyError(data.message) : "");
}

function stringifyError(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && "message" in value) {
    const message = (value as { message?: unknown }).message;
    return typeof message === "string" ? message.trim() : "";
  }
  return "";
}
