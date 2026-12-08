import './helpers/isolate.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { hubRoot, loadCatalog, pickApis } from '../lib/catalog.mjs'
import { HEALTH_TTL_MS, ageHealthResults, isFreshResult, isStaleResult } from '../lib/health.mjs'
import { defaultMaxAgeMs } from '../lib/probe.mjs'
import { selectApis } from '../lib/select.mjs'
import { readEnv } from '../lib/env.mjs'

const NOW = Date.parse('2026-12-07T12:00:00.000Z')
const ago = (hours) => new Date(NOW - hours * 3600000).toISOString()
const probe = (result, checkedAt, latencyMs = 300) => ({ status: result === 'probe-ok' ? 200 : null, latencyMs, checkedAt, result, cached: false, attempts: 1, error: null })
const scoreOf = (picked, id) => [picked.chosen, ...picked.fallback].find((candidate) => candidate?.id === id)

test('one freshness rule: six hours from checkedAt, needs-key never ages', () => {
  assert.equal(HEALTH_TTL_MS, 6 * 60 * 60 * 1000)
  assert.equal(defaultMaxAgeMs, HEALTH_TTL_MS, 'the probe cache and selection share the TTL')
  assert.equal(isFreshResult(probe('probe-ok', ago(5.9)), NOW), true)
  assert.equal(isFreshResult(probe('probe-ok', ago(6)), NOW), false)
  assert.equal(isStaleResult(probe('probe-ok', ago(7)), NOW), true)
  assert.equal(isStaleResult(probe('probe-failed', ago(7)), NOW), true)
  assert.equal(isStaleResult(probe('probe-ok', 'not a date'), NOW), true)
  assert.equal(isStaleResult(probe('needs-key', ago(100)), NOW), false)
  const stored = { a: probe('probe-ok', ago(7)), b: probe('probe-ok', ago(1)) }
  const aged = ageHealthResults(stored, NOW)
  assert.equal(aged.a.result, 'stale')
  assert.equal(aged.a.lastResult, 'probe-ok')
  assert.equal(aged.b.result, 'probe-ok')
  assert.equal(stored.a.result, 'probe-ok', 'the stored record is not mutated')
  assert.deepEqual(ageHealthResults({ results: stored }, NOW), aged, 'a whole health file works too')
})

test('a stale probe-ok scores like no probe; a fresh probe-ok keeps its bonus', async () => {
  const task = 'previsão do tempo'
  const none = await pickApis({ task, env: {}, health: {}, now: NOW })
  const stale = await pickApis({ task, env: {}, health: { 'open-meteo': probe('probe-ok', ago(30)) }, now: NOW })
  const fresh = await pickApis({ task, env: {}, health: { 'open-meteo': probe('probe-ok', ago(1)) }, now: NOW })
  const base = scoreOf(none, 'open-meteo')
  assert.ok(base)
  assert.equal(scoreOf(stale, 'open-meteo').score, base.score, 'the stale entry adds nothing')
  assert.equal(scoreOf(stale, 'open-meteo').health, 'stale')
  assert.ok(scoreOf(stale, 'open-meteo').reasons.some((reason) => /older than 6 h/.test(reason)))
  assert.ok(scoreOf(fresh, 'open-meteo').score > base.score, 'a fresh probe-ok still gets the bonus')
  assert.deepEqual([stale.chosen, ...stale.fallback].map((c) => c.id), [none.chosen, ...none.fallback].map((c) => c.id))
  // Two equivalent APIs: the stale probe-ok on b must not lift it above a (ties break on id).
  const twin = (id) => ({ id, name: id, auth: 'none', envKey: null, freeTier: { recurring: true }, bestFor: [{ capability: 'weather-forecast', score: 8, why: 'test' }] })
  const pair = { apis: [twin('a-api'), twin('b-api')], capabilities: [{ id: 'weather-forecast', name: 'Weather forecast', keywords: [] }], categories: [], stacks: [] }
  const rank = (stored) => { const picked = selectApis(pair, { capability: 'weather-forecast', env: {}, health: ageHealthResults(stored, NOW) }); return [picked.chosen, ...picked.fallback].map((c) => c.id) }
  assert.deepEqual(rank({}), ['a-api', 'b-api'])
  assert.deepEqual(rank({ 'b-api': probe('probe-ok', ago(48), 1) }), ['a-api', 'b-api'], 'stale probe-ok gives no edge')
  assert.deepEqual(rank({ 'b-api': probe('probe-ok', ago(1), 1) }), ['b-api', 'a-api'], 'fresh probe-ok does')
  const data = await loadCatalog()
  // A stale failure is not punished either: it says nothing about today.
  const failedLongAgo = await pickApis({ task, env: {}, health: { 'open-meteo': probe('probe-failed', ago(30)) }, now: NOW })
  assert.equal(failedLongAgo.chosen.id, none.chosen.id)
  // Raw panel records flagged stale are unscored even without aging.
  const raw = selectApis(data, { task, env: {}, health: { 'open-meteo': { ...probe('probe-ok', ago(1)), stale: true } } })
  assert.equal(scoreOf(raw, 'open-meteo').score, base.score)
})

test('CLI pick and MCP free_apis_pick agree with the shared selection for the same health file', async () => {
  const task = 'previsão do tempo'
  const shared = await pickApis({ task, limit: 5, env: await readEnv(hubRoot) })
  const cli = spawnSync(process.execPath, [path.join(hubRoot, 'cli', 'hub.mjs'), 'pick', task, '--limit', '5', '--json'], { cwd: process.env.TEMP, encoding: 'utf8', timeout: 10000 })
  assert.equal(cli.status, 0, cli.stderr)
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'free_apis_pick', arguments: { task, limit: 5 } } }
  const results = []
  for (const server of [path.join(root, 'mcp', 'server.mjs'), path.join(root, 'plugin', 'mcp', 'server.mjs')]) {
    const mcp = spawnSync(process.execPath, [server], { cwd: process.env.TEMP, input: `${JSON.stringify(request)}\n`, encoding: 'utf8', timeout: 10000 })
    assert.equal(mcp.status, 0, mcp.stderr)
    results.push(JSON.parse(mcp.stdout.trim()).result.structuredContent)
  }
  const order = (picked) => [picked.chosen, ...picked.fallback].filter(Boolean).map((candidate) => `${candidate.id}:${candidate.score}:${candidate.health}`)
  assert.deepEqual(order(JSON.parse(cli.stdout)), order(shared))
  assert.deepEqual(order(results[0]), order(shared), 'source MCP server')
  assert.equal(results[1].chosen?.id, shared.chosen?.id, 'packaged MCP copy picks the same API')
})
