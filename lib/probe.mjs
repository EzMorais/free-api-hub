import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { hubRoot, loadCatalog } from './catalog.mjs'
import { HEALTH_TTL_MS, isFreshResult } from './health.mjs'

const SIX_HOURS = HEALTH_TTL_MS
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function storedResults(cache) {
  if (cache) return cache.results ?? cache
  try { return JSON.parse(await readFile(path.join(hubRoot, 'data', 'health.json'), 'utf8')).results ?? {} } catch { return {} }
}

// The cache reuses a stored result only while the shared freshness rule says it is fresh.
const fresh = (result, now, maxAgeMs) => isFreshResult(result, now, maxAgeMs)

function gateFactory(perHost) {
  const counts = new Map()
  const waiters = new Map()
  return async (hostname, operation) => {
    while ((counts.get(hostname) ?? 0) >= perHost) await new Promise((resolve) => {
      const list = waiters.get(hostname) ?? []
      list.push(resolve)
      waiters.set(hostname, list)
    })
    counts.set(hostname, (counts.get(hostname) ?? 0) + 1)
    try { return await operation() } finally {
      counts.set(hostname, counts.get(hostname) - 1)
      waiters.get(hostname)?.shift()?.()
    }
  }
}

// Frees the connection without reading the body; probes only need the status line.
async function discardBody(response) {
  try { await response?.body?.cancel?.() } catch { /* already consumed or closed */ }
}

function probeHost(api) {
  try {
    const url = new URL(api.probe?.url)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname : null
  } catch { return null }
}

async function probeApi(api, { timeoutMs, fetchImpl, withHostGate }) {
  if (api.probe?.requiresKey) return { id: api.id, status: null, latencyMs: 0, checkedAt: new Date().toISOString(), result: 'needs-key', cached: false, attempts: 0, error: null }
  const host = probeHost(api)
  if (!host) return { id: api.id, status: null, latencyMs: 0, checkedAt: new Date().toISOString(), result: 'probe-failed', cached: false, attempts: 0, error: 'Catalog probe.url is not a valid http(s) URL' }
  return withHostGate(host, async () => {
    let lastError = null
    let status = null
    let latencyMs = 0
    for (let attempt = 1; attempt <= 2; attempt++) {
      const started = Date.now()
      try {
        const response = await fetchImpl(api.probe.url, { method: api.probe.method || 'GET', headers: { 'User-Agent': 'free-api-hub/0.1 (+local availability check)', Accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) })
        status = response.status
        latencyMs = Date.now() - started
        await discardBody(response)
        if ((api.probe.expectStatus ?? [200]).includes(status)) return { id: api.id, status, latencyMs, checkedAt: new Date().toISOString(), result: 'probe-ok', cached: false, attempts: attempt, error: null }
        lastError = `Unexpected HTTP ${status}`
        if (status < 500 || attempt === 2) return { id: api.id, status, latencyMs, checkedAt: new Date().toISOString(), result: 'probe-failed', cached: false, attempts: attempt, error: lastError }
      } catch (error) {
        latencyMs = Date.now() - started
        lastError = error instanceof Error && error.name === 'TimeoutError' ? `Timed out after ${timeoutMs} ms` : String(error?.message ?? error)
        if (attempt === 2) return { id: api.id, status: null, latencyMs, checkedAt: new Date().toISOString(), result: 'probe-failed', cached: false, attempts: attempt, error: lastError }
      }
      await pause(250 + Math.floor(Math.random() * 501))
    }
    return { id: api.id, status, latencyMs, checkedAt: new Date().toISOString(), result: 'probe-failed', cached: false, attempts: 2, error: lastError }
  })
}

export async function runChecks({ ids, all = false, category, concurrency = 8, perHost = 2, timeoutMs = 8000, maxAgeMs = SIX_HOURS, force = false, fetchImpl = globalThis.fetch, now = Date.now(), cache, catalogData } = {}) {
  const data = catalogData ?? await loadCatalog()
  const byId = new Map(data.apis.map((api) => [api.id, api]))
  const targets = ids?.length ? ids.map((id) => {
    const api = byId.get(id)
    if (!api) throw new Error(`Unknown API id: ${id}`)
    return api
  }) : data.apis.filter((api) => all || !category || api.category === category)
  const unique = [...new Map(targets.map((api) => [api.id, api])).values()]
  const globalLimit = Math.max(1, Math.min(64, Math.trunc(concurrency) || 8))
  const hostLimit = Math.max(1, Math.min(16, Math.trunc(perHost) || 2))
  const requestTimeout = Math.max(1, Math.min(120000, Math.trunc(Number(timeoutMs)) || 8000))
  const timestamp = now instanceof Date ? now.getTime() : Number(now)
  const cacheResults = await storedResults(cache)
  const results = new Array(unique.length)
  const gate = gateFactory(hostLimit)
  let index = 0
  await Promise.all(Array.from({ length: Math.min(globalLimit, unique.length || 1) }, async () => {
    while (true) {
      const current = index++
      if (current >= unique.length) return
      const api = unique[current]
      const old = cacheResults[api.id]
      if (!force && fresh(old, timestamp, maxAgeMs)) {
        results[current] = { id: api.id, status: old.status ?? null, latencyMs: old.latencyMs ?? 0, checkedAt: old.checkedAt, result: old.result, cached: true, attempts: 0, error: old.error ?? null }
      } else {
        results[current] = await probeApi(api, { timeoutMs: requestTimeout, fetchImpl, withHostGate: gate })
      }
    }
  }))
  return { generatedAt: new Date(timestamp).toISOString(), summary: summarizeResults(results), results }
}

// One summary shape for a run, a stored health file, or the panel: `probed` counts network
// probes that produced this result (not cached, not needs-key).
export function summarizeResults(results) {
  const list = Array.isArray(results) ? results : Object.values(results ?? {})
  const summary = { total: 0, probed: 0, cached: 0, probeOk: 0, probeFailed: 0, needsKey: 0 }
  for (const item of list) {
    if (!item) continue
    summary.total++
    if (item.cached) summary.cached++
    else if (item.result !== 'needs-key') summary.probed++
    if (item.result === 'probe-ok') summary.probeOk++
    else if (item.result === 'probe-failed') summary.probeFailed++
    else if (item.result === 'needs-key') summary.needsKey++
  }
  return summary
}

export const defaultMaxAgeMs = SIX_HOURS
