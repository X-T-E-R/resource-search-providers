import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { parseHTML } from "linkedom";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = path.join(root, "src", "providers", "packages");
const adoptedIds = [
  "acm",
  "core",
  "dblp",
  "googlescholar",
  "iacr",
  "ieee",
  "openaire",
  "openreview",
  "sciencedirect",
  "springer",
  "usenix",
];

async function loadProviderModule(id) {
  const result = await esbuild.build({
    entryPoints: [path.join(packageRoot, id, "index.ts")],
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  const code = result.outputFiles?.[0]?.text;
  assert.ok(code, `${id}: esbuild produced no provider module`);
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

function createApi({ config = {}, responder }) {
  const calls = [];
  let acquisitions = 0;
  async function request(method, url, bodyOrOptions, maybeOptions) {
    const call = {
      method,
      url,
      ...(method === "get"
        ? { options: bodyOrOptions ?? {} }
        : { body: bodyOrOptions, options: maybeOptions ?? {} }),
    };
    calls.push(call);
    return responder(call);
  }
  return {
    calls,
    get acquisitions() {
      return acquisitions;
    },
    api: {
      http: {
        get: (url, options) => request("get", url, options),
        post: (url, body, options) => request("post", url, body, options),
        put: (url, body, options) => request("put", url, body, options),
      },
      xml: {
        parse: () => {
          throw new Error("XML parsing was not expected in adopted-provider tests");
        },
        text: () => undefined,
        texts: () => [],
        attr: () => undefined,
        elements: () => [],
      },
      dom: { parseHTML: (html) => parseHTML(html).document },
      config: {
        getString: (key, fallback = "") => String(config[key] ?? fallback),
        getNumber: (key, fallback = 0) => Number(config[key] ?? fallback),
        getBool: (key, fallback = false) => Boolean(config[key] ?? fallback),
      },
      rateLimit: {
        acquire: async () => {
          acquisitions += 1;
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      utils: {
        sleep: async () => {},
        chunk: (items, size) => {
          const chunks = [];
          for (let index = 0; index < items.length; index += size) {
            chunks.push(items.slice(index, index + size));
          }
          return chunks;
        },
      },
    },
  };
}

function ok(data) {
  return { status: 200, statusText: "OK", headers: {}, data };
}

function fixture(id, name) {
  return fs.readFileSync(path.join(packageRoot, id, "fixtures", name), "utf8");
}

function assertUrlPermission(id, url) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(packageRoot, id, "manifest.json"), "utf8"),
  );
  const allowed = (manifest.permissions?.urls ?? []).some((pattern) =>
    pattern.endsWith("*")
      ? url.startsWith(pattern.slice(0, -1))
      : url === pattern,
  );
  assert.ok(allowed, `${id}: request URL is absent from manifest permissions: ${url}`);
}

const successCases = {
  acm: {
    response: ok({
      status: "ok",
      message: {
        "total-results": 1,
        items: [
          {
            DOI: "10.1145/1234567.1234568",
            title: ["ACM fixture paper"],
            author: [{ given: "Ada", family: "Lovelace" }],
            type: "proceedings-article",
            URL: "https://doi.org/10.1145/1234567.1234568",
          },
        ],
      },
    }),
    assertCall(call) {
      assert.equal(call.method, "get");
      assert.equal(call.url, "https://api.crossref.org/works");
      assert.match(call.options.params.filter, /prefix:10\.1145/);
    },
  },
  core: {
    response: ok({
      totalHits: 1,
      results: [
        {
          id: 42,
          title: "CORE fixture paper",
          authors: [{ name: "Ada Lovelace" }],
          doi: "10.1000/core",
          yearPublished: 2024,
        },
      ],
    }),
    assertCall(call) {
      assert.equal(call.url, "https://api.core.ac.uk/v3/search/works");
      assert.equal(call.options.params.q, "fixture query");
    },
  },
  dblp: {
    response: ok({
      result: {
        hits: {
          "@total": "1",
          hit: [
            {
              "@id": "1",
              info: {
                title: "DBLP fixture paper",
                authors: { author: { text: "Ada Lovelace" } },
                venue: "SIGIR",
                year: "2024",
                key: "conf/sigir/Fixture24",
              },
            },
          ],
        },
      },
    }),
    assertCall(call) {
      assert.equal(call.url, "https://dblp.org/search/publ/api");
      assert.equal(call.options.params.format, "json");
    },
  },
  googlescholar: {
    response: ok(fixture("googlescholar", "search-results.html")),
    assertCall(call) {
      assert.equal(call.url, "https://scholar.google.com/scholar");
      assert.equal(call.options.params.q, "fixture query");
    },
  },
  iacr: {
    response: ok(fixture("iacr", "search-results.html")),
    assertCall(call) {
      assert.equal(call.url, "https://eprint.iacr.org/search");
      assert.equal(call.options.params.q, "fixture query");
    },
  },
  ieee: {
    config: { apiKey: "fixture-ieee-key" },
    response: ok({
      total_records: 1,
      articles: [
        {
          article_number: "123",
          title: "IEEE fixture paper",
          authors: { authors: [{ full_name: "Ada Lovelace", author_order: 1 }] },
          doi: "10.1109/FIXTURE.2024.1",
        },
      ],
    }),
    assertCall(call) {
      assert.equal(call.url, "https://ieeexploreapi.ieee.org/api/v1/search/articles");
      assert.equal(call.options.params.apikey, "fixture-ieee-key");
    },
  },
  openaire: {
    config: { apiKey: "fixture-openaire-token" },
    response: ok({
      header: { numFound: 1, page: 1, pageSize: 10 },
      results: [
        {
          id: "openaire::fixture",
          mainTitle: "OpenAIRE Graph v3 fixture paper",
          publicationDate: "2024-05-01",
          authors: { fullName: "Ada, Lovelace", rank: 1 },
          pids: { scheme: "doi", value: "10.1000/openaire" },
          instances: {
            urls: ["https://example.org/openaire-fixture"],
            accessRight: { label: "OPEN" },
          },
        },
      ],
    }),
    assertCall(call, result) {
      assert.equal(call.url, "https://api.openaire.eu/graph/v3/research-products");
      assert.equal(call.options.headers.Authorization, "Bearer fixture-openaire-token");
      assert.equal(result.items[0].DOI, "10.1000/openaire");
      assert.equal(result.items[0].url, "https://example.org/openaire-fixture");
    },
  },
  openreview: {
    response: ok({
      count: 1,
      notes: [
        {
          id: "openreview-fixture",
          forum: "openreview-fixture",
          pdate: Date.UTC(2024, 0, 2),
          content: {
            title: { value: "OpenReview API2 fixture paper" },
            authors: { value: ["Ada Lovelace"] },
            abstract: { value: "Fixture abstract" },
            venue: { value: "ICLR 2024" },
            pdf: { value: "/pdf?id=openreview-fixture" },
          },
        },
      ],
    }),
    assertCall(call) {
      assert.equal(call.url, "https://api2.openreview.net/notes/search");
      assert.equal(call.options.params.term, "fixture query");
    },
  },
  sciencedirect: {
    config: { apiKey: "fixture-elsevier-key" },
    response: ok({
      totalResults: 1,
      results: [
        {
          pii: "S123456789",
          title: "ScienceDirect fixture paper",
          authors: [{ name: "Lovelace, Ada", order: 1 }],
          doi: "10.1016/j.fixture.2024.1",
        },
      ],
    }),
    assertCall(call) {
      assert.equal(call.method, "put");
      assert.equal(call.url, "https://api.elsevier.com/content/search/sciencedirect");
      assert.equal(call.options.headers["X-ELS-APIKey"], "fixture-elsevier-key");
    },
  },
  springer: {
    config: { apiKey: "fixture-springer-key" },
    response: ok({
      result: [{ total: "1", start: "1", pageLength: "10" }],
      records: [
        {
          identifier: "springer-fixture",
          title: "Springer fixture paper",
          creators: [{ creator: "Lovelace, Ada" }],
          doi: "10.1007/springer-fixture",
        },
      ],
    }),
    assertCall(call) {
      assert.equal(call.url, "https://api.springernature.com/meta/v2/json");
      assert.equal(call.options.params.api_key, "fixture-springer-key");
    },
  },
  usenix: {
    response: ok({
      result: {
        hits: {
          "@total": "2",
          hit: [
            {
              "@id": "1",
              info: {
                title: "A systems paper",
                venue: "USENIX Security Symposium",
                key: "conf/uss/Fixture24",
              },
            },
            {
              "@id": "2",
              info: {
                title: "Batch processing in unrelated systems",
                venue: "Unrelated Conference",
                key: "conf/unrelated/Batch24",
              },
            },
          ],
        },
      },
    }),
    assertCall(call, result) {
      assert.equal(call.url, "https://dblp.org/search/publ/api");
      assert.equal(result.items.length, 1, "USENIX view must not match the 'atc' substring in Batch");
    },
  },
};

const modules = new Map();
for (const id of adoptedIds) modules.set(id, await loadProviderModule(id));

for (const id of adoptedIds) {
  const test = successCases[id];
  const harness = createApi({
    config: test.config,
    responder: () => test.response,
  });
  const provider = modules.get(id).createProvider(harness.api);
  const result = await provider.search("fixture query", { maxResults: 10, page: 1 });
  assert.equal(result.platform, id, `${id}: result platform`);
  assert.ok(result.items.length > 0, `${id}: success fixture normalized no items`);
  assert.equal(harness.acquisitions, harness.calls.length, `${id}: each request must acquire rate limit`);
  assert.ok(harness.calls.length > 0, `${id}: success fixture made no request`);
  for (const call of harness.calls) assertUrlPermission(id, call.url);
  test.assertCall(harness.calls[0], result);

  const failureHarness = createApi({
    config: test.config,
    responder: () => ({ status: 429, statusText: "Too Many Requests", headers: {}, data: {} }),
  });
  const failureProvider = modules.get(id).createProvider(failureHarness.api);
  await assert.rejects(
    failureProvider.search("fixture query", { maxResults: 10 }),
    `${id}: HTTP 429 must reject`,
  );
}

for (const id of ["ieee", "sciencedirect", "springer"]) {
  const harness = createApi({ responder: () => ok({}) });
  const provider = modules.get(id).createProvider(harness.api);
  await assert.rejects(provider.search("fixture query"), /key is required/i);
  assert.equal(harness.calls.length, 0, `${id}: missing credential must fail before HTTP`);
}

for (const [id, emptyName, challengeName] of [
  ["iacr", "empty.html", "challenge.html"],
  ["googlescholar", "empty.html", "challenge.html"],
]) {
  const emptyHarness = createApi({ responder: () => ok(fixture(id, emptyName)) });
  const emptyResult = await modules.get(id).createProvider(emptyHarness.api).search("fixture query");
  assert.equal(emptyResult.items.length, 0, `${id}: recognized empty fixture`);

  const challengeHarness = createApi({ responder: () => ok(fixture(id, challengeName)) });
  await assert.rejects(
    modules.get(id).createProvider(challengeHarness.api).search("fixture query"),
    (error) => error?.code === "BLOCKED",
    `${id}: challenge fixture must produce typed BLOCKED failure`,
  );
}

function iacrPageHtml(offset, count, total) {
  const cards = Array.from({ length: count }, (_, index) => {
    const id = `2026/${offset + index + 1}`;
    return `<div class="mb-4"><div class="d-flex"><a class="paperlink" href="/${id}">${id}</a></div><div class="ms-md-4"><strong>Fixture ${id}</strong><span class="fst-italic">Ada Lovelace</span></div></div>`;
  }).join("");
  return `<html><body><h4>${total} results sorted by ID</h4>${cards}</body></html>`;
}

{
  const paginationHarness = createApi({
    responder: (call) =>
      ok(iacrPageHtml(Number(call.options.params.offset ?? 0), 100, 200)),
  });
  const result = await modules
    .get("iacr")
    .createProvider(paginationHarness.api)
    .search("fixture query", { page: 2, maxResults: 75 });
  assert.equal(result.items.length, 75, "iacr: cross-upstream-page result count");
  assert.equal(paginationHarness.calls.length, 2, "iacr: cross-page request count");
  assert.equal(paginationHarness.calls[0].options.params.offset, undefined);
  assert.equal(paginationHarness.calls[1].options.params.offset, 100);
  assert.equal(result.totalResults, 200);
}

console.log(
  `[verify-source-providers] ok (${adoptedIds.length} adopted providers: request mapping, normalization, HTTP 429, credentials, and HTML fixtures)`,
);
