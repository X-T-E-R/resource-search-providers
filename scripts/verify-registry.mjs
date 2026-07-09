import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const packagesDir = path.join(root, "src", "providers", "packages");
const distDir = process.env.PROVIDER_DIST_DIR
  ? path.resolve(process.env.PROVIDER_DIST_DIR)
  : path.join(root, "dist");
const registryPath = process.env.PROVIDER_REGISTRY_PATH
  ? path.resolve(process.env.PROVIDER_REGISTRY_PATH)
  : path.join(root, "registry.json");
const unpublishedProviderIds = new Set(["cqvip"]);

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
const publishedIds = packageIds.filter((id) => !unpublishedProviderIds.has(id));
const registryIds = registry.providers
  .map((entry) => entry.id)
  .sort((left, right) => left.localeCompare(right));
const errors = [];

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
  if (manifest.id !== id) {
    errors.push(`${id}: manifest id is ${String(manifest.id)}`);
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
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  if (!sameSet(archiveFiles, ["manifest.json", "provider.js"])) {
    errors.push(`${id}: ZIP entries are ${archiveFiles.join(", ")}`);
    continue;
  }
  const archiveManifest = JSON.parse(
    await archive.file("manifest.json").async("string"),
  );
  if (
    archiveManifest.id !== registryEntry.id ||
    archiveManifest.version !== registryEntry.version
  ) {
    errors.push(`${id}: ZIP manifest identity differs from registry`);
  }
  const providerCode = await archive.file("provider.js").async("string");
  if (!providerCode.includes("globalThis.__zrs_exports")) {
    errors.push(`${id}: provider.js lacks the compatibility export`);
  }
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
