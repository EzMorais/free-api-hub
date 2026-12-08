import './helpers/isolate.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli = path.join(root, 'cli', 'hub.mjs')
function run(...args) { return spawnSync(process.execPath, [cli, ...args], { cwd: process.env.TEMP, encoding: 'utf8', timeout: 10000 }) }
function json(...args) { const result = run(...args, '--json'); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout) }

test('CLI JSON read commands and pagination work from another cwd', () => {
  const page = json('list', '--limit', '7', '--offset', '14')
  assert.equal(page.total, 69); assert.equal(page.items.length, 7); assert.equal(page.offset, 14)
  assert.ok(json('search', 'weather', '--limit', '50').items.some((api) => api.id === 'open-meteo'))
  assert.equal(json('show', 'open-meteo').id, 'open-meteo')
  assert.equal(json('stacks').length, 6)
  assert.equal(json('stacks', 'agent-core')[0].id, 'agent-core')
  assert.equal(run('env', 'agent-core').stdout.trim().split(/\r?\n/)[0], 'GROQ_API_KEY=')
  assert.equal(json('validate').valid, true)
})

test('CLI exports JSON, markdown and CSV', () => {
  assert.match(run('export', '--format', 'md').stdout, /\| ID \| Name \| Category/)
  assert.match(run('export', '--format', 'csv').stdout, /"ID","Name","Category"/)
  assert.equal(JSON.parse(run('export', '--format', 'json').stdout).length, 69)
})

test('CLI automatic selection picks a usable API and lists capabilities', () => {
  const picked = json('pick', 'weather', 'forecast')
  assert.equal(picked.chosen.id, 'open-meteo')
  assert.equal(picked.chosen.capability, 'weather-forecast')
  assert.ok(Array.isArray(picked.fallback))
  assert.ok(json('pick', 'embeddings', '--limit', '2', '--include-missing-keys').chosen)
  const capabilities = json('capabilities')
  assert.ok(capabilities.length >= 60)
  assert.equal(capabilities.find((capability) => capability.id === 'weather-forecast').top, 'Open-Meteo (open-meteo)')
  assert.match(run('pick').stderr, /requires a task or --capability/)
  assert.match(run('show', 'open-meteo').stdout, /Best for: weather-forecast/)
})

test('CLI errors distinguish usage from unknown records', () => {
  assert.equal(run('search').status, 2)
  assert.equal(run('check').status, 2)
  assert.equal(run('show', 'missing-id').status, 1)
  assert.equal(run('stacks', 'missing-stack').status, 1)
  assert.equal(run('list', '--unknown').status, 2)
  assert.equal(run('list', '--limit', 'abc').status, 2)
})

test('CLI edge cases: missing ids, empty pages and unknown categories', () => {
  assert.equal(run('show').status, 2, 'missing id is a usage error')
  assert.match(run('show').stderr, /show requires an API id/)
  assert.match(run('list', '--category', 'nope').stdout, /No APIs matched\./)
  assert.match(run('list', '--offset', '500').stdout, /No results at offset 500; 69 total/)
  assert.doesNotMatch(run('list', '--offset', '500').stdout, /Showing 501/)
  const badCategory = run('check', '--category', 'nope')
  assert.equal(badCategory.status, 2)
  assert.match(badCategory.stderr, /Unknown category: nope/)
})

