# Resource Search Providers

External academic provider packages for `zotero-resource-search-mcp`.

## What lives here

- `src/providers/packages/*`: TypeScript source for each academic provider
- `src/providers/_sdk/types.ts`: provider-side SDK types
- `src/models/types.ts`: shared item/search model types
- `src/providers/shared/*`: shared parsing helpers
- `dist/*.zip`: installable provider packages consumed by the Zotero plugin
- `registry.json`: remote registry manifest for plugin-side installation

## Build

```bash
npm install
npm run build
```

By default the build writes `registry.json` and `dist/*.zip` using the GitHub raw base for `https://github.com/X-T-E-R/resource-search-providers`.

If you need to point the generated registry to a different repository URL:

```bash
PROVIDER_REPO_URL=https://github.com/<owner>/<repo> npm run build
```

## Plugin configuration

In Zotero Resource Search MCP, paste this repository URL into the provider repository field:

`https://github.com/X-T-E-R/resource-search-providers`

The plugin will resolve it to the raw `registry.json` automatically.
