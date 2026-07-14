# Resource Search Providers

Official external search-provider repository for [Paper Search CLI X](https://github.com/X-T-E-R/paper-search-cli).

[简体中文](./README-zh.md)

---

## What This Repository Is For

This repository contains installable search-source packages used by Paper Search CLI X.

For most users, the registry URL is:

`https://github.com/X-T-E-R/resource-search-providers/releases/download/providers-registry-latest/registry.json`

Add it as a trusted search registry with the CLI. Registry changes are planned
until `--apply` is supplied.

---

## For Paper Search CLI X Users

Use this repository when you want to:

- install official academic sources
- install official patent sources
- receive source updates without reinstalling the CLI

```bash
paper-search registries add official-search https://github.com/X-T-E-R/resource-search-providers/releases/download/providers-registry-latest/registry.json --kind search
paper-search registries add official-search https://github.com/X-T-E-R/resource-search-providers/releases/download/providers-registry-latest/registry.json --kind search --apply
paper-search providers available --json
paper-search providers install <provider-id> --from official-search --apply --json
```

You can also install individual provider packages from this repository's Releases page if needed.

---

## Published Providers

<!-- published-providers:start -->
| Provider | Type | Credentials | Enabled by default |
| --- | --- | --- | --- |
| `acm` | Academic view (Crossref-backed) | Optional contact email | Yes; explicit selection only |
| `arxiv` | Academic | None | Yes |
| `biorxiv` | Academic | None | Yes |
| `core` | Academic | Optional CORE API key | Yes |
| `crossref` | Academic | Optional contact email | Yes |
| `dblp` | Academic | None | Yes |
| `europepmc` | Academic | None | Yes |
| `iacr` | Academic | None | No |
| `ieee` | Academic | IEEE API key required | No |
| `medrxiv` | Academic | None | Yes |
| `openaire` | Academic | Optional OpenAIRE API key | Yes |
| `openalex` | Academic | Optional contact email | Yes |
| `openreview` | Academic | None for public notes | Yes |
| `patentstar` | Patent | Login name and password required | Yes, usable after configuration |
| `pmc` | Academic | Optional NCBI API key and contact email | Yes |
| `pubmed` | Academic | Optional NCBI API key | Yes |
| `sciencedirect` | Academic | Elsevier API key required | No |
| `scopus` | Academic | Elsevier API key required | No |
| `semantic` | Academic | Optional Semantic Scholar API key | Yes |
| `springer` | Academic | Springer API key required; OA key optional | No |
| `usenix` | Academic view (DBLP-backed) | None | Yes; explicit selection only |
| `wos` | Academic | Clarivate API key required | Yes, usable after configuration |
| `zjusummon` | Academic | None | Yes |
<!-- published-providers:end -->

The registry is the machine-readable source of truth. Packages that require credentials
remain unavailable until those values are configured, even when their enabled setting
defaults to yes.

### Citation graph support

Citation expansion is a provider capability, separate from search classification,
presets, and the enabled-by-default setting. The independent `semantic` provider
currently declares `citationGraph` support in both directions:

- `backward` follows references cited by the seed paper;
- `forward` follows papers that cite the seed paper.

It accepts an exact `semantic`, `doi`, or `arxiv` identifier and requests at most
100 relations per provider page. Public requests need no provider-specific value:
`enabled` defaults to true, the Semantic Scholar API key is optional, and there
is no separate citation-graph credential or feature switch. The package must
still be installed, valid, and enabled before Paper Search CLI X can use it.

Install the provider, inspect a write-free plan, and then start a bounded run:

```bash
paper-search providers install semantic --from official-search --apply --json
paper-search citation plan --doi "10.1145/3290605.3300233" --provider semantic --direction backward --direction forward
paper-search citation run --doi "10.1145/3290605.3300233" --provider semantic --direction backward --direction forward --depth 1 --max-nodes 100 --max-edges 200
```

Replace the example DOI with the exact identifier for the seed paper. `citation
plan` validates provider eligibility, identifiers, directions, and limits without
network access or writes. `citation run` calls the provider and stores a durable,
resumable checkpoint. Membership in `general`, a category, or literal `all` does
not imply `citationGraph` support; citation expansion discovers eligible providers
from installed provider manifests.

Classification, configuration, and execution are separate. The inventory declares
source type, domains, content kinds, access classes, and entry kind. A source remains
`multidisciplinary` when it needs credentials: Web of Science, Scopus,
ScienceDirect, and Springer do not change category when local configuration is
missing. ZJU Summon is likewise a multidisciplinary public API source.

Paper Search CLI X derives the built-in `general` preset from published independent
academic sources tagged `multidisciplinary`. The current members are `arxiv`,
`core`, `crossref`, `openaire`, `openalex`, `sciencedirect`, `scopus`, `semantic`,
`springer`, `wos`, and `zjusummon`. Runtime readiness then determines which members
can execute on the current machine. Explicit `all` means every runnable non-view
source. `selection.defaultInAll` remains only as compatibility metadata for older
clients; it is not a taxonomy field or the definition of either `general` or `all`.

### Source counts

The published catalogue currently contains **23 search entries**:

- **21 independently counted search sources**;
- **2 source-specific views**: `acm` over Crossref and `usenix` over DBLP;
- **18 service families**, after grouping APIs that share transport
  infrastructure.

The source tree contains 25 entries in total. `cqvip` and `googlescholar` are
retained but unpublished while their HTML release checks remain unstable. Run
`npm run inventory` for the machine-readable counts and dispositions.

[`source-inventory.json`](./source-inventory.json) is the inventory authority.
Builds copy its published and retained declarations into `registry.json` and
inject the matching declaration into each provider package. Aliases never add a
provider or source count. The CLI composes presets, classification selectors, and
provider ids through its layered configuration. Views never enter automatic
classification presets or literal `all`; select a view by id when its narrower
behaviour is wanted.

### Material-source boundary

These counts cover search entries only. Unpaywall is distributed separately as
a DOI/open-access material resolver. Wiley TDM and Sci-Hub are recorded as
future material-source candidates, not search providers, and are not
implemented by this repository. Material resolvers/downloaders and extractors
must remain in their own inventories and never increase the search-source
count.

---

## For Provider Authors

This repository is also the source repo for official provider packages.

Each provider lives under:

`src/providers/packages/<id>/`

The publish flow is:

1. add or update provider source
2. open a pull request; read-only CI verifies the complete release build
3. merge to `main`, the stable publication channel
4. GitHub Actions publishes the verified release assets for Paper Search CLI X to consume

Provider runtime, installation, and package details are documented in the
[Paper Search CLI X provider guide](https://github.com/X-T-E-R/paper-search-cli/blob/main/README.md#providers).

---

## Unpublished providers

`source-inventory.json` marks retained entries as `retained-unpublished`. They
remain visible in the registry inventory but are skipped when generating
installable provider archives.

Currently unpublished:

- **cqvip** — temporarily delisted while the site WAF
blocks anonymous session setup (often HTTP 412). Re-listing requires reliable
session establishment, maintained selector fixtures, typed failure handling,
declared rate limits, and live validation against the current site behavior.
- **googlescholar** — retained until captured selector/challenge fixtures and an
  opt-in live release check demonstrate a stable HTML contract.

These are technical publication states, not legal decisions. This catalogue
reports endpoints, configuration, provenance, and observed availability. Users
choose which sources to enable and determine which laws, institutional
agreements, provider terms, and copyright rules apply to their use. The project
does not make jurisdiction-specific legality or authorization guarantees.

---

## Release Model

This repository does not rely on committed build artifacts.

Published provider packages are generated by CI. Every immutable
`provider-archives-<commit>` release contains the exact provider ZIP set and the
matching `registry.json`; registry download URLs point back to that release.
After every immutable asset is byte-verified, CI replaces only `registry.json`
on the mutable `providers-registry-latest` discovery release. Non-registry
assets left there by the legacy release model are intentionally preserved so
their existing download URLs continue to work. New archive URLs never target
the mutable release.

Builds use stable ZIP metadata and registry entries include each archive's SHA-256. Run
`npm run verify:release` before publishing to typecheck, build, verify package identity
and hashes, run adopted-provider request/normalization/failure fixtures, verify
a retained-old-registry fixture, and compare two independent builds for byte
reproducibility. CI sets `PROVIDER_ARCHIVE_RELEASE_TAG`; local
builds use the non-published `provider-archives-local` tag unless it is overridden.
Manual publication runs are restricted to `main`. The npm package remains
`private`; distribution is through GitHub release assets, not npm.

---

## License

[MIT License](./LICENSE)
