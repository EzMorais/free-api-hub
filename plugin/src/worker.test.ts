import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { pickApis } from './lib/catalog.mjs'

const okFetch = (counter: { calls: number }) => async () => { counter.calls++; return { status: 200 } as Response }
const NOW = new Date().toISOString()
const HOURS_AGO = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString()

async function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = impl
  try { return await run() } finally { globalThis.fetch = original }
}

test('catalog requests are paginated, use bundled JSON and report catalog-wide counts', async () => {
  const worker = await mountWorker(main)
  const first = await worker.request('catalog.get', { limit: 4, offset: 0 })
  const next = await worker.request('catalog.get', { limit: 4, offset: 4 })
  assert.equal(first.items.length, 4)
  assert.equal(first.total, 69)
  assert.equal(next.offset, 4)
  assert.notEqual(first.items[0].id, next.items[0].id)
  const filtered = await worker.request('catalog.get', { query: 'weather' })
  assert.ok(filtered.total < 69)
  assert.equal(filtered.counts.apis, 69)
  assert.equal(filtered.counts.categories, 12)
  const beyond = await worker.request('catalog.get', { offset: 1000 })
  assert.equal(beyond.items.length, 0)
  assert.equal(beyond.total, 69)
  await assert.rejects(() => worker.request('catalog.get', { limit: 'ten' as unknown as number }), /limit must be an integer/)
  await assert.rejects(() => worker.request('catalog.get', { query: 'x'.repeat(201) }), /at most 200/)
  await worker.deactivate()
})

test('health check forces a fresh probe and stores bounded scheduler output', async () => {
  const counter = { calls: 0 }
  await withFetch(okFetch(counter), async () => {
    const host = mockHost({ storage: { health: { generatedAt: 'old', summary: { total: 1, probed: 1, cached: 1, probeOk: 1, probeFailed: 0, needsKey: 0 }, results: { 'open-meteo': { status: 200, latencyMs: 1, checkedAt: NOW, result: 'probe-ok', cached: true, attempts: 0, error: null } } } } })
    const worker = await mountWorker(main, { host })
    assert.equal((await worker.request('health.get')).summary.cached, 1)
    const result = await worker.request('health.check', { ids: ['open-meteo'] })
    assert.equal(result.results['open-meteo'].result, 'probe-ok')
    assert.equal(result.results['open-meteo'].cached, false)
    assert.equal(counter.calls, 1)
    assert.equal((host.data().storage.health as { generatedAt: string }).generatedAt, result.generatedAt)
    assert.equal(worker.posts[0].event, 'health.changed')
    await worker.deactivate()
  })
})

test('checking one API keeps the overall summary instead of replacing it with 1/1', async () => {
  const counter = { calls: 0 }
  await withFetch(okFetch(counter), async () => {
    const stored = {
      'open-meteo': { status: 200, latencyMs: 5, checkedAt: NOW, result: 'probe-ok', cached: false, attempts: 1, error: null },
      'arxiv': { status: 503, latencyMs: 9, checkedAt: NOW, result: 'probe-failed', cached: false, attempts: 2, error: 'Unexpected HTTP 503' },
      'groq': { status: null, latencyMs: 0, checkedAt: NOW, result: 'needs-key', cached: false, attempts: 0, error: null },
      'removed-api': { status: 200, latencyMs: 1, checkedAt: NOW, result: 'probe-ok', cached: false, attempts: 1, error: null }
    }
    const host = mockHost({ storage: { health: { generatedAt: NOW, summary: { total: 1, probed: 1, cached: 0, probeOk: 1, probeFailed: 0, needsKey: 0 }, results: stored } } })
    const worker = await mountWorker(main, { host })
    const before = await worker.request('health.get')
    assert.equal(before.summary.total, 3, 'unknown ids are dropped and the summary is recomputed')
    assert.equal(before.results['removed-api'], undefined)
    const after = await worker.request('health.check', { ids: ['open-meteo'] })
    assert.equal(after.summary.total, 3)
    assert.equal(after.summary.probeOk, 1)
    assert.equal(after.summary.probeFailed, 1)
    assert.equal(after.summary.needsKey, 1)
    assert.equal(after.lastRun?.total, 1)
    assert.equal(main.statusFor(after).text, 'Free APIs: 1/2 up')
    assert.equal(main.statusFor(after).tone, 'warning')
    assert.doesNotMatch(main.statusFor(after).text + main.statusFor(after).tooltip, /open-meteo|arxiv|groq/i)
    await assert.rejects(() => worker.request('health.check', { ids: ['no-such-api'] }), /Unknown API id/)
    await worker.deactivate()
  })
})

