import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('plugin manifest registers the MCP server with an absolute existing path', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin', 'orca-plugin.json'), 'utf8'))
  const server = (manifest.contributes?.mcpServers ?? []).find((entry) => entry.name === 'free-api-hub')
  assert.ok(server, 'free-api-hub mcpServers entry is missing')
  assert.equal(server.command, 'node')
  assert.equal(server.args.length, 1)
  const arg = server.args[0]
  assert.ok(path.isAbsolute(arg), `MCP arg must be absolute, got ${arg}`)
  assert.ok(arg.endsWith('/mcp/server.mjs'), `MCP arg must point at mcp/server.mjs, got ${arg}`)
  await access(arg)
})

// Copies the hub (without screenshots, Orca caches or .env) so sync can run on a fixture.
async function hubCopy(health) {
  const { cp, writeFile: write, mkdtemp } = await import('node:fs/promises')
  const os = await import('node:os')
  const target = await mkdtemp(path.join(os.tmpdir(), 'free-api-hub-copy-'))
  const skip = new Set(['.orca', 'node_modules', '.env', 'docs', 'skills'])
  await cp(root, target, { recursive: true, filter: (source) => !skip.has(path.basename(source)) && path.relative(root, source) !== path.join('data', 'health.json') })
  await write(path.join(target, 'data', 'health.json'), `${JSON.stringify(health, null, 2)}\n`)
  return target
}

test('sync packages the health snapshot and both MCP servers rank the same fixture the same way', async () => {
  await import('./helpers/isolate.mjs')
  const { spawnSync } = await import('node:child_process')
  const { rm } = await import('node:fs/promises')
  const now = Date.now()
  const at = (hours) => new Date(now - hours * 3600e3).toISOString()
  const probe = (result, checkedAt, latencyMs = 200) => ({ status: result === 'probe-ok' ? 200 : null, latencyMs, checkedAt, result, cached: false, attempts: 1, error: result === 'probe-failed' ? 'HTTP 503' : null })
  // Open-Meteo: stale probe-ok (must not score); NOAA: fresh probe-ok; Groq: fresh failure.
  const fixture = { generatedAt: at(0), summary: {}, results: { 'open-meteo': probe('probe-ok', at(30), 50), 'noaa-weather': probe('probe-ok', at(1), 900), groq: probe('probe-failed', at(1)) } }
  const copy = await hubCopy(fixture)
  try {
    const synced = spawnSync(process.execPath, [path.join(copy, 'scripts', 'sync-catalog.mjs')], { encoding: 'utf8' })
    assert.equal(synced.status, 0, synced.stderr)
    assert.equal(await readFile(path.join(copy, 'plugin', 'data', 'health.json'), 'utf8'), await readFile(path.join(copy, 'data', 'health.json'), 'utf8'), 'the packaged snapshot is a byte copy')
    assert.deepEqual(JSON.parse(await readFile(path.join(copy, 'data', 'health.json'), 'utf8')), fixture, 'sync never rewrites the canonical file')
    const ask = (server, args) => {
      const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'free_apis_pick', arguments: args } }
      const result = spawnSync(process.execPath, [server], { input: `${JSON.stringify(request)}\n`, encoding: 'utf8', timeout: 10000 })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout).result.structuredContent
    }
    const order = (picked) => [picked.chosen, ...picked.fallback].filter(Boolean).map((candidate) => `${candidate.id}:${candidate.score}:${candidate.health}`)
    for (const args of [{ task: 'previsão do tempo', limit: 5 }, { task: 'fast chat llm', includeMissingKeys: true, limit: 5 }]) {
      const source = ask(path.join(copy, 'mcp', 'server.mjs'), args)
      const packaged = ask(path.join(copy, 'plugin', 'mcp', 'server.mjs'), args)
      assert.deepEqual(order(packaged), order(source), JSON.stringify(args))
      assert.deepEqual(packaged.skipped, source.skipped)
    }
    const weather = ask(path.join(copy, 'plugin', 'mcp', 'server.mjs'), { task: 'previsão do tempo', limit: 5 })
    const meteo = [weather.chosen, ...weather.fallback].find((candidate) => candidate.id === 'open-meteo')
    assert.equal(meteo.health, 'stale', 'the packaged server sees the stale entry, too')
  } finally {
    await rm(copy, { recursive: true, force: true })
  }
})
