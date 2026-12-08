// Account provider registry: where known CLIs keep their credentials, how to log in, and how
// to read a token without asking for a new login. The registry is public data (no secrets,
// no machine paths); this module resolves it for the current OS and user.
//
// Token values never leave this module except through providerToken() (used by import and
// by `account env --shell`); every listing reports only `tokenAvailable: true|false`.
import { readFile, writeFile, rename, stat, mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { accountsByApi, accountsFile, loadAccounts, SECRET_PATTERN } from './accounts.mjs'

const REGISTRY_FILE = new URL('../catalog/account-providers.json', import.meta.url)
export const PROVIDER_KINDS = ['api-key', 'cli', 'oauth']
export const PLATFORMS = ['win32', 'darwin', 'linux']
const EXTRACT_FORMATS = ['json', 'ini', 'yaml-line', 'netrc', 'text']
// Registry argv tokens are plain words: no shell metacharacters can reach cmd.exe.
const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/
const ENV_KEY = /^[A-Z][A-Z0-9_]*$/
const WINDOW_UNITS = ['minute', 'hour', 'day', 'week', 'month', '5h', 'rolling']

let cached
export async function loadProviderRegistry({ file } = {}) {
  if (!file && cached) return cached
  const source = file ?? REGISTRY_FILE
  let data
  try { data = JSON.parse((await readFile(source, 'utf8')).replace(/^﻿/, '')) }
  catch (error) { throw new Error(`Could not load the account provider registry ${source instanceof URL ? fileURLToPath(source) : source}: ${error.message}`) }
  const { valid, errors } = validateProviderRegistry(data)
  if (!valid) throw new Error(`Invalid account provider registry: ${errors.slice(0, 5).join('; ')}`)
  if (!file) cached = data
  return data
}

export function validateProviderRegistry(data, apiIds = null) {
  const errors = []
  if (data?.version !== 1) errors.push('version must be 1')
  if (!Array.isArray(data?.providers)) return { valid: false, errors: [...errors, 'providers must be an array'] }
  const seen = new Set()
  for (const provider of data.providers) {
    const at = `provider ${provider?.id ?? '(missing id)'}`
    if (typeof provider?.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(provider.id)) errors.push(`${at}: id must be kebab-case`)
    if (seen.has(provider?.id)) errors.push(`${at}: duplicate id`)
    seen.add(provider?.id)
    if (!PROVIDER_KINDS.includes(provider?.kind)) errors.push(`${at}: kind must be one of ${PROVIDER_KINDS.join(', ')}`)
    if (typeof provider?.name !== 'string' || !provider.name) errors.push(`${at}: name is required`)
    if (provider?.envKey !== null && !ENV_KEY.test(provider?.envKey ?? '')) errors.push(`${at}: envKey must be an UPPER_CASE name or null`)
    if (!Array.isArray(provider?.apiIds)) errors.push(`${at}: apiIds must be an array`)
    else if (apiIds) for (const id of provider.apiIds) if (!apiIds.has(id)) errors.push(`${at}: unknown apiId ${id}`)
    if (provider?.signupUrl !== null && !/^https:\/\/[^\s?#]+(?:[?#][^\s]*)?$/.test(provider?.signupUrl ?? '')) errors.push(`${at}: signupUrl must be an https URL or null`)
    if (/[?&](?:token|key|secret|password)=/i.test(provider?.signupUrl ?? '')) errors.push(`${at}: signupUrl must not carry credentials`)
    if (!WINDOW_UNITS.includes(provider?.defaultWindow?.unit) || !Number.isInteger(provider?.defaultWindow?.limit) || provider.defaultWindow.limit < 0) errors.push(`${at}: defaultWindow needs a unit (${WINDOW_UNITS.join(', ')}) and an integer limit >= 0`)
    if (typeof provider?.notes !== 'string' || !provider.notes.trim()) errors.push(`${at}: notes must document the credential source`)
    if (provider?.kind === 'cli') {
      if (typeof provider.cli !== 'string' || !SAFE_ARG.test(provider.cli)) errors.push(`${at}: cli must name the executable`)
      if (!Array.isArray(provider.login?.command) || !provider.login.command.length) errors.push(`${at}: login.command must be a non-empty argv array`)
    }
    for (const name of ['command', 'status', 'token']) {
      const argv = provider?.login?.[name]
      if (argv === undefined || argv === null) continue
      if (!Array.isArray(argv) || !argv.every((arg) => typeof arg === 'string' && SAFE_ARG.test(arg))) errors.push(`${at}: login.${name} must be an argv array of plain words (no shell strings)`)
    }
    for (const [platform, list] of Object.entries(provider?.paths ?? {})) {
      if (!PLATFORMS.includes(platform)) errors.push(`${at}: unknown paths platform ${platform}`)
      if (!Array.isArray(list)) { errors.push(`${at}: paths.${platform} must be an array`); continue }
      for (const template of list) if (!isTemplate(template)) errors.push(`${at}: path ${template} must be a template (~, %VAR%, $HOME or $XDG_*/$VAR), not a machine path`)
    }
    for (const spec of provider?.extract ?? []) {
      if (!isTemplate(spec?.path)) errors.push(`${at}: extract path ${spec?.path} must be a template`)
      if (!EXTRACT_FORMATS.includes(spec?.format)) errors.push(`${at}: extract format must be one of ${EXTRACT_FORMATS.join(', ')}`)
      if (typeof spec?.importable !== 'boolean') errors.push(`${at}: extract.importable must be true or false`)
    }
    if (SECRET_PATTERN.test(JSON.stringify(provider ?? {}))) errors.push(`${at}: looks like it contains a secret`)
  }
  return { valid: errors.length === 0, errors }
}

function isTemplate(value) {
  return typeof value === 'string' && /^(?:~[\\/]|%[A-Z_]+%[\\/]|\$(?:HOME|XDG_[A-Z_]+|[A-Z_]+)[\\/])/.test(value)
}

export async function findProvider(id, options) {
  return (await loadProviderRegistry(options)).providers.find((provider) => provider.id === id) ?? null
}

// ---------- paths ----------

function context({ platform = process.platform, env = process.env, home } = {}) {
  const resolvedHome = home ?? env.HOME ?? env.USERPROFILE ?? os.homedir()
  return { platform, env, home: resolvedHome, path: platform === 'win32' ? path.win32 : path.posix }
}

// Resolves %APPDATA%, %LOCALAPPDATA%, %USERPROFILE% (or any %VAR%), ~, $HOME, ${VAR} and $VAR.
// Returns null when the template names a variable that is not set (for example $CODEX_HOME).
export function resolvePathTemplate(template, options = {}) {
  const ctx = context(options)
  const env = { ...ctx.env, HOME: ctx.home }
  if (ctx.platform === 'win32') {
    env.USERPROFILE ??= ctx.home
    env.APPDATA ??= ctx.path.join(ctx.home, 'AppData', 'Roaming')
    env.LOCALAPPDATA ??= ctx.path.join(ctx.home, 'AppData', 'Local')
  }
  let missing = false
  let value = String(template)
    .replace(/^~(?=[\\/]|$)/, () => ctx.home)
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_, name) => env[name] ?? (missing = true, ''))
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, braced, bare) => env[braced ?? bare] ?? (missing = true, ''))
  if (missing) return null
  value = ctx.platform === 'win32' ? value.replace(/\//g, '\\') : value.replace(/\\/g, '/')
  return ctx.path.normalize(value)
}

