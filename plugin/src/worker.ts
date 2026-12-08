import type { OrcaWorkerApi } from 'orca/worker'
import { loadCatalog, queryCatalog } from './lib/catalog.mjs'
import { defaultMaxAgeMs, runChecks, summarizeResults } from './lib/probe.mjs'
import { selectApis } from './lib/select.mjs'
import { ageHealthResults, isStaleResult } from './lib/health.mjs'
import type { ApiRecord, CapabilityInfo, HealthState, HealthSummary, KeyItem, PickResult, StackInfo, StackStep } from './protocol'

const HEALTH_KEY = 'health'
const EMPTY_SUMMARY: HealthSummary = { total: 0, probed: 0, cached: 0, probeOk: 0, probeFailed: 0, needsKey: 0, stale: 0 }
const EMPTY_HEALTH: HealthState = { generatedAt: null, summary: EMPTY_SUMMARY, lastRun: null, results: {} }
const MAX_PAGE = 500
const MAX_QUERY = 200
const MAX_IDS = 500
const MAX_SECRET = 8192
const STATUS_REFRESH_MS = 15 * 60 * 1000
const IDLE_STATUS = { id: 'health', text: 'Free APIs: idle', tone: 'neutral', tooltip: 'Free API Hub: no health check yet. Open the panel and press Check all.' } as const

type CatalogData = { apis: ApiRecord[]; categories: { id: string; name: string; description: string }[]; stacks: unknown[]; capabilities?: CapabilityInfo[]; generatedAt: string }

// A thrown error with a host error code reaches the panel with that code instead of `action_failed`.
function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

function optionalString(value: unknown, name: string, max = MAX_QUERY): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw invalid(`${name} must be a string`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw invalid(`${name} must be at most ${max} characters`)
  return trimmed || undefined
}

function optionalInteger(value: unknown, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value)) throw invalid(`${name} must be an integer`)
  return Math.max(min, Math.min(max, value))
}

async function catalog(): Promise<CatalogData> {
  return (await loadCatalog()) as CatalogData
}

async function configuredKeys(orca: OrcaWorkerApi, data: CatalogData): Promise<Set<string>> {
  const envKeys = [...new Set(data.apis.map((api) => api.envKey).filter((key): key is string => Boolean(key)))]
  const present = await Promise.all(envKeys.map(async (key) => [key, Boolean(await orca.secrets.get(key))] as const))
  return new Set(present.filter(([, has]) => has).map(([key]) => key))
}

async function knownEnvKey(envKey: unknown): Promise<string> {
  if (typeof envKey !== 'string' || !envKey) throw invalid('envKey is required')
  const data = await catalog()
  if (!data.apis.some((api) => api.envKey === envKey)) throw invalid(`Unknown catalog envKey: ${envKey}`)
  return envKey
}

// A probe result older than the cache TTL no longer says anything about the API today. It
// is kept for history but marked stale and left out of the up/down counts. The rule is the
// shared one in lib/health.mjs (isStaleResult), so CLI, MCP and the panel agree.
// Results for ids no longer in the catalog are dropped so counts always describe this catalog.
export function healthFor(data: CatalogData, results: HealthState['results'], generatedAt: string | null, lastRun: HealthSummary | null, now = Date.now()): HealthState {
  const known = new Set(data.apis.map((api) => api.id))
  const kept: HealthState['results'] = {}
  const fresh: HealthState['results'] = {}
  let stale = 0
  for (const [id, result] of Object.entries(results ?? {})) {
    if (!known.has(id) || !result || typeof result !== 'object') continue
    const old = isStaleResult(result, now) as boolean
    kept[id] = { ...result, stale: old }
    if (old) stale++
    else fresh[id] = kept[id]
  }
  const summary = { ...(summarizeResults(fresh) as HealthSummary), total: Object.keys(kept).length, stale }
  return { generatedAt, summary, lastRun, results: kept }
}

async function loadHealth(orca: OrcaWorkerApi): Promise<HealthState> {
  const stored = await orca.storage.get(HEALTH_KEY)
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return EMPTY_HEALTH
  const previous = stored as Partial<HealthState>
  const results = previous.results && typeof previous.results === 'object' ? previous.results : {}
  return healthFor(await catalog(), results, previous.generatedAt ?? null, previous.lastRun ?? null)
}