test('status bar is idle before any probe and counts only probed APIs after', () => {
  const empty = { generatedAt: null, summary: { total: 0, probed: 0, cached: 0, probeOk: 0, probeFailed: 0, needsKey: 0 }, lastRun: null, results: {} }
  assert.equal(main.statusFor(empty).text, 'Free APIs: idle')
  const allUp = { ...empty, generatedAt: '2026-12-07T00:00:00.000Z', summary: { total: 69, probed: 38, cached: 0, probeOk: 38, probeFailed: 0, needsKey: 31 } }
  assert.equal(main.statusFor(allUp).text, 'Free APIs: 38/38 up')
  assert.equal(main.statusFor(allUp).tone, 'success')
  assert.match(main.statusFor(allUp).tooltip, /Last check/)
})

test('concurrent checks of different APIs are serialized and both results are kept', async () => {
  const counter = { calls: 0 }
  // Slow, uneven responses so the two checks would interleave without the queue.
  const slowFetch = (async (url: string | URL | Request) => {
    counter.calls++
    await new Promise((resolve) => setTimeout(resolve, String(url).includes('open-meteo') ? 40 : 5))
    return { status: 200 } as Response
  }) as typeof fetch
  await withFetch(slowFetch, async () => {
    const host = mockHost()
    const worker = await mountWorker(main, { host })
    const [first, second] = await Promise.all([
      worker.request('health.check', { ids: ['open-meteo'] }),
      worker.request('health.check', { ids: ['arxiv'] })
    ])
    assert.ok(first.results['open-meteo'])
    assert.ok(second.results['open-meteo'], 'the second check merged onto the first')
    assert.ok(second.results['arxiv'])
    const stored = host.data().storage.health as { results: Record<string, unknown>; summary: { total: number; probeOk: number } }
    assert.deepEqual(Object.keys(stored.results).sort(), ['arxiv', 'open-meteo'])
    assert.equal(stored.summary.total, 2)
    assert.equal(stored.summary.probeOk, 2)
    assert.equal(worker.posts.filter((post) => post.event === 'health.changed').length, 2)
    assert.equal(main.statusFor(second).text, 'Free APIs: 2/2 up')
    await worker.deactivate()
  })
})

test('a failed check does not block or poison the next one', async () => {
  const counter = { calls: 0 }
  let failWrites = 1
  let stored: unknown = undefined
  // The first storage write fails, as a full disk would; the queue must still run the next check.
  const host = mockHost({
    results: {
      'storage.get': () => ({ value: stored ?? null }),
      'storage.set': (params: { value?: unknown }) => {
        if (failWrites-- > 0) throw hostError('unavailable', 'disk full')
        stored = params.value
        return { ok: true }
      }
    }
  })
  await withFetch(okFetch(counter), async () => {
    const worker = await mountWorker(main, { host })
    const [broken, next] = await Promise.allSettled([
      worker.request('health.check', { ids: ['arxiv'] }),
      worker.request('health.check', { ids: ['open-meteo'] })
    ])
    assert.equal(broken.status, 'rejected')
    assert.equal(next.status, 'fulfilled', String((next as PromiseRejectedResult).reason) + ' / first: ' + String((broken as PromiseRejectedResult).reason))
    assert.equal((stored as { results: Record<string, { result: string }> }).results['open-meteo'].result, 'probe-ok')
    const later = await worker.request('health.check', { ids: ['arxiv'] })
    assert.deepEqual(Object.keys(later.results).sort(), ['arxiv', 'open-meteo'])
    await worker.deactivate()
  })
})

