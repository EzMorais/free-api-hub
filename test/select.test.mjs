import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCatalog, validateCatalog } from '../lib/catalog.mjs'
import { resolveCapabilities, selectApis, mergeHealthResults, normalizeText } from '../lib/select.mjs'

const data = await loadCatalog()

test('resolveCapabilities matches Portuguese, English and exact ids', () => {
  assert.equal(resolveCapabilities(data, 'previsão do tempo')[0].id, 'weather-forecast')
  assert.equal(resolveCapabilities(data, 'previsao do tempo')[0].id, 'weather-forecast')
  assert.equal(resolveCapabilities(data, 'embeddings')[0].id, 'embeddings')
  assert.deepEqual(resolveCapabilities(data, 'weather-forecast'), [{ id: 'weather-forecast', matchScore: 100 }])
  assert.equal(resolveCapabilities(data, '')[0], undefined)
  assert.equal(normalizeText('Previsão do Tempo'), 'previsao do tempo')
})

test('selectApis prefers a no-key API over a keyed one without a key', () => {
  const result = selectApis(data, { task: 'weather forecast', env: {} })
  assert.equal(result.chosen.id, 'open-meteo')
  assert.equal(result.chosen.capability, 'weather-forecast')
  assert.ok(result.chosen.ready)
  assert.ok(result.skipped.some((item) => item.id === 'openweathermap' && item.reason === 'missing OPENWEATHER_API_KEY'))
  assert.ok(result.fallback.every((candidate) => candidate.id !== 'open-meteo'))
})

test('selectApis lets a keyed API win once its key is configured', () => {
  const withoutKey = selectApis(data, { task: 'chat', env: {}, includeMissingKeys: true })
  assert.equal(withoutKey.chosen.ready, false)
  const withKey = selectApis(data, { task: 'chat', env: { GROQ_API_KEY: 'test-key' } })
  assert.equal(withKey.chosen.id, 'groq')
  assert.equal(withKey.chosen.ready, true)
  assert.ok(withKey.chosen.reasons.includes('GROQ_API_KEY configured'))
  const missing = selectApis(data, { task: 'chat', env: {} })
  assert.equal(missing.chosen, null)
  assert.ok(missing.skipped.every((item) => item.reason.startsWith('missing ')))
})

test('selectApis demotes a failed probe and honours card requirements', () => {
  const health = { 'open-meteo': { result: 'probe-failed', latencyMs: 0, error: 'HTTP 503' }, 'noaa-weather': { result: 'probe-ok', latencyMs: 400 } }
  const result = selectApis(data, { task: 'weather forecast', env: {}, health })
  assert.equal(result.chosen.id, 'noaa-weather')
  assert.ok(result.fallback.some((candidate) => candidate.id === 'open-meteo' && candidate.health === 'probe-failed'))
  const card = selectApis(data, { capability: 'ocr-vision', env: {} })
  assert.equal(card.chosen, null)
  assert.deepEqual(card.skipped, [{ id: 'google-cloud-vision', reason: 'card required' }])
  assert.equal(selectApis(data, { capability: 'ocr-vision', env: {}, allowCard: true, includeMissingKeys: true }).chosen.id, 'google-cloud-vision')
})

test('selectApis keeps missing-key APIs with includeMissingKeys and never throws on unknown tasks', () => {
  const kept = selectApis(data, { task: 'chat', env: {}, includeMissingKeys: true })
  assert.equal(kept.chosen.ready, false)
  assert.ok(kept.chosen.reasons.some((reason) => reason.startsWith('missing ')))
  const unknown = selectApis(data, { task: 'zzzzzzz nonsense' })
  assert.equal(unknown.chosen, null)
  assert.deepEqual(unknown.fallback, [])
  const fallback = selectApis(data, { task: 'open-meteo' })
  assert.ok(fallback.chosen)
  assert.ok(fallback.capabilities.length >= 1)
})

