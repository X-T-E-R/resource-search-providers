import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const packagesDir = path.join(root, "src", "providers", "packages");
const registryPath = path.join(root, "registry.json");
const unpublishedProviderIds = new Set(["cqvip"]);
// See build-providers.mjs and ADR-0004 (cqvip re-listing acceptance criteria).
// See build-providers.mjs: cqvip re-listing gates (ADR-0004 / MetaSystem knowledge/decisions/ADR-0004-cqvip-provider-disposition.md).

function readManifestVersion(id) {
  const manifestPath = path.join(packagesDir, id, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  return manifest.version;
}

const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
const registryById = new Map(registry.providers.map((entry) => [entry.id, entry.version]));

const packageIds = fs
  .readdirSync(packagesDir)
  .filter((entry) => fs.statSync(path.join(packagesDir, entry)).isDirectory())
  .sort((a, b) => a.localeCompare(b));

const errors = [];

for (const id of packageIds) {
  const manifestVersion = readManifestVersion(id);
  if (!manifestVersion) {
    continue;
  }
  if (unpublishedProviderIds.has(id)) {
    if (registryById.has(id)) {
      errors.push(`${id}: listed in registry.json but marked unpublished in build`);
    }
    continue;
  }
  const registryVersion = registryById.get(id);
  if (!registryVersion) {
    errors.push(`${id}: manifest exists but missing from registry.json`);
    continue;
  }
  if (registryVersion !== manifestVersion) {
    errors.push(
      `${id}: registry.json has ${registryVersion} but manifest.json has ${manifestVersion}`,
    );
  }
}

for (const entry of registry.providers) {
  if (!packageIds.includes(entry.id)) {
    errors.push(`${entry.id}: registry entry has no package directory`);
  }
}

if (errors.length > 0) {
  console.error("[verify-registry] version drift detected:");
  for (const message of errors) {
    console.error(`  - ${message}`);
  }
  process.exit(1);
}

console.log(
  `[verify-registry] ok (${registry.providers.length} published providers, ${unpublishedProviderIds.size} unpublished skipped)`,
);
