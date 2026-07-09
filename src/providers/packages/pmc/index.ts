import type { ProviderAPI } from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";
import { formatNcbiPublicationYear } from "../../shared/yearFilter";

const BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(options?.maxResults ?? 10, 100);
      const page = options?.page ?? 1;

      try {
        const { ids, total } = await searchPmcIds(
          api,
          query,
          options,
          maxResults,
          page,
        );

        if (ids.length === 0) {
          return {
            platform: "pmc",
            query,
            totalResults: total,
            items: [],
            page,
            elapsed: Date.now() - startTime,
            hasMore: false,
          };
        }

        const items = await fetchSummaries(api, ids);

        return {
          platform: "pmc",
          query,
          totalResults: total,
          items,
          page,
          elapsed: Date.now() - startTime,
          hasMore: total > page * maxResults,
        };
      } catch (error) {
        api.log.error("PMC search failed", error);
        throw error;
      }
    },
  };
}

function ncbiParams(api: ProviderAPI): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  const apiKey = api.config.getString("apiKey");
  const email = api.config.getString("email");
  const tool = api.config.getString("tool", "paper-search-pmc");
  if (apiKey) params.api_key = apiKey;
  if (email) params.email = email;
  if (tool) params.tool = tool;
  return params;
}

async function searchPmcIds(
  api: ProviderAPI,
  query: string,
  options: SearchOptions | undefined,
  maxResults: number,
  page: number,
): Promise<{ ids: string[]; total: number }> {
  await api.rateLimit.acquire();

  const term = buildSearchQuery(query, options);
  const params: Record<string, unknown> = {
    db: "pmc",
    term,
    retmax: maxResults.toString(),
    retstart: ((page - 1) * maxResults).toString(),
    retmode: "xml",
    sort: mapSortField(options?.sortBy),
    ...ncbiParams(api),
  };

  const response = await api.http.get<string>(`${BASE}/esearch.fcgi`, {
    params,
  });
  const doc = api.xml.parse(response.data);
  const ids = api.xml.getTextAll(doc, "Id");
  const countText = api.xml.getText(doc, "Count");
  const total = countText ? parseInt(countText, 10) : ids.length;
  return { ids, total: Number.isFinite(total) ? total : ids.length };
}

async function fetchSummaries(
  api: ProviderAPI,
  ids: string[],
): Promise<ResourceItem[]> {
  await api.rateLimit.acquire();

  const params: Record<string, unknown> = {
    db: "pmc",
    id: ids.join(","),
    retmode: "xml",
    ...ncbiParams(api),
  };

  const response = await api.http.get<string>(`${BASE}/esummary.fcgi`, {
    params,
  });
  const doc = api.xml.parse(response.data);
  const docSums = api.xml.getElements(doc, "DocSum");
  const byId = new Map<string, ResourceItem>();

  for (let i = 0; i < docSums.length; i++) {
    const item = parseDocSum(api, docSums[i]);
    if (item?.sourceId) {
      byId.set(item.sourceId, item);
    }
  }

  const items: ResourceItem[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (item) items.push(item);
  }
  return items;
}

function parseDocSum(api: ProviderAPI, docSum: Element): ResourceItem | null {
  try {
    const pmcNumericId = api.xml.getText(docSum, "Id") ?? "";
    const title = (getSummaryItem(api, docSum, "Title") ?? "").replace(
      /\.$/,
      "",
    );
    if (!title) return null;

    const authors = getSummaryAuthorList(api, docSum);
    const journal =
      getSummaryItem(api, docSum, "FullJournalName") ??
      getSummaryItem(api, docSum, "Source") ??
      undefined;
    const volume = getSummaryItem(api, docSum, "Volume") ?? undefined;
    const issue = getSummaryItem(api, docSum, "Issue") ?? undefined;
    const pages = getSummaryItem(api, docSum, "Pages") ?? undefined;
    const pubDate = getSummaryItem(api, docSum, "PubDate") ?? undefined;

    const articleIds = getSummaryItemList(api, docSum, "ArticleIds");
    const pmcid = articleIds.pmcid ?? (pmcNumericId ? `PMC${pmcNumericId}` : undefined);
    const pmid = articleIds.pmid;
    const doi = articleIds.doi ?? getSummaryItem(api, docSum, "DOI") ?? undefined;

    const pmcidForUrl = pmcid?.replace(/^PMC/i, "") ?? pmcNumericId;
    const url = pmcid
      ? `https://www.ncbi.nlm.nih.gov/pmc/articles/${pmcid}/`
      : undefined;

    const extraParts: string[] = [];
    if (pmcid) extraParts.push(`PMCID: ${pmcid}`);
    if (pmid) extraParts.push(`PMID: ${pmid}`);
    if (url) extraParts.push(`PMC HTML: ${url}`);
    if (pmcidForUrl) {
      extraParts.push(
        `PMC PDF: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC${pmcidForUrl}/pdf/`,
      );
    }

    return {
      itemType: "journalArticle",
      title,
      creators: authors,
      date: pubDate,
      DOI: doi,
      url,
      publicationTitle: journal,
      volume,
      issue,
      pages,
      extra: extraParts.join("\n"),
      source: "pmc",
      sourceId: pmcNumericId,
    };
  } catch (error) {
    api.log.warn("Failed to parse PMC esummary record", error);
    return null;
  }
}

function getSummaryItem(
  api: ProviderAPI,
  parent: Element,
  itemName: string,
): string | null {
  const items = api.xml.getElements(parent, "Item");
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (api.xml.getAttribute(item, "Name") === itemName) {
      return api.xml.getTextContent(item);
    }
  }
  return null;
}

function getSummaryItemList(
  api: ProviderAPI,
  parent: Element,
  listName: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const items = api.xml.getElements(parent, "Item");
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (api.xml.getAttribute(item, "Name") !== listName) continue;
    const children = api.xml.getElements(item, "Item");
    for (let j = 0; j < children.length; j++) {
      const child = children[j];
      const key = api.xml.getAttribute(child, "Name");
      const value = api.xml.getTextContent(child);
      if (key && value) out[key] = value;
    }
  }
  return out;
}

function getSummaryAuthorList(
  api: ProviderAPI,
  parent: Element,
): ResourceItem["creators"] {
  const creators: NonNullable<ResourceItem["creators"]> = [];
  const items = api.xml.getElements(parent, "Item");
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (api.xml.getAttribute(item, "Name") !== "AuthorList") continue;
    const authorItems = api.xml.getElements(item, "Item");
    for (let j = 0; j < authorItems.length; j++) {
      const authorText = api.xml.getTextContent(authorItems[j]);
      if (!authorText) continue;
      const parts = authorText.trim().split(/\s+/);
      if (parts.length <= 1) {
        creators.push({ lastName: authorText.trim(), creatorType: "author" });
      } else {
        const lastName = parts.pop()!;
        creators.push({
          firstName: parts.join(" "),
          lastName,
          creatorType: "author",
        });
      }
    }
  }
  return creators;
}

function buildSearchQuery(query: string, options?: SearchOptions): string {
  let searchQuery = query;
  if (options?.author) {
    searchQuery += ` AND ${options.author}[Author]`;
  }
  if (options?.year) {
    searchQuery += ` AND ${formatNcbiPublicationYear(options.year)}[Publication Date]`;
  }
  return searchQuery;
}

function mapSortField(sortBy?: string): string {
  switch (sortBy) {
    case "date":
      return "pub+date";
    default:
      return "relevance";
  }
}
