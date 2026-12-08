# Contributing to Free API Hub

## Adding an API

Edit `catalog/apis.json` (or drop a candidate in `catalog/incoming/` and run `npm run merge`), then run `npm run validate`, `npm test` and `npm run sync`. Every API needs at least one `bestFor` capability with a score from 1 to 10 and a concrete reason. A keyed API also needs an account provider (below); `test/account-providers.test.mjs` fails until it has one.

## Adding an account provider adapter

Providers live in `catalog/account-providers.json`. It is public data: no secrets, no URLs with tokens, no machine-specific paths. `lib/account-providers.mjs` validates it on load and `npm run sync` refuses an invalid registry.

```json
{
  "id": "example",
  "name": "Example CLI",
  "kind": "cli",
  "cli": "example",
  "apiIds": ["example-api"],
  "envKey": "EXAMPLE_TOKEN",
  "auth": "cli",
  "signupUrl": "https://example.com/signup",
  "homepage": "https://example.com/",
  "login": {
    "command": ["example", "login"],
    "status": ["example", "whoami"],
    "token": ["example", "auth", "token"]
  },
  "paths": {
    "win32": ["%APPDATA%\\Example\\auth.json"],
    "darwin": ["~/Library/Application Support/Example/auth.json"],
    "linux": ["$XDG_CONFIG_HOME/example/auth.json", "~/.config/example/auth.json"]
  },
  "extract": [
    { "path": "~/.config/example/auth.json", "format": "json", "pointer": "/token", "importable": true }
  ],
  "tokenImportable": true,
  "defaultWindow": { "unit": "hour", "limit": 1000 },
  "notes": "Source: ~/.config/example/auth.json (token) written by `example login`; `example auth token` prints it."
}
```

| Field | Rule |
| --- | --- |
| `id` | kebab-case, unique. Account ids start with it. |
| `kind` | `cli`, `api-key` or `oauth`. A `cli` provider needs `cli` (the executable name) and `login.command`. |
| `apiIds` | Catalog API ids this provider's accounts unlock. Selection uses it to link accounts to APIs. |
| `envKey` | The canonical env var, or `null` when the CLI reads its own config and nothing is imported. |
| `login.command`, `login.status`, `login.token` | argv arrays of plain words, never shell strings. They run with `shell: false` (Windows `.cmd` shims through `cmd.exe` with each word quoted). `status` must exit 0 when logged in. `token` must print only the token. |
| `paths` | Per platform (`win32`, `darwin`, `linux`). Templates only: `~`, `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%`, `$HOME`, `$XDG_*` or another `$VAR` (skipped when unset). |
| `extract` | Where a token sits in a file. `format`: `json` (with `pointer`, an RFC 6901 JSON pointer, or a dotted `key`), `ini` (`key = value`, also TOML and `.npmrc`), `yaml-line` (`key: value`), `netrc` (`key` is the machine name), or `text` (the whole file). |
| `importable` / `tokenImportable` | `true` only for real API keys or tokens meant for scripts. Sign-in session tokens (subscription OAuth, refresh tokens, editor tokens, base64 passwords) must be `false`: they are detected, never copied. |
| `defaultWindow` | `unit`: `minute`, `hour`, `day`, `week`, `month`, `5h` or `rolling`. `limit: 0` means unknown. Take it from the official docs; do not guess. |
| `notes` | Required. Name the credential source and anything unusual (keyring storage, expiry, detect-only reasons). |

### Tests for a new adapter

1. Add the provider to the required list in `test/account-providers.test.mjs` when it is a CLI.
2. If it has an `extract` rule, add a case to the extraction test with a fake file in the format it uses.
3. If it has a `token` command, extend `test/helpers/fake-cli.mjs` with a fake executable for it, then assert that `discover` reports `tokenAvailable: true` and that `--import` writes the value to the test `.env` without printing it.
4. Run `npm test`, `npm run sync` and `npm run plugin:test`.

Tests never touch your real `~/.free-api-hub`, `.env` or browser: `test/helpers/isolate.mjs` points `FREEEAPI_HOME`, `HUB_ENV_FILE` and `HUB_NO_OPEN` at a temporary folder, and `fake-cli.mjs` builds a fake `PATH` and home folder.

## Generated files

`npm run sync` writes `plugin/data/*`, `plugin/src/lib/*`, `plugin/mcp/lib/*` and `plugin/mcp/server.mjs` from the canonical sources. Never edit them by hand.