test('selectApis respects the fallback limit and merges health results', () => {
  const result = selectApis(data, { task: 'chat', env: {}, includeMissingKeys: true, limit: 3 })
  assert.equal(result.fallback.length, 2)
  assert.equal(mergeHealthResults([{ id: 'a', result: 'probe-ok', latencyMs: 1 }]).a.result, 'probe-ok')
  assert.deepEqual(mergeHealthResults(undefined), {})
})

test('resolveCapabilities covers Portuguese geocoding and chat keywords', () => {
  assert.equal(resolveCapabilities(data, 'geocodificar endereço')[0].id, 'geocoding')
  assert.equal(resolveCapabilities(data, 'geocodificar endereco')[0].id, 'geocoding')
  assert.equal(resolveCapabilities(data, 'geocodificação')[0].id, 'geocoding')
  assert.equal(resolveCapabilities(data, 'resumir texto com IA')[0].id, 'chat')
  assert.equal(resolveCapabilities(data, 'resumir texto com ia')[0].id, 'chat')
  for (const capability of data.capabilities) {
    assert.ok(capability.keywords.length >= 6, `${capability.id} needs at least 6 keywords`)
  }
})

test('single image words resolve to stock photos while image phrases stay in image understanding', () => {
  for (const word of ['foto', 'fotos', 'imagem', 'imagens', 'photo', 'photos', 'image', 'picture']) {
    assert.equal(resolveCapabilities(data, word)[0].id, 'stock-photos', word)
  }
  assert.equal(resolveCapabilities(data, 'analisar imagem')[0].id, 'image-understanding')
  assert.equal(resolveCapabilities(data, 'descrever imagem')[0].id, 'image-understanding')
  assert.equal(resolveCapabilities(data, 'vision')[0].id, 'image-understanding')
  assert.equal(resolveCapabilities(data, 'ler texto de imagem OCR')[0].id, 'ocr-vision')
})

test('selectApis resolves several needs and drops weak matches', () => {
  const result = selectApis(data, { task: 'dados do clima e geocodificar endereço', env: {} })
  assert.ok(result.capabilities.includes('weather-forecast'))
  assert.ok(result.capabilities.includes('geocoding'))
  assert.equal(result.chosen.capability, 'weather-forecast')
  assert.ok(result.perCapability['weather-forecast'].chosen)
  assert.ok(result.perCapability.geocoding.chosen)
  const stock = selectApis(data, { task: 'imagem foto stock', env: {}, includeMissingKeys: true })
  const stockIds = [stock.chosen, ...stock.fallback].filter(Boolean).map((candidate) => candidate.id)
  assert.equal(stock.chosen.capability, 'stock-photos')
  assert.ok(!stockIds.includes('alpha-vantage'), 'stock-quotes must not be pulled in by "stock"')
})

test('chosen and fallback contain one entry per API id', () => {
  for (const task of ['dados do clima e geocodificar endereço', 'weather forecast chat', 'stock photos']) {
    const result = selectApis(data, { task, env: {}, includeMissingKeys: true, limit: 20 })
    const ids = [result.chosen, ...result.fallback].filter(Boolean).map((candidate) => candidate.id)
    assert.equal(new Set(ids).size, ids.length, `${task} returned a duplicate API id`)
  }
})

test('validateCatalog accepts the real catalog with bestFor and capabilities', async () => {
  const validation = await validateCatalog()
  assert.deepEqual(validation.errors, [])
  assert.equal(validation.counts.capabilities, data.capabilities.length)
  assert.ok(data.apis.every((api) => api.bestFor.length >= 1 && api.bestFor.length <= 4))
  assert.ok(data.apis.every((api) => api.bestFor.every((entry) => data.capabilities.some((capability) => capability.id === entry.capability))))
  assert.equal(new Set(data.capabilities.map((capability) => capability.id)).size, data.capabilities.length)
})
