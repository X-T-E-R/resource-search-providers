import type {
  PatentDetailResult,
  ResourceItem,
  SearchOptions,
  SearchResult,
} from "../../models/types";

/** HTTP response from provider HTTP helpers */
export interface ProviderHttpResponse<T = unknown> {
  data: T;
  status: number;
  statusText: string;
  headers: Record<string, string>;
}

export interface ProviderHttpRequestOptions {
  params?: Record<string, unknown>;
  headers?: Record<string, string>;
  timeout?: number;
  withCredentials?: boolean;
}

export interface ProviderHttpBodyRequestOptions {
  headers?: Record<string, string>;
  timeout?: number;
  withCredentials?: boolean;
}

/**
 * Injected API available inside provider bundles.
 * Implementations live in the host; providers should use this object for host services.
 */
export interface ProviderAPI {
  http: {
    get<T = unknown>(
      url: string,
      options?: ProviderHttpRequestOptions,
    ): Promise<ProviderHttpResponse<T>>;
    post<T = unknown>(
      url: string,
      body?: string | Record<string, unknown>,
      options?: ProviderHttpBodyRequestOptions,
    ): Promise<ProviderHttpResponse<T>>;
    put<T = unknown>(
      url: string,
      body?: string | Record<string, unknown>,
      options?: ProviderHttpBodyRequestOptions,
    ): Promise<ProviderHttpResponse<T>>;
  };
  xml: {
    parse(xml: string): Document;
    getText(doc: Document | Element, tag: string): string | null;
    getTextAll(doc: Document | Element, tag: string): string[];
    getElements(parent: Document | Element, tag: string): Element[];
    getAttribute(el: Element, name: string): string | null;
    getTextContent(el: Element): string | null;
  };
  dom: {
    parseHTML(html: string): Document;
  };
  /** Keys are relative to `platform.<providerId>.` (e.g. "enabled", "maxResults") */
  config: {
    getString(key: string, defaultValue?: string): string;
    getNumber(key: string, defaultValue?: number): number;
    getBool(key: string, defaultValue?: boolean): boolean;
  };
  /**
   * Read global prefs (api.*, general.*, etc.) only when allowed by manifest `allowedGlobalPrefs`.
   */
  getGlobalPref(key: string, defaultValue?: string): string;
  getGlobalPrefNumber(key: string, defaultValue?: number): number;
  getGlobalPrefBool(key: string, defaultValue?: boolean): boolean;
  log: {
    debug(message: string, ...args: unknown[]): void;
    info(message: string, ...args: unknown[]): void;
    warn(message: string, ...args: unknown[]): void;
    error(message: string, ...args: unknown[]): void;
  };
  rateLimit: {
    acquire(): Promise<void>;
  };
}

export type CitationDirection = "backward" | "forward";

export type CitationIdentifierKind =
  | "doi"
  | "pmid"
  | "arxiv"
  | "semantic"
  | "openalex"
  | "scopus";

export interface CitationIdentifiers {
  doi?: string;
  pmid?: string;
  arxiv?: string;
  semantic?: string;
  openalex?: string;
  scopus?: string;
}

export interface CitationPaper {
  identifiers: CitationIdentifiers;
  item: ResourceItem;
  providerNativeId?: string;
}

export interface CitationPageRequest {
  direction: CitationDirection;
  target: CitationPaper;
  pageSize: number;
  cursor?: string;
}

export interface CitationRelationPage {
  direction: CitationDirection;
  target: CitationPaper;
  relations: CitationPaper[];
  nextCursor?: string;
  exhausted: boolean;
  observedAt: string;
}

/** What a provider bundle must return from createProvider(api) */
export interface PluggableProviderImpl {
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
  getDetail?(
    sourceId: string,
    options?: Record<string, unknown>,
  ): Promise<PatentDetailResult>;
  getCitationPage?(
    request: CitationPageRequest,
  ): Promise<CitationRelationPage>;
}

export type ProviderFactory = (api: ProviderAPI) => PluggableProviderImpl;

/** Parsed manifest.json for a provider package */
export interface ProviderManifest {
  id: string;
  name: string;
  version: string;
  sourceType: "web" | "academic" | "patent";
  description?: string;
  author?: string;
  help?: ProviderUsageHelp;
  minPluginVersion?: string;
  permissions: {
    urls: string[];
  };
  configSchema?: Record<string, ProviderConfigFieldSchema>;
  /** Optional hard limit used when UI/config requests `maxResults = -1`. */
  maxResultsLimit?: number;
  /** Optional: requests per minute for api.rateLimit (default 60) */
  rateLimitPerMinute?: number;
  /** Search timeout in ms (default 60000) */
  searchTimeoutMs?: number;
  /** Allow reading these full pref keys (e.g. api.pubmed.key) */
  allowedGlobalPrefs?: string[];
  capabilities?: ProviderCapabilities;
  /** Optional integrity sha256 of provider.js (for remote installs) */
  integrity?: { sha256?: string };
  inventory?: ProviderInventoryEntry;
}

export interface ProviderCapabilities {
  citationGraph?: {
    directions: CitationDirection[];
    targetIdentifierKinds: CitationIdentifierKind[];
    maxPageSize: number;
  };
}

export interface ProviderInventoryEntry {
  schemaVersion: 1;
  id: string;
  kind: "search";
  sourceType: "academic" | "patent";
  entryKind: "source" | "view";
  sourceId?: string;
  backingSourceIds?: string[];
  aliases?: string[];
  serviceFamily: string;
  transport: "api" | "html";
  domains: Array<
    | "biomedicine"
    | "computer-science"
    | "cryptography"
    | "engineering"
    | "life-sciences"
    | "multidisciplinary"
    | "patents"
  >;
  contentKinds: Array<
    | "book"
    | "conference-paper"
    | "journal-article"
    | "patent"
    | "preprint"
    | "repository-record"
  >;
  access: Array<"credentialed" | "institutional" | "public" | "session-gated">;
  selection: {
    defaultInAll: boolean;
  };
  publication: {
    status: "published" | "retained-unpublished";
    blockers?: string[];
  };
  provenance?: {
    reference: string;
    revision: string;
    paths: string[];
  };
}

export interface ProviderConfigFieldSchema {
  type: "boolean" | "string" | "number";
  default?: boolean | string | number;
  required?: boolean;
  enum?: string[];
  label?: string;
  labelZh?: string;
  description?: string;
  advanced?: boolean;
  placeholder?: string;
  secret?: boolean;
  min?: number;
  max?: number;
}

export interface ProviderHelpExample {
  title?: string;
  titleZh?: string;
  description?: string;
  descriptionZh?: string;
  tool?: string;
  arguments?: Record<string, unknown>;
}

export interface ProviderUsageHelp {
  summary?: string;
  summaryZh?: string;
  notes?: string[];
  notesZh?: string[];
  examples?: ProviderHelpExample[];
}

export interface LoadedProviderSource {
  kind: "user";
  path: string;
}

export type { ResourceItem, SearchOptions, SearchResult };
