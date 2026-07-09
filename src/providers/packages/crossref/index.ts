import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";
import { parseCrossrefItem } from "../../shared/crossrefParse";
import { parseYearRange } from "../../shared/yearFilter";

const WORKS = "https://api.crossref.org/works";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(options?.maxResults ?? 10, 1000);
      const mailto = api.config.getString("mailto", "").trim();

      const params: Record<string, unknown> = {
        query,
        rows: maxResults,
        offset: options?.page ? (options.page - 1) * maxResults : 0,
      };
      if (mailto) params.mailto = mailto;

      const filters: string[] = [];
      if (options?.year) {
        const range = parseYearRange(options.year);
        if (range) {
          filters.push(`from-pub-date:${range.from}`);
          filters.push(`until-pub-date:${range.to}`);
        }
      }
      if (filters.length > 0) {
        params.filter = filters.join(",");
      }

      const sortMapping: Record<string, string> = {
        relevance: "relevance",
        date: "published",
        citations: "is-referenced-by-count",
      };
      params.sort = sortMapping[options?.sortBy ?? "relevance"] ?? "relevance";
      params.order = "desc";

      await api.rateLimit.acquire();
      const response = await api.http.get<any>(WORKS, { params });
      const message = response.data?.message;
      const crossrefItems: any[] = message?.items ?? [];
      const total: number = message?.["total-results"] ?? crossrefItems.length;

      const items: ResourceItem[] = [];
      for (const raw of crossrefItems) {
        const item = parseCrossrefItem(raw);
        if (item) items.push(item);
      }

      return {
        platform: "crossref",
        query,
        totalResults: total,
        items,
        page: options?.page ?? 1,
        elapsed: Date.now() - startTime,
        hasMore: total > (options?.page ?? 1) * maxResults,
      };
    },
  };
}