async function exists(file) {
  try { await stat(file); return true } catch { return false }
}

export async function providerPaths(provider, options = {}) {
  const ctx = context(options)
  const templates = provider.paths?.[ctx.platform] ?? []
  const out = []
  for (const template of templates) {
    const resolved = resolvePathTemplate(template, options)
    out.push({ template, resolved, exists: resolved ? await (options.exists ?? exists)(resolved) : false })
  }
  return out
}

// ---------- executables ----------

// Scans PATH (and PATHEXT on Windows) instead of shelling out to where/which.
export async function findExecutable(name, options = {}) {
  const ctx = context(options)
  if (!name || !SAFE_ARG.test(name)) return null
  const dirs = String(ctx.env.PATH ?? ctx.env.Path ?? '').split(ctx.platform === 'win32' ? ';' : ':').filter(Boolean)
  const exts = ctx.platform === 'win32' ? ['', ...String(ctx.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase())] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      if (ctx.platform === 'win32' && ext === '' && !/\.[a-z0-9]+$/i.test(name)) continue
      const candidate = ctx.path.join(dir, `${name}${ext}`)
      try { if ((await stat(candidate)).isFile()) return candidate } catch { /* keep looking */ }
    }
  }
  return null
}

// Runs a registry argv with no shell. Windows .cmd/.bat shims need cmd.exe; registry tokens
// are validated plain words (SAFE_ARG), so they are quoted and passed verbatim.
export async function runCommand(argv, { timeoutMs = 8000, inherit = false, executable, env = process.env, platform = process.platform } = {}) {
  const exe = executable ?? await findExecutable(argv[0], { env, platform })
  if (!exe) return { ok: false, status: null, stdout: '', error: 'not installed' }
  let command = exe
  let args = argv.slice(1)
  const options = { env, windowsHide: true, shell: false, stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'] }
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    if (!argv.every((arg) => SAFE_ARG.test(arg))) return { ok: false, status: null, stdout: '', error: 'unsafe argument' }
    // cmd.exe comes from the host, not from the (possibly reduced) child env.
    command = process.env.ComSpec ?? Object.entries(env).find(([name]) => /^comspec$/i.test(name))?.[1] ?? 'cmd.exe'
    args = ['/d', '/s', '/c', `"${[exe, ...argv.slice(1)].map((arg) => `"${arg}"`).join(' ')}"`]
    options.windowsVerbatimArguments = true
  }
  return new Promise((resolve) => {
    let child
    try { child = spawn(command, args, options) } catch (error) { resolve({ ok: false, status: null, stdout: '', error: error.message }); return }
    let stdout = ''
    child.stdout?.on('data', (chunk) => { if (stdout.length < 65536) stdout += chunk })
    child.stderr?.on('data', () => {})
    const timer = inherit ? null : setTimeout(() => { child.kill(); resolve({ ok: false, status: null, stdout: '', error: `timed out after ${timeoutMs} ms` }) }, timeoutMs)
    child.on('error', (error) => { if (timer) clearTimeout(timer); resolve({ ok: false, status: null, stdout: '', error: error.message }) })
    child.on('close', (status) => { if (timer) clearTimeout(timer); resolve({ ok: status === 0, status, stdout: stdout.trim(), error: status === 0 ? null : `exited ${status}` }) })
  })
}

