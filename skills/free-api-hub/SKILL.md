---
name: free-api-hub
description: Use when an agent needs a free API, needs to compare free-tier limits, or needs the Free API Hub catalog.
---

# Free API Hub

Hub root: `free-api-hub/`. Run the CLI with `node free-api-hub/cli/hub.mjs <command>` from any working directory.

## Workflow

1. Run `pick "<task>" --json` to get the best usable API and an ordered fallback chain, then `show` the chosen API. Use `--include-missing-keys` when the caller can supply a key, and `capabilities` to browse ids.
2. Prefer no-key APIs and recurring free tiers when terms and quality fit.
3. Run `check <id>` before relying on a provider. Respect fallback order in the relevant stack.
4. Read the official source and verify current limits, attribution, commercial-use and data-policy terms.
5. Fall back on HTTP 429 or 5xx. Never print, log, or expose secrets. Do not assume a probe failure means the API is permanently down.
6. Cite the official source when describing the API or its terms.

## Stacks

- `agent-core`: chat and retrieval; try the first configured provider, then follow fallback order.
- `web-research`: web, academic, encyclopedia and community knowledge lookup.
- `media`: image, public media and book metadata discovery.
- `geo-weather`: geocoding and forecasts; observe provider policies and attribution rules.
- `data-intel`: reference datasets, economics and finance data.
- `dev-tools`: source control, package registries and developer metadata.

## Commands

```sh
node free-api-hub/cli/hub.mjs pick "previsão do tempo" --json
node free-api-hub/cli/hub.mjs capabilities --json
node free-api-hub/cli/hub.mjs list --json
node free-api-hub/cli/hub.mjs search weather --json
node free-api-hub/cli/hub.mjs show open-meteo --json
node free-api-hub/cli/hub.mjs check open-meteo --json
node free-api-hub/cli/hub.mjs env agent-core
```

## Accounts

When a provider has several accounts, rotate instead of failing:

```sh
node free-api-hub/cli/hub.mjs account auto groq --json        # active account, or the next ready one
node free-api-hub/cli/hub.mjs account mark groq-work --cooldown 60s   # after HTTP 429
node free-api-hub/cli/hub.mjs account mark groq-work --used 1 --reset-in 2h
```

MCP: `free_apis_accounts`, `free_apis_account_next`, `free_apis_account_mark`, `free_apis_account_paths`. They never return key values. A `panel-only` account keeps its key only in Orca secrets, which the CLI and MCP cannot read; it is never auto-selected until the user also puts the key in `.env`. Use only accounts the user owns; do not create accounts to get around a provider's limits.

`pick` scores every API's recorded `bestFor` strengths for the matched capability, prefers ready keys and successful probes, and returns `{ task, capabilities, chosen, fallback, skipped }`. List and search are paginated; use `--limit` and `--offset`. `check` uses a six-hour cache unless `--force` is set. `env` prints key names with empty values only; keep credentials in process environment, a private `.env`, or Orca secrets. Never commit `.env` or paste secret values into output.
