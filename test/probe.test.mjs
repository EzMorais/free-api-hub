import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { runChecks, summarizeResults } from '../lib/probe.mjs'

const makeApi = (id, url, { key = false, expected = [200] } = {}) => ({ id, category: 'test', probe: { url, method: 'GET', expectStatus: expected, requiresKey: key } })
const dataset = (apis) => ({ apis, categories: [], stacks: [] })

test('scheduler bounds global and per-host concurrency', async () => {
  const apis = Array.from({ length: 8 }, (_, index) => makeApi(`api-${index}`, `https://${index < 6 ? 'one.test' : 'two.test'}/p${index}`))
  let active = 0, maximum = 0
  const hosts = new Map()
  let maxHost = 0
  const fetchImpl = async (url) => {
    const host = new URL(url).hostname
    active++; maximum = Math.max(maximum, active)
    hosts.set(host, (hosts.get(host) ?? 0) + 1); maxHost = Math.max(maxHost, hosts.get(host))
    await new Promise((resolve) => setTimeout(resolve, 15))
    active--; hosts.set(host, hosts.get(host) - 1)
    return { status: 200 }
  }
  const result = await runChecks({ all: true, catalogData: dataset(apis), cache: {}, concurrency: 3, perHost: 1, fetchImpl })
  assert.equal(result.summary.total, 8)
  assert.ok(maximum <= 3)
  assert.ok(maximum >= 2)
  assert.equal(maxHost, 1)
})

test('scheduler TTL caches results and force bypasses cache', async () => {
  const api = makeApi('cached', 'https://cache.test/')
  const now = Date.now()
  const cache = { results: { cached: { status: 200, latencyMs: 5, checkedAt: new Date(now - 1000).toISOString(), result: 'probe-ok', error: null } } }
  let calls = 0
  const opts = { ids: ['cached'], catalogData: dataset([api]), cache, now, maxAgeMs: 5000, fetchImpl: async () => { calls++; return { status: 200 } } }
  const cached = await runChecks(opts)
  assert.equal(cached.results[0].cached, true)
  assert.equal(calls, 0)
  const fresh = await runChecks({ ...opts, force: true })
  assert.equal(fresh.results[0].cached, false)
  assert.equal(fresh.results[0].attempts, 1)
  assert.equal(calls, 1)
})

test('scheduler retries 5xx and network errors once, but never retries 4xx', async () => {
  const api = makeApi('retry', 'https://retry.test/')
  let calls = 0
  const recovered = await runChecks({ ids: ['retry'], catalogData: dataset([api]), cache: {}, force: true, fetchImpl: async () => (++calls === 1 ? { status: 503 } : { status: 200 }) })
  assert.equal(recovered.results[0].result, 'probe-ok')
  assert.equal(recovered.results[0].attempts, 2)
  calls = 0
  const denied = await runChecks({ ids: ['retry'], catalogData: dataset([api]), cache: {}, force: true, fetchImpl: async () => { calls++; return { status: 404 } } })
  assert.equal(denied.results[0].result, 'probe-failed')
  assert.equal(denied.results[0].attempts, 1)
  assert.equal(calls, 1)
  calls = 0
  const network = await runChecks({ ids: ['retry'], catalogData: dataset([api]), cache: {}, force: true, fetchImpl: async () => { if (++calls === 1) throw new Error('offline'); return { status: 200 } } })
  assert.equal(network.results[0].result, 'probe-ok')
  assert.equal(network.results[0].attempts, 2)
})

test('probe timeout is bounded and keyed APIs never fetch', async (t) => {
  const server = createServer((_request, _response) => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${server.address().port}/hang`
  const timeout = await runChecks({ ids: ['hang'], catalogData: dataset([makeApi('hang', url)]), cache: {}, force: true, timeoutMs: 20, fetchImpl: globalThis.fetch })
  assert.equal(timeout.results[0].result, 'probe-failed')
  assert.equal(timeout.results[0].attempts, 2)
  assert.match(timeout.results[0].error, /Timed out|timeout/i)
  let calls = 0
  const keyed = await runChecks({ ids: ['keyed'], catalogData: dataset([makeApi('keyed', 'https://keyed.test/', { key: true })]), cache: {}, fetchImpl: async () => { calls++; throw new Error('must not fetch') } })
  assert.equal(keyed.results[0].result, 'needs-key')
  assert.equal(calls, 0)
})

test('probes release the response body and never let a malformed probe URL reject the run', async () => {
  let cancelled = 0
  const body = { cancel: async () => { cancelled++ } }
  const apis = [makeApi('good', 'https://good.test/'), makeApi('broken', 'not a url'), makeApi('ftp', 'ftp://files.test/')]
  const result = await runChecks({ all: true, catalogData: dataset(apis), cache: {}, force: true, fetchImpl: async () => ({ status: 200, body }) })
  assert.equal(cancelled, 1)
  const byId = Object.fromEntries(result.results.map((item) => [item.id, item]))
  assert.equal(byId.good.result, 'probe-ok')
  assert.equal(byId.broken.result, 'probe-failed')
  assert.match(byId.broken.error, /probe\.url/)
  assert.equal(byId.ftp.result, 'probe-failed')
  assert.equal(result.summary.probeFailed, 2)
})

test('invalid timeouts fall back to a bounded default instead of failing every probe', async () => {
  const result = await runChecks({ ids: ['ok'], catalogData: dataset([makeApi('ok', 'https://ok.test/')]), cache: {}, force: true, timeoutMs: Number.NaN, fetchImpl: async (_url, init) => { assert.ok(init.signal instanceof AbortSignal); return { status: 200 } } })
  assert.equal(result.results[0].result, 'probe-ok')
})

test('summarizeResults counts lists and stored maps the same way', () => {
  const list = [
    { id: 'a', result: 'probe-ok', cached: false },
    { id: 'b', result: 'probe-failed', cached: true },
    { id: 'c', result: 'needs-key', cached: false },
    { id: 'd', result: 'probe-ok', cached: true }
  ]
  const expected = { total: 4, probed: 1, cached: 2, probeOk: 2, probeFailed: 1, needsKey: 1 }
  assert.deepEqual(summarizeResults(list), expected)
  assert.deepEqual(summarizeResults(Object.fromEntries(list.map(({ id, ...rest }) => [id, rest]))), expected)
  assert.deepEqual(summarizeResults(undefined), { total: 0, probed: 0, cached: 0, probeOk: 0, probeFailed: 0, needsKey: 0 })
})