// ---------- extraction ----------

export function jsonPointer(document, pointer) {
  if (pointer === '' || pointer === undefined) return document
  if (!pointer.startsWith('/')) return undefined
  let value = document
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (value === null || typeof value !== 'object' || !(key in value)) return undefined
    value = value[key]
  }
  return value
}

const dotted = (document, key) => key.split('.').reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), document)

// Reads one value from file text. JSON (pointer or dotted key), INI/TOML/.npmrc `key = value`,
// a YAML `key: value` line, netrc (`machine <key> ... password <value>`) or the whole text.
export function extractFromText(text, spec) {
  const source = String(text ?? '').replace(/^﻿/, '')
  if (spec.format === 'json') {
    let document
    try { document = JSON.parse(source) } catch { return undefined }
    return spec.pointer !== undefined ? jsonPointer(document, spec.pointer) : spec.key ? dotted(document, spec.key) : document
  }
  if (spec.format === 'text') return source.trim() || undefined
  const unquote = (value) => value.trim().replace(/^(['"])(.*)\1$/, '$2')
  const lines = source.split(/\r?\n/)
  if (spec.format === 'ini' || spec.format === 'yaml-line') {
    const key = String(spec.key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`^\\s*${key}\\s*${spec.format === 'ini' ? '=' : ':'}(.*)$`)
    for (const line of lines) {
      const match = pattern.exec(line)
      const value = match ? unquote(match[1]) : ''
      if (value) return value
    }
    return undefined
  }
  if (spec.format === 'netrc') {
    const words = source.split(/\s+/).filter(Boolean)
    for (let i = 0; i < words.length; i++) {
      if (words[i] !== 'machine' || words[i + 1] !== spec.key) continue
      for (let j = i + 2; j < words.length && words[j] !== 'machine'; j++) if (words[j] === 'password') return words[j + 1]
    }
    return undefined
  }
  return undefined
}

async function readExtract(spec, options) {
  const file = resolvePathTemplate(spec.path, options)
  if (!file) return { file: null, value: undefined }
  try { return { file, value: extractFromText(await readFile(file, 'utf8'), spec) } } catch { return { file, value: undefined } }
}

const present = (value) => (typeof value === 'string' ? value.trim().length > 0 : value !== undefined && value !== null && !(typeof value === 'object' && !Object.keys(value).length))

// Returns { token, source } for an importable credential, or null. Only callers that must
// write or print the value use it (import, `account env --shell`); never log the result.
export async function providerToken(provider, options = {}) {
  for (const spec of provider.extract ?? []) {
    if (!spec.importable) continue
    const { value } = await readExtract(spec, options)
    if (typeof value === 'string' && value.trim()) return { token: value.trim(), source: `file ${spec.path}` }
  }
  if (provider.tokenImportable && provider.login?.token) {
    const result = await (options.run ?? runCommand)(provider.login.token, { timeoutMs: options.timeoutMs ?? 8000, env: options.env, platform: options.platform })
    const token = result.ok ? result.stdout.split(/\r?\n/)[0].trim() : ''
    if (token) return { token, source: `command ${provider.login.token.join(' ')}` }
  }
  return null
}

export function redact(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of secrets) if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]')
  return out
}

// ---------- discovery ----------

// One provider's detection. `runStatus` runs the status command (bounded by timeoutMs) when
// the CLI is installed. Token values are read only to set `tokenAvailable`; they are dropped.
export async function discoverProvider(provider, options = {}) {
  const paths = await providerPaths(provider, options)
  const executable = provider.cli ? await (options.findExecutable ?? findExecutable)(provider.cli, options) : null
  const installed = provider.kind === 'cli' ? Boolean(executable) : null
  const found = []
  for (const spec of provider.extract ?? []) {
    const { value } = await readExtract(spec, options)
    if (present(value)) found.push({ path: spec.path, importable: spec.importable })
  }
  let loggedIn = found.length ? true : null
  if (installed && options.runStatus !== false && provider.login?.status) {
    const result = await (options.run ?? runCommand)(provider.login.status, { timeoutMs: options.timeoutMs ?? 5000, executable, env: options.env, platform: options.platform })
    // A timeout or spawn failure says nothing; an exit code does.
    loggedIn = result.ok ? true : result.status === null ? loggedIn : false
  }
  let tokenAvailable = found.some((item) => item.importable)
  if (!tokenAvailable && provider.tokenImportable && installed && options.runToken) tokenAvailable = Boolean(await providerToken({ ...provider, extract: [] }, { ...options, run: options.run }))
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    cli: provider.cli ?? null,
    installed,
    loggedIn,
    paths,
    credentialFound: found.length > 0,
    tokenAvailable,
    tokenSource: tokenSourceOf(provider),
    envKey: provider.envKey,
    apiIds: provider.apiIds,
    signupUrl: provider.signupUrl,
    login: provider.login?.command ?? null,
    status: provider.login?.status ?? null,
    notes: provider.notes
  }
}

