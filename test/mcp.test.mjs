import './helpers/isolate.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { loadCatalog } from '../lib/catalog.mjs'

test('MCP stdio implements initialize, listing and all tool families', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const catalog = await loadCatalog()
  const keyed = catalog.apis.find((api) => api.probe.requiresKey)
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'free_apis_search', arguments: { query: 'open-meteo', limit: 3 } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'free_apis_get', arguments: { id: 'open-meteo' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'free_apis_stacks', arguments: {} } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'free_apis_check', arguments: { ids: [keyed.id], force: true } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'free_apis_categories', arguments: {} } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'free_apis_pick', arguments: { task: 'previsao do tempo', limit: 2 } } },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'free_apis_capabilities', arguments: {} } }
  ]
  const result = spawnSync(process.execPath, [path.join(root, 'mcp', 'server.mjs')], { input: `${requests.map((item) => JSON.stringify(item)).join('\n')}\n`, encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  const messages = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line))
  assert.equal(messages.length, 9)
  assert.equal(messages[0].result.serverInfo.name, 'free-api-hub')
  const toolNames = messages[1].result.tools.map((tool) => tool.name)
  assert.deepEqual(toolNames, ['free_apis_search', 'free_apis_get', 'free_apis_pick', 'free_apis_capabilities', 'free_apis_stacks', 'free_apis_check', 'free_apis_categories', 'free_apis_accounts', 'free_apis_account_next', 'free_apis_account_mark', 'free_apis_account_paths'])
  assert.equal(messages[2].result.structuredContent.items[0].id, 'open-meteo')
  assert.equal(messages[3].result.structuredContent.id, 'open-meteo')
  assert.equal(messages[4].result.structuredContent.stacks.length, 6, 'structuredContent is always an object')
  assert.equal(messages[5].result.structuredContent.results[0].result, 'needs-key')
  assert.equal(messages[6].result.structuredContent.categories.length, 12)
  assert.equal(messages[7].result.structuredContent.chosen.id, 'open-meteo')
  assert.equal(messages[8].result.structuredContent.total, 61)
  assert.equal(result.stderr, '')
})