test('results older than six hours are stale: kept, but never counted as up or down', () => {
  const data = { apis: [{ id: 'open-meteo' }, { id: 'arxiv' }, { id: 'groq' }, { id: 'duckduckgo' }], categories: [], stacks: [], generatedAt: NOW } as never
  const results = {
    'open-meteo': { status: 200, latencyMs: 5, checkedAt: NOW, result: 'probe-ok', cached: false, attempts: 1, error: null },
    'arxiv': { status: 503, latencyMs: 9, checkedAt: HOURS_AGO(7), result: 'probe-failed', cached: false, attempts: 2, error: 'Unexpected HTTP 503' },
    'duckduckgo': { status: 200, latencyMs: 9, checkedAt: HOURS_AGO(30), result: 'probe-ok', cached: false, attempts: 1, error: null },
    'groq': { status: null, latencyMs: 0, checkedAt: HOURS_AGO(30), result: 'needs-key', cached: false, attempts: 0, error: null }
  } as never
  const health = main.healthFor(data, results, NOW, null)
  assert.equal(health.summary.total, 4)
  assert.equal(health.summary.stale, 2)
  assert.equal(health.summary.probeOk, 1)
  assert.equal(health.summary.probeFailed, 0, 'a stale failure is not reported as down')
  assert.equal(health.summary.needsKey, 1, 'needs-key does not age')
  assert.equal(health.results['arxiv'].stale, true)
  assert.equal(health.results['open-meteo'].stale, false)
  const status = main.statusFor(health)
  assert.equal(status.text, 'Free APIs: 1/1 up · 2 stale')
  assert.equal(status.tone, 'success')
  assert.match(status.tooltip, /2 stale/)
  const allStale = main.healthFor(data, { arxiv: (results as Record<string, unknown>)['arxiv'] } as never, HOURS_AGO(7), null)
  assert.equal(main.statusFor(allStale).text, 'Free APIs: 1 stale')
  assert.equal(main.statusFor(allStale).tone, 'neutral')
  assert.doesNotMatch(main.statusFor(allStale).text, /down|0\//)
})

test('keys API reveals only configured state, sorts names and rejects unknown or empty input', async () => {
  const host = mockHost({ secrets: { GROQ_API_KEY: 'never-return-this-value' } })
  const worker = await mountWorker(main, { host })
  const keys = await worker.request('keys.list')
  const names = keys.keys.map((item) => item.envKey)
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)))
  const groq = keys.keys.find((item) => item.envKey === 'GROQ_API_KEY')
  assert.ok(groq?.configured)
  assert.ok(groq?.apis.length)
  assert.equal(JSON.stringify(keys).includes('never-return-this-value'), false)
  await worker.request('keys.set', { envKey: 'GROQ_API_KEY', value: 'new-secret' })
  assert.equal((await worker.request('keys.list')).keys.find((item) => item.envKey === 'GROQ_API_KEY')?.configured, true)
  await worker.request('keys.clear', { envKey: 'GROQ_API_KEY' })
  assert.equal((await worker.request('keys.list')).keys.find((item) => item.envKey === 'GROQ_API_KEY')?.configured, false)
  await assert.rejects(() => worker.request('keys.set', { envKey: 'NOT_IN_CATALOG', value: 'secret' }), /Unknown catalog envKey/)
  await assert.rejects(() => worker.request('keys.set', { envKey: 'GROQ_API_KEY', value: '   ' }), /cannot be empty/)
  await assert.rejects(() => worker.request('keys.set', { envKey: 'GROQ_API_KEY', value: 'x'.repeat(8193) }), /at most 8192/)
  await assert.rejects(() => worker.request('keys.clear', { envKey: '../../etc' }), /Unknown catalog envKey/)
  await worker.deactivate()
})

