import * as esbuild from "esbuild";
import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const packagesDir = path.join(root, "src", "providers", "packages");
const distDir = path.join(root, "dist");
const repoUrl = process.env.PROVIDER_REPO_URL || "https://github.com/X-T-E-R/resource-search-providers";
const rawBase = resolveRawBase(repoUrl);

function resolveRawBase(input) {
  const normalized = input.trim().replace(/\/+$/, "");
  const githubMatch = normalized.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (githubMatch) {
    const [, owner, repo] = githubMatch;
    return `https://raw.githubusercontent.com/${owner}/${repo}/main`;
  }
  if (/^https:\/\/raw\.githubusercontent\.com\//i.test(normalized)) {
    return normalized;
  }
  throw new Error(`Unsupported PROVIDER_REPO_URL: ${input}`);
}

fs.mkdirSync(distDir, { recursive: true });

const ids = fs
  .readdirSync(packagesDir)
  .filter((entry) => fs.statSync(path.join(packagesDir, entry)).isDirectory())
  .sort((a, b) => a.localeCompare(b));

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

  const bundleDir = path.join(distDir, id);
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.writeFileSync(path.join(bundleDir, "manifest.json"), manifestText, "utf8");
  fs.writeFileSync(path.join(bundleDir, "provider.js"), providerJs, "utf8");

  const zip = new JSZip();
  zip.file("manifest.json", manifestText);
  zip.file("provider.js", providerJs);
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
    downloadUrl: `${rawBase}/dist/${zipName}`,
    ...(manifest.minPluginVersion ? { minPluginVersion: manifest.minPluginVersion } : {}),
  });
  console.log(`[build-providers] built ${id}`);
}

fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify(registry, null, 2) + "\n", "utf8");
console.log(`[build-providers] wrote registry.json (${registry.providers.length} providers)`);
