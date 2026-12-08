#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { findApi, findStack, listStacks, loadCatalog, loadHealth, pickApis, queryCatalog, requiredEnvKeys, validateCatalog } from '../lib/catalog.mjs'
import { runChecks, summarizeResults } from '../lib/probe.mjs'
import { readEnv } from '../lib/env.mjs'
import { table, toCsv, toMarkdown } from '../lib/format.mjs'
import { accountHelp, runAccount } from './account.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const help = `Free API Hub CLI

Commands:
  list [--category <id>] [--tag <tag>] [--limit <n>] [--offset <n>] [--json]
  search <query> [--category <id>] [--tag <tag>] [--limit <n>] [--offset <n>] [--json]
  pick <task...> [--capability <id>] [--limit <n>] [--include-missing-keys] [--allow-card] [--check] [--json]
  capabilities [--json]
  show <id> [--json]
  stacks [id] [--json]
  env [stack]
  check [ids...] [--all] [--category <id>] [--force] [--json] [--timeout <ms>] [--max-age <ms>] [--concurrency <n>] [--per-host <n>]
  validate [--json]
  export --format md|json|csv [--out <file>]
  doctor [--json]
${accountHelp}

Durations: 90s, 15m, 2h, 1d, 2h30m. Accounts live in ~/.free-api-hub/accounts.json (FREEEAPI_HOME or HUB_HOME moves it).
`

class UsageError extends Error {}
function parse(argv) {
  const positional = []
  const options = Object.create(null)
  const booleans = new Set(['json', 'all', 'force', 'help', 'recurring', 'card-required', 'has-key', 'include-missing-keys', 'allow-card', 'check', 'import', 'login', 'signup', 'shell', 'yes', 'keep-active', 'env'])
  const valued = new Set(['category', 'tag', 'auth', 'verification', 'timeout', 'max-age', 'concurrency', 'per-host', 'format', 'out', 'limit', 'offset', 'capability', 'label', 'key', 'env-key', 'window', 'used', 'tokens', 'reset-in', 'cooldown'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const key = arg.slice(2)
    if (booleans.has(key)) options[key] = true
    else if (valued.has(key)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new UsageError(`--${key} requires a value`)
      options[key] = argv[++i]
    } else throw new UsageError(`Unknown option: ${arg}`)
  }
  return { positional, options }
}
function output(value, json = false) { process.stdout.write(json ? `${JSON.stringify(value, null, 2)}\n` : `${value}\n`) }
function fail(message, code = 1) { process.stderr.write(`${message}\n`); process.exitCode = code }
function columnsFor(apis, data) {
  const names = new Map(data.categories.map((category) => [category.id, category.name]))
  return apis.map((api) => ({ id: api.id, name: api.name, category: names.get(api.category) ?? api.category, auth: api.auth, freeTier: api.freeTier.summary, status: api.verification }))
}
function orcaJson(args_) {
  const result = spawnSync('orca', [...args_, '--json'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr.trim() || `orca exited ${result.status}`)
  return JSON.parse(result.stdout)
}
const numeric = (value, fallback) => value === undefined ? fallback : Number(value)

async function run() {
  const command = args[0]
  if (!command || command === 'help' || args.includes('--help')) return output(help)
  const { positional, options } = parse(args.slice(1))
  if (command === 'account') return runAccount({ positional, options, root, output, UsageError })
  const data = await loadCatalog()
  if (command === 'list' || command === 'search') {
    const query = command === 'search' ? positional.join(' ') : undefined
    if (command === 'search' && !query) throw new UsageError('search requires a query')
    const limit = numeric(options.limit, command === 'search' ? 50 : 100)
    const offset = numeric(options.offset, 0)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new UsageError('--limit must be 1..500')
    if (!Number.isInteger(offset) || offset < 0) throw new UsageError('--offset must be a non-negative integer')
    const page = await queryCatalog({ query, category: options.category, tag: options.tag, auth: options.auth, recurring: options.recurring, cardRequired: options['card-required'], hasKey: options['has-key'], verification: options.verification, limit, offset })
    const value = options.json ? page : table(columnsFor(page.items, data), [{ key: 'name', label: 'API' }, { key: 'category', label: 'Category' }, { key: 'auth', label: 'Auth' }, { key: 'freeTier', label: 'Free tier' }, { key: 'status', label: 'Status' }]) + `\n\n${page.items.length ? `Showing ${page.offset + 1}–${page.offset + page.items.length} of ${page.total}` : page.total ? `No results at offset ${page.offset}; ${page.total} total` : 'No APIs matched.'}`
    return output(value, options.json)
  }
  if (command === 'pick') {
    const task = positional.join(' ')
    if (!task && !options.capability) throw new UsageError('pick requires a task or --capability')
    const limit = numeric(options.limit, 5)
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new UsageError('--limit must be 1..50')
    const env = await readEnv(root)
    const opts = { task, capability: options.capability, limit, env, includeMissingKeys: Boolean(options['include-missing-keys']), allowCard: Boolean(options['allow-card']) }
    let result = await pickApis(opts)
    if (options.check) {
      const ids = [result.chosen, ...result.fallback].filter(Boolean).map((candidate) => candidate.id)
      if (ids.length) {
        const checked = await runChecks({ ids })
        const stored = await loadHealth()
        const fresh = { ...stored, ...Object.fromEntries(checked.results.map(({ id, ...rest }) => [id, rest])) }
        result = await pickApis({ ...opts, health: fresh })
      }
    }
    if (options.json) return output(result, true)
    const lines = []
    if (result.chosen) {
      const best = result.chosen
      lines.push(`Best: ${best.name} (${best.id}) — ${best.why}`)
      lines.push(`Capability: ${best.capability} · score ${best.score} · ${best.ready ? 'ready' : 'needs key'}${best.health ? ` · ${best.health}` : ''}`)
      if (best.account) lines.push(`Account: ${best.account.label} (${best.account.id})${best.account.resetAt ? ` · resets ${best.account.resetAt}` : ''}`)
      if (result.capabilities.length > 1) lines.push(`Matched: ${result.capabilities.join(', ')}`)
      if (result.fallback.length) {
        lines.push('Fallback:')
        result.fallback.forEach((candidate, index) => lines.push(`  ${index + 1}. ${candidate.name} (${candidate.id}) — ${candidate.why}`))
      }
    } else if (result.capabilities.length) lines.push(`No usable API for ${result.capabilities.join(', ')}.`)
    else lines.push(`No API matched "${task || options.capability}".`)
    lines.push(`Skipped: ${result.skipped.length}`)
    const unlock = [...new Set(result.skipped.map((item) => data.apis.find((api) => api.id === item.id)?.envKey).filter(Boolean))]
    if (unlock.length) lines.push(`Unlock with: ${unlock.join(', ')}`)
    return output(lines.join('\n'))
  }
  if (command === 'capabilities') {
    const names = new Map(data.categories.map((category) => [category.id, category.name]))
    const rows = data.capabilities.map((capability) => {
      const ranked = data.apis
        .flatMap((api) => (api.bestFor ?? []).filter((entry) => entry.capability === capability.id).map((entry) => ({ api, score: entry.score })))
        .sort((a, b) => b.score - a.score || a.api.id.localeCompare(b.api.id))
      return { id: capability.id, name: capability.name, category: names.get(capability.category) ?? capability.category, count: ranked.length, top: ranked[0] ? `${ranked[0].api.name} (${ranked[0].api.id})` : '—' }
    })
    if (options.json) return output(rows, true)
    return output(table(rows, [{ key: 'id', label: 'Capability' }, { key: 'name', label: 'Name' }, { key: 'category', label: 'Category' }, { key: 'count', label: 'APIs' }, { key: 'top', label: 'Top API' }]) + `\n\n${rows.length} capabilities`)
  }
  if (command === 'show') {
    if (!positional[0]) throw new UsageError('show requires an API id (see: list or search)')
    const api = await findApi(positional[0])
    if (!api) return fail(`Unknown API: ${positional[0] ?? '(missing id)'}`)
    const bestFor = (api.bestFor ?? []).map((entry) => `Best for: ${entry.capability} (${entry.score}/10) — ${entry.why}`).join('\n')
    return output(options.json ? api : `${api.name} (${api.id})\n${api.description}\nCategory: ${api.category}/${api.subcategory}\nAuth: ${api.auth}${api.envKey ? ` (${api.envKey})` : ''}\nFree tier: ${api.freeTier.summary}\nLimits: ${api.freeTier.limits}${bestFor ? `\n${bestFor}` : ''}\nDocs: ${api.docsUrl}\nHomepage: ${api.homepage}`, options.json)
  }
  if (command === 'stacks') {
    const stacks = positional[0] ? [await findStack(positional[0])].filter(Boolean) : await listStacks()
    if (positional[0] && !stacks.length) return fail(`Unknown stack: ${positional[0]}`)
    return output(options.json ? stacks : stacks.map((stack) => `${stack.name} (${stack.id})\n${stack.description}\nFallback: ${stack.fallback.join(' → ')}\nEnv keys: ${stack.envKeys.join(', ') || 'none'}`).join('\n\n'), options.json)
  }
  if (command === 'env') {
    const stackId = positional[0]
    if (stackId && !(await findStack(stackId))) return fail(`Unknown stack: ${stackId}`)
    const keys = stackId ? await requiredEnvKeys(stackId) : [...new Set(data.apis.map((api) => api.envKey).filter(Boolean))]
    return output(keys.map((key) => `${key}=`).join('\n'))
  }
  if (command === 'validate') {
    const result = await validateCatalog()
    if (!result.valid) process.exitCode = 1
    return output(options.json ? result : result.valid ? `Valid: ${result.counts.apis} APIs, ${result.counts.categories} categories, ${result.counts.capabilities} capabilities, ${result.counts.stacks} stacks` : result.errors.map((item) => `ERROR ${item}`).join('\n'), options.json)
  }
  if (command === 'export') {
    if (!['md', 'json', 'csv'].includes(options.format)) throw new UsageError('export requires --format md|json|csv')
    const columns = [{ key: 'id', label: 'ID' }, { key: 'name', label: 'Name' }, { key: 'category', label: 'Category' }, { key: 'auth', label: 'Auth' }, { key: 'freeTier', label: 'Free tier' }, { key: 'docsUrl', label: 'Docs' }]
    const rows = data.apis.map((api) => ({ id: api.id, name: api.name, category: api.category, auth: api.auth, freeTier: api.freeTier.summary, docsUrl: api.docsUrl }))
    const content = options.format === 'json' ? JSON.stringify(data.apis, null, 2) : options.format === 'csv' ? toCsv(rows, columns) : toMarkdown(rows, columns)
    if (options.out) await writeFile(path.resolve(options.out), `${content}\n`, 'utf8')
    else output(content)
    return
  }
  if (command === 'check') {
    const timeoutMs = numeric(options.timeout, 8000)
    const maxAgeMs = numeric(options['max-age'], 6 * 60 * 60 * 1000)
    const concurrency = numeric(options.concurrency, 8)
    const perHost = numeric(options['per-host'], 2)
    for (const [key, value, max] of [['timeout', timeoutMs, 120000], ['max-age', maxAgeMs, Number.MAX_SAFE_INTEGER], ['concurrency', concurrency, 64], ['per-host', perHost, 16]]) {
      if (!Number.isInteger(value) || value < 1 || value > max) throw new UsageError(`--${key} must be 1..${max}`)
    }
    if (!options.all && !options.category && !positional.length) throw new UsageError('check needs ids, --all, or --category')
    if (options.category && !data.categories.some((category) => category.id === options.category)) throw new UsageError(`Unknown category: ${options.category}; use one of ${data.categories.map((category) => category.id).join(', ')}`)
    const unknown = positional.filter((id) => !data.apis.some((api) => api.id === id))
    if (unknown.length) throw new UsageError(`Unknown API id(s): ${unknown.join(', ')}`)
    const checked = await runChecks({ ids: options.all || options.category ? undefined : positional, all: Boolean(options.all), category: options.category, concurrency, perHost, timeoutMs, maxAgeMs, force: Boolean(options.force) })
    const healthPath = path.join(root, 'data', 'health.json')
    let old = { results: {} }
    try { old = JSON.parse(await readFile(healthPath, 'utf8')) } catch { /* missing or malformed health starts clean */ }
    const known = new Set(data.apis.map((api) => api.id))
    const merged = { ...(old.results ?? {}), ...Object.fromEntries(checked.results.map(({ id, ...rest }) => [id, rest])) }
    const results = Object.fromEntries(Object.entries(merged).filter(([id]) => known.has(id)))
    // The file summary describes every stored result; a partial check must not shrink it to the subset.
    const health = { ...old, generatedAt: checked.generatedAt, summary: summarizeResults(results), results }
    await writeFile(healthPath, `${JSON.stringify(health, null, 2)}\n`, 'utf8')
    const value = options.json ? { generatedAt: checked.generatedAt, summary: checked.summary, results: checked.results } : `${table(checked.results.map((item) => ({ id: item.id, status: item.result, cached: item.cached ? 'yes' : 'no', http: item.status ?? '—', latency: `${item.latencyMs} ms`, error: item.error ?? '' })), [{ key: 'id', label: 'API' }, { key: 'status', label: 'Result' }, { key: 'cached', label: 'Cache' }, { key: 'http', label: 'HTTP' }, { key: 'latency', label: 'Latency' }, { key: 'error', label: 'Error' }])}\n\nSummary: ${checked.summary.probeOk} up, ${checked.summary.probeFailed} failed, ${checked.summary.needsKey} need keys, ${checked.summary.cached} cached`
    if (checked.summary.probeFailed) process.exitCode = 1
    return output(value, options.json)
  }
  if (command === 'doctor') {
    const validation = await validateCatalog()
    const env = await readEnv(root)
    const keys = [...new Set(data.apis.map((api) => api.envKey).filter(Boolean))]
    const checks = { node: { version: process.versions.node, ok: Number(process.versions.node.split('.')[0]) >= 20 }, catalog: validation, env: { configured: keys.filter((key) => Boolean(env[key])), missing: keys.filter((key) => !env[key]) } }
    const warnings = []
    for (const [name, argv] of [['plugin', ['plugin', 'list']], ['orca', ['status']]]) {
      try {
        const result = orcaJson(argv)
        if (name === 'plugin') {
          const entry = (result?.result?.plugins ?? []).find((item) => item.pluginKey === 'local.free-api-hub')
          checks.plugin = { installed: Boolean(entry), enabled: Boolean(entry) && entry.status !== 'disabled', status: entry?.status ?? null }
        } else checks.orca = { reachable: true }
      } catch (error) { checks[name] = { reachable: false }; warnings.push(`${name}: ${error.message}`) }
    }
    const skillPath = path.join(os.homedir(), '.agents', 'skills', 'free-api-hub', 'SKILL.md')
    checks.skill = { installed: await readFile(skillPath, 'utf8').then(() => true, () => false), path: skillPath }
    if (!checks.plugin?.installed) warnings.push('plugin is not installed')
    if (!checks.skill.installed) warnings.push('skill is not installed')
    const result = { ok: validation.valid && checks.node.ok, checks, warnings }
    if (options.json) output(result, true)
    else output(`Node ${checks.node.version}: ${checks.node.ok ? 'ok' : 'requires Node 20+'}\nCatalog: ${validation.valid ? 'valid' : validation.errors.join('; ')}\nEnv keys: ${checks.env.configured.length} configured, ${checks.env.missing.length} missing\nPlugin: ${checks.plugin?.installed ? 'installed' : 'missing'}${checks.plugin?.enabled ? ', enabled' : ''}\nSkill: ${checks.skill.installed ? 'installed' : 'missing'}\nOrca: ${checks.orca?.reachable ? 'reachable' : 'unavailable'}${warnings.length ? `\nWarnings: ${warnings.join('; ')}` : ''}`)
    if (!result.ok) process.exitCode = 1
    return
  }
  throw new UsageError(`Unknown command: ${command}`)
}

try { await run() } catch (error) { fail(error.message, error instanceof UsageError ? 2 : 1) }
