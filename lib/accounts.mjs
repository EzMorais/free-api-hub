// Account pool: several accounts per provider, each with its own credential reference,
// quota window and reset timer. The store holds no secrets: `credential.ref` names where the
// secret lives (an env var, an Orca secret or a CLI's own config).
//
// Status is computed on read and never stored: ready | exhausted | cooldown | login-required
// | panel-only | disabled. Window resets are applied on load, so a timer that has passed is
// simply gone.
//
// Credential visibility differs by surface. The CLI and MCP server see `.env` plus the process
// env, and CLI logins. The plugin panel sees Orca's encrypted plugin secrets. An account whose
// key lives only in Orca secrets is "panel-only" for the CLI and MCP: listed, never auto-picked.
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const WINDOW_UNITS = ['minute', 'hour', 'day', 'week', 'month', '5h', 'rolling']
export const CREDENTIAL_TYPES = ['env', 'orca', 'cli', 'none']
export const ACCOUNT_STATUSES = ['ready', 'exhausted', 'cooldown', 'login-required', 'panel-only', 'disabled']
const UNIT_MS = { minute: 60e3, hour: 3600e3, '5h': 5 * 3600e3, day: 86400e3, week: 7 * 86400e3 }
const ENV_KEY = /^[A-Z][A-Z0-9_]*$/
// Well-known credential prefixes (OpenAI/Anthropic, GitHub, Hugging Face, Groq, Google, Slack).
export const SECRET_PATTERN = /(?:sk-|sk-ant-|ghp_|gho_|ghu_|github_pat_|hf_|gsk_|AIza|xox[bp]-)[A-Za-z0-9_-]{8,}/

// ---------- paths ----------

export function hubHome(env = process.env) {
  return env.FREEEAPI_HOME || env.HUB_HOME || path.join(os.homedir(), '.free-api-hub')
}
export function accountsFile(env = process.env) { return path.join(hubHome(env), 'accounts.json') }

// ---------- durations ----------

// "90s", "15m", "2h", "1d", "1w", "2h30m", "500ms"; a bare number is seconds.
export function parseDuration(text) {
  if (typeof text === 'number') return Number.isFinite(text) && text >= 0 ? text * 1000 : null
  const value = String(text ?? '').trim().toLowerCase()
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value) * 1000
  const units = { ms: 1, s: 1000, m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3 }
  let total = 0
  let rest = value
  const part = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)/
  if (!rest) return null
  while (rest) {
    const match = part.exec(rest)
    if (!match) return null
    total += Number(match[1]) * units[match[2]]
    rest = rest.slice(match[0].length).trim()
  }
  return total
}

// 2h 13m, 45s, 3d 4h; null for no time.
export function humanDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null
  if (ms <= 0) return 'now'
  const seconds = Math.ceil(ms / 1000)
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (d) return h ? `${d}d ${h}h` : `${d}d`
  if (h) return m ? `${h}h ${m}m` : `${h}h`
  if (m) return s && m < 10 ? `${m}m ${s}s` : `${m}m`
  return `${s}s`
}

// End of a fixed window that starts at `start`. Months are calendar months (UTC), clamped to
// the last day (Jan 31 + 1 month = Feb 28/29). Rolling windows have no fixed end.
export function windowEnd(unit, start) {
  if (unit === 'rolling') return null
  if (unit === 'month') {
    const date = new Date(start)
    const day = date.getUTCDate()
    date.setUTCDate(1)
    date.setUTCMonth(date.getUTCMonth() + 1)
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(day, last))
    return date.getTime()
  }
  return start + UNIT_MS[unit]
}

// ---------- store ----------

export function emptyStore() { return { version: 1, active: {}, accounts: [] } }

const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString())
const time = (value) => { const at = Date.parse(value ?? ''); return Number.isFinite(at) ? at : null }

