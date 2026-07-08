import * as esbuild from "esbuild";
import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const packagesDir = path.join(root, "src", "providers", "packages");
const distDir = path.join(root, "dist");
const unpublishedProviderIds = new Set(["cqvip"]);
// cqvip stays unpublished until ADR-0004 re-listing criteria are met (WAF/session fix,
// typed session failures, selector verification, rate limits). Remove an id from this set
// only after live validation and offline probe coverage pass.
// cqvip stays unpublished until ADR-0004 re-listing criteria are met (WAF/session fix,
// typed errors, live stability, selector fixtures). Remove id from this set only after
// those checks pass and offline probe coverage exists.
const repoUrl = process.env.PROVIDER_REPO_URL || "https://github.com/X-T-E-R/resource-search-providers";
const releaseTag = process.env.PROVIDER_RELEASE_TAG || "providers-registry-latest";
const releaseBase = resolveReleaseBase(repoUrl, releaseTag);

function resolveReleaseBase(input, tag) {
  const normalized = input.trim().replace(/\/+$/, "");
  const githubMatch = normalized.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i);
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

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

const ids = fs
  .readdirSync(packagesDir)
  .filter((entry) => fs.statSync(path.join(packagesDir, entry)).isDirectory())
  .filter((entry) => !unpublishedProviderIds.has(entry))
  .sort((a, b) => a.localeCompare(b));

for (const id of unpublishedProviderIds) {
  console.log(`[build-providers] skipped unpublished provider ${id}`);
}

const registry = { providers: [] };

for (const id of ids) {
  const entry = path.join(packagesDir, id, "index.ts");
  const manifestPath = path.join(packagesDir, id, "manifest.json");
  if (!fs.existsSync(entry) || !fs.existsSync(manifestPath)) {
    continue;
  }

  const manifestText = fs.readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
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
  if (!providerJs) {
    throw new Error(`Failed to bundle provider ${id}`);
  }
  const normalizedProviderJs = `${providerJs}\n;globalThis.__zrs_exports = __zrs_exports;\n`;

  const bundleDir = path.join(distDir, id);
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.writeFileSync(path.join(bundleDir, "manifest.json"), manifestText, "utf8");
  fs.writeFileSync(path.join(bundleDir, "provider.js"), normalizedProviderJs, "utf8");

  const zip = new JSZip();
  zip.file("manifest.json", manifestText);
  zip.file("provider.js", normalizedProviderJs);
  const zipBuffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
  });
  const zipName = `${id}.zip`;
  fs.writeFileSync(path.join(distDir, zipName), zipBuffer);

  registry.providers.push({
    id: manifest.id,
    version: manifest.version,
    downloadUrl: `${releaseBase}/${zipName}`,
    ...(manifest.minPluginVersion ? { minPluginVersion: manifest.minPluginVersion } : {}),
  });
  console.log(`[build-providers] built ${id}`);
}

fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify(registry, null, 2) + "\n", "utf8");
console.log(`[build-providers] wrote registry.json (${registry.providers.length} providers)`);
