import type {
  CitationIdentifierKind,
  CitationPageRequest,
  CitationPaper,
  CitationRelationPage,
  ProviderAPI,
} from "../../_sdk/types";
import type {
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";

const BASE = "https://api.semanticscholar.org/graph/v1";
const FIELDS =
  "paperId,title,abstract,venue,year,citationCount,isOpenAccess,openAccessPdf,fieldsOfStudy,publicationDate,journal,authors,externalIds,url";
const MAX_CITATION_PAGE_SIZE = 100;
const TARGET_IDENTIFIER_PRIORITY = [
  "semantic",
  "doi",
  "arxiv",
] as const satisfies readonly CitationIdentifierKind[];

export function createProvider(api: ProviderAPI) {
  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      const startTime = Date.now();
      const maxResults = Math.min(options?.maxResults ?? 10, 100);
      const page = options?.page ?? 1;

      await api.rateLimit.acquire();

      const apiKey = api.config.getString("apiKey");
      const headers: Record<string, string> = {};
      if (apiKey) headers["x-api-key"] = apiKey;

      const params: Record<string, unknown> = {
        query,
        limit: maxResults,
        offset: (page - 1) * maxResults,
        fields: FIELDS,
      };

      if (options?.year) params.year = options.year;
      if (options?.extra?.fieldsOfStudy)
        params.fieldsOfStudy = options.extra.fieldsOfStudy;

      const response = await api.http.get<any>(`${BASE}/paper/search`, {
        params,
        headers,
      });
      assertSuccessfulResponse(response.status, response.statusText);
      const data: any[] = response.data?.data ?? [];
      const total: number = response.data?.total ?? data.length;

      const items: ResourceItem[] = [];
      for (const raw of data) {
        const item = parseItem(raw);
        if (item) items.push(item);
      }

      return {
        platform: "semantic",
        query,
        totalResults: total,
        items,
        page,
        elapsed: Date.now() - startTime,
        hasMore: total > page * maxResults,
      };
    },

    async getCitationPage(
      request: CitationPageRequest,
    ): Promise<CitationRelationPage> {
      validateCitationRequest(request);
      const offset = parseCursor(request.cursor);
      const paperId = resolveTargetIdentifier(request.target);
      const relation =
        request.direction === "backward" ? "references" : "citations";

      await api.rateLimit.acquire();

      const apiKey = api.config.getString("apiKey");
      const headers: Record<string, string> = {};
      if (apiKey) headers["x-api-key"] = apiKey;

      const response = await api.http.get<unknown>(
        `${BASE}/paper/${encodeURIComponent(paperId)}/${relation}`,
        {
          params: {
            offset,
            limit: request.pageSize,
            fields: FIELDS,
          },
          headers,
        },
      );
      assertSuccessfulResponse(response.status, response.statusText);

      const page = parseCitationResponse(
        response.data,
        request.direction,
        offset,
      );
      return {
        direction: request.direction,
        target: request.target,
        relations: page.relations,
        ...(page.nextOffset === undefined
          ? {}
          : { nextCursor: String(page.nextOffset) }),
        exhausted: page.nextOffset === undefined,
        observedAt: new Date().toISOString(),
      };
    },
  };
}

function assertSuccessfulResponse(status: number, statusText: string): void {
  if (!Number.isInteger(status) || status < 200 || status >= 300) {
    throw new Error(`Semantic Scholar HTTP ${status}: ${statusText}`);
  }
}

function validateCitationRequest(request: CitationPageRequest): void {
  if (request.direction !== "backward" && request.direction !== "forward") {
    throw new Error(`Unsupported citation direction: ${String(request.direction)}`);
  }
  if (
    !Number.isInteger(request.pageSize) ||
    request.pageSize < 1 ||
    request.pageSize > MAX_CITATION_PAGE_SIZE
  ) {
    throw new Error(
      `Citation pageSize must be an integer from 1 to ${MAX_CITATION_PAGE_SIZE}`,
    );
  }
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^(?:0|[1-9]\d*)$/.test(cursor)) {
    throw new Error(
      "Semantic Scholar citation cursor must be a non-negative integer offset",
    );
  }
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset)) {
    throw new Error(
      "Semantic Scholar citation cursor exceeds the safe integer range",
    );
  }
  return offset;
}

function resolveTargetIdentifier(target: CitationPaper): string {
  for (const kind of TARGET_IDENTIFIER_PRIORITY) {
    const raw = target.identifiers[kind];
    if (raw === undefined) continue;
    const value = raw.trim();
    if (!value) {
      throw new Error(`Semantic Scholar target ${kind} identifier is empty`);
    }
    if (kind === "semantic") return value;
    if (kind === "doi") {
      if (!/^10\.\d{4,9}\/\S+$/i.test(value)) {
        throw new Error("Semantic Scholar target DOI is invalid");
      }
      return `DOI:${value}`;
    }
    if (!/^(?:\d{4}\.\d{4,5}|[a-z][a-z0-9.-]*\/\d{7})(?:v\d+)?$/i.test(value)) {
      throw new Error("Semantic Scholar target arXiv identifier is invalid");
    }
    return `ARXIV:${value}`;
  }
  throw new Error(
    "Semantic Scholar citation target requires a semantic, DOI, or arXiv identifier",
  );
}

