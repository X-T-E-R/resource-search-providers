const CITATION_DIRECTIONS = new Set(["backward", "forward"]);
const CITATION_IDENTIFIER_KINDS = new Set([
  "doi",
  "pmid",
  "arxiv",
  "semantic",
  "openalex",
  "scopus",
]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateControlledValues(value, field, allowed, errors) {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${field} must be a non-empty array`);
    return;
  }
  if (!value.every((entry) => typeof entry === "string" && allowed.has(entry))) {
    errors.push(`${field} contains an unsupported value`);
  }
  if (new Set(value).size !== value.length) {
    errors.push(`${field} must contain unique values`);
  }
}

export function providerManifestCapabilityErrors(manifest, label = "manifest") {
  const errors = [];
  if (manifest.capabilities === undefined) return errors;
  if (!isPlainObject(manifest.capabilities)) {
    return [`${label}.capabilities must be an object`];
  }

  const citationGraph = manifest.capabilities.citationGraph;
  if (citationGraph === undefined) return errors;
  if (!isPlainObject(citationGraph)) {
    return [`${label}.capabilities.citationGraph must be an object`];
  }

  validateControlledValues(
    citationGraph.directions,
    `${label}.capabilities.citationGraph.directions`,
    CITATION_DIRECTIONS,
    errors,
  );
  validateControlledValues(
    citationGraph.targetIdentifierKinds,
    `${label}.capabilities.citationGraph.targetIdentifierKinds`,
    CITATION_IDENTIFIER_KINDS,
    errors,
  );
  if (
    !Number.isInteger(citationGraph.maxPageSize) ||
    citationGraph.maxPageSize < 1 ||
    citationGraph.maxPageSize > 1000
  ) {
    errors.push(
      `${label}.capabilities.citationGraph.maxPageSize must be an integer from 1 to 1000`,
    );
  }
  return errors;
}

export function assertProviderManifestCapabilities(manifest, label = "manifest") {
  const errors = providerManifestCapabilityErrors(manifest, label);
  if (errors.length > 0) throw new Error(errors.join("; "));
}
