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
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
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

export function createProvider(api: ProviderAPI) {
  let authenticated = false;

  async function login(force = false): Promise<void> {
    if (authenticated && !force) return;
    const loginName = api.config.getString("loginName", "").trim();
    const password = api.config.getString("password", "").trim();
    if (!loginName || !password) {
      throw new Error("PatentStar credentials are required");
    }

    const response = await api.http.post<{ Ret?: number; Msg?: string }>(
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
    await login(false);
    try {
      return await fn();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("401") || msg.includes("402")) {
        authenticated = false;
        await login(true);
        return fn();
      }
      throw error;
    }
  }

  async function fetchCorePatent(sourceId: string): Promise<PatentStarSearchItem> {
    const response = await api.http.post<any>(
      DETAIL_URL,
      { IDE: sourceId },
      {
        headers: buildDetailHeaders(sourceId),
        withCredentials: true,
      },
    );
    if (response.data?.Ret !== 200 || !response.data?.Data?.Patent) {
      throw new Error(response.data?.Msg || "PatentStar detail lookup failed");
    }
    return response.data.Data.Patent as PatentStarSearchItem;
  }

  async function fetchDetailBundle(sourceId: string): Promise<PatentStarDetailBundleInput> {
    const headers = buildDetailHeaders(sourceId);
    const [flztResp, pdfResp, claimsResp, descriptionResp, imageResp] = await Promise.all([
      api.http.post<any>(FLZT_URL, { ANE: sourceId }, { headers, withCredentials: true }),
      api.http.post<any>(PDF_URL, { ANE: sourceId }, { headers, withCredentials: true }),
      api.http.post<any>(CLAIMS_URL, { ANE: sourceId }, { headers, withCredentials: true }),
      api.http.post<any>(DESCRIPTION_URL, { ANE: sourceId }, { headers, withCredentials: true }),
      api.http.post<any>(IMAGE_URL, { ANE: sourceId }, { headers, withCredentials: true }),
    ]);

    return {
      legalStatuses: normalizeArray(flztResp.data?.Data),
      claimsXml: typeof claimsResp.data?.Data === "string" ? claimsResp.data.Data : "",
      descriptionXml:
        typeof descriptionResp.data?.Data === "string" ? descriptionResp.data.Data : "",
      pdfUrls: normalizeArray<string>(pdfResp.data?.Data),
      imageUrls: normalizeArray<string>(imageResp.data?.Data),
    };
  }

  return {
    async search(query: string, options?: SearchOptions): Promise<SearchResult> {
      return withRelogin(async () => {
        await api.rateLimit.acquire();
        const page = options?.page ?? 1;
        const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), 100);
        const response = await api.http.post<any>(
          SEARCH_URL,
          {
            CurrentQuery: buildQuery(query),
            OrderBy: "AD",
            OrderByType: "DESC",
            PageNum: String(page),
            DBType: "CN",
            RowCount: String(maxResults),
            Filter: JSON.stringify({ CO: "", PT: "", LG: "" }),
            SecSearch: "",
            IdList: "",
          },
          {
            headers: buildSearchHeaders(),
            withCredentials: true,
          },
        );

        if (response.data?.Ret !== 200) {
          throw new Error(response.data?.Msg || "PatentStar search failed");
        }

        const rawItems = (response.data?.Data?.List ?? []) as PatentStarSearchItem[];
        const items = rawItems.map((item) => mapPatentStarSearchItem(item));
        const totalResults = normalizeCount(response.data?.Data?.HitCount, items.length);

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
        await api.rateLimit.acquire();
        const coreRaw = await fetchCorePatent(sourceId);
        const item: ResourceItem = mapPatentStarSearchItem(coreRaw);
        const include = new Set(
          Array.isArray(options?.include)
            ? (options.include as string[])
            : ["core", "legalStatus", "claims", "description", "pdf", "images"],
        );

        const bundle = await fetchDetailBundle(sourceId);
        if (!include.has("legalStatus")) bundle.legalStatuses = [];
        if (!include.has("claims")) bundle.claimsXml = "";
        if (!include.has("description")) bundle.descriptionXml = "";
        if (!include.has("pdf")) bundle.pdfUrls = [];
        if (!include.has("images")) bundle.imageUrls = [];

        return buildPatentStarDetail(item, bundle);
      });
    },
  };
}