function normalizeAccount(raw) {
  const window = raw?.window ?? {}
  return {
    id: String(raw.id),
    provider: String(raw.provider),
    label: String(raw.label ?? raw.id),
    kind: raw.kind ?? 'api-key',
    envKey: raw.envKey ?? null,
    credential: { type: CREDENTIAL_TYPES.includes(raw.credential?.type) ? raw.credential.type : 'none', ref: raw.credential?.ref ?? null },
    window: {
      unit: WINDOW_UNITS.includes(window.unit) ? window.unit : 'month',
      limit: Number.isInteger(window.limit) && window.limit >= 0 ? window.limit : 0,
      used: Number.isFinite(window.used) && window.used >= 0 ? window.used : 0,
      tokens: Number.isFinite(window.tokens) && window.tokens >= 0 ? window.tokens : 0,
      startedAt: window.startedAt ?? null,
      resetAt: window.resetAt ?? null,
      cooldownUntil: window.cooldownUntil ?? null
    },
    disabled: raw.disabled === true,
    loginRequired: raw.loginRequired === true,
    createdAt: raw.createdAt ?? null,
    lastUsedAt: raw.lastUsedAt ?? null,
    notes: String(raw.notes ?? '')
  }
}

export function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyStore()
  if (raw.version !== undefined && raw.version !== 1) throw new Error(`Unsupported accounts.json version ${raw.version}; this hub supports version 1`)
  const accounts = Array.isArray(raw.accounts) ? raw.accounts.filter((item) => item && item.id && item.provider).map(normalizeAccount) : []
  const ids = new Set(accounts.map((item) => item.id))
  const active = Object.fromEntries(Object.entries(raw.active ?? {}).filter(([provider, id]) => ids.has(id) && accounts.find((item) => item.id === id)?.provider === provider))
  return { version: 1, active, accounts }
}

// Applies passed timers in place: a fixed window past resetAt starts over (used 0), a rolling
// window past resetAt is simply ready again (resetAt cleared), an expired cooldown is cleared.
// Returns true when something changed.
export function applyResets(store, now = Date.now()) {
  let changed = false
  for (const account of store.accounts) {
    const window = account.window
    const resetAt = time(window.resetAt)
    if (resetAt !== null && now >= resetAt) {
      window.used = 0
      window.tokens = 0
      window.startedAt = null
      window.resetAt = null
      changed = true
    }
    const cooldown = time(window.cooldownUntil)
    if (cooldown !== null && now >= cooldown) { window.cooldownUntil = null; changed = true }
  }
  return changed
}

export async function loadAccounts({ file = accountsFile(), now = Date.now() } = {}) {
  let raw
  try { raw = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, '')) }
  catch (error) {
    if (error.code === 'ENOENT') return emptyStore()
    throw new Error(`Could not read ${file}: ${error.message}`)
  }
  const store = normalizeStore(raw)
  applyResets(store, now)
  return store
}

