import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const meteo = {
  id: 'open-meteo', name: 'Open-Meteo', category: 'weather', subcategory: 'forecast',
  description: 'Global forecasts by latitude and longitude.', homepage: 'https://open-meteo.com/', docsUrl: 'https://open-meteo.com/en/docs', signupUrl: null,
  auth: 'none', envKey: null, baseUrl: 'https://api.open-meteo.com/v1',
  freeTier: { summary: 'Free for non-commercial use.', limits: '10,000 requests/day', recurring: true, cardRequired: false, commercialUse: 'paid plan required', dataPolicy: 'no training' },
  probe: { url: 'https://api.open-meteo.com/v1/forecast', method: 'GET', expectStatus: [200], requiresKey: false },
  example: { language: 'bash', code: 'curl https://api.open-meteo.com' }, tags: ['no-key'], stacks: ['geo-weather'],
  sources: [{ label: 'Docs', url: 'https://open-meteo.com/en/docs', accessedAt: '2026-12-07' }], verifiedAt: '2026-12-07', verification: 'probe-ok', notes: 'Attribution required.',
  bestFor: [{ capability: 'weather-forecast', score: 10, why: 'No key, global coverage.' }]
}
const groq = { ...meteo, id: 'groq', name: 'Groq', category: 'llm', auth: 'api-key', envKey: 'GROQ_API_KEY', verification: 'needs-key', notes: '', bestFor: [{ capability: 'chat', score: 9, why: 'Fast chat.' }] }
const categories = [{ id: 'weather', name: 'Weather', description: 'Forecasts.' }, { id: 'llm', name: 'LLMs', description: 'Chat.' }]
const counts = { apis: 2, categories: 2, stacks: 1, capabilities: 2 }
const emptyHealth = { generatedAt: null, summary: { total: 0, probed: 0, cached: 0, probeOk: 0, probeFailed: 0, needsKey: 0 }, lastRun: null, results: {} }
const failedHealth = {
  generatedAt: '2026-12-07T00:00:00.000Z',
  summary: { total: 2, probed: 1, cached: 0, probeOk: 0, probeFailed: 1, needsKey: 1 }, lastRun: null,
  results: {
    'open-meteo': { status: 503, latencyMs: 10, checkedAt: '2026-12-07T00:00:00.000Z', result: 'probe-failed', cached: false, attempts: 2, error: 'Unexpected HTTP 503' },
    groq: { status: null, latencyMs: 0, checkedAt: '2026-12-07T00:00:00.000Z', result: 'needs-key', cached: false, attempts: 0, error: null }
  }
}
const stack = { id: 'geo-weather', name: 'Geo & Weather', description: 'Geocoding and forecasts.', useCases: ['weather'], fallback: ['open-meteo', 'groq'], envKeys: ['GROQ_API_KEY'], notes: 'Respect source terms.',
  steps: [{ id: 'open-meteo', name: 'Open-Meteo', envKey: null, ready: true, health: null }, { id: 'groq', name: 'Groq', envKey: 'GROQ_API_KEY', ready: false, health: 'needs-key' }], firstReady: 'open-meteo' }

function catalogFor(input: { query?: string; category?: string; offset?: number } = {}) {
  const all = [meteo, groq]
  const items = all.filter((api) => (!input.query || `${api.id} ${api.name} ${api.description}`.toLowerCase().includes(input.query.toLowerCase())) && (!input.category || api.category === input.category))
  return { items: items.slice(input.offset ?? 0), total: items.length, limit: 100, offset: input.offset ?? 0, categories, stacks: [stack], generatedAt: '2026-12-07T00:00:00.000Z', counts }
}

