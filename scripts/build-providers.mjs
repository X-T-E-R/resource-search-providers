import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import JSZip from "jszip";
import { loadSourceInventory } from "./source-inventory.mjs";
import { assertProviderManifestCapabilities } from "./validate-provider-manifest.mjs";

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
const repoUrl =
  process.env.PROVIDER_REPO_URL ||
  "https://github.com/X-T-E-R/resource-search-providers";
const releaseTag =
  process.env.PROVIDER_ARCHIVE_RELEASE_TAG ||
  process.env.PROVIDER_RELEASE_TAG ||
  "provider-archives-local";
if (releaseTag === "providers-registry-latest") {
  throw new Error(
    "Provider archive URLs must not target the mutable providers-registry-latest release",
  );
}
const releaseBase = resolveReleaseBase(repoUrl, releaseTag);
const zipDate = new Date(Date.UTC(1980, 0, 1, 0, 0, 0, 0));

function resolveReleaseBase(input, tag) {
  const normalized = input.trim().replace(/\/+$/, "");
  const githubMatch = normalized.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i,
  );
  if (githubMatch) {
    const [, owner, repo] = githubMatch;
    return `https://github.com/${owner}/${repo}/releases/download/${tag}`;
  }
  const releaseMatch = normalized.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\/releases(?:\/download\/([^/]+)|\/latest\/download)$/i,
  );
  if (releaseMatch) {
    const [, owner, repo, explicitTag] = releaseMatch;
    return `https://github.com/${owner}/${repo}/releases/download/${explicitTag || tag}`;
  }
  throw new Error(`Unsupported PROVIDER_REPO_URL: ${input}`);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function requirePackageFile(id, filename) {
  const filePath = path.join(packagesDir, id, filename);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`Published provider ${id} is missing ${filename}`);
  }
  return filePath;
}

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(path.dirname(registryPath), { recursive: true });

const allIds = fs
  .readdirSync(packagesDir)
  .filter((entry) => fs.statSync(path.join(packagesDir, entry)).isDirectory())
  .sort((left, right) => left.localeCompare(right));
const inventoryIds = [...sourceInventoryById.keys()].sort((left, right) =>
  left.localeCompare(right),
);
if (JSON.stringify(allIds) !== JSON.stringify(inventoryIds)) {
  throw new Error(
    `Provider packages differ from source inventory: packages=${allIds.join(", ")}; inventory=${inventoryIds.join(", ")}`,
  );
}
const unpublishedProviderIds = new Set(
  inventoryIds.filter(
    (id) =>
      sourceInventoryById.get(id).publication.status === "retained-unpublished",
  ),
);
const ids = allIds.filter((id) => !unpublishedProviderIds.has(id));

for (const id of unpublishedProviderIds) {
  if (!allIds.includes(id)) {
    throw new Error(`Unpublished provider ${id} has no package directory`);
  }
  console.log(`[build-providers] skipped unpublished provider ${id}`);
}

const registry = { providers: [], inventory: sourceInventory.sources };
const manifestIds = new Set();

for (const id of ids) {
  const entry = requirePackageFile(id, "index.ts");
  const manifestPath = requirePackageFile(id, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assertProviderManifestCapabilities(manifest, `${id} manifest`);
  if (manifest.id !== id) {
    throw new Error(
      `Provider directory ${id} contains manifest id ${String(manifest.id)}`,
    );
  }
  const inventoryEntry = sourceInventoryById.get(id);
  if (manifest.sourceType !== inventoryEntry.sourceType) {
    throw new Error(
      `${id}: manifest sourceType ${String(manifest.sourceType)} differs from inventory ${inventoryEntry.sourceType}`,
    );
  }
  if (manifestIds.has(manifest.id)) {
    throw new Error(`Duplicate provider manifest id: ${manifest.id}`);
  }
  manifestIds.add(manifest.id);
  const packagedManifest = {
    ...manifest,
    inventory: {
      schemaVersion: sourceInventory.schemaVersion,
      ...inventoryEntry,
    },
  };
  const manifestText = `${JSON.stringify(packagedManifest, null, 2)}\n`;

  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: "browser",
    target: "firefox115",
    format: "iife",
    globalName: "__zrs_exports",
    write: false,
    logLevel: "warning",
    legalComments: "none",
  });
  const providerJs = result.outputFiles?.[0]?.text;
  if (!providerJs) throw new Error(`Failed to bundle provider ${id}`);
  const normalizedProviderJs = `${providerJs}\n;globalThis.__zrs_exports = __zrs_exports;\n`;

  const bundleDir = path.join(distDir, id);
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.writeFileSync(path.join(bundleDir, "manifest.json"), manifestText, "utf8");
  fs.writeFileSync(
    path.join(bundleDir, "provider.js"),
    normalizedProviderJs,
    "utf8",
  );

  const zip = new JSZip();
  const zipFileOptions = {
    date: zipDate,
    createFolders: false,
    unixPermissions: 0o100644,
  };
  zip.file("manifest.json", manifestText, zipFileOptions);
  zip.file("provider.js", normalizedProviderJs, zipFileOptions);
  const zipBuffer = await zip.generateAsync({
    type: "nodebuffer",
    platform: "UNIX",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
    streamFiles: false,
  });
  const zipName = `${id}.zip`;
  fs.writeFileSync(path.join(distDir, zipName), zipBuffer);

  registry.providers.push({
    id: manifest.id,
    version: manifest.version,
    downloadUrl: `${releaseBase}/${zipName}`,
    sha256: sha256(zipBuffer),
    ...(manifest.minPluginVersion
      ? { minPluginVersion: manifest.minPluginVersion }
      : {}),
  });
  console.log(`[build-providers] built ${id}`);
}

fs.writeFileSync(
  registryPath,
  `${JSON.stringify(registry, null, 2)}\n`,
  "utf8",
);
console.log(
  `[build-providers] wrote ${registryPath} (${registry.providers.length} providers)`,
);
