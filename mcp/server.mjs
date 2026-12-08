#!/usr/bin/env node
import readline from 'node:readline'
import { findApi, findStack, hubRoot, listStacks, loadCatalog, loadHealth, pickApis, queryCatalog } from '../lib/catalog.mjs'
import { runChecks } from '../lib/probe.mjs'
import { readEnv } from '../lib/env.mjs'
import { accountsFile, describeAccount, findAccount, listAccounts, loadAccounts, markUsed, nextAccount, saveAccounts, summarizeAccounts } from '../lib/accounts.mjs'
import { discoverProviders, findProvider, loadProviderRegistry } from '../lib/account-providers.mjs'

const tools = [
  { name: 'free_apis_search', description: 'Search the free API catalog.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, category: { type: 'string' }, tag: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 } } } },
  { name: 'free_apis_get', description: 'Get a full API catalog record by id.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'free_apis_pick', description: 'Automatic selection: given a task, pick the best usable free API plus an ordered fallback chain. Optional check runs live probes for the candidates.', inputSchema: { type: 'object', properties: { task: { type: 'string' }, capability: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, includeMissingKeys: { type: 'boolean' }, check: { type: 'boolean' } } } },
  { name: 'free_apis_capabilities', description: 'Automatic selection: list capabilities with their API counts and top API.', inputSchema: { type: 'object', properties: {} } },
  { name: 'free_apis_stacks', description: 'List curated fallback stacks or get one by id.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'free_apis_check', description: 'Check API availability with bounded concurrency and a six-hour cache. With no ids or category it checks every API.', inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, maxItems: 500 }, category: { type: 'string' }, force: { type: 'boolean' } } } },
  { name: 'free_apis_categories', description: 'List categories and their API counts.', inputSchema: { type: 'object', properties: {} } },
  { name: 'free_apis_accounts', description: 'Account pool: accounts per provider with status (ready, exhausted, cooldown, login-required, disabled), usage and reset timers. Never returns secrets.', inputSchema: { type: 'object', properties: { provider: { type: 'string' } } } },
  { name: 'free_apis_account_next', description: 'Rotate to the next ready account for a provider and make it active. Returns the account, its env key and the canonical env key to export it as.', inputSchema: { type: 'object', properties: { provider: { type: 'string' } }, required: ['provider'] } },
  { name: 'free_apis_account_mark', description: 'Record usage on an account (default 1 request). Optional resetInSeconds sets the provider-reported reset; cooldownSeconds pauses the account, for example after HTTP 429.', inputSchema: { type: 'object', properties: { account: { type: 'string' }, used: { type: 'integer', minimum: 0, maximum: 1000000000 }, tokens: { type: 'integer', minimum: 0, maximum: 1000000000000 }, resetInSeconds: { type: 'integer', minimum: 0, maximum: 31622400 }, cooldownSeconds: { type: 'integer', minimum: 0, maximum: 31622400 } }, required: ['account'] } },
  { name: 'free_apis_account_paths', description: 'Where known CLIs keep credentials on this machine, whether the CLI is installed and the files exist, and how to log in. Never returns secrets.', inputSchema: { type: 'object', properties: { provider: { type: 'string' } } } }
]
for (const tool of tools) tool.inputSchema.additionalProperties = false
const toolsByName = new Map(tools.map((tool) => [tool.name, tool]))
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const MAX_LINE = 1024 * 1024

class ToolInputError extends Error {}
class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

// Validates arguments against the same inputSchema that tools/list advertises, so the
// contract and the handlers cannot drift apart.
function validateArguments(tool, input) {
  if (input === undefined || input === null) input = {}
  if (typeof input !== 'object' || Array.isArray(input)) throw new ToolInputError(`${tool.name}: arguments must be an object`)
  const { properties = {}, required = [] } = tool.inputSchema
  for (const key of required) if (input[key] === undefined) throw new ToolInputError(`${tool.name}: missing required argument "${key}"`)
  for (const [key, value] of Object.entries(input)) {
    const rule = properties[key]
    if (!rule) throw new ToolInputError(`${tool.name}: unknown argument "${key}"; expected ${Object.keys(properties).join(', ') || 'no arguments'}`)
    const fail = (what) => { throw new ToolInputError(`${tool.name}: "${key}" must be ${what}`) }
    if (rule.type === 'string' && typeof value !== 'string') fail('a string')
    if (rule.type === 'boolean' && typeof value !== 'boolean') fail('a boolean')
    if (rule.type === 'integer' && (!Number.isInteger(value) || (rule.minimum !== undefined && value < rule.minimum) || (rule.maximum !== undefined && value > rule.maximum))) fail(`an integer from ${rule.minimum} to ${rule.maximum}`)
    if (rule.type === 'array' && (!Array.isArray(value) || value.some((item) => typeof item !== rule.items?.type) || (rule.maxItems !== undefined && value.length > rule.maxItems))) fail(`an array of at most ${rule.maxItems} ${rule.items?.type}s`)
  }
  return input
}

async function assertCategory(category) {
  if (category === undefined) return
  const data = await loadCatalog()
  if (!data.categories.some((item) => item.id === category)) throw new ToolInputError(`Unknown category "${category}"; use one of ${data.categories.map((item) => item.id).join(', ')}`)
}

async function assertProvider(id) {
  if (id === undefined) return null
  const provider = await findProvider(id)
  if (!provider) throw new ToolInputError(`Unknown provider "${id}"; use one of ${(await loadProviderRegistry()).providers.map((item) => item.id).join(', ')}`)
  return provider
}

// Same view as the CLI: .env plus the process env and CLI logins. Orca-secret accounts are
// panel-only here unless their key is also in env (lib/accounts.mjs credentialAvailability).
async function serverCredentials() {
  return { env: await readEnv(hubRoot) }
}

async function callTool(name, input = {}) {
  if (name === 'free_apis_accounts') {
    await assertProvider(input.provider)
    const now = Date.now()
    const credentials = await serverCredentials()
    const store = await loadAccounts({ now })
    return { file: accountsFile(), summary: summarizeAccounts(store, { now, credentials }), accounts: listAccounts(store, input.provider).map((account) => describeAccount(account, store, { now, credentials })) }
  }
  if (name === 'free_apis_account_next') {
    const provider = await assertProvider(input.provider)
    const now = Date.now()
    const credentials = await serverCredentials()
    const store = await loadAccounts({ now })
    if (!listAccounts(store, provider.id).length) throw new ToolInputError(`No ${provider.id} accounts; add one with: node cli/hub.mjs account add ${provider.id}`)
    const previous = store.active[provider.id] ?? null
    const chosen = nextAccount(store, provider.id, { now, credentials })
    if (!chosen) {
      const described = listAccounts(store, provider.id).map((account) => describeAccount(account, store, { now, credentials }))
      const waiting = described.filter((item) => item.resetInMs !== null).sort((a, b) => a.resetInMs - b.resetInMs)[0]
      const unavailable = described.filter((item) => item.status === 'panel-only').map((item) => ({ id: item.id, status: item.status, envKey: item.envKey, store: 'orca', hint: `Key only in Orca secrets; add ${item.envKey} to .env to use it here` }))
      return { provider: provider.id, account: null, nextReadyIn: waiting?.resetIn ?? null, nextReadyAccount: waiting?.id ?? null, unavailable }
    }
    store.active[provider.id] = chosen.id
    await saveAccounts(store)
    const described = describeAccount(chosen, store, { now, credentials })
    return { provider: provider.id, switched: chosen.id !== previous, account: { id: described.id, label: described.label, status: described.status, resetAt: described.window.resetAt, resetIn: described.resetIn, usage: described.usage }, envKey: chosen.envKey, exportAs: provider.envKey ?? chosen.envKey, credential: chosen.credential.type }
  }
  if (name === 'free_apis_account_mark') {
    const now = Date.now()
    const store = await loadAccounts({ now })
    if (!findAccount(store, input.account)) throw new ToolInputError(`Unknown account "${input.account}"; list them with free_apis_accounts`)
    const account = markUsed(store, input.account, { used: input.used ?? 1, tokens: input.tokens ?? 0, resetIn: input.resetInSeconds === undefined ? undefined : input.resetInSeconds * 1000, cooldown: input.cooldownSeconds === undefined ? undefined : input.cooldownSeconds * 1000, now })
    await saveAccounts(store)
    return describeAccount(account, store, { now, credentials: await serverCredentials() })
  }
  if (name === 'free_apis_account_paths') {
    await assertProvider(input.provider)
    const providers = await discoverProviders({ ids: input.provider ? [input.provider] : undefined, runStatus: false })
    return { providers, total: providers.length }
  }
  if (name === 'free_apis_search') {
    await assertCategory(input.category)
    const result = await queryCatalog({ query: input.query, category: input.category, tag: input.tag, limit: Math.min(100, Number(input.limit) || 50) })
    return { ...result, items: result.items.map((api) => ({ id: api.id, name: api.name, category: api.category, auth: api.auth, limits: api.freeTier.limits, verification: api.verification })) }
  }
  if (name === 'free_apis_get') {
    const api = await findApi(input.id)
    if (!api) throw new Error(`Unknown API id: ${input.id}`)
    return api
  }
  if (name === 'free_apis_pick') {
    if (!input.task?.trim() && !input.capability) throw new ToolInputError('free_apis_pick: pass a task or a capability')
    const env = await readEnv(hubRoot)
    const opts = { task: input.task ?? '', capability: input.capability, limit: Math.min(50, Number(input.limit) || 5), env, includeMissingKeys: Boolean(input.includeMissingKeys) }
    let picked = await pickApis(opts)
    if (input.check) {
      const ids = [picked.chosen, ...picked.fallback].filter(Boolean).map((candidate) => candidate.id)
      if (ids.length) {
        const checked = await runChecks({ ids })
        const stored = await loadHealth()
        picked = await pickApis({ ...opts, health: { ...stored, ...Object.fromEntries(checked.results.map(({ id, ...rest }) => [id, rest])) } })
      }
    }
    return picked
  }
  if (name === 'free_apis_capabilities') {
    const data = await loadCatalog()
    return {
      capabilities: data.capabilities.map((capability) => {
        const ranked = data.apis
          .flatMap((api) => (api.bestFor ?? []).filter((entry) => entry.capability === capability.id).map((entry) => ({ id: api.id, name: api.name, score: entry.score })))
          .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        return { ...capability, count: ranked.length, top: ranked[0] ?? null }
      }),
      total: data.capabilities.length
    }
  }
  if (name === 'free_apis_stacks') {
    // structuredContent must be a JSON object, so lists are wrapped.
    if (input.id) { const stack = await findStack(input.id); if (!stack) throw new Error(`Unknown stack id: ${input.id}`); return stack }
    const stacks = await listStacks()
    return { stacks, total: stacks.length }
  }
  if (name === 'free_apis_check') {
    await assertCategory(input.category)
    return runChecks({ ids: input.ids, category: input.category, all: !input.ids?.length && !input.category, force: Boolean(input.force) })
  }
  if (name === 'free_apis_categories') {
    const data = await loadCatalog()
    return { categories: data.categories.map((category) => ({ ...category, count: data.apis.filter((api) => api.category === category.id).length })), total: data.apis.length }
  }
  throw new Error(`Unknown tool: ${name}`)
}

function respond(message) { process.stdout.write(`${JSON.stringify(message)}\n`) }
const rpcError = (id, code, message) => respond({ jsonrpc: '2.0', id, error: { code, message } })

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const isValidId = (id) => id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))

// Validates the JSON-RPC 2.0 envelope. Returns an error message, or null when it is valid.
function envelopeError(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return 'Invalid Request: expected one JSON-RPC 2.0 object (batches are not supported)'
  if (message.jsonrpc !== '2.0') return 'Invalid Request: jsonrpc must be "2.0"'
  if (typeof message.method !== 'string' || !message.method) return 'Invalid Request: method must be a non-empty string'
  if (hasOwn(message, 'id') && !isValidId(message.id)) return 'Invalid Request: id must be a string, a number or null'
  if (hasOwn(message, 'params') && (message.params === null || typeof message.params !== 'object' || Array.isArray(message.params))) return 'Invalid Request: params must be an object when present'
  return null
}

async function handle(message) {
  const invalid = envelopeError(message)
  if (invalid) {
    // Echo the id only when it is itself valid; otherwise the spec requires id: null.
    const id = message && typeof message === 'object' && !Array.isArray(message) && hasOwn(message, 'id') && isValidId(message.id) ? message.id : null
    return rpcError(id, -32600, invalid)
  }
  // A notification is a message with no id member; `id: null` is a request and gets a reply.
  if (!hasOwn(message, 'id')) return
  const { id, method, params } = message
  try {
    let result
    if (method === 'initialize') {
      const requested = params?.protocolVersion
      result = { protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'free-api-hub', version: '0.2.0' } }
    } else if (method === 'ping') result = {}
    else if (method === 'tools/list') result = { tools }
    else if (method === 'tools/call') {
      const tool = toolsByName.get(params?.name)
      if (!tool) throw new RpcError(-32602, `Unknown tool: ${params?.name}; use one of ${[...toolsByName.keys()].join(', ')}`)
      try {
        const payload = await callTool(tool.name, validateArguments(tool, params?.arguments))
        result = { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError: false }
      } catch (error) {
        // Tool failures go back to the model as content so it can correct itself.
        result = { content: [{ type: 'text', text: error.message }], isError: true }
      }
    } else throw new RpcError(-32601, `Method not found: ${method}`)
    respond({ jsonrpc: '2.0', id, result })
  } catch (error) {
    rpcError(id, error instanceof RpcError ? error.code : -32603, error.message)
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
for await (const line of input) {
  if (!line.trim()) continue
  if (line.length > MAX_LINE) { rpcError(null, -32600, `Invalid Request: message larger than ${MAX_LINE} bytes`); continue }
  let message
  try { message = JSON.parse(line) } catch (error) { rpcError(null, -32700, `Parse error: ${error.message}`); continue }
  await handle(message)
}
