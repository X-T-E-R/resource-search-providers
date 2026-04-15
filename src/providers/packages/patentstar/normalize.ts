import type { PatentDetailResult, ResourceItem } from "../../../models/types";

export interface PatentStarSearchItem {
  AN?: string;
  AD?: string;
  PN?: string;
  PD?: string;
  TI?: string;
  GJ?: string;
  PA?: string;
  IN?: string;
  IC?: string;
  AB?: string;
  CL?: string;
  LG?: string | number;
  ANE?: string;
  IMG?: string;
}

export interface PatentStarDetailBundleInput {
  legalStatuses?: Array<{
    LegalDate?: string;
    LegalStatus?: string;
    LegalStatusInfo?: string;
    LegalCode?: string;
  }>;
  claimsXml?: string;
  descriptionXml?: string;
  pdfUrls?: string[];
  imageUrls?: string[];
}

function formatPatentDate(value?: string): string | undefined {
  if (!value) return undefined;
  const digits = value.replace(/[^\d]/g, "");
  if (digits.length !== 8) return value;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function splitInventors(value?: string) {
  return (value ?? "")
    .split(/[;；]/)
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ lastName: name, creatorType: "inventor" }));
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function stripXml(
  xml: string | undefined,
  kind: "claims" | "description",
): string | undefined {
  if (!xml) return undefined;

  let text = xml.replace(/\r\n/g, "\n");
  text = text
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li\b[^>]*>/gi, "\n- ")
    .replace(
      /<\s*\/\s*(?:p|div|section|article|li|tr|table|h\d|claim(?:-text)?|paragraph|row|item)\s*>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, "");

  text = decodeXmlEntities(text);
  if (kind === "claims") {
    text = text.replace(/\s+(?=\d+\.)/g, "\n");
  }

  const lines = text
    .split("\n")
    .map((line) => line.replace(/[^\S\r\n]+/g, " ").trim());

  const normalized: string[] = [];
  let previousBlank = false;
  for (const line of lines) {
    if (!line) {
      if (!previousBlank) {
        normalized.push("");
      }
      previousBlank = true;
      continue;
    }
    normalized.push(line);
    previousBlank = false;
  }

  const joined = normalized.join("\n").trim();
  return joined || undefined;
}

function joinExtra(parts: Array<string | undefined>): string | undefined {
  const lines = parts.map((part) => part?.trim()).filter(Boolean) as string[];
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function replaceExtraLine(extra: string | undefined, prefix: string, value?: string): string | undefined {
  const nextLine = value?.trim() ? `${prefix}${value.trim()}` : undefined;
  const lines = (extra ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !line.startsWith(prefix));
  if (nextLine) {
    lines.unshift(nextLine);
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export function mapPatentStarSearchItem(raw: PatentStarSearchItem): ResourceItem {
  const filingDate = formatPatentDate(raw.AD);
  const issueDate = formatPatentDate(raw.PD);
  return {
    itemType: "patent",
    title: raw.TI?.trim() || raw.PN || raw.AN || "Untitled patent",
    creators: splitInventors(raw.IN),
    abstractNote: raw.AB?.trim() || undefined,
    assignee: raw.PA?.trim() || undefined,
    country: raw.GJ?.trim() || undefined,
    patentNumber: raw.PN?.trim() || undefined,
    applicationNumber: raw.AN?.trim() || undefined,
    filingDate,
    issueDate,
    legalStatus: raw.LG !== undefined && raw.LG !== null ? String(raw.LG) : undefined,
    source: "patentstar",
    sourceId: raw.ANE?.trim() || undefined,
    url: raw.ANE
      ? `https://www.patentstar.com.cn/Search/Detail?ANE=${encodeURIComponent(raw.ANE)}`
      : undefined,
    extra: joinExtra([
      raw.ANE ? `PatentStar ANE: ${raw.ANE}` : undefined,
      raw.AN ? `PatentStar AN: ${raw.AN}` : undefined,
      raw.PN ? `PatentStar PN: ${raw.PN}` : undefined,
      raw.IC ? `IPC: ${raw.IC}` : undefined,
      raw.IMG ? `Image: ${raw.IMG}` : undefined,
      raw.CL ? `Primary Claim: ${raw.CL}` : undefined,
    ]),
  };
}

export function buildPatentStarDetail(
  item: ResourceItem,
  input: PatentStarDetailBundleInput,
  sourceIdOverride?: string,
): PatentDetailResult {
  const effectiveSourceId = sourceIdOverride?.trim() || item.sourceId;
  const claimsText = stripXml(input.claimsXml, "claims");
  const descriptionText = stripXml(input.descriptionXml, "description");
  const legalEntries =
    input.legalStatuses?.map((entry) => ({
      date: formatPatentDate(entry.LegalDate),
      status: entry.LegalStatus,
      info: entry.LegalStatusInfo,
      code: entry.LegalCode,
    })) ?? [];

  const mergedExtra = joinExtra([
    item.extra,
    legalEntries.length > 0
      ? `Legal Status Entries: ${legalEntries
          .map((entry) => [entry.date, entry.status, entry.info].filter(Boolean).join(" | "))
          .join("; ")}`
      : undefined,
    input.pdfUrls?.length ? `PDF URLs: ${input.pdfUrls.join(", ")}` : undefined,
    input.imageUrls?.length ? `Image URLs: ${input.imageUrls.join(", ")}` : undefined,
  ]);

  return {
    item: {
      ...item,
      sourceId: effectiveSourceId,
      url: effectiveSourceId
        ? `https://www.patentstar.com.cn/Search/Detail?ANE=${encodeURIComponent(effectiveSourceId)}`
        : item.url,
      legalStatus: legalEntries[0]?.status || item.legalStatus,
      references: input.pdfUrls?.[0] || input.imageUrls?.[0] ? item.references : item.references,
      extra: replaceExtraLine(mergedExtra, "PatentStar ANE: ", effectiveSourceId),
    },
    detail: {
      legalStatus: {
        available: legalEntries.length > 0,
        data: legalEntries,
        entries: legalEntries,
      },
      claims: {
        available: Boolean(claimsText),
        data: claimsText,
        text: claimsText,
      },
      description: {
        available: Boolean(descriptionText),
        data: descriptionText,
        text: descriptionText,
      },
      pdf: {
        available: Boolean(input.pdfUrls?.length),
        data: input.pdfUrls,
        urls: input.pdfUrls,
      },
      images: {
        available: Boolean(input.imageUrls?.length),
        data: input.imageUrls,
        urls: input.imageUrls,
      },
    },
  };
}
