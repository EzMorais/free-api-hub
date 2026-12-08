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
