# Free API Hub Orca plugin

This folder packages the trusted worker, five-tab components panel (APIs, Stacks, Health, Keys, Accounts; About is a section at the end of APIs), MCP stdio server and the runtime catalog bundle. Run `npm run sync` from the parent `free-api-hub/` folder after changing canonical catalog JSON or shared query/probe code.

The worker reads `data/catalog.json`, answers panel requests, probes APIs with bounded concurrency and stores health in Orca storage. API credentials use Orca's encrypted plugin secrets; values are never returned to the panel. Only the plugin can read those secrets: the CLI and MCP server report an account whose key lives only there as `panel-only` and do not auto-select it until the key is also in `.env`. The panel makes no network requests.

Validate and test from the parent folder:

```sh
npm run plugin:validate
npm run plugin:test
npm run plugin:check
```

`npm run plugin:install` syncs and installs this package from the parent folder (it runs `orca plugin install plugin --json`). Orca may require approval for its trusted worker, private storage, and private secrets access.
