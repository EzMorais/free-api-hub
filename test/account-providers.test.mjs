import { freshDir } from './helpers/isolate.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  discoverProvider, extractFromText, findExecutable, findProvider, importProviderToken, jsonPointer, loadProviderRegistry,
  providerToken, redact, resolvePathTemplate, upsertEnvFile, validateProviderRegistry
} from '../lib/account-providers.mjs'
import { loadCatalog } from '../lib/catalog.mjs'
import { FAKE_GH_TOKEN, FAKE_OPENROUTER_KEY, fakeMachine } from './helpers/fake-cli.mjs'

test('the registry is valid, public data covering every required provider and keyed API', async () => {
  const registry = await loadProviderRegistry()
  const catalog = await loadCatalog()
  assert.deepEqual(validateProviderRegistry(registry, new Set(catalog.apis.map((api) => api.id))), { valid: true, errors: [] })
  const ids = new Set(registry.providers.map((provider) => provider.id))
  for (const id of ['github', 'codex', 'claude', 'gemini', 'opencode', 'copilot', 'huggingface', 'npm', 'docker', 'gcloud', 'azure', 'aws', 'cloudflare', 'vercel', 'netlify', 'supabase', 'fly', 'railway', 'heroku']) {
    assert.ok(ids.has(id), id)
    assert.equal(registry.providers.find((provider) => provider.id === id).kind, 'cli')
  }
  const covered = new Set(registry.providers.flatMap((provider) => provider.apiIds))
  for (const api of catalog.apis.filter((item) => item.envKey)) assert.ok(covered.has(api.id), `${api.id} has an account provider`)
  for (const provider of registry.providers) {
    for (const argv of Object.values(provider.login ?? {})) if (argv) assert.ok(Array.isArray(argv), `${provider.id} login entries are argv arrays`)
    assert.ok(provider.notes.length > 20, `${provider.id} documents its source`)
  }
  const text = JSON.stringify(registry)
  assert.doesNotMatch(text, /[A-Z]:\\\\Users|\/home\/[a-z]|\/Users\/[a-z]/, 'no machine-specific paths')
  assert.deepEqual(registry.providers.find((provider) => provider.id === 'pexels').defaultWindow, { unit: 'hour', limit: 200 })
  assert.deepEqual(registry.providers.find((provider) => provider.id === 'groq').defaultWindow, { unit: 'month', limit: 0 })
})

test('the validator rejects shell strings, machine paths and secrets', () => {
  const base = { id: 'x', name: 'X', kind: 'cli', cli: 'x', apiIds: [], envKey: 'X_TOKEN', signupUrl: 'https://x.dev/', login: { command: ['x', 'login'] }, paths: { linux: ['~/.x/auth.json'] }, extract: [], defaultWindow: { unit: 'day', limit: 0 }, notes: 'Source: ~/.x/auth.json written by x login.' }
  assert.equal(validateProviderRegistry({ version: 1, providers: [base] }).valid, true)
  const bad = (patch) => validateProviderRegistry({ version: 1, providers: [{ ...base, ...patch }] }).errors.join(' ')
  assert.match(bad({ login: { command: ['x', 'login; rm -rf ~'] } }), /argv array of plain words/)
  assert.match(bad({ login: { command: 'x login' } }), /login.command must be a non-empty argv array/)
  assert.match(bad({ paths: { linux: ['/home/enzo/.x/auth.json'] } }), /must be a template/)
  assert.match(bad({ notes: 'token ghp_abcdefghijklmnopqrstuvwxyz' }), /looks like it contains a secret/)
  assert.match(bad({ signupUrl: 'https://x.dev/?token=abc' }), /must not carry credentials/)
})

test('path templates resolve per OS and environment', () => {
  const win = { platform: 'win32', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, home: 'C:\\Users\\u' }
  assert.equal(resolvePathTemplate('%APPDATA%\\GitHub CLI\\hosts.yml', win), 'C:\\Users\\u\\AppData\\Roaming\\GitHub CLI\\hosts.yml')
  assert.equal(resolvePathTemplate('%LOCALAPPDATA%\\github-copilot\\apps.json', win), 'C:\\Users\\u\\AppData\\Local\\github-copilot\\apps.json', 'LOCALAPPDATA defaults under the home folder')
  assert.equal(resolvePathTemplate('~/.codex/auth.json', win), 'C:\\Users\\u\\.codex\\auth.json')
  const linux = { platform: 'linux', env: { XDG_DATA_HOME: '/data' }, home: '/home/u' }
  assert.equal(resolvePathTemplate('$XDG_DATA_HOME/opencode/auth.json', linux), '/data/opencode/auth.json')
  assert.equal(resolvePathTemplate('${HOME}/.netrc', linux), '/home/u/.netrc')
  assert.equal(resolvePathTemplate('$HOME/.aws/credentials', linux), '/home/u/.aws/credentials')
  assert.equal(resolvePathTemplate('$CODEX_HOME/auth.json', linux), null, 'an unset variable skips the template')
  assert.equal(resolvePathTemplate('~/.config/gh/hosts.yml', { platform: 'darwin', env: {}, home: '/Users/u' }), '/Users/u/.config/gh/hosts.yml')
})

