import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";
import { parseCrossrefItem } from "../../shared/crossrefParse";
import { parseYearRange } from "../../shared/yearFilter";

const CROSSREF_WORKS = "https://api.crossref.org/works";
const ACM_DOI_PREFIX = "10.1145/";

interface CrossrefSearchResponse {
  status?: string;
  message?: {
    items?: unknown[];
    "total-results"?: number | string;
  };
  error?: unknown;
}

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
      // Preserve the frozen ACM view's over-fetching behavior because malformed
      // Crossref records are discarded before the requested result limit is applied.
      const requestLimit = Math.min(Math.max(maxResults * 3, 20), 100);
      const mailto = api.config.getString("mailto", "").trim();
      const filters = ["prefix:10.1145"];
      const yearRange = parseYearRange(options?.year);
      if (yearRange) {
        filters.push(`from-pub-date:${yearRange.from}`);
        filters.push(`until-pub-date:${yearRange.to}`);
      }

      const params: Record<string, unknown> = {
        query,
        rows: requestLimit,
        offset: (page - 1) * maxResults,
        filter: filters.join(","),
        sort: mapSort(options?.sortBy),
        order: "desc",
      };
      if (mailto) params.mailto = mailto;

      await api.rateLimit.acquire();
      const response = await api.http.get<CrossrefSearchResponse>(
        CROSSREF_WORKS,
        { params },
      );
      assertHttpSuccess(response.status, response.statusText);
      assertValidResponse(response.data);

      const rawItems = response.data.message!.items!;
      const items: ResourceItem[] = [];
      for (const raw of rawItems) {
        const item = parseAcmItem(raw);
        if (item) items.push(item);
        if (items.length >= maxResults) break;
      }

      const totalResults = parseCount(
        response.data.message?.["total-results"],
        items.length,
      );

      return {
        platform: "acm",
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

function parseAcmItem(raw: unknown): ResourceItem | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const doi = typeof record.DOI === "string" ? record.DOI.trim() : "";
  const titles = Array.isArray(record.title) ? record.title : [];
  const title = typeof titles[0] === "string" ? titles[0].trim() : "";
  if (!doi.toLowerCase().startsWith(ACM_DOI_PREFIX) || !title) return null;

  const parsed = parseCrossrefItem(record);
  if (!parsed) return null;

  return {
    ...parsed,
    DOI: doi,
    url: `https://dl.acm.org/doi/${doi}`,
    source: "acm",
    sourceId: doi,
    extra: appendExtra(
      parsed.extra,
      "Backing source: Crossref",
      "Access mode: ACM DOI prefix 10.1145",
    ),
  };
}

function mapSort(sortBy: SearchOptions["sortBy"]): string {
  if (sortBy === "date") return "published";
  if (sortBy === "citations") return "is-referenced-by-count";
  return "relevance";
}

function assertValidResponse(data: CrossrefSearchResponse | undefined): void {
  if (!data) throw new Error("ACM Crossref search returned an empty response");
  if (data.status && data.status.toLowerCase() !== "ok") {
    throw new Error(`ACM Crossref search failed with status ${data.status}`);
  }
  if (data.error) {
    throw new Error(`ACM Crossref search failed: ${stringifyError(data.error)}`);
  }
  if (!data.message || !Array.isArray(data.message.items)) {
    throw new Error("ACM Crossref search returned an invalid response");
  }
}

function stringifyError(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && "message" in value) {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return "application error";
}

function parseCount(value: number | string | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function appendExtra(existing: string | undefined, ...lines: string[]): string {
  return [existing, ...lines].filter(Boolean).join("\n");
}

function assertHttpSuccess(status: number, statusText: string): void {
  if (status < 200 || status >= 300) {
    throw new Error(
      `ACM Crossref request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}`,
    );
  }
}
