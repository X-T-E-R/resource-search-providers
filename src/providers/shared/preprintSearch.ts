import type { ProviderAPI } from "../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../models/types";

const API_BASE = "https://api.biorxiv.org/details";
const API_BATCH_SIZE = 30;

type PreprintServer = "biorxiv" | "medrxiv";

interface PreprintResponse {
  messages?: Array<{ cursor?: number | string; count?: number | string }>;
  collection?: unknown[];
}

interface PageBatch {
  collection: unknown[];
  total: number | undefined;
}

export async function searchPreprints(
  api: ProviderAPI,
  server: PreprintServer,
  query: string,
  options?: SearchOptions,
): Promise<SearchResult> {
  const startedAt = Date.now();
  const maxResults = Math.max(1, options?.maxResults ?? 10);
  const page = Math.max(1, options?.page ?? 1);
  const daysValue = Number(options?.extra?.days ?? 30);
  const days = Number.isFinite(daysValue)
    ? Math.min(3650, Math.max(1, Math.floor(daysValue)))
    : 30;
  const category = String(options?.extra?.category ?? "").trim();

  const end = new Date();
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  const startDate = start.toISOString().split("T")[0];
  const endDate = end.toISOString().split("T")[0];
  const endpoint = `${API_BASE}/${server}/${startDate}/${endDate}`;
  const params = category ? { category } : undefined;

  const normalizedQuery = query.trim().toLowerCase();
  const filterByText = normalizedQuery !== "" && normalizedQuery !== "*";
  const targetStart = (page - 1) * maxResults;
  const targetEnd = targetStart + maxResults;
  const collected: ResourceItem[] = [];
  let cursor = filterByText
    ? 0
    : Math.floor(targetStart / API_BATCH_SIZE) * API_BATCH_SIZE;
  let totalCandidates: number | undefined;
  let exhausted = false;

  while (!exhausted) {
    const batch = await fetchBatch(api, `${endpoint}/${cursor}`, params);
    totalCandidates = batch.total ?? totalCandidates;
    for (const raw of batch.collection) {
      const item = parsePreprint(raw, server);
      if (!item || (filterByText && !matchesQuery(item, normalizedQuery))) continue;
      collected.push(item);
    }

    const nextCursor = cursor + batch.collection.length;
    exhausted =
      batch.collection.length < API_BATCH_SIZE ||
      (totalCandidates !== undefined && nextCursor >= totalCandidates);
    cursor = nextCursor;

    if (filterByText) {
      // One extra match proves that another filtered page exists without scanning the
      // entire rolling window merely to manufacture an exact count.
      if (collected.length > targetEnd) break;
    } else if (cursor >= targetEnd) {
      break;
    }
  }

  const offset = filterByText
    ? targetStart
    : targetStart - Math.floor(targetStart / API_BATCH_SIZE) * API_BATCH_SIZE;
  const items = collected.slice(offset, offset + maxResults);
  const hasMore = filterByText
    ? collected.length > targetEnd || !exhausted
    : totalCandidates !== undefined
      ? targetEnd < totalCandidates
      : !exhausted || collected.length > offset + maxResults;

  return {
    platform: server,
    query,
    totalResults: filterByText
      ? collected.length
      : (totalCandidates ?? offset + collected.length),
    items,
    page,
    elapsed: Date.now() - startedAt,
    hasMore,
  };
}

async function fetchBatch(
  api: ProviderAPI,
  url: string,
  params?: Record<string, unknown>,
): Promise<PageBatch> {
  await api.rateLimit.acquire();
  const response = await api.http.get<PreprintResponse>(url, { params });
  const collection = Array.isArray(response.data?.collection)
    ? response.data.collection
    : [];
  const countValue = response.data?.messages?.[0]?.count;
  const parsedCount = Number(countValue);
  return {
    collection,
    total:
      Number.isFinite(parsedCount) && parsedCount >= 0
        ? parsedCount
        : undefined,
  };
}

function matchesQuery(item: ResourceItem, query: string): boolean {
  return (
    item.title.toLowerCase().includes(query) ||
    (item.abstractNote ?? "").toLowerCase().includes(query) ||
    (item.creators ?? []).some((creator) =>
      `${creator.firstName ?? ""} ${creator.lastName}`
        .toLowerCase()
        .includes(query),
    )
  );
}

function parsePreprint(raw: unknown, server: PreprintServer): ResourceItem | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.title !== "string" || !record.title.trim()) return null;

  const doi = typeof record.doi === "string" ? record.doi : "";
  const authorText = typeof record.authors === "string" ? record.authors : "";
  const creators: NonNullable<ResourceItem["creators"]> = authorText
    .split(";")
    .map((author) => author.trim())
    .filter(Boolean)
    .map((name) => {
      const parts = name.split(",").map((part) => part.trim());
      if (parts.length >= 2) {
        return {
          lastName: parts[0],
          firstName: parts.slice(1).join(" "),
          creatorType: "author",
        };
      }
      return { lastName: name, creatorType: "author" };
    });
  const version = typeof record.version === "string" ? record.version : "1";
  const category = typeof record.category === "string" ? record.category : "";
  const contentUrl = `https://www.${server}.org/content/${doi}v${version}`;
  const extra = [
    ...(category ? [`Category: ${category}`] : []),
    `Version: ${version}`,
    `PDF: ${contentUrl}.full.pdf`,
  ];

  return {
    itemType: "preprint",
    title: record.title,
    creators,
    abstractNote:
      typeof record.abstract === "string" && record.abstract
        ? record.abstract
        : undefined,
    date: typeof record.date === "string" ? record.date : undefined,
    DOI: doi || undefined,
    url: contentUrl,
    tags: category ? [{ tag: category }] : undefined,
    extra: extra.join("\n"),
    source: server,
  };
}
