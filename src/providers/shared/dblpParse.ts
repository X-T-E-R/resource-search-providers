import type { ResourceItem } from "../../models/types";

export interface DblpSearchResponse {
  result?: {
    hits?: {
      "@total"?: string;
      "@computed"?: string;
      "@sent"?: string;
      "@first"?: string;
      hit?: DblpHit | DblpHit[];
    };
  };
  error?: unknown;
  message?: unknown;
}

export interface DblpHit {
  "@id"?: string;
  "@score"?: string;
  info?: DblpInfo;
  url?: string;
}

interface DblpInfo {
  authors?: {
    author?: DblpAuthor | DblpAuthor[] | string;
  };
  title?: string;
  venue?: string;
  volume?: string;
  number?: string;
  pages?: string;
  year?: string;
  type?: string;
  access?: string;
  key?: string;
  doi?: string;
  ee?: string | string[];
  url?: string;
}

interface DblpAuthor {
  "@pid"?: string;
  text?: string;
}

export function asDblpArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export function parseDblpHit(
  hit: DblpHit,
  source = "dblp",
): ResourceItem | null {
  const info = hit?.info;
  const title = cleanText(info?.title ?? "");
  if (!info || !title) return null;

  const doi = normalizeDoi(info.doi);
  const electronicEdition = firstValue(info.ee).trim();
  const dblpUrl = cleanText(info.url ?? "");
  const url =
    dblpUrl ||
    (doi ? `https://doi.org/${doi}` : "") ||
    electronicEdition ||
    cleanText(hit.url ?? "");
  const sourceId = cleanText(info.key ?? "") || doi || hit["@id"] || title;
  const score = toFiniteNumber(hit["@score"]);

  const extra = compactLines([
    info.key ? `DBLP key: ${info.key}` : "",
    info.type ? `DBLP type: ${info.type}` : "",
    info.access ? `Access: ${info.access}` : "",
    electronicEdition ? `Electronic edition: ${electronicEdition}` : "",
    hit["@score"] ? `DBLP score: ${hit["@score"]}` : "",
  ]);

  return {
    itemType: mapItemType(info.type),
    title,
    creators: parseAuthors(info.authors?.author),
    date: normalizeYear(info.year),
    DOI: doi || undefined,
    url: url || undefined,
    publicationTitle: cleanText(info.venue ?? "") || undefined,
    volume: cleanText(info.volume ?? "") || undefined,
    issue: cleanText(info.number ?? "") || undefined,
    pages: cleanText(info.pages ?? "") || undefined,
    extra: extra || undefined,
    source,
    sourceId,
    relevanceScore: score,
  };
}

function parseAuthors(
  value: DblpAuthor | DblpAuthor[] | string | undefined,
): NonNullable<ResourceItem["creators"]> {
  return asDblpArray(value)
    .map((author) => (typeof author === "string" ? author : author.text ?? ""))
    .map((author) => cleanText(author).replace(/\s+\d{4}$/, ""))
    .filter(Boolean)
    .map(splitAuthorName);
}

function splitAuthorName(
  fullName: string,
): NonNullable<ResourceItem["creators"]>[number] {
  const parts = fullName.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { lastName: fullName, creatorType: "author" };
  }
  const lastName = parts.pop()!;
  return {
    firstName: parts.join(" "),
    lastName,
    creatorType: "author",
  };
}

function normalizeDoi(value: string | undefined): string {
  return cleanText(value ?? "").replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
}

function normalizeYear(value: string | undefined): string | undefined {
  const year = cleanText(value ?? "");
  return /^\d{4}$/.test(year) ? year : undefined;
}

function firstValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function compactLines(lines: string[]): string {
  return lines.filter(Boolean).join("\n");
}

function toFiniteNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function mapItemType(type: string | undefined): string {
  const normalized = type?.toLowerCase() ?? "";
  if (normalized.includes("conference") || normalized.includes("workshop")) {
    return "conferencePaper";
  }
  if (normalized.includes("thes")) return "thesis";
  if (normalized.includes("book")) return "book";
  return "journalArticle";
}
