import type { ProviderAPI } from "../../_sdk/types";
import type {
  PatentDetailResult,
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../../models/types";
import {
  buildPatentStarDetail,
  mapPatentStarSearchItem,
  type PatentStarDetailBundleInput,
  type PatentStarSearchItem,
} from "./normalize";

const BASE_URL = "https://www.patentstar.com.cn";
const LOGIN_URL = `${BASE_URL}/Account/UserLogin`;
const SEARCH_URL = `${BASE_URL}/Search/SearchByQuery`;
const DETAIL_URL = `${BASE_URL}/Search/GetPatentByIDE`;
const FLZT_URL = `${BASE_URL}/WebService/GetFLZT`;
const PDF_URL = `${BASE_URL}/WebService/GetPDFUrl`;
const CLAIMS_URL = `${BASE_URL}/WebService/GetCLInfo`;
const DESCRIPTION_URL = `${BASE_URL}/WebService/GetDSInfo`;
const IMAGE_URL = `${BASE_URL}/WebService/GetWGIMG`;

function toFormBody(values: Record<string, string>): string {
  return Object.entries(values)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
    )
    .join("&");
}

function normalizeCount(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function normalizeArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function buildQuery(query: string): string {
  const trimmed = query.trim();
  return trimmed.startsWith("F ") ? trimmed : `F XX ${trimmed}/YY`;
}

function resolvePatentType(value: unknown): string {
  switch (String(value ?? "").trim()) {
    case "invention":
      return "1;8";
    case "utility_model":
      return "2;9";
    case "design":
      return "3;6";
    default:
      return "";
  }
}

function resolveLegalStatus(value: unknown): string {
  switch (String(value ?? "").trim()) {
    case "valid":
      return "1";
    case "invalid":
      return "2";
    case "pending":
      return "3";
    default:
      return "";
  }
}

function resolveDatabase(value: unknown): string {
  return String(value ?? "").trim() === "WD" ? "WD" : "CN";
}

function resolveSortField(value: unknown, fallback: string): string {
  switch (String(value ?? "").trim()) {
    case "publicationDate":
      return "PD";
    case "applicationDate":
      return "AD";
    default:
      return fallback;
  }
}

function resolveSortOrder(value: unknown, fallback: string): string {
  switch (String(value ?? "").trim()) {
    case "asc":
      return "ASC";
    case "desc":
      return "DESC";
    default:
      return fallback;
  }
}

function buildSearchHeaders() {
  return {
    "X-Requested-With": "XMLHttpRequest",
    Accept: "application/json, text/javascript, */*; q=0.01",
    Referer: `${BASE_URL}/Search/Index`,
  };
}

function buildDetailHeaders(sourceId: string) {
  return {
    "X-Requested-With": "XMLHttpRequest",
    Accept: "application/json, text/javascript, */*; q=0.01",
    Referer: `${BASE_URL}/Search/Detail?ANE=${encodeURIComponent(sourceId)}`,
  };
}

function isAuthenticationMessage(message: string): boolean {
  return (
    message.includes("401") ||
    message.includes("402") ||
    message.includes("请登录") ||
    message.toLowerCase().includes("login")
  );
}

function assertDetailResponse(
  response: { data?: { Ret?: number; Msg?: string; Data?: unknown } },
) {
  if (response.data?.Ret === 200) return;
  const msg = String(response.data?.Msg || "");
  if (isAuthenticationMessage(msg)) {
    throw new Error(msg || "PatentStar authentication required");
  }
  const code = response.data?.Ret;
  throw new Error(
    `PatentStar detail request failed${code === undefined ? "" : ` (${code})`}${msg ? `: ${msg}` : ""}`,
  );
}

export function createProvider(api: ProviderAPI) {
  let authenticated = false;

  async function post<T = unknown>(
    url: string,
    body: string,
    options: {
      headers?: Record<string, string>;
      timeout?: number;
      withCredentials?: boolean;
    },
  ) {
    await api.rateLimit.acquire();
    return api.http.post<T>(url, body, options);
  }

  function isAuthenticationError(message: string): boolean {
    return isAuthenticationMessage(message);
  }

  async function login(force = false): Promise<void> {
    if (authenticated && !force) return;
    const loginName = api.config.getString("loginName", "").trim();
    const password = api.config.getString("password", "").trim();
    if (!loginName || !password) {
      throw new Error("PatentStar credentials are required");
    }

    const response = await post<{ Ret?: number; Msg?: string }>(
      LOGIN_URL,
      toFormBody({ loginname: loginName, password }),
      {
        headers: {
          Accept: "*/*",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          Referer: `${BASE_URL}/Account/Login`,
        },
        withCredentials: true,
      },
    );

    if (response.data?.Ret !== 200) {
      throw new Error(response.data?.Msg || "PatentStar login failed");
    }
    authenticated = true;
  }

  async function withRelogin<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const result = await fn();
      authenticated = true;
      return result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (isAuthenticationError(msg)) {
        authenticated = false;
        await login(true);
        const result = await fn();
        authenticated = true;
        return result;
      }
      throw error;
    }
  }

  async function fetchCorePatent(
    sourceId: string,
  ): Promise<PatentStarSearchItem> {
    const response = await post<any>(
      DETAIL_URL,
      toFormBody({ IDE: sourceId }),
      {
        headers: {
          ...buildDetailHeaders(sourceId),
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        withCredentials: true,
      },
    );
    if (response.data?.Ret !== 200 || !response.data?.Data?.Patent) {
      throw new Error(response.data?.Msg || "PatentStar detail lookup failed");
    }
    return response.data.Data.Patent as PatentStarSearchItem;
  }

  async function fetchDetailBundle(
    sourceId: string,
  ): Promise<PatentStarDetailBundleInput> {
    const headers = {
      ...buildDetailHeaders(sourceId),
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    };
    // Keep these sequential: the Zotero-compatible limiter is interval-based and does
    // not serialize concurrent acquire() calls itself.
    const flztResp = await post<any>(
      FLZT_URL,
      toFormBody({ ANE: sourceId }),
      { headers, withCredentials: true },
    );
    assertDetailResponse(flztResp);
    const pdfResp = await post<any>(
      PDF_URL,
      toFormBody({ ANE: sourceId }),
      { headers, withCredentials: true },
    );
    assertDetailResponse(pdfResp);
    const claimsResp = await post<any>(
      CLAIMS_URL,
      toFormBody({ ANE: sourceId }),
      { headers, withCredentials: true },
    );
    assertDetailResponse(claimsResp);
    const descriptionResp = await post<any>(
      DESCRIPTION_URL,
      toFormBody({ ANE: sourceId }),
      { headers, withCredentials: true },
    );
    assertDetailResponse(descriptionResp);
    const imageResp = await post<any>(
      IMAGE_URL,
      toFormBody({ ANE: sourceId }),
      { headers, withCredentials: true },
    );
    assertDetailResponse(imageResp);

    return {
      legalStatuses: normalizeArray(flztResp.data?.Data),
      claimsXml:
        typeof claimsResp.data?.Data === "string" ? claimsResp.data.Data : "",
      descriptionXml:
        typeof descriptionResp.data?.Data === "string"
          ? descriptionResp.data.Data
          : "",
      pdfUrls: normalizeArray<string>(pdfResp.data?.Data),
      imageUrls: normalizeArray<string>(imageResp.data?.Data),
    };
  }

  return {
    async search(
      query: string,
      options?: SearchOptions,
    ): Promise<SearchResult> {
      return withRelogin(async () => {
        const page = options?.page ?? 1;
        const maxResults = Math.min(
          Math.max(options?.maxResults ?? 10, 1),
          100,
        );
        const extra = options?.extra ?? {};
        const rawQuery =
          typeof extra.rawQuery === "string" && extra.rawQuery.trim()
            ? extra.rawQuery.trim()
            : query;
        const sortField = resolveSortField(
          extra.sortField,
          options?.sortBy === "date" ? "PD" : "AD",
        );
        const sortOrder = resolveSortOrder(extra.sortOrder, "DESC");
        const filter = {
          CO: "",
          PT: resolvePatentType(extra.patentType),
          LG: resolveLegalStatus(extra.legalStatus),
        };
        const response = await post<any>(
          SEARCH_URL,
          toFormBody({
            CurrentQuery: buildQuery(rawQuery),
            OrderBy: sortField,
            OrderByType: sortOrder,
            PageNum: String(page),
            DBType: resolveDatabase(extra.database),
            RowCount: String(maxResults),
            Filter: JSON.stringify(filter),
            SecSearch: "",
            IdList: "",
          }),
          {
            headers: {
              ...buildSearchHeaders(),
              "Content-Type":
                "application/x-www-form-urlencoded; charset=UTF-8",
            },
            withCredentials: true,
          },
        );

        if (response.data?.Ret !== 200) {
          throw new Error(response.data?.Msg || "PatentStar search failed");
        }

        const rawItems = (response.data?.Data?.List ??
          []) as PatentStarSearchItem[];
        const items = rawItems.map((item) => mapPatentStarSearchItem(item));
        const totalResults = normalizeCount(
          response.data?.Data?.HitCount,
          items.length,
        );

        return {
          platform: "patentstar",
          query,
          totalResults,
          items,
          page,
          hasMore: page * maxResults < totalResults,
        };
      });
    },

    async getDetail(
      sourceId: string,
      options?: Record<string, unknown>,
    ): Promise<PatentDetailResult> {
      return withRelogin(async () => {
        const coreRaw = await fetchCorePatent(sourceId);
        const item: ResourceItem = mapPatentStarSearchItem(coreRaw);
        const include = new Set(
          Array.isArray(options?.include)
            ? (options.include as string[])
            : ["core", "legalStatus", "claims", "description", "pdf", "images"],
        );
        const needsBundle = [
          "legalStatus",
          "claims",
          "description",
          "pdf",
          "images",
        ].some((key) => include.has(key));
        const bundle = needsBundle ? await fetchDetailBundle(sourceId) : {};
        if (!include.has("legalStatus")) bundle.legalStatuses = [];
        if (!include.has("claims")) bundle.claimsXml = "";
        if (!include.has("description")) bundle.descriptionXml = "";
        if (!include.has("pdf")) bundle.pdfUrls = [];
        if (!include.has("images")) bundle.imageUrls = [];

        return buildPatentStarDetail(item, bundle, sourceId);
      });
    },
  };
}