// Up/down only count fresh probes; stale results are reported apart and never read as down.
export function statusFor(health: HealthState): { id: string; text: string; tone: 'neutral' | 'success' | 'warning'; tooltip: string } {
  const { probeOk, probeFailed, needsKey } = health.summary
  const stale = health.summary.stale ?? 0
  const probed = probeOk + probeFailed
  if ((!probed && !stale) || !health.generatedAt) return { ...IDLE_STATUS }
  const when = new Date(health.generatedAt)
  const at = Number.isNaN(when.valueOf()) ? health.generatedAt : when.toLocaleString()
  const staleNote = `${stale} stale (older than ${defaultMaxAgeMs / 3600000} h)`
  if (!probed) {
    return { id: 'health', text: `Free APIs: ${stale} stale`, tone: 'neutral', tooltip: [`Last check ${at}`, staleNote, `${needsKey} need a key`, 'Press Check all for fresh results'].join(' · ') }
  }
  const parts = [`Last check ${at}`, `${probeOk} up`, `${probeFailed} down`, `${needsKey} need a key`]
  if (stale) parts.push(staleNote)
  const text = `Free APIs: ${probeOk}/${probed} up${stale ? ` · ${stale} stale` : ''}`
  return { id: 'health', text, tone: probeFailed ? 'warning' : 'success', tooltip: parts.join(' · ') }
}

async function setStatus(orca: OrcaWorkerApi, health: HealthState): Promise<void> {
  try { await orca.host.call('statusBar.update', statusFor(health)) } catch { /* status bar support is optional at runtime */ }
}

// Every health mutation (read stored health, probe, merge, store, status bar, post) runs
// one at a time, so two concurrent checks cannot overwrite each other's results. A failed
// check rejects its own caller but leaves the queue usable for the next one.
let healthQueue: Promise<unknown> = Promise.resolve()
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = healthQueue.then(task, task)
  healthQueue = run.catch(() => undefined)
  return run
}

let statusTimer: ReturnType<typeof setInterval> | undefined

async function refreshStatus(orca: OrcaWorkerApi): Promise<void> {
  try { await setStatus(orca, await loadHealth(orca)) } catch { await setStatus(orca, EMPTY_HEALTH) }
}

export function deactivate(): void {
  if (statusTimer) clearInterval(statusTimer)
  statusTimer = undefined
}

