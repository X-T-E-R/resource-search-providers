import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSourceInventory } from "./source-inventory.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { inventory } = loadSourceInventory(root);
const entries = inventory.sources;
const published = entries.filter(
  (entry) => entry.publication.status === "published",
);
const retained = entries.filter(
  (entry) => entry.publication.status === "retained-unpublished",
);
const publishedSources = published.filter((entry) => entry.entryKind === "source");
const sourceIds = new Set(publishedSources.map((entry) => entry.sourceId));

function isGeneralPresetMember(entry) {
  return (
    entry.publication.status === "published" &&
    entry.entryKind === "source" &&
    entry.sourceType === "academic" &&
    entry.domains.includes("multidisciplinary")
  );
}

function manifestDimensions(entry) {
  const manifestPath = path.join(
    root,
    "src",
    "providers",
    "packages",
    entry.id,
    "manifest.json",
  );
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const configSchema = manifest.configSchema ?? {};
  const credentials = Object.entries(configSchema)
    .filter(
      ([key, field]) =>
        key !== "enabled" &&
        field?.type === "string" &&
        (field.secret === true ||
          field.required === true ||
          /(?:api[_-]?key|token|password|login|email|mailto|credential)/i.test(key)),
    )
    .map(([key, field]) => ({
      key,
      required: field.required === true,
      secret: field.secret === true,
    }));
  return {
    defaultEnabled: configSchema.enabled?.default === true,
    credentials,
  };
}

function reportEntry(entry) {
  return {
    id: entry.id,
    sourceType: entry.sourceType,
    entryKind: entry.entryKind,
    ...(entry.sourceId ? { sourceId: entry.sourceId } : {}),
    ...(entry.backingSourceIds
      ? { backingSourceIds: entry.backingSourceIds }
      : {}),
    ...(entry.aliases ? { aliases: entry.aliases } : {}),
    serviceFamily: entry.serviceFamily,
    transport: entry.transport,
    domains: entry.domains,
    contentKinds: entry.contentKinds,
    access: entry.access,
    generalPresetMember: isGeneralPresetMember(entry),
    // Compatibility metadata for pre-preset CLI releases. New clients derive
    // general/all behavior from taxonomy and request selectors instead.
    defaultInAll: entry.selection.defaultInAll,
    releaseStatus: entry.publication.status,
    ...manifestDimensions(entry),
  };
}

function countFacet(items, key) {
  const counts = {};
  for (const entry of items) {
    for (const value of entry[key]) {
      counts[value] = (counts[value] ?? 0) + 1;
    }
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

const payload = {
  schemaVersion: inventory.schemaVersion,
  counts: {
    entries: entries.length,
    publishedEntries: published.length,
    publishedSearchSources: sourceIds.size,
    publishedViews: published.filter((entry) => entry.entryKind === "view").length,
    publishedGeneralPresetMembers: published.filter(isGeneralPresetMember).length,
    publishedDefaultInAll: published.filter(
      (entry) => entry.entryKind === "source" && entry.selection.defaultInAll,
    ).length,
    retainedUnpublishedEntries: retained.length,
    aliases: entries.reduce((total, entry) => total + (entry.aliases?.length ?? 0), 0),
    publishedServiceFamilies: new Set(
      published.map((entry) => entry.serviceFamily),
    ).size,
  },
  facets: {
    domains: countFacet(entries, "domains"),
    contentKinds: countFacet(entries, "contentKinds"),
    access: countFacet(entries, "access"),
  },
  published: published.map(reportEntry),
  retainedUnpublished: retained.map((entry) => ({
    ...reportEntry(entry),
    blockers: entry.publication.blockers,
  })),
};

console.log(JSON.stringify(payload, null, 2));
