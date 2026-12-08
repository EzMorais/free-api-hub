# Accounts, credential paths and quota timers

Free API Hub can hold several accounts per provider. Each account has its own credential, its own quota window and its own reset timer. The hub reads the logins that known CLIs already keep on your machine, so you do not have to sign in again. When one account runs out, the hub moves to the next ready one.

The pool is for accounts you are entitled to use, for example a personal and a work account, separate projects or organizations, or a paid key next to a free one. Many providers' terms forbid creating extra free accounts to get past a free-tier limit. The hub does not create accounts or generate sign-up identities, and you should not use rotation to get around a provider's terms.

## Concepts

| Term | Meaning |
| --- | --- |
| Provider | An entry in `catalog/account-providers.json`: a CLI (`gh`, `codex`, `hf` …), an API-key service from the catalog (Groq, OpenRouter …) or an OAuth token (Google Calendar). Public data, no secrets. |
| Account | One profile for one provider in `~/.free-api-hub/accounts.json`: a label, a credential reference, a quota window and timers. |
| Credential reference | Where the secret lives. `env`: a variable in the CLI `.env` or the process environment. `orca`: an Orca plugin secret (written by the panel). `cli`: the CLI's own login. `none`: nothing yet. The store never holds a secret value. |
| Active account | The account a provider uses now. `account next` and `account auto` change it. |
| Status | Computed on every read, never stored: `ready`, `exhausted`, `cooldown`, `login-required`, `panel-only`, `disabled`. |

## Account store

Path: `~/.free-api-hub/accounts.json`. Set `FREEEAPI_HOME` (or `HUB_HOME`) to move the folder. The file is written atomically (temp file, then rename) with mode `0600` on POSIX, and the folder is created when needed.

```json
{
  "version": 1,
  "active": { "groq": "groq-work" },
  "accounts": [
    {
      "id": "groq-work",
      "provider": "groq",
      "label": "Work",
      "kind": "api-key",
      "envKey": "GROQ_API_KEY",
      "credential": { "type": "env", "ref": "GROQ_API_KEY" },
      "window": { "unit": "day", "limit": 1000, "used": 0, "tokens": 0, "startedAt": null, "resetAt": null, "cooldownUntil": null },
      "disabled": false,
      "loginRequired": false,
      "createdAt": "2026-12-08T00:00:00.000Z",
      "lastUsedAt": null,
      "notes": ""
    }
  ]
}
```

Env keys are unique per account. The first account of a provider gets the provider's key (`GROQ_API_KEY`); later accounts get `GROQ_API_KEY_2`, `GROQ_API_KEY_3` and so on. A provider without an env key gets `PROVIDER_API_KEY` when it needs one. The hub never gives one account another account's key, and it refuses an `--env-key` that is already taken.

`saveAccounts` refuses a store that looks like it holds a secret: a credential reference must be an env var name or a CLI name, and known token prefixes (`sk-`, `ghp_`, `gho_`, `github_pat_`, `hf_`, `gsk_`, `AIza`, `xoxb-`) are rejected anywhere in a profile.

## Windows, timers and status

| `window.unit` | Window |
| --- | --- |
| `minute`, `hour`, `day`, `week`, `5h` | Fixed length from the first use. |
| `month` | One calendar month (UTC) from the first use; Jan 31 resets on the last day of February. |
| `rolling` | No fixed end. Only a provider-reported reset (`--reset-in`) or a cooldown frees it. |

- The first `account mark` in a fixed window sets `startedAt` and `resetAt`. Later marks add to `used` and do not move the timer.
- `limit: 0` means unknown or unlimited: the account is never `exhausted`, but its timers still run.
- On every read, a window whose `resetAt` has passed starts over: `used` and `tokens` go to 0, `startedAt` and `resetAt` to null. A passed `cooldownUntil` is cleared.
- `--reset-in <duration>` replaces `resetAt` with the reset the provider reported (for example from a `Retry-After` or `x-ratelimit-reset` header).
- `--cooldown <duration>` pauses the account, for example after HTTP 429. While it runs the status is `cooldown`, whatever the usage.

