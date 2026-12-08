# Free API Hub

[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/node-20%2B-339933.svg)](https://nodejs.org/)

A local-first catalog and toolset for **69 genuinely free APIs in 12 categories, 61 capabilities and six curated stacks**, researched from official documentation and free-tier pages on 2026-12-07. Every API records what it is best at, and the hub can pick the best usable API for a task plus an ordered fallback chain. It helps people and agents compare limits and terms, check availability, and choose fallback providers. It does not proxy or relay API traffic.

![Free API Hub catalog](docs/screenshots/catalog.png)

## Why

Free tiers are hard to compare: limits change, some “free” plans need a card, some use your data for training, and a keyless API can be better than a famous one for a small task. Free API Hub keeps that knowledge in versioned JSON, exposes it through a CLI, an MCP server and an Orca panel, and probes the endpoints so you can see what is actually reachable.

- **69 APIs, 12 categories, 61 capabilities, 6 stacks.**
- **Automatic selection:** describe a task and get a best API plus an ordered fallback chain.
- **Honest limits:** recurring vs trial, card required, commercial use, data policy and attribution.
- **Local-first:** no backend, no account, no runtime dependencies.
- **Agent-ready:** CLI, MCP stdio server and an Orca plugin with a skill.

## Quick start

Requires Node.js 20 or newer. Runtime dependencies: none.

```sh
git clone https://github.com/EzMorais/free-api-hub.git
cd free-api-hub
node cli/hub.mjs list
node cli/hub.mjs search weather
node cli/hub.mjs pick "previsão do tempo"
node cli/hub.mjs check open-meteo
node cli/hub.mjs doctor
```

Use `--json` for a single JSON document. List and search return `{ items, total, limit, offset }`; use `--limit` and `--offset` to page. The CLI resolves its data from this folder, so it works from any current directory. Put optional CLI credentials in a local `.env` file or process environment; process environment values take precedence. Never commit `.env`.

Useful commands include `show <id>`, `stacks [id]`, `env [stack]`, `check --all --force`, `validate`, and `export --format md|json|csv [--out file]`. Checks use a six-hour cache by default; pass `--force` to bypass it. Network checks retry one network error or HTTP 5xx, use a global and per-host concurrency limit, and never call APIs marked `requiresKey` without reporting `needs-key`.

## Automatic selection

```sh
node cli/hub.mjs pick "previsão do tempo"
node cli/hub.mjs pick "fast chat llm" --include-missing-keys
node cli/hub.mjs pick "stock quotes" --limit 3 --check
node cli/hub.mjs capabilities
```

`pick` matches the task against the 61 capabilities in `catalog/capabilities.json` (English and Brazilian Portuguese keywords, accents normalized), then scores every API that records that capability in `catalog/apis.json` under `bestFor`. The highest score becomes `Best`, the rest an ordered fallback chain. Scoring rewards a capability's `bestFor` strength, a ready key (no key required or the env var is set), a successful **fresh** probe and a recurring free tier; it penalizes failed or stale probes and missing keys. APIs that require a card are skipped unless `--allow-card` is passed, and keyed APIs without a key are skipped with a `missing <ENVKEY>` reason unless `--include-missing-keys` keeps them as `ready: false`. `--check` probes the candidates with the usual six-hour cache before re-selecting. `--json` returns `{ task, capabilities, chosen, fallback, skipped }`. If nothing matches, the hub falls back to full-text catalog search and each API's top strength; an unknown task returns `chosen: null` instead of failing.

`capabilities` lists each capability id, its category, how many APIs offer it and the top API. `show <id>` prints the API's `Best for:` lines. Capability ids are stable and can be passed directly with `--capability`.

## Accounts, credential paths and timers

A provider can have several accounts, each with its own key or CLI login, quota window and reset timer. The hub reuses the logins your CLIs already keep (`gh`, `codex`, `claude`, `gemini`, `hf`, `npm`, `opencode` and more) instead of asking you to sign in again, and rotates to the next ready account when a window is used up or a provider answers 429.

```sh
node cli/hub.mjs account paths                # credential paths for every known CLI on this machine
node cli/hub.mjs account discover --import    # find existing logins; import usable tokens into .env
node cli/hub.mjs account add groq --key "$KEY" --label Work --window day --limit 1000
node cli/hub.mjs account mark groq-work --used 1 --reset-in 2h
node cli/hub.mjs account auto groq            # keep the active account while ready, else switch
eval "$(node cli/hub.mjs account env groq --shell)"
```

Other commands: `account list|status|use|next|reset|remove|login|signup`. Accounts live in `~/.free-api-hub/accounts.json` (`FREEEAPI_HOME` or `HUB_HOME` moves it); the file holds references (env var names, CLI names), never secrets. Status is computed on read: `ready`, `exhausted`, `cooldown`, `login-required`, `panel-only`, `disabled`. The CLI/MCP see `.env`/process-env keys and CLI logins; an account whose key lives only in Orca's encrypted plugin secrets is `panel-only` there and is not auto-selected by `pick`/`next` until the key is also in `.env`. The panel sees Orca secrets. `pick` names the chosen account in `--json`. The registry of 47 providers is `catalog/account-providers.json`; see [docs/ACCOUNTS.md](docs/ACCOUNTS.md) for the full credential-path table, the "who sees which credential" matrix, timer semantics and security trade-offs, and [CONTRIBUTING.md](CONTRIBUTING.md) to add a provider.

## Install the Orca plugin

Run from the repository root (the folder with `package.json`). Each `plugin:*` script syncs the catalog first, so the packaged JSON always matches the canonical catalog:

```sh
npm run plugin:validate
npm run plugin:test
npm run plugin:check
npm run plugin:install
npm run plugin:enable
npm run plugin:open
```

The scripts call `orca plugin <command> plugin`, a path relative to this folder. To run `orca plugin` by hand from another directory, pass the absolute path to `plugin`.

Orca may require approval for the trusted worker and its `storage:own` and `secrets:own` capabilities. Use only the fingerprint returned for this exact plugin version. Install or update from the plugin directory after `npm run sync` so the packaged JSON bundle matches the canonical catalog.

`npm run sync` also rewrites the plugin manifest's MCP `args` to the absolute path of this hub's `mcp/server.mjs`, because Orca launches plugin MCP servers without a working directory. If you move or rename this folder, run `npm run sync` again and reinstall the plugin, otherwise the MCP server fails with “Connection closed”.

### What the panel gives you

The header shows the catalog size, when health was last checked, an up/down badge, and the one primary action, **Check all**.

- **APIs** (the catalog): debounced search (Enter opens the first result) and a category filter with a result count and *Clear filters*. Rows load 100 at a time. Selecting a row opens a detail view with what the API is best for, free-tier limits, commercial-use and data-policy caveats, auth and env key, the example with *Copy example*, sources, and *Check now*; *Back to results* returns to the list. *Pick the best API for a task* runs the same automatic selection as `hub pick`, using the keys saved in Keys and the last health check.
- **Stacks:** each fallback chain as numbered steps, marked *start here* at the first ready step (no key needed, or key saved). Ready means callable, not up; Health says whether it is up. Steps open the API detail. *Copy .env block* copies the stack's keys for the CLI.
- **Health:** Up / Down / Need a key / Cached / Stale tiles, a progress bar while a check runs, failure reasons, and a table with status, latency, fresh-or-cached and relative check time. Select a row to check one API. Results older than the six-hour cache TTL are kept but marked **Stale**: they get their own tile and are not counted as up or down until the next check.
- **Keys:** where keys live, how many are saved, a table of env keys with saved state and the APIs that use them, and a password field to save or clear the selected key. Values are never shown or returned. Saving a key sends no request. CLI `.env` keys and Orca secrets are separate and both optional.
- **Accounts:** every account with its status, usage, reset countdown and credential; *Use*, *Mark used*, *Reset* and *Next ready* act on the selected account, *Login info* shows the CLI login command and sign-up link (the panel never runs commands), and *Add an account* stores an API key in Orca secrets. It reads and writes the same `~/.free-api-hub/accounts.json` as the CLI.
- **About** (a collapsible section at the end of APIs, so five tabs fit a 360 px sidebar): provenance, update steps, CLI commands, MCP tools and the free-tier caveat.

The status bar shows `Free APIs: 36/38 up` (no-key APIs that answered / no-key APIs probed in the last six hours) with the last check time and down/needs-key counts in its tooltip; it never lists API names. Older results add `· N stale` (or `Free APIs: N stale` when nothing is fresh) and never count as down; the worker re-reads them every 15 minutes so the bar ages while Orca stays open. A single-API check updates the stored results without shrinking the overall summary, and concurrent checks run one at a time so neither overwrites the other. Opening the panel does not start probes. Panel network work runs in the trusted plugin worker, never in the panel itself.

### Screenshots

| Catalog | Pick |
| --- | --- |
| ![Catalog](docs/screenshots/catalog.png) | ![Pick](docs/screenshots/pick.png) |

| Health | Keys |
| --- | --- |
| ![Health](docs/screenshots/health.png) | ![Keys](docs/screenshots/keys.png) |

| Accounts | 360 px |
| --- | --- |
| ![Accounts](docs/screenshots/accounts.png) | ![360 px](docs/screenshots/catalog-360.png) |

More: [detail](docs/screenshots/detail.png), [stacks](docs/screenshots/stacks.png), [about](docs/screenshots/about.png), [light theme](docs/screenshots/catalog-light.png).

## Agent skill

`skills/free-api-hub/SKILL.md` teaches an agent when and how to use the hub. Install it in the skills directory your agent reads:

```sh
# macOS / Linux
mkdir -p ~/.agents/skills/free-api-hub
cp skills/free-api-hub/SKILL.md ~/.agents/skills/free-api-hub/SKILL.md
```

```powershell
# Windows
New-Item -ItemType Directory -Force "$env:USERPROFILE\.agents\skills\free-api-hub" | Out-Null
Copy-Item skills\free-api-hub\SKILL.md "$env:USERPROFILE\.agents\skills\free-api-hub\SKILL.md" -Force
```

The skill prefers no-key APIs and recurring free tiers, checks limits and attribution, and runs `hub check` before relying on a provider.

## MCP server

Run the zero-dependency stdio server with:

```sh
node mcp/server.mjs
```

It implements MCP `initialize`, `tools/list`, and `tools/call` for 11 tools: `free_apis_search`, `free_apis_get`, `free_apis_pick`, `free_apis_capabilities`, `free_apis_stacks`, `free_apis_check`, `free_apis_categories`, and the account tools `free_apis_accounts`, `free_apis_account_next`, `free_apis_account_mark` and `free_apis_account_paths` (see [docs/ACCOUNTS.md](docs/ACCOUNTS.md#mcp-tools)); none returns a secret. Configure another MCP client with command `node` and the absolute path to `mcp/server.mjs` in `args`. `free_apis_pick` performs the same automatic selection as the CLI, using `.env`/process-environment keys and account readiness. The plugin manifest registers this server by absolute path (see above); `npm run sync` also writes a self-contained copy at `plugin/mcp/server.mjs` for clients that should not depend on the source folder, and copies `data/health.json` plus the provider registry into `plugin/data/` so both servers rank the same snapshot. Check registration with `orca mcp list --json`.

Arguments are validated against the advertised `inputSchema` (closed objects, typed fields, ranges). Bad arguments, unknown ids and unknown categories come back as tool results with `isError: true` so an agent can correct itself; unknown tools, unknown methods and malformed JSON are JSON-RPC errors (`-32602`, `-32601`, `-32700`). Every message must be a single JSON-RPC 2.0 object: `jsonrpc` must be `"2.0"`, `method` a non-empty string, `id` a string, number or `null`, and `params` an object when present; anything else, including batch arrays, gets `-32600` (with the request's id when that id is valid, else `null`). A message without an `id` member is a notification and gets no reply; `id: null` is a request and does. `structuredContent` is always an object, so `free_apis_stacks` without an id returns `{ stacks, total }`.

## Catalog changes and ingestion

The canonical inputs are `catalog/apis.json`, `catalog/categories.json`, `catalog/stacks.json` and `catalog/capabilities.json`. Adding an API, capability or category does not require changing CLI, panel or MCP code; every API must list at least one `bestFor` capability with an integer score from 1 to 10 and a concrete reason.

For one or many candidates, place JSON in `catalog/incoming/` as an array of API records or `{ "apis": [...] }`, then run:

```sh
npm run merge
npm run validate
npm run sync
```

Merge deduplicates by id and normalized endpoint, reports conflicts and leaves source files in place. Review the report and catalog diff. `node scripts/merge.mjs --force` allows replacing an existing id's endpoint; `--consume` removes successfully merged incoming files only when there are no conflicts. Catalog schema changes must be additive and incremented deliberately; the current loader supports `schemaVersion: 1` and rejects unknown versions.

`npm run sync` validates the canonical files, writes `plugin/data/catalog.json`, a small hash/count metadata file, copies the provider registry and the last health snapshot, and copies the shared query/probe/select/health/accounts runtime into Orca's isolated plugin package. The generated JSON is the only full catalog in the plugin; no full catalog is compiled into TypeScript.

## Health checks

`node scripts/health-report.mjs` runs a forced check of all APIs, merges results into `data/health.json`, and prints one summary line. The CLI `check` command also persists health results. The Orca worker stores panel health in the plugin's private storage.

To schedule the report, create an Orca automation with a daily or weekly interval, this repository as its project, and the prompt: “Run `node scripts/health-report.mjs` in the Free API Hub repository and report the summary and failed API ids.” Health probes use a six-hour TTL unless forced. Every run is globally bounded, limited to two concurrent requests per hostname by default, and times out after eight seconds by default.

## Architecture

```text
catalog JSON (apis, capabilities) + account-providers.json
  → lib/catalog.mjs + lib/query.mjs + lib/select.mjs + lib/probe.mjs + lib/health.mjs
    + lib/env.mjs + lib/accounts.mjs + lib/account-providers.mjs
      ├─ CLI
      ├─ MCP stdio server
      └─ sync-catalog → plugin/data/*.json → Orca worker → paginated panel
```

Catalog search and filters use one pure query engine. CLI, MCP and the plugin worker use the same probe scheduler and the same fresh/stale health rule; Orca's package contains generated runtime copies because installed plugins cannot reach files outside their package. Probes enforce global and per-host concurrency, timeout, one retry on network errors/5xx, and a six-hour cache. Requests are never made by the panel.

## Verification

From the repository root:

```sh
npm test
npm run validate
npm run sync
npm run plugin:validate
npm run plugin:test
npm run plugin:check
node mcp/server.mjs
```

No runtime or development dependencies are declared. No `node_modules` is needed.

## Provenance and limits

The 69 API records, category assignments, terms and sources were researched on 2026-12-07. The last research probe set recorded 37 successful no-key probes and one known Maven Central timeout; 31 keyed APIs needed credentials. Live results can differ. Free tiers and terms change, probe failures can come from local network conditions, providers may throttle with 429 or return 5xx, and the hub does not proxy requests. Verify limits, attribution, data policy, regional access and commercial-use terms with each source before use.

## License

MIT. See [LICENSE](LICENSE).

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). For security, see [SECURITY.md](SECURITY.md).
