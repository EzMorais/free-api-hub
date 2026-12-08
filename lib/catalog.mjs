import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { queryCatalogData } from './query.mjs'
import { selectApis } from './select.mjs'
import { ageHealthResults } from './health.mjs'
import { loadSelectionAccounts } from './account-providers.mjs'

export const hubRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let loaded

export function assertSchemaVersion(version) {
  if (version !== 1) throw new Error(`Unsupported catalog schemaVersion ${version}; this hub supports schemaVersion 1`)
  return version
}

export async function loadCatalog() {
  if (!loaded) loaded = (async () => {
    const read = async (name) => JSON.parse((await readFile(path.join(hubRoot, 'catalog', name), 'utf8')).replace(/^\uFEFF/, ''))
    const [apiFile, categoryFile, stackFile, capabilityFile] = await Promise.all([read('apis.json'), read('categories.json'), read('stacks.json'), read('capabilities.json')])
    assertSchemaVersion(apiFile.schemaVersion)
    if (!Array.isArray(apiFile.apis)) throw new Error('catalog/apis.json must contain an apis array')
    if (!Array.isArray(categoryFile.categories)) throw new Error('catalog/categories.json must contain a categories array')
    if (!Array.isArray(stackFile.stacks)) throw new Error('catalog/stacks.json must contain a stacks array')
    if (!Array.isArray(capabilityFile.capabilities)) throw new Error('catalog/capabilities.json must contain a capabilities array')
    const data = { schemaVersion: apiFile.schemaVersion, generatedAt: apiFile.generatedAt, methodology: apiFile.methodology, apis: apiFile.apis, categories: categoryFile.categories, stacks: stackFile.stacks, capabilities: capabilityFile.capabilities }
    const capabilityNames = new Map(data.capabilities.map((capability) => [capability.id, capability.name]))
    for (const api of data.apis) {
      const strengths = (api.bestFor ?? []).map((entry) => `${entry.capability} ${capabilityNames.get(entry.capability) ?? ''} ${entry.why}`)
      Object.defineProperty(api, 'searchText', { value: [api.id, api.name, api.description, api.subcategory, ...(api.tags ?? []), ...strengths].join(' ').toLocaleLowerCase(), enumerable: false })
    }
    return data
  })()
  return loaded
}

export async function queryCatalog({ query, category, tag, auth, recurring, cardRequired, hasKey, verification, limit = 100, offset = 0, sort = 'name' } = {}) {
  const data = await loadCatalog()
  return queryCatalogData(data, { query, category, tag, auth, recurring, cardRequired, hasKey, verification, limit, offset, sort })
}

export async function listApis(filters = {}) { return queryCatalog(filters) }
export async function findApi(id) { return (await loadCatalog()).apis.find((api) => api.id === id) ?? null }
export async function listStacks() { return (await loadCatalog()).stacks }
export async function findStack(id) { return (await loadCatalog()).stacks.find((stack) => stack.id === id) ?? null }

export async function requiredEnvKeys(stack) {
  const data = await loadCatalog()
  const selected = typeof stack === 'string' ? data.stacks.find((item) => item.id === stack) : stack
  return selected ? [...new Set(selected.envKeys ?? [])] : []
}

