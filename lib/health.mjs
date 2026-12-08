// One freshness rule for stored probe results, shared by the probe cache, automatic
// selection (CLI, MCP and the Orca plugin worker) and the panel. Pure: the caller may pass
// `now`, so tests and the plugin can age results without touching the clock.
export const HEALTH_TTL_MS = 6 * 60 * 60 * 1000

// A probe result is fresh when its checkedAt is a valid time no older than the TTL.
// A missing, invalid or future checkedAt is not fresh.
export function isFreshResult(result, now = Date.now(), maxAgeMs = HEALTH_TTL_MS) {
  const at = Date.parse(result?.checkedAt ?? '')
  return Number.isFinite(at) && now - at >= 0 && now - at < maxAgeMs
}

// Stale: a probe result past the TTL. A needs-key result does not age, because it depends
// on a missing key, not on the network.
export function isStaleResult(result, now = Date.now(), maxAgeMs = HEALTH_TTL_MS) {
  if (!result || typeof result !== 'object' || result.result === 'needs-key') return false
  return !isFreshResult(result, now, maxAgeMs)
}

// Returns a copy of stored results for selection: every stale entry becomes
// `{ ...entry, result: 'stale', lastResult, stale: true }`, which selection never scores.
// The stored file is not changed; only what selection sees is.
export function ageHealthResults(results, now = Date.now(), maxAgeMs = HEALTH_TTL_MS) {
  const aged = {}
  for (const [id, entry] of Object.entries(results?.results ?? results ?? {})) {
    if (!entry || typeof entry !== 'object') continue
    aged[id] = entry.result !== 'stale' && (entry.stale === true || isStaleResult(entry, now, maxAgeMs))
      ? { ...entry, result: 'stale', lastResult: entry.result, stale: true }
      : entry
  }
  return aged
}