// Atomic write (temp file + rename) with mode 0600; creates the directory when needed.
export async function saveAccounts(store, { file = accountsFile() } = {}) {
  const clean = normalizeStore(store)
  assertNoSecrets(clean)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(clean, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
  if (process.platform !== 'win32') await chmod(file, 0o600).catch(() => {})
  return clean
}

// The store must never hold a credential value: refs are env var names or CLI names.
export function assertNoSecrets(store) {
  for (const account of store.accounts) {
    const ref = account.credential?.ref
    // env/orca refs are env var names (UPPER_CASE); cli refs are executable names.
    const shape = account.credential?.type === 'cli' ? /^[a-z][a-z0-9.-]{0,63}$/ : /^[A-Z][A-Z0-9_]{0,63}$/
    if (ref !== null && ref !== undefined && !shape.test(String(ref))) throw new Error(`Account ${account.id}: credential.ref must name an env var, an Orca secret or a CLI, not hold a value`)
    if (SECRET_PATTERN.test(JSON.stringify(account))) throw new Error(`Account ${account.id} looks like it contains a secret; accounts.json stores references only`)
  }
}

// Runs load → mutate → save as one step; `mutate` may return a value.
export async function updateAccounts(mutate, { file = accountsFile(), now = Date.now() } = {}) {
  const store = await loadAccounts({ file, now })
  const result = await mutate(store)
  await saveAccounts(store, { file })
  return result
}

// ---------- status ----------

// Whether this surface can use the account's credential right now. `credentials` is what the
// caller can see:
//   { env }                      CLI and MCP: `.env` merged with the process env.
//   { hasSecret, envAccounts }   plugin worker: `hasSecret(envKey)` answers from Orca secrets.
// Rules (always a boolean, never "unknown"):
//   env   available when env[envKey] is set; the panel passes envAccounts: 'trust' because it
//         cannot read .env and only shows those accounts.
//   cli   available (the CLI keeps its own login; `account discover` checks it).
//   orca  with hasSecret: available when the secret exists. Without it (CLI, MCP): available
//         only when the same envKey is also set in env; otherwise reason "orca-secret".
//   none  never available.
export function credentialAvailability(account, credentials = {}) {
  const { env = {}, hasSecret = null, envAccounts = 'check' } = credentials ?? {}
  const type = account.credential?.type ?? 'none'
  const key = account.envKey
  const inEnv = Boolean(key && String(env[key] ?? '').trim())
  if (type === 'env') {
    if (inEnv) return { available: true, credential: 'env', source: 'env' }
    if (envAccounts === 'trust') return { available: true, credential: 'env', source: 'env-unchecked' }
    return { available: false, credential: 'env', reason: 'env-missing' }
  }
  if (type === 'cli') return { available: true, credential: 'cli', source: 'cli' }
  if (type === 'orca') {
    if (hasSecret) return key && hasSecret(key) ? { available: true, credential: 'orca', source: 'orca' } : { available: false, credential: 'orca', reason: 'orca-secret-missing' }
    if (inEnv) return { available: true, credential: 'orca', source: 'env' }
    return { available: false, credential: 'orca', reason: 'orca-secret', store: 'orca' }
  }
  return { available: false, credential: type, reason: 'no-credential' }
}

// Status from the stored timers plus, when `credentials` is given, credential availability
// (see credentialAvailability). Without `credentials` only the timers are evaluated; anything
// that selects an account (nextAccount, accountsByApi) requires `credentials`.
export function statusOf(account, { now = Date.now(), credentials } = {}) {
  if (account.disabled) return 'disabled'
  if (account.loginRequired || account.credential?.type === 'none') return 'login-required'
  if (credentials) {
    const availability = credentialAvailability(account, credentials)
    if (!availability.available) return availability.reason === 'orca-secret' ? 'panel-only' : 'login-required'
  }
  const cooldown = time(account.window.cooldownUntil)
  if (cooldown !== null && now < cooldown) return 'cooldown'
  const { limit, used } = account.window
  const resetAt = time(account.window.resetAt)
  if (limit > 0 && used >= limit && (resetAt === null || now < resetAt)) return 'exhausted'
  return 'ready'
}

export function usageRatio(account) {
  return account.window.limit > 0 ? Math.min(1, account.window.used / account.window.limit) : 0
}

// The account plus computed fields; safe to print or return over MCP (no secrets in it).
export function describeAccount(account, store, { now = Date.now(), credentials } = {}) {
  const status = statusOf(account, { now, credentials })
  const resetAt = time(account.window.resetAt)
  const cooldown = time(account.window.cooldownUntil)
  const until = status === 'cooldown' ? cooldown : resetAt
  return {
    ...account,
    status,
    active: store?.active?.[account.provider] === account.id,
    usage: account.window.limit > 0 ? `${account.window.used}/${account.window.limit}` : `${account.window.used}/∞`,
    resetIn: until === null ? null : humanDuration(until - now),
    availability: credentials ? credentialAvailability(account, credentials) : null,
    resetInMs: until === null ? null : Math.max(0, until - now)
  }
}

// ---------- queries ----------

export function listAccounts(store, provider) {
  return provider ? store.accounts.filter((account) => account.provider === provider) : [...store.accounts]
}

export function findAccount(store, id) {
  return store.accounts.find((account) => account.id === id) ?? null
}

function requireAccount(store, id) {
  const account = findAccount(store, id)
  if (!account) throw new Error(`Unknown account: ${id}`)
  return account
}

// Rotation order among ready accounts: least recently used first (never used first), then
// lowest usage ratio, then earliest reset. By default the active account is skipped when
// another account is ready, so `next` really moves on; `keepActive` keeps a ready active.
export function nextAccount(store, provider, { now = Date.now(), keepActive = false, credentials } = {}) {
  requireCredentials(credentials, 'nextAccount')
  const check = (account) => statusOf(account, { now, credentials }) === 'ready'
  const ready = listAccounts(store, provider).filter(check)
  if (!ready.length) return null
  const activeId = store.active[provider]
  if (keepActive) { const active = ready.find((account) => account.id === activeId); if (active) return active }
  const order = (a, b) => {
    const la = time(a.lastUsedAt); const lb = time(b.lastUsedAt)
    if (la !== lb) { if (la === null) return -1; if (lb === null) return 1; return la - lb }
    const ratio = usageRatio(a) - usageRatio(b)
    if (ratio) return ratio
    const ra = time(a.window.resetAt) ?? Number.POSITIVE_INFINITY
    const rb = time(b.window.resetAt) ?? Number.POSITIVE_INFINITY
    return ra - rb || a.id.localeCompare(b.id)
  }
  const sorted = ready.sort(order)
  return sorted.find((account) => account.id !== activeId) ?? sorted[0]
}

function requireCredentials(credentials, name) {
  if (!credentials || typeof credentials !== 'object') throw new TypeError(`${name} needs credentials: { env } for the CLI and MCP, { hasSecret } in the plugin`)
}

// ---------- mutations ----------

const slug = (text) => String(text ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

// Unique env key: the base (provider's envKey, else PROVIDER_API_KEY), then _2, _3 … Never
// reuses a key another account already has.
export function uniqueEnvKey(store, base) {
  const taken = new Set(store.accounts.map((account) => account.envKey).filter(Boolean))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`
}

export function defaultEnvBase(provider) {
  return provider?.envKey ?? `${String(provider?.id ?? 'PROVIDER').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

// Adds an account. `provider` is a registry entry. A requested envKey that another account
// already uses is refused rather than shared.
export function addAccount(store, provider, { label, envKey, credentialType, credentialRef, window = {}, notes = '', loginRequired = false, now = Date.now(), noEnvKey = false } = {}) {
  if (!provider?.id) throw new Error('addAccount needs a registry provider')
  const kind = provider.kind
  const type = credentialType ?? (kind === 'cli' ? 'cli' : 'env')
  if (!CREDENTIAL_TYPES.includes(type)) throw new Error(`credential type must be one of ${CREDENTIAL_TYPES.join(', ')}`)
  let key = null
  if (!noEnvKey && (provider.envKey || type === 'env' || type === 'orca')) {
    if (envKey) {
      if (!ENV_KEY.test(envKey)) throw new Error(`Invalid env key: ${envKey}`)
      if (store.accounts.some((account) => account.envKey === envKey)) throw new Error(`${envKey} already belongs to another account; pick another --env-key`)
      key = envKey
    } else key = uniqueEnvKey(store, defaultEnvBase(provider))
  }
  const unit = window.unit ?? provider.defaultWindow?.unit ?? 'month'
  if (!WINDOW_UNITS.includes(unit)) throw new Error(`window must be one of ${WINDOW_UNITS.join(', ')}`)
  const limit = window.limit ?? provider.defaultWindow?.limit ?? 0
  if (!Number.isInteger(limit) || limit < 0) throw new Error('limit must be an integer >= 0 (0 means unknown/unlimited)')
  const base = `${provider.id}-${slug(label) || 'main'}`
  let id = base
  for (let n = 2; store.accounts.some((account) => account.id === id); n++) id = `${base}-${n}`
  const account = normalizeAccount({
    id,
    provider: provider.id,
    label: label || (store.accounts.some((item) => item.provider === provider.id) ? `Account ${listAccounts(store, provider.id).length + 1}` : 'Main'),
    kind,
    envKey: key,
    credential: { type, ref: credentialRef ?? (type === 'cli' ? provider.cli ?? provider.id : type === 'none' ? null : key) },
    window: { unit, limit, used: 0, startedAt: null, resetAt: null, cooldownUntil: null },
    loginRequired,
    createdAt: iso(now),
    lastUsedAt: null,
    notes
  })
  store.accounts.push(account)
  if (!store.active[provider.id]) store.active[provider.id] = account.id
  return account
}

export function removeAccount(store, id) {
  const account = requireAccount(store, id)
  store.accounts = store.accounts.filter((item) => item.id !== id)
  if (store.active[account.provider] === id) {
    const next = store.accounts.find((item) => item.provider === account.provider)
    if (next) store.active[account.provider] = next.id
    else delete store.active[account.provider]
  }
  return account
}

export function setActive(store, provider, id) {
  const account = requireAccount(store, id)
  if (account.provider !== provider) throw new Error(`Account ${id} belongs to ${account.provider}, not ${provider}`)
  store.active[provider] = id
  return account
}

// Records usage. `used` (default 1) and `tokens` add to the window. A fixed window starts its
// timer on first use; `resetIn` (ms) overrides resetAt with the provider's own reset time;
// `cooldown` (ms) pauses the account, for example after HTTP 429.
export function markUsed(store, id, { used = 1, tokens = 0, resetIn, cooldown, now = Date.now() } = {}) {
  const account = requireAccount(store, id)
  if (!Number.isFinite(used) || used < 0) throw new Error('used must be a number >= 0')
  if (!Number.isFinite(tokens) || tokens < 0) throw new Error('tokens must be a number >= 0')
  const window = account.window
  window.used += used
  window.tokens = (window.tokens ?? 0) + tokens
  if (window.startedAt === null && window.unit !== 'rolling') {
    window.startedAt = iso(now)
    window.resetAt = iso(windowEnd(window.unit, now))
  }
  if (resetIn !== undefined && resetIn !== null) {
    if (!Number.isFinite(resetIn) || resetIn < 0) throw new Error('resetIn must be a duration')
    window.resetAt = iso(now + resetIn)
    window.startedAt ??= iso(now)
  }
  if (cooldown !== undefined && cooldown !== null) {
    if (!Number.isFinite(cooldown) || cooldown < 0) throw new Error('cooldown must be a duration')
    window.cooldownUntil = cooldown ? iso(now + cooldown) : null
  }
  account.lastUsedAt = iso(now)
  return account
}

export function resetAccount(store, id) {
  const account = requireAccount(store, id)
  Object.assign(account.window, { used: 0, tokens: 0, startedAt: null, resetAt: null, cooldownUntil: null })
  return account
}

export function accountStatus(store, id, options) {
  return describeAccount(requireAccount(store, id), store, options)
}

export function summarizeAccounts(store, { now = Date.now(), credentials } = {}) {
  const counts = Object.fromEntries(ACCOUNT_STATUSES.map((status) => [status, 0]))
  const providers = {}
  let nextReset = null
  for (const account of store.accounts) {
    const status = statusOf(account, { now, credentials })
    counts[status]++
    providers[account.provider] ??= { accounts: 0, ready: 0, active: store.active[account.provider] ?? null }
    providers[account.provider].accounts++
    if (status === 'ready') providers[account.provider].ready++
    const until = time(status === 'cooldown' ? account.window.cooldownUntil : account.window.resetAt)
    if (until !== null && (nextReset === null || until < nextReset)) nextReset = until
  }
  return { total: store.accounts.length, ...counts, providers, nextResetAt: iso(nextReset), nextResetIn: nextReset === null ? null : humanDuration(nextReset - now) }
}

// ---------- selection ----------

// Maps each API id to the accounts that can call it, for lib/select.mjs. A provider links to
// APIs through registry `apiIds`. `credentials` is required (see credentialAvailability).
export function accountsByApi(store, registry, { now = Date.now(), credentials } = {}) {
  requireCredentials(credentials, 'accountsByApi')
  const byProvider = new Map((registry?.providers ?? []).map((provider) => [provider.id, provider]))
  const out = {}
  for (const account of store?.accounts ?? []) {
    const provider = byProvider.get(account.provider)
    if (!provider) continue
    const status = statusOf(account, { now, credentials })
    for (const apiId of provider.apiIds ?? []) {
      (out[apiId] ??= []).push({
        id: account.id,
        label: account.label,
        provider: account.provider,
        envKey: account.envKey,
        status,
        active: store.active[account.provider] === account.id,
        resetAt: status === 'cooldown' ? account.window.cooldownUntil : account.window.resetAt,
        lastUsedAt: account.lastUsedAt,
        ratio: usageRatio(account)
      })
    }
  }
  return out
}