test('CLI detection scans a fake PATH with PATHEXT', async () => {
  const machine = await fakeMachine()
  const found = await findExecutable('gh', { env: machine.env })
  assert.ok(found && found.startsWith(machine.bin), String(found))
  assert.equal(await findExecutable('codex', { env: machine.env }), null)
  assert.equal(await findExecutable('gh;calc', { env: machine.env }), null, 'names with shell characters are refused')
})

test('extraction reads JSON pointers, dotted keys, INI, YAML lines, netrc and text', () => {
  const doc = { claudeAiOauth: { accessToken: 'a' }, 'a/b': { '~x': 1 } }
  assert.equal(jsonPointer(doc, '/claudeAiOauth/accessToken'), 'a')
  assert.equal(jsonPointer(doc, '/a~1b/~0x'), 1)
  assert.equal(jsonPointer(doc, '/missing/x'), undefined)
  assert.equal(extractFromText(JSON.stringify({ openrouter: { key: 'k' } }), { format: 'json', key: 'openrouter.key' }), 'k')
  assert.equal(extractFromText('\uFEFF{"tokens":{"access_token":"t"}}', { format: 'json', pointer: '/tokens/access_token' }), 't')
  assert.equal(extractFromText('x=1\n//registry.npmjs.org/:_authToken=npm_tok\n', { format: 'ini', key: '//registry.npmjs.org/:_authToken' }), 'npm_tok')
  assert.equal(extractFromText('oauth_token = "wr"\n', { format: 'ini', key: 'oauth_token' }), 'wr')
  assert.equal(extractFromText('github.com:\n    oauth_token: gho_y\n', { format: 'yaml-line', key: 'oauth_token' }), 'gho_y')
  assert.equal(extractFromText('machine other password no\nmachine api.heroku.com login me password hk\n', { format: 'netrc', key: 'api.heroku.com' }), 'hk')
  assert.equal(extractFromText('  hf_tok \n', { format: 'text' }), 'hf_tok')
  assert.equal(extractFromText('{broken', { format: 'json', pointer: '/a' }), undefined)
  assert.equal(redact(`token ${FAKE_GH_TOKEN} here`, [FAKE_GH_TOKEN]), 'token [redacted] here')
})

test('discovery reports booleans, never token values, and detects sign-in tokens without importing them', async () => {
  const machine = await fakeMachine()
  const opts = { env: machine.env, home: machine.home }
  const github = await discoverProvider(await findProvider('github'), { ...opts, runToken: true })
  assert.deepEqual([github.installed, github.loggedIn, github.tokenAvailable], [true, true, true])
  const opencode = await discoverProvider(await findProvider('opencode'), opts)
  assert.deepEqual([opencode.installed, opencode.credentialFound, opencode.tokenAvailable], [false, true, true])
  const claude = await discoverProvider(await findProvider('claude'), opts)
  assert.deepEqual([claude.credentialFound, claude.tokenAvailable], [true, false], 'a subscription sign-in token is detected, not importable')
  assert.ok(claude.paths.some((item) => item.exists))
  const text = JSON.stringify([github, opencode, claude])
  assert.doesNotMatch(text, new RegExp(`${FAKE_GH_TOKEN}|${FAKE_OPENROUTER_KEY}|fake-claude-session`))
  assert.equal(await providerToken(await findProvider('claude'), opts), null)
})

test('.env import preserves other lines, updates in place and never duplicates keys', async () => {
  const machine = await fakeMachine()
  const envFile = path.join(freshDir('env'), '.env')
  await writeFile(envFile, '# my keys\r\nGROQ_API_KEY=keep-me\r\nOPENROUTER_API_KEY=old\r\nexport OPENROUTER_API_KEY=older\r\n\r\nNASA_API_KEY=DEMO_KEY\r\n')
  const opencode = await findProvider('opencode')
  const opts = { env: machine.env, home: machine.home, envFile }
  assert.equal((await importProviderToken(opencode, { ...opts, currentEnv: { OPENROUTER_API_KEY: 'old' } })).status, 'exists', 'an existing key is kept without --force')
  const result = await importProviderToken(opencode, { ...opts, force: true })
  assert.equal(result.status, 'imported')
  assert.doesNotMatch(JSON.stringify(result), new RegExp(FAKE_OPENROUTER_KEY), 'the result never carries the value')
  const text = await readFile(envFile, 'utf8')
  assert.equal(text, `# my keys\r\nGROQ_API_KEY=keep-me\r\nOPENROUTER_API_KEY=${FAKE_OPENROUTER_KEY}\r\n\r\nNASA_API_KEY=DEMO_KEY\r\n`)
  const github = await findProvider('github')
  assert.equal((await importProviderToken(github, { ...opts, force: true })).status, 'imported', 'gh auth token output is importable')
  assert.match(await readFile(envFile, 'utf8'), new RegExp(`GITHUB_TOKEN=${FAKE_GH_TOKEN}\\r\\n$`))
  assert.equal((await importProviderToken(await findProvider('claude'), opts)).status, 'skipped')
  assert.equal((await importProviderToken(await findProvider('aws'), opts)).reason, 'no env key for this provider')
  await upsertEnvFile(envFile, 'SPACED_KEY', "has space'quote")
  assert.match(await readFile(envFile, 'utf8'), /SPACED_KEY='has space'\\''quote'/)
  await assert.rejects(() => upsertEnvFile(envFile, 'bad-key', 'x'), /Invalid env key/)
})
