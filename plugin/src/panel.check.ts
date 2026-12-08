// `orca plugin check` renders each scenario with the real worker on a stand-in host.
import { defineCheck } from 'orca/testing'

// Fresh timestamps: the worker marks results older than 6 h as stale.
const at = new Date().toISOString()
const old = new Date(Date.now() - 30 * 3600000).toISOString()
const ok = (latencyMs: number, checkedAt = at) => ({ status: 200, latencyMs, checkedAt, result: 'probe-ok', cached: false, attempts: 1, error: null })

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