test('pick ranks with configured keys without exposing their values', async () => {
  const host = mockHost({ secrets: { GROQ_API_KEY: 'super-secret-value' } })
  const worker = await mountWorker(main, { host })
  const weather = await worker.request('pick', { task: 'weather forecast' })
  assert.equal(weather.chosen?.id, 'open-meteo')
  const chat = await worker.request('pick', { task: 'chat' })
  assert.equal(chat.chosen?.id, 'groq')
  assert.equal(JSON.stringify(chat).includes('super-secret-value'), false)
  await assert.rejects(() => worker.request('pick', {}), /Describe a task/)
  const capabilities = await worker.request('capabilities.list')
  assert.ok(capabilities.capabilities.length >= 60)
  assert.ok((capabilities.capabilities.find((item) => item.id === 'weather-forecast')?.count ?? 0) >= 1)
  await worker.deactivate()
})

test('pick ages stored health like the CLI and MCP: a stale probe-ok gets no bonus', async () => {
  const stored = {
    'open-meteo': { status: 200, latencyMs: 1, checkedAt: HOURS_AGO(30), result: 'probe-ok', cached: false, attempts: 1, error: null },
    'noaa-weather': { status: 200, latencyMs: 300, checkedAt: NOW, result: 'probe-ok', cached: false, attempts: 1, error: null }
  }
  const worker = await mountWorker(main, { host: mockHost({ storage: { health: { generatedAt: NOW, summary: { total: 2, probed: 2, cached: 0, probeOk: 2, probeFailed: 0, needsKey: 0 }, lastRun: null, results: stored } } }) })
  const picked = await worker.request('pick', { task: 'previsão do tempo' })
  const shared = await pickApis({ task: 'previsão do tempo', env: {}, health: stored, limit: 5 })
  const order = (result: { chosen: { id: string; score: number; health: string | null } | null; fallback: { id: string; score: number; health: string | null }[] }) =>
    [result.chosen, ...result.fallback].filter(Boolean).map((candidate) => `${candidate?.id}:${candidate?.score}:${candidate?.health}`)
  assert.deepEqual(order(picked), order(shared as never), 'plugin and CLI/MCP rank the same health the same way')
  const meteo = [picked.chosen, ...picked.fallback].find((candidate) => candidate?.id === 'open-meteo')
  const unprobed = await pickApis({ task: 'previsão do tempo', env: {}, health: {}, limit: 5 }) as { chosen: { id: string; score: number } }
  assert.equal(meteo?.health, 'stale')
  assert.equal(meteo?.score, unprobed.chosen.score)
  await worker.deactivate()
})

test('stacks resolve step names and mark the first ready step from configured keys', async () => {
  const worker = await mountWorker(main, { host: mockHost({ secrets: { GROQ_API_KEY: 'k' } }) })
  const { stacks } = await worker.request('stacks.list')
  assert.equal(stacks.length, 6)
  const core = stacks.find((stack) => stack.id === 'agent-core')
  assert.ok(core)
  assert.equal(core.steps.length, core.fallback.length)
  assert.ok(core.steps.every((step) => typeof step.name === 'string' && step.name.length > 0))
  assert.ok(core.steps.some((step) => step.name !== step.id), 'names come from the catalog, not ids')
  const groq = core.steps.find((step) => step.id === 'groq')
  assert.equal(groq?.ready, true)
  assert.equal(core.firstReady, core.steps.find((step) => step.ready)?.id ?? null)
  assert.equal(JSON.stringify(stacks).includes('"k"'), false)
  await worker.deactivate()
})
