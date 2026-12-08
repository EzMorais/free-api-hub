import { freshDir } from './helpers/isolate.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FAKE_GH_TOKEN, FAKE_OPENROUTER_KEY, fakeMachine } from './helpers/fake-cli.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli = path.join(root, 'cli', 'hub.mjs')
const machine = await fakeMachine()

// Each scenario gets its own store and .env; the fake machine supplies PATH and HOME.
function session(name) {
  const dir = freshDir(name)
  const env = { ...machine.env, FREEEAPI_HOME: path.join(dir, 'home'), HUB_ENV_FILE: path.join(dir, '.env'), HUB_NO_OPEN: '1' }
  const run = (...args) => spawnSync(process.execPath, [cli, 'account', ...args], { cwd: dir, env, encoding: 'utf8', timeout: 20000 })
  const json = (...args) => { const result = run(...args, '--json'); assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`); return JSON.parse(result.stdout) }
  return { dir, env, run, json, envFile: env.HUB_ENV_FILE }
}

test('account paths and discover report detection without token values', () => {
  const { json, run } = session('paths')
  const paths = json('paths')
  assert.ok(paths.length >= 40)
  const github = paths.find((item) => item.id === 'github')
  assert.equal(github.installed, true)
  assert.ok(github.paths[0].resolved.startsWith(machine.home), github.paths[0].resolved)
  assert.deepEqual(github.login, ['gh', 'auth', 'login', '--web', '--git-protocol', 'https'])
  assert.equal(json('paths', 'claude').length, 1)
  assert.equal(run('paths', 'nope').status, 2)
  const found = json('discover')
  const byId = Object.fromEntries(found.map((item) => [item.id, item]))
  assert.deepEqual([byId.github.loggedIn, byId.github.tokenAvailable], [true, true])
  assert.equal(byId.opencode.tokenAvailable, true)
  assert.deepEqual([byId.claude.credentialFound, byId.claude.tokenAvailable], [true, false])
  assert.equal(byId.codex.installed, false)
  const text = run('discover').stdout + JSON.stringify(found) + JSON.stringify(paths)
  assert.doesNotMatch(text, new RegExp(`${FAKE_GH_TOKEN}|${FAKE_OPENROUTER_KEY}|fake-claude-session`))
})

test('account discover --import writes importable tokens to .env and prints only counts', async () => {
  const { json, run, envFile } = session('import')
  const result = json('discover', '--import')
  const imported = result.imports.filter((item) => item.status === 'imported').map((item) => item.provider).sort()
  assert.deepEqual(imported, ['github', 'opencode'])
  assert.equal(result.imported, 2)
  const text = await readFile(envFile, 'utf8')
  assert.match(text, new RegExp(`^GITHUB_TOKEN=${FAKE_GH_TOKEN}$`, 'm'))
  assert.match(text, new RegExp(`^OPENROUTER_API_KEY=${FAKE_OPENROUTER_KEY}$`, 'm'))
  assert.doesNotMatch(text, /fake-claude-session/, 'sign-in tokens are never copied')
  const again = run('discover', '--import')
  assert.match(again.stdout, /Imported 0, skipped \d+/)
  assert.match(again.stdout, /GITHUB_TOKEN is already set/)
  assert.doesNotMatch(again.stdout + JSON.stringify(result), new RegExp(`${FAKE_GH_TOKEN}|${FAKE_OPENROUTER_KEY}`))
})

test('account add, list, next, mark, reset, env, use and remove', async () => {
  const { json, run, envFile } = session('pool')
  assert.equal(run('add', 'groq').status, 2, 'an api-key provider needs --key')
  const work = json('add', 'groq', '--key', 'groq-work-value', '--label', 'Work', '--window', 'hour', '--limit', '2').account
  const side = json('add', 'groq', '--key', 'groq-side-value', '--label', 'Side').account
  assert.deepEqual([work.envKey, side.envKey], ['GROQ_API_KEY', 'GROQ_API_KEY_2'])
  assert.deepEqual([work.status, work.active, side.active], ['ready', true, false])
  const pending = json('signup', 'groq', '--label', 'Later').account
  assert.equal(pending.status, 'login-required')
  assert.match(pending.notes, /Pending sign-up at https:\/\/console\.groq\.com/)
  assert.doesNotMatch(await readFile(path.join(path.dirname(envFile), 'home', 'accounts.json'), 'utf8'), /groq-work-value|groq-side-value/, 'the store holds references only')
  const envText = await readFile(envFile, 'utf8')
  assert.match(envText, /^GROQ_API_KEY=groq-work-value$/m)
  assert.match(envText, /^GROQ_API_KEY_2=groq-side-value$/m)

  const listed = json('list', 'groq')
  assert.equal(listed.length, 3)
  assert.match(run('list').stdout, /\* groq-work/)

  const marked = json('mark', work.id, '--used', '2', '--tokens', '500')
  assert.equal(marked.status, 'exhausted')
  assert.match(marked.resetIn, /^(59m|1h)/)
  assert.ok(Date.parse(marked.window.resetAt) > Date.now())
  assert.match(run('mark', work.id, '--cooldown', 'soon').stderr, /duration/)

  const next = json('next', 'groq')
  assert.deepEqual([next.account.id, next.switched], [side.id, true])
  assert.equal(json('list', 'groq').find((item) => item.id === side.id).active, true)
  const env = json('env', 'groq')
  assert.deepEqual(env, { provider: 'groq', account: side.id, envKey: 'GROQ_API_KEY', accountEnvKey: 'GROQ_API_KEY_2', credential: 'env', configured: true })
  assert.doesNotMatch(JSON.stringify(env), /value/)
  assert.match(run('env', 'groq', '--shell').stdout.trim(), /^(export GROQ_API_KEY='groq-side-value'|\$env:GROQ_API_KEY='groq-side-value')$/, 'the active key is exported under the canonical name')

  json('mark', side.id, '--cooldown', '10m')
  const none = run('next', 'groq', '--json')
  assert.equal(none.status, 1, 'no ready account exits 1')
  assert.equal(JSON.parse(none.stdout).account, null)
  assert.ok(JSON.parse(none.stdout).nextReadyIn)
  assert.equal(json('reset', work.id).status, 'ready')
  const auto = json('auto', 'groq')
  assert.equal(auto.account.id, work.id, 'auto moves off a cooling-down active account')
  assert.equal(json('auto', 'groq').switched, false, 'auto keeps a ready active account')
  json('use', 'groq', side.id)
  assert.equal(run('use', 'groq', 'nope').status, 1)

  const status = json('status')
  assert.equal(status.total, 3)
  assert.equal(status.cooldown, 1)
  assert.equal(run('remove', pending.id).status, 2, 'remove needs --yes')
  assert.equal(json('remove', pending.id, '--yes').removed, pending.id)
  assert.equal(json('list').length, 2)
})

test('pick uses account readiness, names the account and moves on when it is exhausted', () => {
  const { json, env } = session('pick')
  const pick = () => {
    const result = spawnSync(process.execPath, [cli, 'pick', 'fast chat llm', '--json'], { env, encoding: 'utf8', timeout: 20000 })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const before = pick()
  assert.notEqual(before.chosen?.id, 'groq', 'no Groq key and no account: Groq is skipped')
  assert.equal(before.skipped.find((item) => item.id === 'groq').reason, 'missing GROQ_API_KEY', 'reasons are unchanged without accounts')
  const account = json('add', 'groq', '--key', 'groq-value', '--label', 'Main', '--env-key', 'GROQ_API_KEY_ALT', '--window', 'day', '--limit', '1').account
  const ready = pick()
  assert.equal(ready.chosen.id, 'groq')
  assert.deepEqual(ready.chosen.account, { id: account.id, label: 'Main', resetAt: null })
  assert.deepEqual(ready.chosen.accounts, [{ id: account.id, status: 'ready', resetAt: null }])
  json('mark', account.id)
  const exhausted = pick()
  assert.notEqual(exhausted.chosen?.id, 'groq')
  const skipped = exhausted.skipped.find((item) => item.id === 'groq')
  assert.equal(skipped.reason, 'no ready account (exhausted) · missing GROQ_API_KEY, GROQ_API_KEY_ALT')
  assert.equal(skipped.accounts[0].status, 'exhausted')
  assert.ok(Date.parse(skipped.accounts[0].resetAt) > Date.now())
})

// Regression (Phase 5b audit): a key kept only in Orca's plugin secrets is invisible to the CLI
// and MCP, so neither may pick or activate that account until the key is also in .env.
test('an Orca-secret-only account is panel-only for CLI and MCP until its key is in .env', async () => {
  const { env, run, envFile } = session('panel-only')
  const { addAccount, emptyStore, saveAccounts, accountsFile } = await import('../lib/accounts.mjs')
  const { findProvider } = await import('../lib/account-providers.mjs')
  const store = emptyStore()
  const account = addAccount(store, await findProvider('groq'), { label: 'Panel', credentialType: 'orca', envKey: 'GROQ_API_KEY_PANEL' })
  await saveAccounts(store, { file: accountsFile(env) })
  const cliNext = () => { const result = run('next', 'groq', '--json'); return { status: result.status, body: JSON.parse(result.stdout) } }
  const cliPick = () => { const result = spawnSync(process.execPath, [cli, 'pick', 'fast chat llm', '--json'], { env, encoding: 'utf8', timeout: 20000 }); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout) }
  const mcp = (server) => {
    const calls = [
      { jsonrpc: '2.0', id: 'next', method: 'tools/call', params: { name: 'free_apis_account_next', arguments: { provider: 'groq' } } },
      { jsonrpc: '2.0', id: 'pick', method: 'tools/call', params: { name: 'free_apis_pick', arguments: { task: 'fast chat llm' } } },
      { jsonrpc: '2.0', id: 'list', method: 'tools/call', params: { name: 'free_apis_accounts', arguments: { provider: 'groq' } } }
    ]
    const result = spawnSync(process.execPath, [server], { env, input: calls.map((call) => JSON.stringify(call)).join('\n') + '\n', encoding: 'utf8', timeout: 20000 })
    assert.equal(result.status, 0, result.stderr)
    return Object.fromEntries(result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line)).map((reply) => [reply.id, reply.result.structuredContent]))
  }
  const servers = [path.join(root, 'mcp', 'server.mjs'), path.join(root, 'plugin', 'mcp', 'server.mjs')]

  const listed = JSON.parse(run('list', '--json').stdout)
  assert.equal(listed[0].status, 'panel-only')
  assert.deepEqual(listed[0].availability, { available: false, credential: 'orca', reason: 'orca-secret', store: 'orca' })
  const next = cliNext()
  assert.equal(next.status, 1, 'no ready account')
  assert.equal(next.body.account, null)
  assert.deepEqual(next.body.unavailable, [{ id: account.id, status: 'panel-only', envKey: 'GROQ_API_KEY_PANEL', store: 'orca' }])
  assert.match(run('next', 'groq').stdout, /only the plugin panel can read; add GROQ_API_KEY_PANEL to \.env/)
  const picked = cliPick()
  assert.notEqual(picked.chosen?.id, 'groq')
  const skipped = picked.skipped.find((item) => item.id === 'groq')
  assert.match(skipped.reason, /^no ready account \(panel-only\)/)
  assert.equal(skipped.accounts[0].status, 'panel-only')
  const use = run('use', 'groq', account.id)
  assert.equal(use.status, 0)
  assert.match(use.stderr, /Warning: .*Orca secrets/, 'explicit use is allowed but warns')
  for (const server of servers) {
    const replies = mcp(server)
    assert.equal(replies.next.account, null, server)
    assert.equal(replies.next.unavailable[0].status, 'panel-only', server)
    assert.notEqual(replies.pick.chosen?.id, 'groq', server)
    assert.equal(replies.pick.skipped.find((item) => item.id === 'groq').accounts[0].status, 'panel-only', server)
    assert.equal(replies.list.accounts[0].status, 'panel-only', server)
    assert.equal(replies.list.summary['panel-only'], 1, server)
  }

  // The same key in .env makes it usable from the CLI and MCP.
  await (await import('node:fs/promises')).writeFile(envFile, 'GROQ_API_KEY_PANEL=not-a-real-key\n')
  const after = cliNext()
  assert.equal(after.status, 0)
  assert.equal(after.body.account.id, account.id)
  assert.equal(after.body.account.status, 'ready')
  assert.equal(cliPick().chosen.id, 'groq')
  for (const server of servers) {
    const replies = mcp(server)
    assert.equal(replies.next.account.id, account.id, server)
    assert.equal(replies.pick.chosen.id, 'groq', server)
  }
  assert.doesNotMatch(JSON.stringify([listed, next, after]), /not-a-real-key/, 'values are never echoed')
})
