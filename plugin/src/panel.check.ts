// `orca plugin check` renders each scenario with the real worker on a stand-in host.
import { defineCheck } from 'orca/testing'

// Fresh timestamps: the worker marks results older than 6 h as stale.
const at = new Date().toISOString()
const old = new Date(Date.now() - 30 * 3600000).toISOString()
const ok = (latencyMs: number, checkedAt = at) => ({ status: 200, latencyMs, checkedAt, result: 'probe-ok', cached: false, attempts: 1, error: null })

const inMs = (ms: number) => new Date(Date.now() + ms).toISOString()
function scenarioAccount(id: string, label: string, provider: string, patch: Record<string, unknown>) {
  return {
    id, provider, label, kind: provider === 'github' ? 'cli' : 'api-key', envKey: null, credential: { type: 'orca', ref: null },
    window: { unit: 'hour', limit: 0, used: 0, tokens: 0, startedAt: null, resetAt: null, cooldownUntil: null },
    disabled: false, loginRequired: false, createdAt: at, lastUsedAt: null, notes: '', status: 'ready', active: false, usage: '0/∞', resetIn: null, resetInMs: null, ...patch
  }
}
function accountsScenario() {
  const accounts = [
    scenarioAccount('groq-work', 'Work', 'groq', { envKey: 'GROQ_API_KEY', credential: { type: 'orca', ref: 'GROQ_API_KEY' }, window: { unit: 'day', limit: 1000, used: 1000, tokens: 182000, startedAt: at, resetAt: inMs(2 * 3600e3 + 13 * 60e3), cooldownUntil: null }, status: 'exhausted', active: true, usage: '1000/1000', resetIn: '2h 13m', resetInMs: 2 * 3600e3 + 13 * 60e3, lastUsedAt: at }),
    scenarioAccount('groq-side', 'Side project', 'groq', { envKey: 'GROQ_API_KEY_2', credential: { type: 'env', ref: 'GROQ_API_KEY_2' }, window: { unit: 'day', limit: 1000, used: 120, tokens: 9000, startedAt: at, resetAt: inMs(20 * 3600e3), cooldownUntil: null }, usage: '120/1000', resetIn: '20h', resetInMs: 20 * 3600e3 }),
    scenarioAccount('github-main', 'Main', 'github', { envKey: 'GITHUB_TOKEN', credential: { type: 'cli', ref: 'gh' }, window: { unit: 'hour', limit: 5000, used: 0, tokens: 0, startedAt: null, resetAt: null, cooldownUntil: null }, active: true, usage: '0/5000' })
  ]
  return {
    file: '~/.free-api-hub/accounts.json',
    summary: { total: 3, ready: 2, exhausted: 1, cooldown: 0, 'login-required': 0, disabled: 0, nextResetAt: inMs(2 * 3600e3 + 13 * 60e3), nextResetIn: '2h 13m' },
    accounts,
    providers: [
      { id: 'groq', name: 'GroqCloud', kind: 'api-key', envKey: 'GROQ_API_KEY', signupUrl: 'https://console.groq.com/', login: null, cli: null, notes: 'Credential source: the GROQ_API_KEY env var (CLI .env or process env) or an Orca plugin secret.' },
      { id: 'github', name: 'GitHub', kind: 'cli', envKey: 'GITHUB_TOKEN', signupUrl: 'https://github.com/signup', login: ['gh', 'auth', 'login', '--web', '--git-protocol', 'https'], cli: 'gh', notes: 'GitHub REST quota resets hourly (5,000/hour authenticated). Token source: gh auth token.' }
    ]
  }
}

export default defineCheck({
  // First run: no health data, no keys.
  fresh: {},
  // A finished check with one failure and one saved key.
  checked: {
    secrets: { GROQ_API_KEY: 'scenario-key' },
    storage: { health: {
      generatedAt: at,
      summary: { total: 3, probed: 2, cached: 0, probeOk: 1, probeFailed: 1, needsKey: 1 },
      lastRun: null,
      results: {
        'open-meteo': ok(134),
        'maven-central': { status: null, latencyMs: 8000, checkedAt: at, result: 'probe-failed', cached: false, attempts: 2, error: 'Timed out after 8000 ms' },
        groq: { status: null, latencyMs: 0, checkedAt: at, result: 'needs-key', cached: false, attempts: 0, error: null }
      }
    } }
  },
  // Account pool on the Accounts tab: one exhausted active account, one ready, one CLI login.
  accounts: {
    persisted: { workspace: { tab: 'Accounts' } },
    requests: { 'accounts.refresh': () => accountsScenario(), 'accounts.list': () => accountsScenario() }
  },
  // Results from yesterday: kept, but shown as stale and left out of up/down.
  stale: {
    storage: { health: {
      generatedAt: old,
      summary: { total: 2, probed: 2, cached: 0, probeOk: 1, probeFailed: 1, needsKey: 0 },
      lastRun: null,
      results: {
        'open-meteo': ok(120, old),
        'duckduckgo-instant-answer': { status: null, latencyMs: 8000, checkedAt: old, result: 'probe-failed', cached: false, attempts: 2, error: 'Timed out after 8000 ms' }
      }
    } }
  }
})
