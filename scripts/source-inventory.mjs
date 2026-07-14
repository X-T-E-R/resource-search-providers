import fs from "node:fs";
import path from "node:path";

const ID_RE = /^[a-z][a-z0-9_-]*$/;
const NAMESPACED_ID_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const ENTRY_KINDS = new Set(["source", "view"]);
const RELEASE_STATUSES = new Set(["published", "retained-unpublished"]);
const TRANSPORTS = new Set(["api", "html"]);
const SOURCE_TYPES = new Set(["academic", "patent"]);
const DOMAINS = new Set([
  "biomedicine",
  "computer-science",
  "cryptography",
  "engineering",
  "life-sciences",
  "multidisciplinary",
  "patents",
]);
const CONTENT_KINDS = new Set([
  "book",
  "conference-paper",
  "journal-article",
  "patent",
  "preprint",
  "repository-record",
]);
const ACCESS_CLASSES = new Set([
  "credentialed",
  "institutional",
  "public",
  "session-gated",
]);

function validateTags(id, field, value, allowed) {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((entry) => typeof entry === "string" && allowed.has(entry)) ||
    new Set(value).size !== value.length
  ) {
    throw new Error(`${id}: ${field} must contain unique controlled values`);
  }
}

export function loadSourceInventory(root) {
  const inventoryPath = path.join(root, "source-inventory.json");
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, "utf8"));
  if (inventory?.schemaVersion !== 1 || !Array.isArray(inventory.sources)) {
    throw new Error("source-inventory.json must use schemaVersion 1 with a sources array");
  }

  const byId = new Map();
  let previousId = "";
  for (const source of inventory.sources) {
    if (!source || typeof source !== "object") {
      throw new Error("source-inventory.json entries must be objects");
    }
    if (typeof source.id !== "string" || !ID_RE.test(source.id)) {
      throw new Error(`Invalid source inventory id: ${String(source.id)}`);
    }
    if (byId.has(source.id)) {
      throw new Error(`Duplicate source inventory id: ${source.id}`);
    }
    if (previousId && source.id.localeCompare(previousId) <= 0) {
      throw new Error(
        `source-inventory.json entries must be sorted by id: ${source.id} follows ${previousId}`,
      );
    }
    previousId = source.id;
    if (source.kind !== "search") {
      throw new Error(`${source.id}: resource provider inventory kind must be search`);
    }
    if (!SOURCE_TYPES.has(source.sourceType)) {
      throw new Error(`${source.id}: sourceType must be academic or patent`);
    }
    if (!ENTRY_KINDS.has(source.entryKind)) {
      throw new Error(`${source.id}: entryKind must be source or view`);
    }
    if (
      typeof source.serviceFamily !== "string" ||
      !NAMESPACED_ID_RE.test(source.serviceFamily)
    ) {
      throw new Error(`${source.id}: serviceFamily must be a namespaced id`);
    }
    if (!TRANSPORTS.has(source.transport)) {
      throw new Error(`${source.id}: transport must be api or html`);
    }
    validateTags(source.id, "domains", source.domains, DOMAINS);
    validateTags(source.id, "contentKinds", source.contentKinds, CONTENT_KINDS);
    validateTags(source.id, "access", source.access, ACCESS_CLASSES);
    if (
      !source.selection ||
      typeof source.selection !== "object" ||
      typeof source.selection.defaultInAll !== "boolean"
    ) {
      throw new Error(`${source.id}: selection.defaultInAll must be boolean`);
    }
    if (source.entryKind === "view" && source.selection.defaultInAll) {
      throw new Error(`${source.id}: views cannot be included in platform=all by default`);
    }
    if (!source.publication || !RELEASE_STATUSES.has(source.publication.status)) {
      throw new Error(
        `${source.id}: publication.status must be published or retained-unpublished`,
      );
    }
    if (
      source.publication.status === "retained-unpublished" &&
      (!Array.isArray(source.publication.blockers) ||
        source.publication.blockers.length === 0 ||
        !source.publication.blockers.every(
          (blocker) => typeof blocker === "string" && blocker.trim().length > 0,
        ))
    ) {
      throw new Error(`${source.id}: retained-unpublished entries require blockers`);
    }
    if (
      source.aliases !== undefined &&
      (!Array.isArray(source.aliases) ||
        !source.aliases.every((alias) => typeof alias === "string" && ID_RE.test(alias)))
    ) {
      throw new Error(`${source.id}: aliases must be canonical ids`);
    }
    if (source.provenance !== undefined) {
      const provenance = source.provenance;
      if (
        !provenance ||
        typeof provenance !== "object" ||
        typeof provenance.reference !== "string" ||
        provenance.reference.trim().length === 0 ||
        typeof provenance.revision !== "string" ||
        provenance.revision.trim().length === 0 ||
        !Array.isArray(provenance.paths) ||
        provenance.paths.length === 0 ||
        !provenance.paths.every(
          (entryPath) =>
            typeof entryPath === "string" && entryPath.trim().length > 0,
        )
      ) {
        throw new Error(`${source.id}: provenance must name a reference, revision, and paths`);
      }
    }
    if (source.entryKind === "source") {
      if (typeof source.sourceId !== "string" || !NAMESPACED_ID_RE.test(source.sourceId)) {
        throw new Error(`${source.id}: source entries require a namespaced sourceId`);
      }
      if (source.backingSourceIds !== undefined) {
        throw new Error(`${source.id}: source entries cannot declare backingSourceIds`);
      }
    } else {
      if (source.sourceId !== undefined) {
        throw new Error(`${source.id}: view entries cannot declare sourceId`);
      }
      if (
        !Array.isArray(source.backingSourceIds) ||
        source.backingSourceIds.length === 0 ||
        !source.backingSourceIds.every(
          (sourceId) => typeof sourceId === "string" && NAMESPACED_ID_RE.test(sourceId),
        )
      ) {
        throw new Error(`${source.id}: view entries require backingSourceIds`);
      }
    }
    byId.set(source.id, source);
  }

  const declaredSourceIds = new Set(
    inventory.sources
      .filter((source) => source.entryKind === "source")
      .map((source) => source.sourceId),
  );
  const sourceEntryCount = inventory.sources.filter(
    (source) => source.entryKind === "source",
  ).length;
  if (declaredSourceIds.size !== sourceEntryCount) {
    throw new Error("source entries must declare unique stable sourceId values");
  }

  const canonicalIds = new Set(byId.keys());
  const aliases = new Set();
  for (const source of inventory.sources) {
    for (const alias of source.aliases ?? []) {
      if (canonicalIds.has(alias)) {
        throw new Error(`${source.id}: alias collides with canonical provider id: ${alias}`);
      }
      if (aliases.has(alias)) {
        throw new Error(`${source.id}: duplicate compatibility alias: ${alias}`);
      }
      aliases.add(alias);
    }
    for (const backingSourceId of source.backingSourceIds ?? []) {
      if (!declaredSourceIds.has(backingSourceId)) {
        throw new Error(
          `${source.id}: backing source is not declared in inventory: ${backingSourceId}`,
        );
      }
      const backingEntry = inventory.sources.find(
        (candidate) => candidate.sourceId === backingSourceId,
      );
      if (
        source.publication.status === "published" &&
        backingEntry?.publication.status !== "published"
      ) {
        throw new Error(
          `${source.id}: published view requires a published backing source: ${backingSourceId}`,
        );
      }
    }
  }

  return { inventoryPath, inventory, byId };
}
