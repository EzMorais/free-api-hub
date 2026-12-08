// `hub account …` commands: account pool, credential paths, logins and quota timers.
// Token values are never printed except by `account env --shell` / `account auto --env`,
// which exist to hand the active key to a shell.
import readline from 'node:readline'
import { Writable } from 'node:stream'
import {
  accountsFile, addAccount, describeAccount, findAccount, humanDuration, listAccounts, loadAccounts, markUsed,
  nextAccount, parseDuration, removeAccount, resetAccount, saveAccounts, setActive, statusOf, summarizeAccounts, WINDOW_UNITS
} from '../lib/accounts.mjs'
import { discoverProviders, findProvider, importProviderToken, loadProviderRegistry, openUrl, runLogin, upsertEnvFile } from '../lib/account-providers.mjs'
import { envFilePath, readEnv } from '../lib/env.mjs'
import { table } from '../lib/format.mjs'

export const accountHelp = `  account paths [provider] [--json]
  account discover [--import] [--force] [--json]
  account add <provider> [--label <label>] [--key <value>] [--env-key <VAR>] [--window <unit>] [--limit <n>] [--login] [--signup] [--import] [--json]
  account signup <provider> [--label <label>] [--json]
  account login <provider> [--import] [--key <value>] [--json]
  account list [provider] [--json]
  account status [--json]
  account use <provider> <account>
  account next <provider> [--keep-active] [--json]
  account auto <provider> [--env] [--json]
  account mark <account> [--used <n>] [--tokens <n>] [--reset-in <duration>] [--cooldown <duration>] [--json]
  account reset <account> [--json]
  account env <provider> [--shell] [--json]
  account remove <account> --yes`

const yesNo = (value) => (value === true ? 'yes' : value === false ? 'no' : '?')