export async function validateCatalog() {
  const errors = []
  let data
  try { data = await loadCatalog() } catch (error) { return { valid: false, errors: [error.message], counts: { apis: 0, categories: 0, stacks: 0, capabilities: 0 } } }
  const categories = new Set(data.categories.map((item) => item.id))
  if (categories.size !== data.categories.length) errors.push('catalog/categories.json contains duplicate category ids')
  for (const category of data.categories) for (const field of ['id', 'name', 'description']) if (!category[field]) errors.push(`Category ${category.id || '(missing id)'}: missing ${field}`)
  const capabilities = data.capabilities ?? []
  const capabilityIds = new Set()
  if (!capabilities.length) errors.push('catalog/capabilities.json has no capabilities')
  for (const capability of capabilities) {
    const at = `Capability ${capability.id || '(missing id)'}`
    if (!capability.id || capabilityIds.has(capability.id)) errors.push(`${at}: id is missing or duplicated`)
    capabilityIds.add(capability.id)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(capability.id ?? '')) errors.push(`${at}: id must be kebab-case`)
    for (const field of ['name', 'description']) if (!capability[field]) errors.push(`${at}: missing ${field}`)
    if (!categories.has(capability.category)) errors.push(`${at}: unknown category ${capability.category}`)
    if (!Array.isArray(capability.keywords) || !capability.keywords.length) errors.push(`${at}: keywords must be a non-empty array`)
  }
  const ids = new Set()
  const keyPattern = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/
  const url = (value) => { try { return new URL(value).protocol === 'https:' } catch { return false } }
  if (data.apis.length < 1) errors.push('catalog/apis.json has no APIs')
  for (const api of data.apis) {
    const at = `API ${api.id || '(missing id)'}`
    if (!api.id || ids.has(api.id)) errors.push(`${at}: id is missing or duplicated`)
    ids.add(api.id)
    for (const field of ['name', 'description', 'category', 'auth', 'homepage', 'docsUrl']) if (!api[field]) errors.push(`${at}: missing ${field}`)
    if (!categories.has(api.category)) errors.push(`${at}: unknown category ${api.category}`)
    if (!api.description || /provides .* data or functionality/i.test(api.description)) errors.push(`${at}: description is generic or missing`)
    if (api.envKey != null && !keyPattern.test(api.envKey)) errors.push(`${at}: envKey must be UPPER_SNAKE_CASE`)
    if (api.auth !== 'none' && !api.envKey) errors.push(`${at}: keyed API must declare envKey`)
    if (!url(api.homepage)) errors.push(`${at}: homepage must be an HTTPS URL`)
    if (!url(api.docsUrl)) errors.push(`${at}: docsUrl must be an HTTPS URL`)
    if (!url(api.probe?.url)) errors.push(`${at}: probe.url must be an HTTPS URL`)
    if (!Array.isArray(api.probe?.expectStatus) || !api.probe.expectStatus.length) errors.push(`${at}: probe.expectStatus must be a non-empty array`)
    if (!Array.isArray(api.sources) || !api.sources.some((source) => url(source.url))) errors.push(`${at}: at least one HTTPS source is required`)
    if (!api.freeTier || typeof api.freeTier.recurring !== 'boolean') errors.push(`${at}: freeTier.recurring must be boolean`)
    if (!Array.isArray(api.tags) || !api.tags.some((tag) => tag === 'no-key' || tag === 'key-required')) errors.push(`${at}: tags must include no-key or key-required`)
    for (const stackId of api.stacks ?? []) if (!data.stacks.some((stack) => stack.id === stackId)) errors.push(`${at}: unknown stack ${stackId}`)
    if (!Array.isArray(api.bestFor) || !api.bestFor.length) errors.push(`${at}: bestFor must list at least one capability`)
    const seenCapabilities = new Set()
    for (const entry of api.bestFor ?? []) {
      if (!capabilityIds.has(entry.capability)) errors.push(`${at}: unknown capability ${entry.capability}`)
      if (seenCapabilities.has(entry.capability)) errors.push(`${at}: duplicate bestFor capability ${entry.capability}`)
      seenCapabilities.add(entry.capability)
      if (!Number.isInteger(entry.score) || entry.score < 1 || entry.score > 10) errors.push(`${at}: bestFor score for ${entry.capability} must be an integer 1..10`)
      if (typeof entry.why !== 'string' || !entry.why.trim()) errors.push(`${at}: bestFor ${entry.capability} needs a non-empty why`)
    }
  }
  const stackIds = new Set()
  for (const stack of data.stacks) {
    if (!stack.id || stackIds.has(stack.id)) errors.push(`Stack ${stack.id || '(missing id)'}: id is missing or duplicated`)
    stackIds.add(stack.id)
    for (const key of stack.envKeys ?? []) if (!keyPattern.test(key)) errors.push(`Stack ${stack.id}: invalid envKey ${key}`)
    for (const apiId of stack.fallback ?? []) if (!ids.has(apiId)) errors.push(`Stack ${stack.id}: unknown fallback API ${apiId}`)
    const expectedKeys = [...new Set((stack.fallback ?? []).flatMap((apiId) => { const key = data.apis.find((api) => api.id === apiId)?.envKey; return key ? [key] : [] }))]
    if (JSON.stringify(stack.envKeys ?? []) !== JSON.stringify(expectedKeys)) errors.push(`Stack ${stack.id}: envKeys must match keyed APIs in fallback order`)
  }
  return { valid: errors.length === 0, errors, counts: { apis: data.apis.length, categories: data.categories.length, stacks: data.stacks.length, capabilities: data.capabilities.length } }
}

export async function loadHealth() {
  try {
    const file = JSON.parse(await readFile(path.join(hubRoot, 'data', 'health.json'), 'utf8'))
    return file.results ?? {}
  } catch { return {} }
}

// Loads the catalog plus stored probe health, then runs automatic selection. Health is aged
// here, at the selection boundary: results older than the six-hour TTL become `stale` and
// are not scored. data/health.json itself is left as it is. `opts.now` fixes the clock.
// Accounts come from ~/.free-api-hub/accounts.json (see lib/accounts.mjs) unless
// `opts.accounts` is given; `null` there turns accounts off.
export async function pickApis(opts = {}) {
  const data = await loadCatalog()
  const health = ageHealthResults(opts.health ?? await loadHealth(), opts.now)
  const accounts = opts.accounts !== undefined ? opts.accounts : await loadSelectionAccounts({ env: opts.env ?? {}, now: opts.now, file: opts.accountsFile })
  return selectApis(data, { ...opts, health, accounts })
}