function hostWith(overrides: Record<string, unknown> = {}, secrets: Record<string, string> = {}) {
  return mockHost({ secrets, requests: {
    'catalog.get': (input: { query?: string; category?: string; offset?: number }) => catalogFor(input),
    'health.get': () => emptyHealth,
    'health.check': () => failedHealth,
    'stacks.list': () => ({ stacks: [stack] }),
    'keys.list': () => ({ keys: [{ envKey: 'GROQ_API_KEY', configured: false, apis: ['Groq'] }] }),
    'keys.set': () => ({ ok: true }),
    'keys.clear': () => ({ ok: true }),
    'capabilities.list': () => ({ capabilities: [{ id: 'weather-forecast', name: 'Weather forecast', category: 'weather', description: '' }, { id: 'chat', name: 'Chat completion', category: 'llm', description: '' }] }),
    'pick': () => ({ task: 'weather', capabilities: ['weather-forecast'], chosen: { id: 'open-meteo', name: 'Open-Meteo', capability: 'weather-forecast', score: 140, reasons: [], why: 'No key, global coverage.', envKey: null, ready: true, health: null, baseUrl: null, docsUrl: null }, fallback: [], skipped: [{ id: 'groq', reason: 'missing GROQ_API_KEY' }] }),
    ...overrides
  } })
}

