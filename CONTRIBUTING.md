# Contributing to Free API Hub

Thanks for helping keep the catalog useful. The project is intentionally small: Node.js 20+, zero runtime dependencies, JSON data, and a local-first Orca plugin.

## Quick checks

```sh
npm test
npm run validate
npm run sync
```

`npm test` must stay green. `npm run validate` checks the catalog, categories, capabilities and stacks. `npm run sync` writes the plugin bundle and copies the shared runtime into the plugin package.

If you have Orca installed, also run:

```sh
npm run plugin:validate
npm run plugin:test
npm run plugin:check
```

## Adding or updating an API

1. Put one record or an array of records in `catalog/incoming/` (an array or `{ "apis": [...] }`).
2. Run `npm run merge`. It validates, deduplicates by id and endpoint, and reports conflicts.
3. Run `npm run validate` and fix any errors.
4. Run `npm run sync` so the plugin bundle includes the new data.
5. Run `npm test`.

Every API needs:

- a stable kebab-case `id`;
- a real `description` of what the API returns or does;
- a category from `catalog/categories.json`;
- `auth`, `freeTier` (with `recurring`, `cardRequired`, `commercialUse`, `dataPolicy`), `probe`, `example`, `tags`, `sources` and `verifiedAt`;
- at least one `bestFor` capability with an integer score and a concrete reason;
- official source URLs for the limits you claim.

Prefer recurring free tiers over one-time trial credits. Record card requirements, commercial-use limits, data-training policies and attribution requirements. Do not invent limits: use `not published` and explain in `notes`.

## Adding a capability

Add it to `catalog/capabilities.json` with a stable id, category, description and English/Portuguese keywords. Then reference it from `bestFor` entries in `catalog/apis.json`. Scores are 1–10; a 10 means the API is a first choice for that capability.

## Code style

- ESM, Node 20+, no dependencies.
- Keep the shared logic in `lib/`; CLI, MCP and the plugin worker must use it instead of duplicating filters or probes.
- No network in the panel; probes run in the worker or CLI.
- Never log or return secret values. Keys live in `.env` (CLI) or Orca's encrypted plugin secrets (panel).
- Add regression tests for bug fixes and edge cases. Tests must be deterministic and offline except local test servers.
- Keep the catalog schema versioned; additive changes only unless you bump `schemaVersion` deliberately.

## Pull requests

- Describe the user-visible change and the evidence (commands, tests, screenshots for UI changes).
- Keep unrelated changes out.
- For UI changes, include an Orca panel screenshot at 460 px (and 360 px if the layout changes).
- Do not commit `.env`, `node_modules`, `.orca/` or generated secrets.
- By contributing, you agree your work is licensed under the MIT License.
