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

test('accounts: panel-added keys live in Orca secrets, rotate, record usage and never leak', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const home = mkdtempSync(path.join(os.tmpdir(), 'free-api-hub-worker-'))
  const previous = process.env.FREEEAPI_HOME
  process.env.FREEEAPI_HOME = home
  try {
    const host = mockHost()
    const worker = await mountWorker(main, { host })
    const empty = await worker.request('accounts.list')
    assert.equal(empty.summary.total, 0)
    assert.ok(empty.providers.length >= 40)
    assert.ok(empty.providers.every((provider) => !('paths' in provider)), 'no machine paths reach the panel')
    await assert.rejects(() => worker.request('accounts.add', { provider: 'groq' }), /Paste the API key/)
    await assert.rejects(() => worker.request('accounts.add', { provider: 'nope', value: 'x' }), /Unknown provider/)
    await worker.request('accounts.add', { provider: 'groq', label: 'Work', value: 'groq-secret-one' })
    const two = await worker.request('accounts.add', { provider: 'groq', label: 'Side', value: 'groq-secret-two' })
    assert.deepEqual(two.accounts.map((item) => [item.id, item.envKey, item.credential.type, item.status, item.active]), [
      ['groq-work', 'GROQ_API_KEY', 'orca', 'ready', true],
      ['groq-side', 'GROQ_API_KEY_2', 'orca', 'ready', false]
    ])
    assert.equal((host.data().secrets as Record<string, string>).GROQ_API_KEY_2, 'groq-secret-two')
    const cli = await worker.request('accounts.add', { provider: 'github', label: 'Main' })
    assert.equal(cli.accounts.find((item) => item.provider === 'github')?.credential.type, 'cli')
    await assert.rejects(() => worker.request('accounts.setKey', { account: 'github-main', value: 'x' }), /signs in through its CLI/)

    const marked = await worker.request('accounts.mark', { account: 'groq-work', used: 3 })
    assert.equal(marked.accounts.find((item) => item.id === 'groq-work')?.window.used, 3)
    const next = await worker.request('accounts.next', { provider: 'groq' })
    assert.deepEqual([next.account?.id, next.switched, next.exportAs], ['groq-side', true, 'GROQ_API_KEY'])
    const used = await worker.request('accounts.use', { provider: 'groq', account: 'groq-work' })
    assert.equal(used.accounts.find((item) => item.id === 'groq-work')?.active, true)
    const reset = await worker.request('accounts.reset', { account: 'groq-work' })
    assert.equal(reset.accounts.find((item) => item.id === 'groq-work')?.window.used, 0)

    // Clearing GROQ_API_KEY makes groq-work need a login; the pick then reaches Groq through
    // groq-side's own Orca secret (GROQ_API_KEY_2) and names that account.
    await worker.request('keys.clear', { envKey: 'GROQ_API_KEY' })
    const after = await worker.request('accounts.list')
    assert.equal(after.accounts.find((item) => item.id === 'groq-work')?.status, 'login-required')
    const chat = await worker.request('pick', { task: 'fast chat llm' })
    assert.equal(chat.chosen?.id, 'groq')
    assert.equal(chat.chosen?.account?.id, 'groq-side')
    assert.deepEqual(chat.chosen?.accounts?.map((item) => item.status), ['login-required', 'ready'])
    const stored = JSON.parse(readFileSync(path.join(home, 'accounts.json'), 'utf8'))
    assert.ok(!JSON.stringify(stored).includes('groq-secret'), 'accounts.json holds references only')
    const all = JSON.stringify([empty, two, cli, marked, next, used, reset, chat])
    assert.ok(!all.includes('groq-secret-one') && !all.includes('groq-secret-two'), 'no secret value is ever returned')
    await worker.deactivate()
  } finally {
    if (previous === undefined) delete process.env.FREEEAPI_HOME
    else process.env.FREEEAPI_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('the worker passes a secret checker: an Orca-only account is ready in the panel, panel-only for CLI/MCP', async () => {
  const { addAccount, emptyStore, nextAccount, statusOf } = await import('./lib/accounts.mjs')
  const { findProvider } = await import('./lib/account-providers.mjs')
  const store = emptyStore()
  const account = addAccount(store, await findProvider('groq'), { label: 'Panel', credentialType: 'orca', envKey: 'GROQ_API_KEY_PANEL' })
  const reads: string[] = []
  const withSecret = await main.panelCredentials({ secrets: { get: async (key: string) => { reads.push(key); return key === 'GROQ_API_KEY_PANEL' ? 'stored' : undefined } } } as never, store)
  const withoutSecret = await main.panelCredentials({ secrets: { get: async () => undefined } } as never, store)
  assert.deepEqual(reads, ['GROQ_API_KEY_PANEL'], 'only Orca-secret keys are read')
  assert.equal(statusOf(account, { credentials: withSecret }), 'ready')
  assert.equal(nextAccount(store, 'groq', { credentials: withSecret })?.id, account.id)
  assert.equal(statusOf(account, { credentials: withoutSecret }), 'login-required')
  assert.equal(nextAccount(store, 'groq', { credentials: withoutSecret }), null)
  assert.equal(statusOf(account, { credentials: { env: {} } }), 'panel-only', 'the CLI/MCP view of the same account')
  assert.equal(JSON.stringify(withSecret).includes('stored'), false, 'the checker keeps presence, not values')
})