export async function runAccount({ positional, options, root, output, UsageError }) {
  const sub = positional[0]
  const rest = positional.slice(1)
  const file = accountsFile()
  const envFile = envFilePath(root)
  const json = Boolean(options.json)
  const now = Date.now()
  const env = await readEnv(root)
  // The CLI sees .env plus the process env and CLI logins, never Orca's plugin secrets.
  const credentials = { env }
  const describe = (account, store) => describeAccount(account, store, { now, credentials })
  const panelOnlyHint = (account) => `${account.id} keeps its key in Orca secrets, which only the plugin panel can read; add ${account.envKey} to .env (or the environment) to use it from the CLI and MCP`
  const provider = async (id) => {
    if (!id) throw new UsageError(`account ${sub} requires a provider (see: account paths)`)
    const found = await findProvider(id)
    if (!found) {
      const ids = (await loadProviderRegistry()).providers.map((item) => item.id)
      throw new UsageError(`Unknown provider: ${id}; use one of ${ids.join(', ')}`)
    }
    return found
  }
  const accountArg = (store, id) => {
    if (!id) throw new UsageError(`account ${sub} requires an account id (see: account list)`)
    const account = findAccount(store, id)
    if (!account) throw new Error(`Unknown account: ${id}`)
    return account
  }
  const timer = (item) => (item.resetInMs === null ? '—' : `${item.status === 'cooldown' ? 'cooldown ' : ''}${item.resetIn}`)
  const accountRows = (items) => table(items.map((item) => ({
    id: `${item.active ? '* ' : '  '}${item.id}`, provider: item.provider, label: item.label, status: item.status,
    credential: item.credential.type === 'cli' ? `CLI ${item.credential.ref}` : item.credential.type === 'orca' ? `Orca ${item.envKey}` : item.envKey ? `.env ${item.envKey}` : item.credential.type,
    usage: item.usage, reset: timer(item), last: item.lastUsedAt ? `${humanDuration(now - Date.parse(item.lastUsedAt))} ago` : 'never'
  })), [{ key: 'id', label: 'Account' }, { key: 'provider', label: 'Provider' }, { key: 'label', label: 'Label' }, { key: 'status', label: 'Status' }, { key: 'credential', label: 'Credential' }, { key: 'usage', label: 'Used' }, { key: 'reset', label: 'Resets in' }, { key: 'last', label: 'Last used' }])

  if (!sub || sub === 'help') return output(`Account commands:\n${accountHelp}`)

  if (sub === 'paths' || sub === 'discover') {
    if (rest[0]) await provider(rest[0])
    const discovering = sub === 'discover'
    const found = await discoverProviders({ ids: rest[0] ? [rest[0]] : undefined, runStatus: discovering, runToken: discovering })
    let imports = null
    if (discovering && options.import) {
      const registry = await loadProviderRegistry()
      imports = []
      for (const item of found) {
        const record = registry.providers.find((entry) => entry.id === item.id)
        if (!record.envKey || !(record.extract?.some((spec) => spec.importable) || record.tokenImportable)) continue
        imports.push(await importProviderToken(record, { envFile, force: Boolean(options.force), currentEnv: env }))
      }
    }
    if (json) return output(imports ? { providers: found, imports, imported: imports.filter((item) => item.status === 'imported').length, skipped: imports.filter((item) => item.status !== 'imported').length } : found, true)
    const rows = found.map((item) => ({
      provider: item.id, kind: item.kind,
      cli: item.cli ? `${item.cli} (${item.installed ? 'installed' : 'missing'})` : '—',
      paths: item.paths.map((entry) => `${entry.exists ? '[x]' : '[ ]'} ${entry.resolved ?? `${entry.template} (unset)`}`).join(' | ') || '—',
      ...(discovering ? { loggedIn: yesNo(item.loggedIn), token: item.tokenAvailable ? 'available' : item.credentialFound ? 'detected (not importable)' : 'none' } : { login: item.login ? item.login.join(' ') : '—', source: item.tokenSource }),
      envKey: item.envKey ?? '—'
    }))
    const columns = discovering
      ? [{ key: 'provider', label: 'Provider' }, { key: 'kind', label: 'Kind' }, { key: 'cli', label: 'CLI' }, { key: 'loggedIn', label: 'Logged in' }, { key: 'token', label: 'Token' }, { key: 'envKey', label: 'Env key' }, { key: 'paths', label: 'Credential paths' }]
      : [{ key: 'provider', label: 'Provider' }, { key: 'kind', label: 'Kind' }, { key: 'cli', label: 'CLI' }, { key: 'paths', label: 'Credential paths' }, { key: 'login', label: 'Login' }, { key: 'source', label: 'Token source' }, { key: 'envKey', label: 'Env key' }]
    const summary = imports ? `\n\nImported ${imports.filter((item) => item.status === 'imported').length}, skipped ${imports.filter((item) => item.status !== 'imported').length} (values are written to .env, never printed).${imports.map((item) => `\n  ${item.provider}: ${item.status}${item.envKey ? ` ${item.envKey}` : ''}${item.reason ? ` — ${item.reason}` : ''}`).join('')}` : ''
    return output(`${table(rows, columns)}${summary}`)
  }

  if (sub === 'list' || sub === 'status') {
    if (sub === 'list' && rest[0]) await provider(rest[0])
    const store = await loadAccounts({ file, now })
    const items = listAccounts(store, sub === 'list' ? rest[0] : undefined).map((account) => describe(account, store))
    if (sub === 'status') {
      const summary = summarizeAccounts(store, { now, credentials })
      if (json) return output({ file, ...summary, accounts: items }, true)
      if (!items.length) return output(`No accounts yet (${file}). Add one: account add <provider> --key <value>, or account discover.`)
      return output(`${summary.total} accounts: ${summary.ready} ready, ${summary.exhausted} exhausted, ${summary.cooldown} cooldown, ${summary['login-required']} need login, ${summary['panel-only']} panel-only, ${summary.disabled} disabled${summary.nextResetIn ? ` · next reset in ${summary.nextResetIn}` : ''}\n\n${accountRows(items)}`)
    }
    if (json) return output(items, true)
    const panelNote = items.some((item) => item.status === 'panel-only') ? '\npanel-only = key only in Orca secrets; the CLI and MCP skip it until the key is also in .env.' : ''
    return output(items.length ? `${accountRows(items)}\n\n* = active. Store: ${file}${panelNote}` :`No accounts${rest[0] ? ` for ${rest[0]}` : ''} (${file}).`)
  }

  if (sub === 'add' || sub === 'signup') {
    const record = await provider(rest[0])
    const store = await loadAccounts({ file, now })
    if (options.window && !WINDOW_UNITS.includes(options.window)) throw new UsageError(`--window must be one of ${WINDOW_UNITS.join(', ')}`)
    const limit = options.limit === undefined ? undefined : Number(options.limit)
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new UsageError('--limit must be an integer >= 0 (0 = unknown/unlimited)')
    const pending = sub === 'signup' || (options.signup && !options.key)
    const cliProvider = record.kind === 'cli'
    if (sub === 'add' && !cliProvider && !options.key && !options.login && !options.signup) throw new UsageError(`account add ${record.id} needs --key <value> (or --login / --signup)`)
    let key = options.key
    if (sub === 'add' && !cliProvider && options.login && !key) key = await promptHidden(`${record.name} API key (input hidden): `, UsageError)
    let opened = null
    if (pending || options.signup) opened = record.signupUrl ? { url: record.signupUrl, opened: openUrl(record.signupUrl) } : null
    let discovered = null
    if (cliProvider && options.login && sub === 'add') discovered = (await runLogin(record)).discovered
    const account = addAccount(store, record, {
      label: options.label, envKey: options['env-key'], window: { unit: options.window, limit }, now,
      credentialType: cliProvider ? 'cli' : 'env',
      loginRequired: pending && !key ? true : cliProvider ? discovered?.loggedIn === false : false,
      notes: pending && !key ? `Pending sign-up${record.signupUrl ? ` at ${record.signupUrl}` : ''}; finish it, then run account login ${record.id} --key <value>.` : ''
    })
    let imported = null
    if (key) { await upsertEnvFile(envFile, account.envKey, key); env[account.envKey] = key }
    else if (cliProvider && options.import && account.envKey) imported = await importProviderToken(record, { envFile, envKey: account.envKey, force: true })
    await saveAccounts(store, { file })
    const result = { account: describe(account, store), stored: key ? `.env ${account.envKey}` : imported?.status === 'imported' ? `.env ${account.envKey} (imported)` : cliProvider ? `CLI ${record.cli}` : 'nothing yet', signup: opened, imported: imported && { status: imported.status, reason: imported.reason ?? null } }
    if (json) return output(result, true)
    const lines = [`Added ${account.id} (${account.label}) for ${record.name}: ${result.account.status}.`, `Credential: ${result.stored}.`]
    if (opened) lines.push(`Sign-up page: ${opened.url}${opened.opened ? ' (opened in your browser)' : ''}`)
    if (imported && imported.status !== 'imported') lines.push(`Token import: ${imported.status}${imported.reason ? ` — ${imported.reason}` : ''}`)
    if (result.account.status === 'login-required') lines.push(`Next: account login ${record.id}${cliProvider ? '' : ' --key <value>'}`)
    return output(lines.join('\n'))
  }

  if (sub === 'login') {
    const record = await provider(rest[0])
    const store = await loadAccounts({ file, now })
    let account = store.accounts.find((item) => item.id === store.active[record.id]) ?? listAccounts(store, record.id)[0]
    if (!account) account = addAccount(store, record, { now, credentialType: record.kind === 'cli' ? 'cli' : 'env' })
    let message
    let imported = null
    if (record.kind === 'cli' && record.login?.command) {
      if (!process.stdin.isTTY) throw new UsageError(`account login ${record.id} runs "${record.login.command.join(' ')}" interactively; run it in a terminal`)
      const { ok, error, discovered } = await runLogin(record)
      account.loginRequired = discovered.loggedIn === false || (!ok && discovered.loggedIn !== true)
      if (options.import && account.envKey) imported = await importProviderToken(record, { envFile, envKey: account.envKey, force: true })
      message = ok ? `Logged in with ${record.login.command.join(' ')}.` : `Login did not finish (${error}).`
    } else {
      if (record.signupUrl && !options.key) { openUrl(record.signupUrl); process.stderr.write(`Opened ${record.signupUrl}. Create an API key there.\n`) }
      const key = options.key ?? await promptHidden(`${record.name} API key for ${account.envKey} (input hidden): `, UsageError)
      if (!key?.trim()) throw new UsageError('No key entered')
      await upsertEnvFile(envFile, account.envKey, key.trim())
      env[account.envKey] = key.trim()
      account.credential = { type: 'env', ref: account.envKey }
      account.loginRequired = false
      message = `Saved the key to .env as ${account.envKey} (value not shown).`
    }
    await saveAccounts(store, { file })
    const described = describe(account, store)
    if (json) return output({ account: described, imported: imported && { status: imported.status, reason: imported.reason ?? null } }, true)
    return output(`${message}\n${account.id}: ${described.status}${imported ? `\nToken import: ${imported.status}${imported.reason ? ` — ${imported.reason}` : ''}` : ''}`)
  }

  if (sub === 'use') {
    await provider(rest[0])
    const store = await loadAccounts({ file, now })
    if (!rest[1]) throw new UsageError('account use requires <provider> <account>')
    setActive(store, rest[0], rest[1])
    await saveAccounts(store, { file })
    const described = describe(findAccount(store, rest[1]), store)
    // An explicit choice is allowed, but say when the CLI cannot actually use it.
    const warning = described.status === 'panel-only' ? `Warning: ${panelOnlyHint(described)}.` : null
    if (warning && !json) process.stderr.write(`${warning}\n`)
    return output(json ? { ...described, warning } : `Active ${rest[0]} account: ${rest[1]} (${described.status}).`, json)
  }

  if (sub === 'next' || sub === 'auto') {
    const record = await provider(rest[0])
    const store = await loadAccounts({ file, now })
    if (!listAccounts(store, record.id).length) throw new Error(`No ${record.id} accounts; add one with account add ${record.id}`)
    const active = findAccount(store, store.active[record.id])
    const keep = sub === 'auto' || options['keep-active']
    const activeReady = active && statusOf(active, { now, credentials }) === 'ready'
    const chosen = keep && activeReady ? active : nextAccount(store, record.id, { now, keepActive: Boolean(keep), credentials })
    if (chosen) store.active[record.id] = chosen.id
    await saveAccounts(store, { file })
    const described = chosen ? describe(chosen, store) : null
    const waiting = listAccounts(store, record.id).map((account) => describe(account, store)).filter((item) => item.resetInMs !== null).sort((a, b) => a.resetInMs - b.resetInMs)[0] ?? null
    const panelOnly = listAccounts(store, record.id).map((account) => describe(account, store)).filter((item) => item.status === 'panel-only')
    const result ={ provider: record.id, switched: Boolean(chosen) && chosen.id !== active?.id, account: described && { id: described.id, label: described.label, status: described.status, envKey: described.envKey, resetAt: described.window.resetAt, resetIn: described.resetIn }, nextReadyAt: chosen ? null : waiting?.window.cooldownUntil ?? waiting?.window.resetAt ?? null, nextReadyIn: chosen ? null : waiting?.resetIn ?? null, unavailable: panelOnly.map((item) => ({ id: item.id, status: item.status, envKey: item.envKey, store: 'orca' })) }
    if (!chosen) process.exitCode = 1
    if (json) return output(result, true)
    if (!chosen) return output(`No ready ${record.id} account.${waiting ? ` The next one frees up in ${waiting.resetIn} (${waiting.id}).` : ''}${panelOnly.map((item) => `\n${panelOnlyHint(item)}.`).join('')}`)
    const lines = [`${result.switched ? 'Switched to' : 'Keeping'} ${chosen.id} (${chosen.label}) · ${chosen.envKey ?? `CLI ${chosen.credential.ref}`}${described.resetIn ? ` · resets in ${described.resetIn}` : ''}`]
    if (sub === 'auto' && options.env) lines.push(...shellLines(record, chosen, env, false))
    return output(lines.join('\n'))
  }

  if (sub === 'mark' || sub === 'reset') {
    const store = await loadAccounts({ file, now })
    const account = accountArg(store, rest[0])
    if (sub === 'reset') resetAccount(store, account.id)
    else {
      const num = (name) => {
        if (options[name] === undefined) return undefined
        const value = Number(options[name])
        if (!Number.isFinite(value) || value < 0) throw new UsageError(`--${name} must be a number >= 0`)
        return value
      }
      const duration = (name) => {
        if (options[name] === undefined) return undefined
        const value = parseDuration(options[name])
        if (value === null) throw new UsageError(`--${name} must be a duration such as 90s, 15m, 2h or 1d`)
        return value
      }
      markUsed(store, account.id, { used: num('used') ?? 1, tokens: num('tokens') ?? 0, resetIn: duration('reset-in'), cooldown: duration('cooldown'), now })
    }
    await saveAccounts(store, { file })
    const described = describe(findAccount(store, account.id), store)
    if (json) return output(described, true)
    return output(`${described.id}: ${described.status} · used ${described.usage}${described.resetIn ? ` · ${described.status === 'cooldown' ? 'cooldown ends' : 'resets'} in ${described.resetIn} (${described.status === 'cooldown' ? described.window.cooldownUntil : described.window.resetAt})` : ''}`)
  }

  if (sub === 'env') {
    const record = await provider(rest[0])
    const store = await loadAccounts({ file, now })
    const account = findAccount(store, store.active[record.id])
    if (!account) throw new Error(`No active ${record.id} account; add one with account add ${record.id}`)
    const configured = Boolean(account.envKey && String(env[account.envKey] ?? '').trim())
    const target = record.envKey ?? account.envKey
    if (options.shell) {
      if (!configured) throw new Error(`${account.envKey ?? 'This account'} has no value in .env or the environment${account.credential.type === 'orca' ? ' (Orca secrets are only readable inside Orca)' : ''}`)
      return output(shellLines(record, account, env, true).join('\n'))
    }
    const result = { provider: record.id, account: account.id, envKey: target, accountEnvKey: account.envKey, credential: account.credential.type, configured }
    return output(json ? result : `${record.id}: ${account.id} → ${target}${account.envKey !== target ? ` (from ${account.envKey})` : ''} · ${configured ? 'configured' : 'not configured'}`, json)
  }

  if (sub === 'remove') {
    const store = await loadAccounts({ file, now })
    const account = accountArg(store, rest[0])
    if (!options.yes) throw new UsageError(`account remove ${account.id} deletes the profile (not the .env line); pass --yes to confirm`)
    removeAccount(store, account.id)
    await saveAccounts(store, { file })
    return output(json ? { removed: account.id } : `Removed ${account.id}.${account.envKey ? ` ${account.envKey} stays in .env; delete it there if you no longer need it.` : ''}`, json)
  }

  throw new UsageError(`Unknown account command: ${sub}\n${accountHelp}`)
}

// The active key exported under the provider's canonical name, so tools that read
// GROQ_API_KEY use whichever account is active (GROQ_API_KEY_2 …).
function shellLines(record, account, env, shell) {
  const target = record.envKey ?? account.envKey
  const value = String(env[account.envKey] ?? '')
  if (!target || !value) return []
  const powershell = process.platform === 'win32' && !process.env.SHELL && Boolean(process.env.PSModulePath)
  if (!shell) return [`${target}=${value}`]
  return powershell ? [`$env:${target}='${value.replace(/'/g, "''")}'`] : [`export ${target}='${value.replace(/'/g, "'\\''")}'`]
}

// Reads a secret from the terminal without echoing it.
async function promptHidden(question, UsageError) {
  if (!process.stdin.isTTY) throw new UsageError('No terminal to type the key into; pass --key <value>')
  const muted = new Writable({ write(_chunk, _encoding, done) { done() } })
  process.stderr.write(question)
  const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true })
  const answer = await new Promise((resolve) => rl.question('', resolve))
  rl.close()
  process.stderr.write('\n')
  return answer
}
