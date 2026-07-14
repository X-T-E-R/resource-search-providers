import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const buildScript = path.join(__dirname, "build-providers.mjs");
const verifyScript = path.join(__dirname, "verify-registry.mjs");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "provider-retained-registry-"));
const simulatedReleases = path.join(tempRoot, "releases");
const repoUrl = "https://github.com/fixture/resource-search-providers";
const oldTag = "provider-archives-fixture-old";
const newTag = "provider-archives-fixture-new";

function runScript(script, distDir, registryPath, releaseTag) {
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    env: {
      ...process.env,
      PROVIDER_DIST_DIR: distDir,
      PROVIDER_REGISTRY_PATH: registryPath,
      PROVIDER_REPO_URL: repoUrl,
      PROVIDER_ARCHIVE_RELEASE_TAG: releaseTag,
      PROVIDER_RELEASE_TAG: "",
    },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `${path.basename(script)} failed:\n${result.stdout}\n${result.stderr}`,
    );
  }
}

function readRegistry(registryPath) {
  return JSON.parse(fs.readFileSync(registryPath, "utf8"));
}

function sha256(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function immutableAssetNames(registry) {
  return [
    "registry.json",
    ...registry.providers.map((entry) => `${entry.id}.zip`),
  ].sort((left, right) => left.localeCompare(right));
}

function stageImmutableRelease(tag, distDir, registryPath, registry) {
  const releaseDir = path.join(simulatedReleases, tag);
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.copyFileSync(registryPath, path.join(releaseDir, "registry.json"));
  for (const entry of registry.providers) {
    fs.copyFileSync(
      path.join(distDir, `${entry.id}.zip`),
      path.join(releaseDir, `${entry.id}.zip`),
    );
  }
  const actualAssets = fs
    .readdirSync(releaseDir)
    .sort((left, right) => left.localeCompare(right));
  const expectedAssets = immutableAssetNames(registry);
  if (JSON.stringify(actualAssets) !== JSON.stringify(expectedAssets)) {
    throw new Error(
      `${tag}: immutable release assets differ: expected ${expectedAssets.join(", ")}; got ${actualAssets.join(", ")}`,
    );
  }
  if (sha256(path.join(releaseDir, "registry.json")) !== sha256(registryPath)) {
    throw new Error(`${tag}: immutable registry bytes changed while staging`);
  }
}

function assertReleaseTag(registry, expectedTag, label) {
  if (!Array.isArray(registry.providers) || registry.providers.length === 0) {
    throw new Error(`${label} registry has no provider entries`);
  }
  for (const entry of registry.providers) {
    const expectedUrl = `${repoUrl}/releases/download/${expectedTag}/${entry.id}.zip`;
    if (entry.downloadUrl !== expectedUrl) {
      throw new Error(
        `${label} registry URL for ${entry.id} is not immutable: ${String(entry.downloadUrl)}`,
      );
    }
  }
}

try {
  const oldDist = path.join(tempRoot, "retained-release", "dist");
  const savedOldRegistry = path.join(tempRoot, "saved-old-registry.json");
  runScript(buildScript, oldDist, savedOldRegistry, oldTag);
  runScript(verifyScript, oldDist, savedOldRegistry, oldTag);
  const oldRegistry = readRegistry(savedOldRegistry);
  assertReleaseTag(oldRegistry, oldTag, "saved old");
  stageImmutableRelease(oldTag, oldDist, savedOldRegistry, oldRegistry);

  const newDist = path.join(tempRoot, "new-release", "dist");
  const newRegistryPath = path.join(tempRoot, "new-release", "registry.json");
  runScript(buildScript, newDist, newRegistryPath, newTag);
  runScript(verifyScript, newDist, newRegistryPath, newTag);
  const newRegistry = readRegistry(newRegistryPath);
  assertReleaseTag(newRegistry, newTag, "new");
  stageImmutableRelease(newTag, newDist, newRegistryPath, newRegistry);

  const mutableReleaseDir = path.join(
    simulatedReleases,
    "providers-registry-latest",
  );
  fs.mkdirSync(mutableReleaseDir, { recursive: true });
  for (const entry of oldRegistry.providers) {
    fs.copyFileSync(
      path.join(oldDist, `${entry.id}.zip`),
      path.join(mutableReleaseDir, `${entry.id}.zip`),
    );
  }
  fs.copyFileSync(savedOldRegistry, path.join(mutableReleaseDir, "registry.json"));
  const legacyAssetsBefore = new Map(
    fs
      .readdirSync(mutableReleaseDir)
      .filter((name) => name !== "registry.json")
      .map((name) => [name, sha256(path.join(mutableReleaseDir, name))]),
  );
  fs.copyFileSync(newRegistryPath, path.join(mutableReleaseDir, "registry.json"));
  const legacyAssetsAfter = new Map(
    fs
      .readdirSync(mutableReleaseDir)
      .filter((name) => name !== "registry.json")
      .map((name) => [name, sha256(path.join(mutableReleaseDir, name))]),
  );
  if (
    JSON.stringify([...legacyAssetsAfter].sort()) !==
    JSON.stringify([...legacyAssetsBefore].sort())
  ) {
    throw new Error("Mutable registry update did not preserve legacy assets byte-for-byte");
  }

  // Re-run the full registry/archive verifier only after the newer build exists.
  // This models retaining an old registry snapshot and its immutable release
  // assets without depending on a network publication.
  runScript(verifyScript, oldDist, savedOldRegistry, oldTag);
  assertReleaseTag(readRegistry(savedOldRegistry), oldTag, "retained old");

  console.log(
    `[verify-retained-registry] ok (${oldRegistry.providers.length} retained archives, ${immutableAssetNames(oldRegistry).length} exact immutable assets, ${legacyAssetsBefore.size} legacy mutable assets preserved)`,
  );
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