test('MCP returns protocol errors for bad input and tool errors for bad arguments', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const lines = [
    '{not json',
    JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'free_apis_nope', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'free_apis_get', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'free_apis_check', arguments: { ids: 'groq' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'free_apis_search', arguments: { limit: 0 } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'free_apis_search', arguments: { category: 'nope' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'free_apis_search', arguments: { querry: 'typo' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'free_apis_pick', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
  ]
  const result = spawnSync(process.execPath, [path.join(root, 'mcp', 'server.mjs')], { input: `${lines.join('\n')}\n`, encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  const messages = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line))
  assert.equal(messages.length, 11, 'the notification gets no response')
  assert.ok(messages.every((message) => message.jsonrpc === '2.0'))
  assert.deepEqual([messages[0].id, messages[0].error.code], [null, -32700])
  assert.deepEqual([messages[1].id, messages[1].error.code], [null, -32600])
  assert.equal(messages[2].error.code, -32601)
  assert.equal(messages[3].error.code, -32602)
  for (const [index, pattern] of [[4, /missing required argument "id"/], [5, /"ids" must be an array/], [6, /"limit" must be an integer/], [7, /Unknown category "nope"/], [8, /unknown argument "querry"/], [9, /pass a task or a capability/]]) {
    assert.equal(messages[index].result.isError, true, `message ${index}`)
    assert.match(messages[index].result.content[0].text, pattern)
  }
  assert.equal(messages[10].result.protocolVersion, '2025-06-18', 'unsupported versions get the latest supported one')
})

test('every advertised tool schema is a closed object with matching handlers', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const result = spawnSync(process.execPath, [path.join(root, 'mcp', 'server.mjs')], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`, encoding: 'utf8', timeout: 10000 })
  const { tools } = JSON.parse(result.stdout.trim()).result
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object', tool.name)
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name)
    for (const key of tool.inputSchema.required ?? []) assert.ok(tool.inputSchema.properties[key], `${tool.name}.${key}`)
  }
})

function exchange(lines) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const result = spawnSync(process.execPath, [path.join(root, 'mcp', 'server.mjs')], { input: `${lines.map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n')}\n`, encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  const out = result.stdout.trim()
  return out ? out.split(/\r?\n/).map((line) => JSON.parse(line)) : []
}

test('MCP validates the JSON-RPC 2.0 envelope before dispatch', () => {
  const messages = exchange([
    { jsonrpc: '1.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', id: null, method: 'ping' },
    { jsonrpc: '2.0', method: 'ping' },
    { id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3 },
    { jsonrpc: '2.0', id: 4, method: 'tools/list', params: [] },
    { jsonrpc: '2.0', id: 5, method: 'tools/list', params: null },
    { jsonrpc: '2.0', id: 6, method: 'tools/call' },
    { jsonrpc: '2.0', id: { nested: true }, method: 'ping' },
    [{ jsonrpc: '2.0', id: 7, method: 'ping' }],
    { jsonrpc: '2.0', method: 'tools/call', params: { name: 'free_apis_get', arguments: { id: 'open-meteo' } } },
    { jsonrpc: '2.0', id: 'last', method: 'ping' }
  ])
  const byOrder = messages.map((message) => [message.id, message.error?.code ?? 'ok'])
  assert.deepEqual(byOrder, [
    [1, -32600], // jsonrpc 1.0
    [null, 'ok'], // id: null is a request, not a notification
    // { method: 'ping' } with no id is a notification: no line
    [2, -32600], // jsonrpc missing
    [3, -32600], // method missing
    [4, -32600], // params is an array
    [5, -32600], // params is null
    [6, -32602], // tools/call without params names no tool
    [null, -32600], // invalid id type is not echoed
    [null, -32600], // batch arrays are rejected
    // a valid tools/call notification runs silently
    ['last', 'ok']
  ])
  assert.deepEqual(messages[1].result, {})
  assert.match(messages[0].error.message, /jsonrpc must be "2\.0"/)
})

test('all eleven MCP tools answer through the validated envelope', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  // A throwaway account store (FREEEAPI_HOME from helpers/isolate.mjs) with two Groq accounts.
  for (const label of ['One', 'Two']) {
    const added = spawnSync(process.execPath, [path.join(root, 'cli', 'hub.mjs'), 'account', 'add', 'groq', '--key', `value-${label}`, '--label', label, '--window', 'hour', '--limit', '5'], { encoding: 'utf8' })
    assert.equal(added.status, 0, added.stderr)
  }
  const calls = [
    ['free_apis_search', { query: 'weather', limit: 2 }],
    ['free_apis_get', { id: 'open-meteo' }],
    ['free_apis_pick', { task: 'weather forecast', limit: 2 }],
    ['free_apis_capabilities', {}],
    ['free_apis_stacks', { id: 'agent-core' }],
    ['free_apis_check', { ids: ['groq'] }],
    ['free_apis_categories', {}],
    ['free_apis_accounts', { provider: 'groq' }],
    ['free_apis_account_next', { provider: 'groq' }],
    ['free_apis_account_mark', { account: 'groq-two', used: 2, tokens: 300, cooldownSeconds: 60 }],
    ['free_apis_account_paths', { provider: 'github' }]
  ]
  const messages = exchange(calls.map(([name, args], index) => ({ jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: { name, arguments: args } })))
  assert.equal(messages.length, 11)
  for (const [index, message] of messages.entries()) {
    assert.equal(message.id, index + 1)
    assert.equal(message.result.isError, false, `${calls[index][0]}: ${message.result.content?.[0]?.text}`)
    assert.equal(typeof message.result.structuredContent, 'object')
    assert.ok(!Array.isArray(message.result.structuredContent))
  }
  const [accounts, next, mark, paths] = messages.slice(7).map((message) => message.result.structuredContent)
  assert.equal(accounts.accounts.length, 2)
  assert.equal(accounts.summary.ready, 2)
  assert.deepEqual([next.account.id, next.envKey, next.exportAs, next.switched], ['groq-two', 'GROQ_API_KEY_2', 'GROQ_API_KEY', true])
  assert.deepEqual([mark.window.used, mark.window.tokens, mark.status], [2, 300, 'cooldown'])
  assert.equal(paths.providers[0].id, 'github')
  assert.doesNotMatch(JSON.stringify(messages), /value-One|value-Two/, 'no secret ever crosses MCP')
  const errors = exchange([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'free_apis_account_next', arguments: {} } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'free_apis_account_next', arguments: { provider: 'nope' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'free_apis_account_mark', arguments: { account: 'missing' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'free_apis_account_mark', arguments: { account: 'groq-one', used: -1 } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'free_apis_account_next', arguments: { provider: 'github' } } }
  ])
  for (const [index, pattern] of [[0, /missing required argument "provider"/], [1, /Unknown provider "nope"/], [2, /Unknown account "missing"/], [3, /"used" must be an integer/], [4, /No github accounts/]]) {
    assert.equal(errors[index].result.isError, true)
    assert.match(errors[index].result.content[0].text, pattern)
  }
})
