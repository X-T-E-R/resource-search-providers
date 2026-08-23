import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { loadSourceInventory } from "./source-inventory.mjs";
import { providerManifestCapabilityErrors } from "./validate-provider-manifest.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const packagesDir = path.join(root, "src", "providers", "packages");
const distDir = process.env.PROVIDER_DIST_DIR
  ? path.resolve(process.env.PROVIDER_DIST_DIR)
  : path.join(root, "dist");
const registryPath = process.env.PROVIDER_REGISTRY_PATH
  ? path.resolve(process.env.PROVIDER_REGISTRY_PATH)
  : path.join(root, "registry.json");
const {
  inventory: sourceInventory,
  byId: sourceInventoryById,
} = loadSourceInventory(root);
const mutableRegistryTag = "providers-registry-latest";
const expectedArchiveReleaseTag =
  process.env.PROVIDER_ARCHIVE_RELEASE_TAG ||
  process.env.PROVIDER_RELEASE_TAG ||
  undefined;
const expectedArchiveFiles = ["manifest.json", "provider.js"];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sameSet(left, right) {
  return (
    left.length === right.length &&
    left.every((entry, index) => entry === right[index])
  );
}

function readPublishedIdsFromDoc(filename) {
  const text = fs.readFileSync(path.join(root, filename), "utf8");
  const match = text.match(
    /<!-- published-providers:start -->([\s\S]*?)<!-- published-providers:end -->/,
  );
  if (!match) throw new Error(`${filename}: published-provider markers missing`);
  return [...match[1].matchAll(/`([a-z][a-z0-9_-]+)`/g)]
    .map((entry) => entry[1])
    .sort((left, right) => left.localeCompare(right));
}

function readArchiveReleaseTag(downloadUrl, id) {
  let parsed;
  try {
    parsed = new URL(String(downloadUrl));
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") {
    return undefined;
  }
  const match = parsed.pathname.match(
    /^\/[^/]+\/[^/]+\/releases\/download\/([^/]+)\/([^/]+)\.zip$/,
  );
  if (!match || decodeURIComponent(match[2]) !== id) return undefined;
  return decodeURIComponent(match[1]);
}

if (!fs.existsSync(registryPath)) {
  throw new Error(`Missing generated registry: ${registryPath}; run npm run build first`);
}
if (!fs.existsSync(distDir)) {
  throw new Error(`Missing generated provider directory: ${distDir}; run npm run build first`);
}

const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
if (!Array.isArray(registry.providers)) {
  throw new Error("registry.json providers must be an array");
}

const packageIds = fs
  .readdirSync(packagesDir)
  .filter((entry) => fs.statSync(path.join(packagesDir, entry)).isDirectory())
  .sort((left, right) => left.localeCompare(right));
const inventoryIds = [...sourceInventoryById.keys()].sort((left, right) =>
  left.localeCompare(right),
);
const unpublishedProviderIds = new Set(
  inventoryIds.filter(
    (id) =>
      sourceInventoryById.get(id).publication.status === "retained-unpublished",
  ),
);
const publishedIds = packageIds.filter((id) => !unpublishedProviderIds.has(id));
const registryIds = registry.providers
  .map((entry) => entry.id)
  .sort((left, right) => left.localeCompare(right));
const errors = [];
const archiveReleaseTags = new Set();

if (!sameSet(packageIds, inventoryIds)) {
  errors.push(
    `source inventory ids differ from package ids: expected ${packageIds.join(", ")}; got ${inventoryIds.join(", ")}`,
  );
}
if (JSON.stringify(registry.inventory) !== JSON.stringify(sourceInventory.sources)) {
  errors.push("registry inventory differs from source-inventory.json");
}

if (!sameSet(registryIds, publishedIds)) {
  errors.push(
    `registry ids differ from published package ids: expected ${publishedIds.join(", ")}; got ${registryIds.join(", ")}`,
  );
}
if (new Set(registryIds).size !== registryIds.length) {
  errors.push("registry.json contains duplicate provider ids");
}

