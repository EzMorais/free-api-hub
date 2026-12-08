import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { runChecks, summarizeResults } from '../lib/probe.mjs'
import { hubRoot, loadCatalog } from '../lib/catalog.mjs'

const healthPath = path.join(hubRoot, 'data', 'health.json')
let previous = { results: {} }
try { previous = JSON.parse(await readFile(healthPath, 'utf8')) } catch { /* first report */ }
const catalog = await loadCatalog()
const checked = await runChecks({ all: true, force: true, catalogData: catalog })
// Keep only ids that still exist so removed APIs do not linger in the stored summary.
const known = new Set(catalog.apis.map((api) => api.id))
const merged = { ...(previous.results ?? {}), ...Object.fromEntries(checked.results.map(({ id, ...result }) => [id, result])) }
const results = Object.fromEntries(Object.entries(merged).filter(([id]) => known.has(id)))
await writeFile(healthPath, `${JSON.stringify({ ...previous, generatedAt: checked.generatedAt, summary: summarizeResults(results), results }, null, 2)}\n`, 'utf8')
const { probeOk, probeFailed, needsKey } = checked.summary
const failed = checked.results.filter((item) => item.result === 'probe-failed').map((item) => item.id)
process.stdout.write(`${probeOk}/${probeOk + probeFailed} no-key probes passed; ${needsKey} need keys; ${probeFailed} failed${failed.length ? ` (${failed.join(', ')})` : ''}.\n`)
if (probeOk + probeFailed > 0 && probeOk === 0) process.exitCode = 1