export default function activate(orca: OrcaWorkerApi): void {
  void serialized(() => refreshStatus(orca))
  // Results age while Orca stays open; re-read them so the status bar marks them stale on time.
  deactivate()
  statusTimer = setInterval(() => { void serialized(() => refreshStatus(orca)) }, STATUS_REFRESH_MS)
  ;(statusTimer as { unref?: () => void }).unref?.()

  orca.panels.handle('catalog.get', async (input) => {
    const query = optionalString(input?.query, 'query')
    const category = optionalString(input?.category, 'category')
    const tag = optionalString(input?.tag, 'tag')
    const limit = optionalInteger(input?.limit, 'limit', 100, 1, MAX_PAGE)
    const offset = optionalInteger(input?.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)
    const data = await catalog()
    const page = await queryCatalog({ query, category, tag, limit, offset })
    return {
      ...page,
      categories: data.categories,
      stacks: data.stacks,
      generatedAt: data.generatedAt,
      counts: { apis: data.apis.length, categories: data.categories.length, stacks: data.stacks.length, capabilities: data.capabilities?.length ?? 0 }
    } as never
  })

  orca.panels.handle('health.get', async () => loadHealth(orca))

  orca.panels.handle('health.check', async (input) => {
    const ids = input?.ids
    if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))) throw invalid('ids must be an array of API ids')
    if (ids && ids.length > MAX_IDS) throw invalid(`At most ${MAX_IDS} ids per check`)
    const data = await catalog()
    const unknown = (ids ?? []).filter((id) => !data.apis.some((api) => api.id === id))
    if (unknown.length) throw invalid(`Unknown API id: ${unknown.join(', ')}`)
    return serialized(async () => {
      // Read inside the queue so this check merges onto every check that finished before it.
      const previous = await loadHealth(orca)
      const checked = await runChecks({ ids, all: !ids?.length, concurrency: 6, perHost: 2, timeoutMs: 8000, maxAgeMs: defaultMaxAgeMs, force: true, cache: previous, catalogData: data })
      const merged = { ...previous.results, ...Object.fromEntries(checked.results.map(({ id, ...result }: { id: string }) => [id, result])) }
      const health = healthFor(data, merged, checked.generatedAt, checked.summary as HealthSummary)
      await orca.storage.set(HEALTH_KEY, health as never)
      await setStatus(orca, health)
      orca.panels.post('health.changed', health)
      return health
    })
  })

  orca.panels.handle('keys.list', async () => {
    const data = await catalog()
    const byKey = new Map<string, string[]>()
    for (const api of data.apis) if (api.envKey) byKey.set(api.envKey, [...(byKey.get(api.envKey) ?? []), api.name])
    const envKeys = [...byKey.keys()].sort((a, b) => a.localeCompare(b))
    const keys: KeyItem[] = await Promise.all(envKeys.map(async (envKey) => ({ envKey, configured: Boolean(await orca.secrets.get(envKey)), apis: byKey.get(envKey) ?? [] })))
    return { keys }
  })

  orca.panels.handle('keys.set', async (input) => {
    const envKey = await knownEnvKey(input?.envKey)
    const value = input?.value
    if (typeof value !== 'string' || !value.trim()) throw invalid('Key value cannot be empty')
    if (value.length > MAX_SECRET) throw invalid(`Key value must be at most ${MAX_SECRET} characters`)
    await orca.secrets.set(envKey, value)
    return { ok: true as const }
  })

  orca.panels.handle('keys.clear', async (input) => {
    const envKey = await knownEnvKey(input?.envKey)
    await orca.secrets.delete(envKey)
    return { ok: true as const }
  })

  // Stacks with each fallback step resolved: name, key and whether it is ready to call now.
  orca.panels.handle('stacks.list', async () => {
    const data = await catalog()
    const byId = new Map(data.apis.map((api) => [api.id, api]))
    const configured = await configuredKeys(orca, data)
    const health = await loadHealth(orca)
    const stacks = (data.stacks as StackInfo[]).map((stack) => {
      const steps: StackStep[] = stack.fallback.map((id) => {
        const api = byId.get(id)
        const envKey = api?.envKey ?? null
        const live = health.results[id]
        return { id, name: api?.name ?? id, envKey, ready: Boolean(api) && (!envKey || configured.has(envKey)), health: live ? (live.stale ? 'stale' : live.result) : null }
      })
      return { ...stack, steps, firstReady: steps.find((step) => step.ready)?.id ?? null }
    })
    return { stacks }
  })

  orca.panels.handle('pick', async (input) => {
    const task = optionalString(input?.task, 'task') ?? ''
    const capability = optionalString(input?.capability, 'capability')
    if (!task && !capability) throw invalid('Describe a task or choose a capability')
    const limit = optionalInteger(input?.limit, 'limit', 5, 1, 20)
    const data = await catalog()
    // Selection only needs to know whether a key exists; real values never leave secrets.
    const env = Object.fromEntries([...await configuredKeys(orca, data)].map((key) => [key, 'configured']))
    const health = await loadHealth(orca)
    // Same aging as the CLI and MCP (pickApis): a stale result is passed as `stale`, unscored.
    return selectApis(data, { task, capability, env, health: ageHealthResults(health.results), includeMissingKeys: Boolean(input?.includeMissingKeys), limit }) as PickResult
  })

  orca.panels.handle('capabilities.list', async () => {
    const data = await catalog()
    const counts = new Map<string, number>()
    for (const api of data.apis) for (const entry of api.bestFor ?? []) counts.set(entry.capability, (counts.get(entry.capability) ?? 0) + 1)
    return { capabilities: (data.capabilities ?? []).map((item) => ({ id: item.id, name: item.name, category: item.category, description: item.description, count: counts.get(item.id) ?? 0 })) }
  })
}