export function tokenSourceOf(provider) {
  const sources = (provider.extract ?? []).map((spec) => `${spec.path}${spec.pointer !== undefined ? ` ${spec.pointer || '(whole file)'}` : spec.key ? ` ${spec.key}` : ''}${spec.importable ? '' : ' (detect only)'}`)
  if (provider.login?.token) sources.push(`${provider.login.token.join(' ')}${provider.tokenImportable ? '' : ' (detect only)'}`)
  if (!sources.length && provider.envKey) sources.push(`${provider.envKey} env var or Orca secret`)
  return sources.join('; ') || 'none'
}

export async function discoverProviders(options = {}) {
  const registry = await loadProviderRegistry(options.registryFile ? { file: options.registryFile } : {})
  const list = options.ids ? registry.providers.filter((provider) => options.ids.includes(provider.id)) : registry.providers
  return Promise.all(list.map((provider) => discoverProvider(provider, options)))
}

// ---------- .env import ----------

// Sets KEY=value in a .env file: updates the first existing KEY line in place, drops later
// duplicates, keeps every other line and comment, and writes atomically.
export async function upsertEnvFile(file, key, value) {
  if (!ENV_KEY.test(key)) throw new Error(`Invalid env key: ${key}`)
  if (/[\r\n]/.test(value)) throw new Error('Env values cannot contain line breaks')
  let text = ''
  try { text = await readFile(file, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text ? text.split(/\r?\n/) : []
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  const quoted = /^[A-Za-z0-9_@%+=:,./-]*$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`
  let replaced = false
  const out = []
  for (const line of lines) {
    if (pattern.test(line)) { if (!replaced) { out.push(`${key}=${quoted}`); replaced = true } continue }
    out.push(line)
  }
  if (!replaced) out.push(`${key}=${quoted}`)
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${out.join(eol)}${eol}`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
  return { key, updated: replaced }
}

// Imports a provider's importable token into `.env` under envKey (default: the provider's).
// Returns a status and never the value: imported | exists | skipped (with a reason).
export async function importProviderToken(provider, { envFile, envKey = provider.envKey, force = false, currentEnv = {}, ...options } = {}) {
  if (!envKey) return { provider: provider.id, status: 'skipped', reason: 'no env key for this provider' }
  if (!force && String(currentEnv[envKey] ?? '').trim()) return { provider: provider.id, envKey, status: 'exists', reason: `${envKey} is already set (use --force to replace it)` }
  const found = await providerToken(provider, options)
  if (!found) return { provider: provider.id, envKey, status: 'skipped', reason: 'no importable token found' }
  await upsertEnvFile(envFile, envKey, found.token)
  return { provider: provider.id, envKey, status: 'imported', source: found.source }
}

// Runs the provider's interactive login with inherited stdio (no shell), then re-checks it.
export async function runLogin(provider, options = {}) {
  if (!provider.login?.command) return { ok: false, error: 'this provider has no CLI login; add an API key instead' }
  const result = await (options.run ?? runCommand)(provider.login.command, { inherit: true, env: options.env, platform: options.platform })
  const after = await discoverProvider(provider, options)
  return { ok: result.ok, error: result.error, discovered: after }
}

// Opens a URL with the platform opener, detached; never blocks the CLI.
// HUB_NO_OPEN=1 (tests, headless machines) prints the URL without opening anything.
export function openUrl(url, { platform = process.platform } = {}) {
  if (!/^https:\/\//.test(url ?? '') || process.env.HUB_NO_OPEN) return false
  const [command, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  try { spawn(command, args, { detached: true, stdio: 'ignore', shell: false, windowsHide: true }).unref(); return true } catch { return false }
}

// ---------- selection ----------

// Accounts for lib/select.mjs, keyed by API id, or null when the store is empty or missing
// (selection then behaves exactly as before accounts existed). An env-backed account counts
// only while its env var is set; CLI and Orca-secret accounts trust their stored status.
export async function loadSelectionAccounts({ env = {}, now = Date.now(), file, registryFile, hasCredential } = {}) {
  let store
  try { store = await loadAccounts({ file: file ?? accountsFile(), now }) } catch { return null }
  if (!store.accounts.length) return null
  const registry = await loadProviderRegistry(registryFile ? { file: registryFile } : {})
  const check = hasCredential ?? ((account) => (account.credential.type === 'env' ? Boolean(String(env[account.envKey] ?? '').trim()) : undefined))
  return accountsByApi(store, registry, { now, hasCredential: check })
}