for (const id of packageIds) {
  const packageDir = path.join(packagesDir, id);
  const manifestPath = path.join(packageDir, "manifest.json");
  const entryPath = path.join(packageDir, "index.ts");
  if (!fs.existsSync(manifestPath)) {
    errors.push(`${id}: missing manifest.json`);
    continue;
  }
  if (!fs.existsSync(entryPath)) errors.push(`${id}: missing index.ts`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  errors.push(...providerManifestCapabilityErrors(manifest, `${id} manifest`));
  if (manifest.id !== id) {
    errors.push(`${id}: manifest id is ${String(manifest.id)}`);
  }
  if (manifest.sourceType !== sourceInventoryById.get(id).sourceType) {
    errors.push(
      `${id}: manifest sourceType ${String(manifest.sourceType)} differs from inventory ${sourceInventoryById.get(id).sourceType}`,
    );
  }
  if (unpublishedProviderIds.has(id)) {
    if (registryIds.includes(id)) errors.push(`${id}: unpublished provider is listed`);
    continue;
  }

  const registryEntry = registry.providers.find((entry) => entry.id === id);
  if (!registryEntry) continue;
  if (registryEntry.version !== manifest.version) {
    errors.push(
      `${id}: registry version ${registryEntry.version} != manifest ${manifest.version}`,
    );
  }
  if (
    (registryEntry.minPluginVersion ?? undefined) !==
    (manifest.minPluginVersion ?? undefined)
  ) {
    errors.push(`${id}: registry minimum version differs from manifest`);
  }
  if (!String(registryEntry.downloadUrl).endsWith(`/${id}.zip`)) {
    errors.push(`${id}: downloadUrl does not end with /${id}.zip`);
  }
  const archiveReleaseTag = readArchiveReleaseTag(
    registryEntry.downloadUrl,
    id,
  );
  if (!archiveReleaseTag) {
    errors.push(`${id}: downloadUrl is not a GitHub release asset URL`);
  } else {
    archiveReleaseTags.add(archiveReleaseTag);
    if (archiveReleaseTag === mutableRegistryTag) {
      errors.push(`${id}: downloadUrl targets mutable release ${mutableRegistryTag}`);
    }
    if (
      expectedArchiveReleaseTag &&
      archiveReleaseTag !== expectedArchiveReleaseTag
    ) {
      errors.push(
        `${id}: downloadUrl release ${archiveReleaseTag} != expected ${expectedArchiveReleaseTag}`,
      );
    }
  }
  if (!/^[a-f0-9]{64}$/.test(String(registryEntry.sha256 ?? ""))) {
    errors.push(`${id}: registry sha256 is missing or invalid`);
  }

  const zipPath = path.join(distDir, `${id}.zip`);
  if (!fs.existsSync(zipPath)) {
    errors.push(`${id}: generated ZIP missing`);
    continue;
  }
  const zipBytes = fs.readFileSync(zipPath);
  if (sha256(zipBytes) !== registryEntry.sha256) {
    errors.push(`${id}: generated ZIP sha256 differs from registry`);
  }
  const archive = await JSZip.loadAsync(zipBytes);
  const archiveFiles = Object.values(archive.files)
    .filter((entry) => !entry.dir)
    .map((entry) => entry.name);
  if (!sameSet(archiveFiles, expectedArchiveFiles)) {
    errors.push(
      `${id}: ZIP entries/order must be ${expectedArchiveFiles.join(", ")}; got ${archiveFiles.join(", ")}`,
    );
    continue;
  }

  const bundleDir = path.join(distDir, id);
  const generatedPackageFiles = fs
    .readdirSync(bundleDir, { withFileTypes: true })
    .map((entry) => (entry.isFile() ? entry.name : `${entry.name}/`))
    .sort((left, right) => left.localeCompare(right));
  if (!sameSet(generatedPackageFiles, expectedArchiveFiles)) {
    errors.push(
      `${id}: generated package files must be ${expectedArchiveFiles.join(", ")}; got ${generatedPackageFiles.join(", ")}`,
    );
  }

  for (const filename of expectedArchiveFiles) {
    const archivedFile = archive.file(filename);
    if (!archivedFile) {
      errors.push(`${id}: ZIP is missing ${filename}`);
      continue;
    }
    if (archivedFile.date.toISOString() !== "1980-01-01T00:00:00.000Z") {
      errors.push(`${id}: ${filename} ZIP timestamp is not the fixed UTC epoch`);
    }
    if ((archivedFile.unixPermissions & 0o777) !== 0o644) {
      errors.push(`${id}: ${filename} ZIP mode is not 0644`);
    }
    const distBytes = fs.readFileSync(path.join(bundleDir, filename));
    const archiveBytes = await archivedFile.async("nodebuffer");
    if (!archiveBytes.equals(distBytes)) {
      errors.push(`${id}: ZIP ${filename} differs from dist/${id}/${filename}`);
    }
  }

  const archiveManifest = JSON.parse(
    await archive.file("manifest.json").async("string"),
  );
  errors.push(
    ...providerManifestCapabilityErrors(
      archiveManifest,
      `${id} ZIP manifest`,
    ),
  );
  if (
    archiveManifest.id !== registryEntry.id ||
    archiveManifest.version !== registryEntry.version
  ) {
    errors.push(`${id}: ZIP manifest identity differs from registry`);
  }
  if (
    JSON.stringify(archiveManifest.capabilities ?? null) !==
    JSON.stringify(manifest.capabilities ?? null)
  ) {
    errors.push(`${id}: ZIP manifest capabilities differ from source manifest`);
  }
  const expectedInventory = {
    schemaVersion: sourceInventory.schemaVersion,
    ...sourceInventoryById.get(id),
  };
  if (JSON.stringify(archiveManifest.inventory) !== JSON.stringify(expectedInventory)) {
    errors.push(`${id}: ZIP manifest inventory differs from source inventory`);
  }
  const providerCode = await archive.file("provider.js").async("string");
  if (!providerCode.includes("globalThis.__zrs_exports")) {
    errors.push(`${id}: provider.js lacks the compatibility export`);
  }
}

const generatedTopLevelEntries = fs
  .readdirSync(distDir, { withFileTypes: true })
  .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
  .sort((left, right) => left.localeCompare(right));
const expectedTopLevelEntries = publishedIds
  .flatMap((id) => [`${id}/`, `${id}.zip`])
  .sort((left, right) => left.localeCompare(right));
if (!sameSet(generatedTopLevelEntries, expectedTopLevelEntries)) {
  errors.push(
    `dist entries differ: expected ${expectedTopLevelEntries.join(", ")}; got ${generatedTopLevelEntries.join(", ")}`,
  );
}

if (archiveReleaseTags.size > 1) {
  errors.push(
    `registry.json references multiple archive releases: ${[...archiveReleaseTags].sort().join(", ")}`,
  );
}

for (const filename of ["README.md", "README-zh.md"]) {
  try {
    const documentedIds = readPublishedIdsFromDoc(filename);
    if (!sameSet(documentedIds, publishedIds)) {
      errors.push(
        `${filename}: documented ids differ from published ids (${documentedIds.join(", ")})`,
      );
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
}

if (errors.length > 0) {
  console.error("[verify-registry] release verification failed:");
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}

console.log(
  `[verify-registry] ok (${registry.providers.length} published providers, ${unpublishedProviderIds.size} unpublished skipped)`,
);