Status order: `disabled`, then `login-required` (pending sign-up, no credential, or a key this surface should see but does not), then `panel-only` (CLI and MCP only: the key is only in Orca secrets, see [Who sees which credential](#who-sees-which-credential)), then `cooldown`, then `exhausted` (`limit > 0` and `used >= limit` before `resetAt`), else `ready`.

Durations: `90s`, `15m`, `2h`, `1d`, `1w`, `2h30m`; a bare number is seconds. Text output shows human durations (`2h 13m`); `--json` adds ISO times (`resetAt`, `cooldownUntil`) and `resetInMs`.

## Rotation

`account next <provider>` picks among ready accounts: never used first, then the oldest `lastUsedAt`, then the lowest usage ratio, then the earliest reset. It skips the active account when another one is ready, so it really moves on, and makes the chosen one active. `--keep-active` keeps a ready active account instead.

`account auto <provider>` keeps the active account while it is ready and otherwise switches to `next`. When nothing is ready, both exit 1 and say when the next account frees up.

```sh
node cli/hub.mjs account add groq --key "$WORK_KEY" --label Work --window day --limit 1000
node cli/hub.mjs account add groq --key "$SIDE_KEY" --label Side --window day --limit 1000
node cli/hub.mjs account mark groq-work --used 1000          # quota used up
node cli/hub.mjs account auto groq                           # switches to groq-side
eval "$(node cli/hub.mjs account env groq --shell)"          # export GROQ_API_KEY=<groq-side's key>
node cli/hub.mjs account mark groq-side --cooldown 60s       # got HTTP 429
node cli/hub.mjs account next groq --json                    # no ready account until a reset
```

`account env <provider> --shell` exports the active account's value under the provider's own name (`GROQ_API_KEY`), so a tool that reads `GROQ_API_KEY` always gets the active account. On PowerShell it prints `$env:GROQ_API_KEY='…'`. Without `--shell` it reports only whether the key is configured.

## Automatic selection

`pick` (CLI), `free_apis_pick` (MCP) and the panel's *Pick* use the account pool through the shared library:

- A keyed API is ready when its env key is set or any of its accounts is ready. Providers link to APIs through `apiIds` in the registry.
- The account that would be used (the active one when ready, else the least used ready one) decides the bonus: +25 minus up to 10 for its usage ratio.
- When every account is blocked, the skip reason names their statuses and up to three env keys: `no ready account (exhausted) · missing GROQ_API_KEY, GROQ_API_KEY_2`.
- `--json` adds `account: { id, label, resetAt }` when an account made the API ready, and `accounts: [{ id, status, resetAt }]` for keyed APIs that have accounts.
- Accounts never cancel a fresh failed probe, and stale probes are still not scored.
- Without an account store, selection is exactly what it was before.

### Who sees which credential

Every surface uses one rule, `credentialAvailability` in `lib/accounts.mjs`, but each surface sees different stores:

| Credential type | CLI and MCP server (see `.env` plus the process environment, and CLI logins) | Plugin panel (sees Orca's encrypted plugin secrets) |
| --- | --- | --- |
| `env` | Available while its env key is set. Otherwise `login-required`. | Shown by its timers; the panel cannot read `.env`, so the credential reads `.env KEY (CLI/MCP)`. |
| `cli` | Available; the CLI keeps its own login (`account discover` checks it). | Same. |
| `orca` | **`panel-only`**: listed, never picked by `pick`, `account next`/`auto`, `free_apis_pick` or `free_apis_account_next`. It becomes available as soon as the same env key is also set in `.env` or the environment. | Available while `orca.secrets.get(envKey)` returns a value; otherwise `login-required`. |
| `none` | Never available (`login-required`). | Same. |

So a key you saved only in the panel is not auto-selected by the CLI or MCP until you also put it in `.env`. `account use` can still make a `panel-only` account active on purpose, and warns that the CLI cannot use it. `account next` and `free_apis_account_next` list such accounts under `unavailable` with `status: "panel-only"` and `store: "orca"`; `pick` names the status in the skip reason (`no ready account (panel-only) · missing GROQ_API_KEY`). Every described account carries `availability: { available, credential, source | reason, store? }`, never a value.

## Credential paths and known CLIs

`node cli/hub.mjs account paths [provider]` prints this table for your machine, with each path resolved and marked as present or missing. Templates resolve `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%`, `~`, `$HOME` and `$XDG_*`; a template whose variable is unset is skipped.

| Provider | CLI | Windows | macOS / Linux | Token source | Env key |
| --- | --- | --- | --- | --- | --- |
| github | `gh` | `%APPDATA%\GitHub CLI\hosts.yml` | `~/.config/gh/hosts.yml` | `gh auth token` (works with the OS keyring); `oauth_token` in hosts.yml | `GITHUB_TOKEN` |
| codex | `codex` | `%USERPROFILE%\.codex\auth.json` | `~/.codex/auth.json`, `$CODEX_HOME/auth.json` | `OPENAI_API_KEY` field (importable); `tokens.access_token` (detect only) | `OPENAI_API_KEY` |
| claude | `claude` | `%USERPROFILE%\.claude\.credentials.json` | `~/.claude/.credentials.json` (macOS: Keychain) | `claudeAiOauth.accessToken` (detect only) | `ANTHROPIC_API_KEY` |
| gemini | `gemini` | `%USERPROFILE%\.gemini\oauth_creds.json` | `~/.gemini/oauth_creds.json` | `access_token` (detect only) | `GEMINI_API_KEY` |
| opencode | `opencode` | `%USERPROFILE%\.local\share\opencode\auth.json` | `~/.local/share/opencode/auth.json` | `openrouter.key` (importable); `opencode auth list` | `OPENROUTER_API_KEY` |
| copilot | `gh` | `%LOCALAPPDATA%\github-copilot\apps.json` | `~/.config/github-copilot/apps.json` | editor OAuth tokens (detect only) | `GITHUB_TOKEN` |
| huggingface | `hf` | `%USERPROFILE%\.cache\huggingface\token` | `~/.cache/huggingface/token`, `$HF_HOME/token` | whole file (importable) | `HF_TOKEN` |
| npm | `npm` | `%USERPROFILE%\.npmrc` | `~/.npmrc` | `//registry.npmjs.org/:_authToken` (importable) | `NPM_TOKEN` |
| docker | `docker` | `%USERPROFILE%\.docker\config.json` | `~/.docker/config.json` | `auths` entry, base64 user:password (detect only) | `DOCKERHUB_TOKEN` |
| gcloud | `gcloud` | `%APPDATA%\gcloud\application_default_credentials.json` | `~/.config/gcloud/application_default_credentials.json` | `gcloud auth print-access-token` (one-hour OAuth token, detect only) | `GOOGLE_CLOUD_API_KEY` |
| azure | `az` | `%USERPROFILE%\.azure\msal_token_cache.json` | `~/.azure/msal_token_cache.json` | `az account get-access-token` (about one hour, importable) | `AZURE_ACCESS_TOKEN` |
| aws | `aws` | `%USERPROFILE%\.aws\credentials`, `config` | `~/.aws/credentials`, `config` | SDKs read the files directly | none |
| cloudflare | `wrangler` | `%USERPROFILE%\.wrangler\config\default.toml` | `~/.wrangler/config/default.toml` | Wrangler `oauth_token` (detect only); create an API token for the API | `CLOUDFLARE_API_TOKEN` |
| vercel | `vercel` | `%APPDATA%\com.vercel.cli\auth.json` | `~/Library/Application Support/com.vercel.cli/auth.json`, `~/.local/share/com.vercel.cli/auth.json` | CLI reads it itself | none |
| netlify | `netlify` | `%APPDATA%\netlify\Config\config.json` | `~/.config/netlify/config.json` | CLI reads it itself | none |
| supabase | `supabase` | `%USERPROFILE%\.supabase\access-token` | `~/.supabase/access-token` | CLI reads it itself | none |
| fly | `flyctl` | `%USERPROFILE%\.fly\config.yml` | `~/.fly/config.yml` | `flyctl auth token` | none |
| railway | `railway` | `%USERPROFILE%\.railway\config.json` | `~/.railway/config.json` | CLI reads it itself | none |
| heroku | `heroku` | `%USERPROFILE%\_netrc` | `~/.netrc` | `heroku auth:token`; netrc `api.heroku.com` | none |

The registry also has one `api-key` (or `oauth`) provider for every keyed API in `catalog/apis.json` that no CLI covers: Groq, OpenRouter, Cerebras, Mistral, NVIDIA, SambaNova, Cohere, Google AI Studio, Cloudflare Workers AI, Stack Exchange, GIPHY, NASA, Pexels, Unsplash, Geoapify, OpenWeather, Libraries.io, Alpha Vantage, CoinGecko, DeepL, Google Cloud Vision, Perspective, Brevo, Resend, Telegram, Google Calendar (OAuth), Notion and Todoist. Their `signupUrl`, `envKey` and `auth` come from the catalog. Their `defaultWindow` is parsed from the catalog's free-tier limits only where the unit is clear (Pexels 200/hour, Unsplash 50/hour, Geoapify 3,000/day, OpenWeather 1,000/day, Alpha Vantage 25/day, CoinGecko 30/minute, Brevo 300/day, Resend 3,000/month, DeepL 500,000 characters/month, Cloud Vision 1,000 units/month, Workers AI 10,000 Neurons/day). Everything else is `{ "unit": "month", "limit": 0 }` with a note.

### Detect-only credentials

Sign-in session tokens are detected but never copied into `.env`: Claude Code's `claudeAiOauth`, Codex's ChatGPT `tokens.access_token`, Gemini CLI OAuth, Copilot editor tokens, Wrangler OAuth, Docker `auths` and cloud refresh-token caches. They are not API keys, most expire, and a plain-text copy widens who can read them. `discover` reports them as `credentialFound: true, tokenAvailable: false`. Create a real API key for those providers and add it with `account add <provider> --key`.

## Sign-up and login flows

| Command | What happens |
| --- | --- |
| `account discover [--import] [--force]` | Checks every provider: CLI installed (PATH scan), logged in (status command, 5 s timeout), credential files, token available. `--import` writes importable tokens to `.env` under their env key, keeps every other line, updates an existing key in place and prints only counts. Existing keys are kept unless `--force`. |
| `account add <provider> --key <value>` | API-key provider: stores the key in `.env` under the account's env key and creates an `env` profile. |
| `account add <provider> --login` | CLI provider: runs the CLI login (inherited terminal, no shell) and creates a `cli` profile; `--import` then copies an importable token. API-key provider: asks for the key with hidden input. |
| `account add <provider> --signup` / `account signup <provider>` | Opens the provider's sign-up page with the platform opener (`rundll32 url.dll`, `open`, `xdg-open`), prints the URL, and creates a pending `login-required` profile. It does not create accounts, generate e-mail aliases or passwords. |
| `account login <provider> [--import] [--key]` | CLI provider: runs its login, then re-checks status. Others: opens the sign-up page and asks for the key with hidden input (`--key` for automation). |

Login commands are argv arrays from the registry (validated to plain words) and run with `shell: false`. Windows `.cmd` shims run through `cmd.exe` with each word quoted.

## Orca plugin

The **Accounts** tab (after Keys) lists each account with its provider, status, usage, reset countdown and credential. Select one to *Use* it, *Mark used*, *Reset* it, or rotate with *Next ready*, which shows the env key to export and when it resets. *Login info* shows the CLI login command (with *Copy login command*) and the sign-up link; the panel never runs commands. *Add an account* stores an API key in Orca's encrypted plugin secrets (`credential.type: "orca"`); CLI accounts are shown as `CLI gh` and the panel never claims to store their key. *Refresh* re-reads the file. The worker uses the same library and the same `accounts.json`.

## MCP tools

| Tool | Input | Returns |
| --- | --- | --- |
| `free_apis_accounts` | `{ provider? }` | `{ file, summary, accounts }` with status and timers |
| `free_apis_account_next` | `{ provider }` | the next ready account (now active), `envKey`, `exportAs`, `resetAt`; with none ready, `nextReadyIn` and `unavailable` (panel-only accounts) |
| `free_apis_account_mark` | `{ account, used?, tokens?, resetInSeconds?, cooldownSeconds? }` | the updated account |
| `free_apis_account_paths` | `{ provider? }` | credential paths, installed/exists flags, login commands |

No tool returns a secret value.

## Security trade-offs

- `accounts.json` holds references only, but it names your accounts and providers; it is `0600` on POSIX. On Windows it inherits your profile folder's permissions.
- `--import` and `account add --key` write plain-text values to `.env`. That is the CLI's existing model; keep `.env` out of version control (it is git-ignored) and prefer the panel (Orca secrets, OS key store) when you only use the plugin.
- `account env --shell` and `account auto --env` print a key to standard output on purpose, for `eval`. Do not run them where output is logged.
- The hub runs your CLIs' status and token commands (`gh auth status`, `gh auth token`) only from `discover`, `login` and `--import`, with a timeout and no shell.
- Status and token output is never printed; `discover` returns booleans.

## Limitations

- Sign-up cannot be automated: captchas, e-mail verification, phone checks and OAuth consent need a person. The hub opens the page and waits for you to add the key.
- OAuth device-flow and browser logins (`gh auth login --web`, `az login`, `wrangler login`) need an interactive terminal; `account login` refuses to start without one.
- Usage is what you record (`account mark`, `free_apis_account_mark`, the panel). The hub does not watch your API traffic, so counts drift unless the caller marks each use or passes the provider's reported reset.
- Imported short-lived tokens (Azure access tokens, `gh` tokens revoked later) expire; re-import when a call fails with 401.
- Each surface sees only its own stores (see [Who sees which credential](#who-sees-which-credential)): a key saved only in Orca secrets is `panel-only` for the CLI and MCP, and the panel shows `.env` accounts by their timers without reading `.env`.