function parseCitationResponse(
  raw: unknown,
  direction: CitationPageRequest["direction"],
  requestedOffset: number,
): { relations: CitationPaper[]; nextOffset?: number } {
  if (!isRecord(raw)) {
    throw new Error("Semantic Scholar citation response must be an object");
  }
  if (raw.error !== undefined && raw.error !== null) {
    throw new Error(
      `Semantic Scholar citation application failure: ${String(raw.error)}`,
    );
  }
  if (!Array.isArray(raw.data)) {
    throw new Error("Semantic Scholar citation response must contain a data array");
  }
  if (
    raw.offset !== undefined &&
    (!Number.isSafeInteger(raw.offset) || raw.offset !== requestedOffset)
  ) {
    throw new Error("Semantic Scholar citation response offset is invalid");
  }

  let nextOffset: number | undefined;
  if (raw.next !== undefined && raw.next !== null) {
    if (
      !Number.isSafeInteger(raw.next) ||
      raw.next <= requestedOffset
    ) {
      throw new Error("Semantic Scholar citation response next offset is invalid");
    }
    nextOffset = raw.next;
  }

  const paperKey = direction === "backward" ? "citedPaper" : "citingPaper";
  const relations = raw.data.map((entry, index) => {
    if (!isRecord(entry) || !isRecord(entry[paperKey])) {
      throw new Error(
        `Semantic Scholar citation relation ${index} lacks ${paperKey}`,
      );
    }
    return parseCitationPaper(entry[paperKey], index);
  });
  return { relations, ...(nextOffset === undefined ? {} : { nextOffset }) };
}

function parseCitationPaper(
  raw: Record<string, unknown>,
  index: number,
): CitationPaper {
  const paperId = readRequiredString(raw.paperId, `relation ${index} paperId`);
  readRequiredString(raw.title, `relation ${index} title`);
  const item = parseItem(raw);
  if (!item) {
    throw new Error(`Semantic Scholar citation relation ${index} has invalid metadata`);
  }

  const externalIds = isRecord(raw.externalIds) ? raw.externalIds : {};
  const doi = readOptionalString(externalIds.DOI);
  const arxiv = readOptionalString(externalIds.ArXiv);
  return {
    identifiers: {
      semantic: paperId,
      ...(doi === undefined ? {} : { doi }),
      ...(arxiv === undefined ? {} : { arxiv }),
    },
    item,
    providerNativeId: paperId,
  };
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(value: unknown, label: string): string {
  const normalized = readOptionalString(value);
  if (normalized === undefined) {
    throw new Error(`Semantic Scholar ${label} is missing`);
  }
  return normalized;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

function parseItem(raw: any): ResourceItem | null {
  if (!raw?.title) return null;
  try {
    const authors = (raw.authors ?? []).map((a: any) => {
      const name: string = a.name ?? "";
      const parts = name.trim().split(/\s+/);
      if (parts.length <= 1)
        return { lastName: name.trim(), creatorType: "author" };
      const lastName = parts.pop()!;
      return { firstName: parts.join(" "), lastName, creatorType: "author" };
    });

    const doi: string = raw.externalIds?.DOI ?? "";
    const citationCount: number = raw.citationCount ?? 0;

    let date: string | undefined;
    if (raw.publicationDate) {
      date = raw.publicationDate;
    } else if (raw.year) {
      date = String(raw.year);
    }

    const extraParts: string[] = [];
    extraParts.push(`S2 ID: ${raw.paperId}`);
    if (raw.isOpenAccess) extraParts.push("Open Access: Yes");
    if (citationCount > 0) extraParts.push(`Citations: ${citationCount}`);
    if (raw.fieldsOfStudy?.length)
      extraParts.push(`Fields: ${raw.fieldsOfStudy.join(", ")}`);
    if (raw.openAccessPdf?.url)
      extraParts.push(`PDF: ${raw.openAccessPdf.url}`);

    return {
      itemType: "journalArticle",
      title: raw.title.trim(),
      creators: authors,
      abstractNote: raw.abstract?.trim() || undefined,
      date,
      DOI: doi || undefined,
      url: raw.url || `https://www.semanticscholar.org/paper/${raw.paperId}`,
      publicationTitle: raw.venue || raw.journal?.name || undefined,
      extra: extraParts.join("\n"),
      source: "semantic",
      sourceId: raw.paperId,
      citationCount,
    };
  } catch {
    return null;
  }
}
