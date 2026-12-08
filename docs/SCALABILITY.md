# Scalability notes

The canonical catalog remains the four JSON files under `catalog/` (`apis`, `categories`, `stacks`, `capabilities`). Candidate batches live in `catalog/incoming/`; `npm run merge` validates and deduplicates by stable id and normalized endpoint. Then run `npm run validate` and `npm run sync`. This supports one-at-a-time edits and larger research batches without API-specific code.

`lib/query.mjs` is the shared data-driven query engine for CLI, MCP and the generated Orca package. Lists are paginated with `{ items, total, limit, offset }`; the panel loads 100 records at a time and debounces search by 250 ms. `lib/probe.mjs` bounds global work, per-host work, request time and retries. Successful, failed and key-required results are cached for six hours unless forced. `lib/health.mjs` owns the single freshness rule: results older than six hours become `stale`, are not scored by automatic selection, and are never counted as up or down in the panel.

`scripts/health-report.mjs` runs a forced full report for scheduled jobs. The zero-dependency stdio MCP server exposes search, get, pick, capabilities, stacks, checks and category counts. Orca's isolated plugin package receives generated copies of the shared runtime plus `plugin/data/catalog.json`; run sync after changing the shared library or catalog.

The implementation remains local-first and uses a single JSON catalog. It is not a proxy, queue service or distributed health coordinator.
