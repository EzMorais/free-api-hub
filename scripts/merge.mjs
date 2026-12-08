import { readdir, readFile, writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mergeCandidate } from '../lib/merge.mjs'
import { loadCatalog } from '../lib/catalog.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const incomingDir = path.join(root, 'catalog', 'incoming')
const force = process.argv.includes('--force')
const consume = process.argv.includes('--consume')
const canonicalPath = path.join(root, 'catalog', 'apis.json')
const canonical = JSON.parse((await readFile(canonicalPath, 'utf8')).replace(/^\uFEFF/, ''))
const currentCatalog = await loadCatalog()
const allowedCategories = new Set(currentCatalog.categories.map((item) => item.id))
const allowedStacks = new Set(currentCatalog.stacks.map((item) => item.id))
const files = (await readdir(incomingDir)).filter((file) => file.toLowerCase().endsWith('.json')).sort()
const report = { added: 0, updated: 0, skipped: 0, conflicts: [] }
const sourceFiles = []

for (const file of files) {
  const fullPath = path.join(incomingDir, file)
  let input
  try { input = JSON.parse((await readFile(fullPath, 'utf8')).replace(/^\uFEFF/, '')) } catch (error) { report.conflicts.push(`${file}: invalid JSON (${error.message})`); continue }
  const apis = Array.isArray(input) ? input : input?.apis
  if (!Array.isArray(apis)) { report.conflicts.push(`${file}: expected an array or { apis: [] }`); continue }
  let fileHasConflict = false
  for (const api of apis) {
    const result = mergeCandidate(canonical.apis, api, { force, allowedCategories, allowedStacks })
    if (result.action === 'added') report.added++
    else if (result.action === 'updated') report.updated++
    else { report.skipped++; report.conflicts.push(...result.errors); fileHasConflict = true }
  }
  if (!fileHasConflict) sourceFiles.push(fullPath)
}

canonical.apis.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
await writeFile(canonicalPath, `${JSON.stringify(canonical, null, 2)}\n`, 'utf8')
if (consume && !report.conflicts.length) await Promise.all(sourceFiles.map((file) => unlink(file)))
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
if (report.conflicts.length) process.exitCode = 1
