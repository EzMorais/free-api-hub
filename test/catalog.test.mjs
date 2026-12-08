import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCatalog, queryCatalog, validateCatalog, assertSchemaVersion } from '../lib/catalog.mjs'
import { endpointKey, mergeCandidate } from '../lib/merge.mjs'

test('real catalog integrity and schema version', async () => {
  const data = await loadCatalog()
  const validation = await validateCatalog()
  assert.equal(data.apis.length, 69)
  assert.equal(data.categories.length, 12)
  assert.equal(data.stacks.length, 6)
  assert.deepEqual(validation.errors, [])
  assert.equal(new Set(data.apis.map((api) => api.id)).size, data.apis.length)
  assert.throws(() => assertSchemaVersion(2), /Unsupported catalog schemaVersion 2/)
  assert.equal(assertSchemaVersion(1), 1)
  for (const api of data.apis) {
    assert.ok(api.name && api.description && api.category && api.auth)
    assert.ok(data.categories.some((category) => category.id === api.category))
    assert.match(api.envKey ?? 'NO_KEY', /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)$/)
    assert.ok(api.sources.length && api.sources.every((source) => source.url.startsWith('https://')))
    assert.match(api.probe.url, /^https:\/\//)
  }
  for (const stack of data.stacks) for (const id of stack.fallback) assert.ok(data.apis.some((api) => api.id === id))
})

test('query pagination, normalization and filters', async () => {
  const first = await queryCatalog({ limit: 5, offset: 0 })
  const next = await queryCatalog({ limit: 5, offset: 5 })
  assert.equal(first.total, 69)
  assert.equal(first.items.length, 5)
  assert.equal(next.offset, 5)
  assert.notEqual(first.items[0].id, next.items[0].id)
  assert.ok((await queryCatalog({ query: '  WEATHER ', limit: 100 })).items.some((api) => api.id === 'open-meteo'))
  assert.ok((await queryCatalog({ hasKey: false, recurring: true, limit: 100 })).items.every((api) => !api.envKey && api.freeTier.recurring))
  assert.ok((await queryCatalog({ category: 'weather', tag: 'no-key', limit: 100 })).items.every((api) => api.category === 'weather' && api.tags.includes('no-key')))
})

test('merge rejects duplicate endpoints and protects changed ids', () => {
  const current = { id: 'api-a', name: 'A', category: 'dev', description: 'API A', auth: 'none', homepage: 'https://a.test', docsUrl: 'https://a.test/docs', baseUrl: 'https://API.test/v1/', freeTier: { summary: 'Free', limits: 'not published', recurring: true, cardRequired: false, commercialUse: 'unknown', dataPolicy: 'unknown' }, probe: { url: 'https://api.test/v1/x', method: 'GET', expectStatus: [200], requiresKey: false }, example: { language: 'bash', code: 'curl https://a.test' }, tags: [], stacks: [], sources: [{ url: 'https://a.test/docs' }] }
  const sameEndpoint = { ...current, id: 'api-b', baseUrl: 'https://api.test/v1', probe: { ...current.probe, url: 'https://API.test/v1/y' } }
  const changedHost = { ...current, name: 'A2', baseUrl: 'https://other.test/v1' }
  const apis = [current]
  assert.equal(endpointKey(current), 'api.test/v1')
  assert.equal(mergeCandidate(apis, sameEndpoint).action, 'conflict')
  assert.equal(mergeCandidate(apis, { ...current, baseUrl: 'https://api.test/v2' }).action, 'updated')
  assert.equal(mergeCandidate(apis, changedHost).action, 'conflict')
  assert.equal(mergeCandidate(apis, changedHost, { force: true }).action, 'updated')
  assert.equal(apis[0].name, 'A2')
})

test('query engine folds case on exact filters and handles page boundaries', async () => {
  const data = await loadCatalog()
  const { queryCatalogData } = await import('../lib/query.mjs')
  const lower = queryCatalogData(data, { tag: 'no-key', category: 'weather', limit: 500 })
  const mixed = queryCatalogData(data, { tag: ' No-Key ', category: 'WEATHER', limit: 500 })
  assert.ok(lower.total > 0)
  assert.deepEqual(mixed.items.map((api) => api.id), lower.items.map((api) => api.id))
  assert.equal(queryCatalogData(data, { query: '   ' }).total, data.apis.length, 'blank query is no filter')
  const beyond = queryCatalogData(data, { offset: 10_000 })
  assert.equal(beyond.items.length, 0)
  assert.equal(beyond.total, data.apis.length)
  assert.equal(queryCatalogData(data, { limit: 0 }).limit, 1, 'explicit zero clamps to the minimum page')
  assert.equal(queryCatalogData(data, { limit: 'abc' }).limit, 100)
  assert.equal(queryCatalogData(data, { limit: 10_000 }).limit, 500)
  assert.equal(queryCatalogData(data, { offset: -5 }).offset, 0)
  const byCategory = queryCatalogData(data, { sort: 'category', limit: 500 }).items
  for (let i = 1; i < byCategory.length; i++) {
    const order = byCategory[i - 1].category.localeCompare(byCategory[i].category) || byCategory[i - 1].id.localeCompare(byCategory[i].id)
    assert.ok(order < 0, 'sort is total: category, then id')
  }
  assert.throws(() => queryCatalogData(data, { sort: 'latency' }), /Unsupported sort field/)
})

test('catalog text has no UTF-8 mojibake (double-encoded characters)', async () => {
  const { readFile } = await import('node:fs/promises')
  const { hubRoot } = await import('../lib/catalog.mjs')
  for (const name of ['apis.json', 'categories.json', 'stacks.json', 'capabilities.json']) {
    const text = await readFile(`${hubRoot}/catalog/${name}`, 'utf8')
    const match = /[ÃÂ][\u0080-¿]|â€/.exec(text)
    assert.equal(match, null, `${name} contains mojibake near: ${match ? text.slice(Math.max(0, match.index - 30), match.index + 30) : ''}`)
  }
})