test('every tab renders without errors, warnings or refusals', async () => {
  const view = await mount(panel, { host: hostWith() })
  assert.ok(view.find({ type: 'Heading', text: 'Free API Hub' }))
  assert.ok(view.find({ text: /2 APIs · 2 categories/ }))
  assert.deepEqual(view.rowsOf({ type: 'Table' }), ['open-meteo', 'groq'])
  for (const name of ['Stacks', 'Health', 'Keys', 'Accounts', 'Catalog']) {
    await view.select({ type: 'Tabs' }, name)
    assert.deepEqual(view.errors, [], name)
    assert.deepEqual(view.warnings, [], name)
  }
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('catalog table drops low-value columns on narrow panels', async () => {
  const view = await mount(panel, { host: hostWith() })
  assert.deepEqual(view.columnsOf({ label: 'Free APIs' }, { width: 340 }), ['api', 'status'])
  assert.deepEqual(view.columnsOf({ label: 'Free APIs' }, { width: 440 }), ['api', 'auth', 'status'])
  assert.deepEqual(view.columnsOf({ label: 'Free APIs' }, { width: 700 }), ['api', 'category', 'auth', 'free', 'status'])
  await view.unmount()
})

test('search filters, Enter opens the first result and filters can be cleared', async () => {
  const host = hostWith()
  const view = await mount(panel, { host })
  await view.type({ label: 'Search APIs' }, 'groq')
  await new Promise((resolve) => setTimeout(resolve, 300))
  await view.settled()
  assert.deepEqual(view.rowsOf({ label: 'Free APIs' }), ['groq'], 'debounced search filters')
  assert.ok(view.find({ text: /1 of 2 APIs match/ }))
  await view.submit({ label: 'Search APIs' })
  assert.ok(view.find({ type: 'Heading', text: 'Groq' }), 'Enter opens the first match')
  assert.equal(view.find({ label: 'Free APIs' }), null, 'detail replaces the list')
  await view.press({ text: 'Back to results' })
  await view.press({ text: 'Clear filters' })
  assert.deepEqual(view.rowsOf({ label: 'Free APIs' }), ['open-meteo', 'groq'])
  assert.equal(view.valueOf({ label: 'Search APIs' }), '')
  await view.select({ label: 'Category' }, 'weather')
  assert.deepEqual(view.rowsOf({ label: 'Free APIs' }), ['open-meteo'])
  await view.select({ label: 'Category' }, 'all')
  assert.deepEqual(view.rowsOf({ label: 'Free APIs' }), ['open-meteo', 'groq'])
  await view.type({ label: 'Search APIs' }, 'nothing-matches', { replace: true, submit: true })
  assert.ok(view.find({ type: 'EmptyState', label: 'No APIs match' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('detail shows value, limits, caveats and closes', async () => {
  const view = await mount(panel, { host: hostWith() })
  await view.activateRow({ label: 'Free APIs' }, 'open-meteo')
  assert.ok(view.find({ type: 'Heading', text: 'Open-Meteo' }))
  assert.ok(view.find({ text: /Weather forecast \(10\/10\)/ }))
  assert.ok(view.find({ type: 'Callout', label: 'Caveats' }) ?? view.find({ text: /Attribution required/ }))
  assert.ok(view.find({ text: /10,000 requests\/day/ }))
  await view.press({ text: 'Copy example' })
  assert.ok(view.find({ text: 'Copied' }) ?? view.find({ text: /Clipboard is not available/ }), 'copy gives feedback either way')
  await view.press({ text: 'Back to results' })
  assert.deepEqual(view.valueOf({ label: 'Free APIs' }), ['open-meteo'], 'returning keeps the opened row highlighted')
  assert.equal(view.find({ type: 'Heading', text: 'Open-Meteo' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('pick recommends a ready API and names keys that unlock more', async () => {
  const host = hostWith()
  const view = await mount(panel, { host })
  await view.toggle({ type: 'Collapsible' })
  await view.type({ label: 'Task' }, 'weather', { submit: true })
  assert.ok(view.find({ text: /1\. Open-Meteo — best pick/ }))
  assert.ok(view.find({ text: /Unlock more with GROQ_API_KEY/ }))
  assert.deepEqual(host.callsOf('plugin.request').length > 0, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('health shows summary tiles, failure reasons and checks on demand', async () => {
  const host = hostWith()
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'Health')
  assert.ok(view.find({ type: 'EmptyState', label: 'No health data yet' }))
  await view.press({ text: 'Check all' })
  assert.ok(view.find({ text: /Every probe failed/ }))
  assert.ok(view.find({ text: /Unexpected HTTP 503/ }))
  assert.ok(view.find({ text: 'Need a key' }))
  assert.ok(view.find({ type: 'Badge', text: '0/1 up · 1 down' }), 'header summarizes the last check')
  await view.post('health.changed', { ...failedHealth, summary: { ...failedHealth.summary, probeOk: 1, probeFailed: 0 }, results: { ...failedHealth.results, 'open-meteo': { ...failedHealth.results['open-meteo'], status: 200, result: 'probe-ok', error: null } } })
  assert.equal(view.find({ text: /Every probe failed/ }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('stale results show as stale and never as down, and a fresh check replaces them', async () => {
  const staleHealth = {
    generatedAt: '2026-12-01T00:00:00.000Z',
    summary: { total: 1, probed: 0, cached: 0, probeOk: 0, probeFailed: 0, needsKey: 0, stale: 1 }, lastRun: null,
    results: { 'open-meteo': { ...failedHealth.results['open-meteo'], checkedAt: '2026-12-01T00:00:00.000Z', stale: true } }
  }
  const freshHealth = {
    generatedAt: new Date().toISOString(),
    summary: { total: 1, probed: 1, cached: 0, probeOk: 1, probeFailed: 0, needsKey: 0, stale: 0 }, lastRun: null,
    results: { 'open-meteo': { status: 200, latencyMs: 9, checkedAt: new Date().toISOString(), result: 'probe-ok', cached: false, attempts: 1, error: null, stale: false } }
  }
  const view = await mount(panel, { host: hostWith({ 'health.get': () => staleHealth, 'health.check': () => freshHealth }) })
  assert.ok(view.find({ type: 'Badge', text: '1 stale' }), 'header reports stale, not down')
  await view.select({ type: 'Tabs' }, 'Health')
  assert.ok(view.find({ text: 'Stale' }), 'a Stale tile is shown')
  assert.equal(view.find({ text: /Unexpected HTTP 503/ }), null, 'a stale failure is not listed as down')
  assert.equal(view.find({ text: /Every probe failed/ }), null)
  assert.ok(view.find({ type: 'Callout', label: '1 result older than 6 h' }))
  const cells = (view.find({ type: 'Table', label: 'API health' })?.props.rows as { key: string; cells: Record<string, unknown> }[]).map((row) => row.cells.status)
  assert.equal(cells[0], 'Stale')
  assert.ok(!cells.some((cell) => /Down/.test(String(cell))))
  await view.press({ text: 'Check all' })
  assert.ok(view.find({ type: 'Badge', text: '1/1 up' }))
  assert.equal(view.find({ type: 'Callout', label: '1 result older than 6 h' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('worker failures render actionable errors instead of a blank panel', async () => {
  const view = await mount(panel, { host: hostWith({
    'catalog.get': () => { throw hostError('unavailable', 'no worker') },
    'stacks.list': () => { throw hostError('unavailable', 'no worker') },
    'keys.list': () => { throw hostError('unavailable', 'no worker') }
  }) })
  assert.ok(view.find({ type: 'Callout', label: 'Catalog unavailable' }))
  assert.ok(view.find({ text: /orca plugin restart local\.free-api-hub/ }))
  await view.select({ type: 'Tabs' }, 'Stacks')
  assert.ok(view.find({ type: 'Callout', label: 'Stacks unavailable' }))
  await view.select({ type: 'Tabs' }, 'Keys')
  assert.ok(view.find({ type: 'Callout', label: 'Keys unavailable' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('stacks number the fallback order and mark where to start', async () => {
  const view = await mount(panel, { host: hostWith() })
  await view.select({ type: 'Tabs' }, 'Stacks')
  assert.ok(view.find({ text: /1\. Open-Meteo — start here/ }))
  assert.ok(view.find({ text: /2\. Groq/ }))
  assert.ok(view.find({ text: /needs GROQ_API_KEY/ }))
  assert.ok(view.find({ text: 'Copy .env block' }))
  await view.press({ text: /1\. Open-Meteo/ })
  assert.equal(view.valueOf({ type: 'Tabs' }), 'Catalog')
  assert.ok(view.find({ type: 'Heading', text: 'Open-Meteo' }))
  await view.unmount()
})

test('keys save and clear without ever rendering the value, and show save errors', async () => {
  const host = hostWith()
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'Keys')
  assert.ok(view.find({ text: /0 of 1 key saved/ }))
  await view.selectRows({ label: 'API keys' }, ['GROQ_API_KEY'])
  await view.type({ label: 'Value' }, 'sk-very-secret', { submit: true })
  assert.ok(view.find({ text: /Saved GROQ_API_KEY/ }))
  assert.equal(JSON.stringify(view.tree()).includes('sk-very-secret'), false)
  assert.equal(view.valueOf({ label: 'Value' }), '')
  await view.unmount()

  const failing = await mount(panel, { host: hostWith({ 'keys.set': () => { throw hostError('invalid_params', 'Key value cannot be empty') } }) })
  await failing.select({ type: 'Tabs' }, 'Keys')
  await failing.selectRows({ label: 'API keys' }, ['GROQ_API_KEY'])
  await failing.type({ label: 'Value' }, 'x')
  await failing.press({ text: 'Save key' })
  assert.ok(failing.find({ text: /Could not save GROQ_API_KEY/ }))
  assert.deepEqual(failing.errors, [])
  await failing.unmount()
})

const account = (id: string, label: string, patch: Record<string, unknown> = {}) => ({
  id, provider: 'groq', label, kind: 'api-key', envKey: id === 'groq-work' ? 'GROQ_API_KEY' : 'GROQ_API_KEY_2',
  credential: { type: 'orca', ref: id === 'groq-work' ? 'GROQ_API_KEY' : 'GROQ_API_KEY_2' },
  window: { unit: 'hour', limit: 10, used: 0, tokens: 0, startedAt: null, resetAt: null, cooldownUntil: null },
  disabled: false, loginRequired: false, createdAt: '2026-12-08T00:00:00.000Z', lastUsedAt: null, notes: '',
  status: 'ready', active: false, usage: '0/10', resetIn: null, resetInMs: null, ...patch
})
const accountsFixture = (accounts: ReturnType<typeof account>[]) => ({
  file: '/home/u/.free-api-hub/accounts.json',
  summary: { total: accounts.length, ready: accounts.filter((item) => item.status === 'ready').length, exhausted: accounts.filter((item) => item.status === 'exhausted').length, cooldown: 0, 'login-required': 0, disabled: 0, nextResetAt: null, nextResetIn: accounts.some((item) => item.resetIn) ? '42m' : null },
  accounts,
  providers: [
    { id: 'groq', name: 'GroqCloud', kind: 'api-key', envKey: 'GROQ_API_KEY', signupUrl: 'https://console.groq.com/', login: null, cli: null, notes: 'Credential source: the GROQ_API_KEY env var or an Orca secret.' },
    { id: 'github', name: 'GitHub', kind: 'cli', envKey: 'GITHUB_TOKEN', signupUrl: 'https://github.com/signup', login: ['gh', 'auth', 'login', '--web'], cli: 'gh', notes: 'Token source: gh auth token.' }
  ]
})

test('accounts tab lists accounts, acts on the selected one and rotates to the next ready', async () => {
  const work = account('groq-work', 'Work', { active: true, status: 'exhausted', usage: '10/10', window: { unit: 'hour', limit: 10, used: 10, tokens: 0, startedAt: '2026-12-08T00:00:00.000Z', resetAt: '2026-12-08T01:00:00.000Z', cooldownUntil: null }, resetIn: '42m', resetInMs: 2520000 })
  const side = account('groq-side', 'Side')
  const before = accountsFixture([work, side])
  const rotated = accountsFixture([{ ...work, active: false }, { ...side, active: true }])
  const host = hostWith({
    'accounts.refresh': () => before,
    'accounts.use': () => before,
    'accounts.mark': () => before,
    'accounts.reset': () => before,
    'accounts.setKey': () => before,
    'accounts.add': () => before,
    'accounts.next': () => ({ provider: 'groq', account: { ...side, active: true }, switched: true, exportAs: 'GROQ_API_KEY', nextReadyIn: null, state: rotated })
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'Accounts')
  assert.ok(view.find({ text: /2 accounts · 1 ready · 1 exhausted · next reset in 42m/ }))
  assert.deepEqual(view.rowsOf({ label: 'Accounts' }), ['groq-work', 'groq-side'])
  assert.deepEqual(view.columnsOf({ label: 'Accounts' }, { width: 340 }), ['account', 'status'])
  assert.deepEqual(view.columnsOf({ label: 'Accounts' }, { width: 440 }), ['account', 'status', 'usage', 'reset'])
  await view.selectRows({ label: 'Accounts' }, ['groq-work'])
  assert.ok(view.find({ type: 'Badge', text: 'Exhausted' }))
  assert.ok(view.find({ text: /in 42m/ }))
  await view.press({ text: 'Mark used' })
  assert.ok(view.find({ text: /Recorded one use on Work/ }))
  await view.press({ text: 'Next ready' })
  assert.ok(view.find({ type: 'Callout', label: 'Active GroqCloud account: Side' }))
  assert.ok(view.find({ text: /Export GROQ_API_KEY_2 as GROQ_API_KEY/ }))
  await view.type({ label: 'Replace key (Orca secret)' }, 'gsk-panel-secret', { submit: true })
  assert.equal(JSON.stringify(view.tree()).includes('gsk-panel-secret'), false, 'the typed key is never rendered back')
  const sent = host.callsOf('plugin.request').map((call) => JSON.stringify(call))
  assert.ok(sent.some((call) => call.includes('accounts.setKey')))
  assert.ok(sent.some((call) => call.includes('accounts.next') && call.includes('groq')))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('accounts tab shows CLI login info without running anything, and an empty state', async () => {
  const view = await mount(panel, { host: hostWith({ 'accounts.refresh': () => accountsFixture([]) }) })
  await view.select({ type: 'Tabs' }, 'Accounts')
  assert.ok(view.find({ type: 'EmptyState', label: 'No accounts yet' }))
  await view.select({ label: 'Provider' }, 'github')
  assert.ok(view.find({ text: 'gh auth login --web' }))
  assert.ok(view.find({ text: 'Copy login command' }))
  assert.equal(view.find({ label: 'API key (saved in Orca secrets)' }), null, 'CLI providers get no key field')
  await view.select({ label: 'Provider' }, 'groq')
  assert.ok(view.find({ label: 'API key (saved in Orca secrets)' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
  const failing = await mount(panel, { host: hostWith({ 'accounts.refresh': () => { throw hostError('unavailable', 'no worker') } }) })
  await failing.select({ type: 'Tabs' }, 'Accounts')
  assert.ok(failing.find({ type: 'Callout', label: 'Accounts unavailable' }))
  await failing.unmount()
})
