import { queryCatalogData } from './query.mjs'

// Automatic selection is a pure function: no filesystem, network or clock access.
// Scoring (see selectApis): base = bestFor.score * 10 + capability matchScore;
// a ready API (auth none or env key present) +25; a successful probe +15 minus
// min(10, latencyMs / 300); a failed probe -40; a recurring free tier +5; a keyed
// API kept only through includeMissingKeys -30. Highest score wins, ties break on id.
// A `stale` result (older than the six-hour TTL; see lib/health.mjs ageHealthResults,
// applied by pickApis and the plugin worker) scores like no probe result at all.
// Accounts (optional `accounts`: { [apiId]: [{ id, label, envKey, status, active, resetAt,
// ratio }] }, see lib/accounts.mjs accountsByApi): a keyed API is ready when its env key is
// set or any of its accounts is ready. The account that would be used (the active one when
// ready, else the least used ready one) decides the bonus: +25 minus up to 10 for its usage
// ratio. Accounts never cancel a fresh failed probe. Without accounts nothing changes.

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function containsPhrase(text, phrase) {
  return ` ${text} `.includes(` ${phrase} `)
}

// Matches a free-text task against capability ids, names and keywords.
// Returns [{ id, matchScore }] ordered best first.
export function resolveCapabilities(data, task) {
  const capabilities = data.capabilities ?? []
  const text = normalizeText(task)
  if (!text) return []
  const exact = capabilities.find((capability) => normalizeText(capability.id) === text)
  if (exact) return [{ id: exact.id, matchScore: 100 }]
  const words = new Set(text.split(' '))
  const matches = []
  for (const capability of capabilities) {
    const phrases = [capability.id, capability.name, ...(capability.keywords ?? [])].map(normalizeText).filter(Boolean)
    let best = 0
    for (const phrase of phrases) {
      const phraseWords = phrase.split(' ')
      if (phrase === text) best = Math.max(best, 6 + phraseWords.length)
      else if (containsPhrase(text, phrase)) best = Math.max(best, 3 + phraseWords.length)
      else if (phraseWords.length > 1 && phraseWords.every((word) => words.has(word))) best = Math.max(best, 1 + phraseWords.length * 0.5)
      else if (phraseWords.length === 1 && words.has(phrase)) best = Math.max(best, 2)
    }
    if (best > 0) matches.push({ id: capability.id, matchScore: Number(best.toFixed(2)) })
  }
  return matches.sort((a, b) => b.matchScore - a.matchScore || a.id.localeCompare(b.id))
}

export function mergeHealthResults(list) {
  const results = {}
  for (const item of list ?? []) {
    if (!item?.id) continue
    const { id, ...rest } = item
    results[id] = rest
  }
  return results
}

function healthOf(health, id) {
  const results = health?.results ?? health ?? {}
  return results[id] ?? null
}

// The account selection would use: the active one when ready, else the least used ready one.
function accountFor(list) {
  const ready = (list ?? []).filter((account) => account.status === 'ready')
  if (!ready.length) return null
  return ready.find((account) => account.active) ?? [...ready].sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0) || a.id.localeCompare(b.id))[0]
}

function makeCandidate(api, capability, matchScore, { env, health, includeMissingKeys, allowCard, accounts }) {
  const entry = (api.bestFor ?? []).find((item) => item.capability === capability)
  if (!entry) return null
  const envKey = api.envKey ?? null
  const hasKey = Boolean(envKey && String(env[envKey] ?? '').trim())
  const apiAccounts = envKey ? accounts?.[api.id] ?? null : null
  const account = apiAccounts ? accountFor(apiAccounts) : null
  const ready = api.auth === 'none' || hasKey || Boolean(account)
  // Up to three env keys that would unlock this API: its own, then its accounts' keys.
  const missingKeys = [...new Set([envKey, ...(apiAccounts ?? []).map((item) => item.envKey)].filter(Boolean))].slice(0, 3)
  const probe = healthOf(health, api.id)
  // `stale: true` without the aged result name (a raw panel record) is still stale.
  const result = probe?.stale === true ? 'stale' : probe?.result ?? null
  if (api.freeTier?.cardRequired && !allowCard) return { skipped: { id: api.id, reason: 'card required' } }
  const blocked = apiAccounts?.length && !account ? apiAccounts.map((item) => item.status).filter((status) => status !== 'ready') : []
  const missingReason = blocked.length
    ? `no ready account (${[...new Set(blocked)].join(', ')}) · missing ${missingKeys.join(', ')}`
    : `missing ${missingKeys.join(', ')}`
  if (!ready && !includeMissingKeys) return { skipped: { id: api.id, reason: missingReason, ...(apiAccounts?.length ? { accounts: apiAccounts.map(({ id, status, resetAt }) => ({ id, status, resetAt })) } : {}) } }
  let score = entry.score * 10 + (matchScore ?? 0)
  const reasons = [`${entry.score}/10 for ${capability}: ${entry.why}`]
  if (ready) {
    // A ready account that is half used is worth less than a fresh one (up to -10).
    const usagePenalty = account && !hasKey ? Math.min(10, Math.round((account.ratio ?? 0) * 10)) : 0
    score += 25 - usagePenalty
    reasons.push(api.auth === 'none' ? 'no key required' : hasKey ? `${envKey} configured` : `account ${account.label} ready (${account.envKey})${usagePenalty ? `, ${Math.round((account.ratio ?? 0) * 100)}% used` : ''}`)
  } else {
    score -= 30
    reasons.push(missingReason)
  }
  if (result === 'probe-ok') {
    const latencyMs = Number(probe?.latencyMs) || 0
    score += 15 - Math.min(10, latencyMs / 300)
    reasons.push(`probe ok (${latencyMs} ms)`)
  } else if (result === 'probe-failed') {
    score -= 40
    reasons.push(`probe failed${probe?.error ? `: ${probe.error}` : ''}`)
  } else if (result === 'needs-key') reasons.push('needs key')
  else if (result === 'stale') reasons.push('last probe older than 6 h (not scored)')
  if (api.freeTier?.recurring) {
    score += 5
    reasons.push('recurring free tier')
  }
  return {
    candidate: {
      id: api.id,
      name: api.name,
      capability,
      score: Number(score.toFixed(2)),
      reasons,
      why: entry.why,
      envKey,
      ready,
      health: result,
      baseUrl: api.baseUrl ?? null,
      docsUrl: api.docsUrl ?? null,
      ...(account && !hasKey ? { account: { id: account.id, label: account.label, resetAt: account.resetAt ?? null } } : {}),
      ...(apiAccounts?.length ? { accounts: apiAccounts.map(({ id, status, resetAt }) => ({ id, status, resetAt: resetAt ?? null })) } : {})
    }
  }
}

// Keeps only capabilities that are at least 60% as strong as the best match,
// so a single shared generic word cannot drag unrelated capabilities in.
function filterMatches(matches) {
  if (!matches.length) return matches
  const best = matches[0].matchScore
  return matches.filter((match) => match.matchScore >= 0.6 * best)
}

// Splits a task that clearly names several needs joined by " e ", " and " or ",".
// Returns null when the task reads as a single need.
function splitNeeds(task) {
  const parts = String(task ?? '')
    .split(/\s*,\s*|\s+and\s+|\s+e\s+/i)
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length > 1 ? parts : null
}

function sortCandidates(list) {
  return list.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

// Picks the best usable API for a task plus an ordered fallback chain.
export function selectApis(data, { task = '', capability, env = {}, health = {}, accounts = null, includeMissingKeys = false, allowCard = false, limit = 5 } = {}) {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 5)))
  const options = { env, health, includeMissingKeys, allowCard, accounts }
  const capabilityIds = new Set((data.capabilities ?? []).map((item) => item.id))
  const skipped = []
  const seen = new Set()

  const collect = (capabilityId, matchScore) => {
    const found = []
    for (const api of data.apis) {
      if (!(api.bestFor ?? []).some((entry) => entry.capability === capabilityId)) continue
      const built = makeCandidate(api, capabilityId, matchScore, options)
      if (built?.skipped) { if (!seen.has(api.id)) { seen.add(api.id); skipped.push(built.skipped) } continue }
      if (built?.candidate) found.push(built.candidate)
    }
    return sortCandidates(found)
  }

  let matches
  if (capability) {
    const normalized = normalizeText(capability)
    const direct = [...capabilityIds].find((id) => id === capability) ?? [...capabilityIds].find((id) => normalizeText(id) === normalized)
    matches = direct ? [{ id: direct, matchScore: 100 }] : resolveCapabilities(data, capability)
  } else matches = resolveCapabilities(data, task)

  // Multi-need tasks: resolve each part separately and return the union, so a
  // task such as "dados do clima e geocodificar endereço" covers both needs.
  const needs = capability ? null : splitNeeds(task)
  if (needs) {
    const perCapability = {}
    const union = new Map()
    const orderedIds = []
    let firstCapability = null
    for (const part of needs) {
      for (const match of filterMatches(resolveCapabilities(data, part))) {
        if (!orderedIds.includes(match.id)) orderedIds.push(match.id)
        const found = collect(match.id, match.matchScore)
        if (!perCapability[match.id]) perCapability[match.id] = { chosen: found[0] ?? null, fallback: found.slice(1, safeLimit) }
        for (const candidate of found) {
          const existing = union.get(candidate.id)
          if (!existing || candidate.score > existing.score) union.set(candidate.id, candidate)
        }
        if (!firstCapability) firstCapability = match.id
      }
    }
    if (orderedIds.length) {
      const merged = sortCandidates([...union.values()])
      const chosen = (firstCapability && perCapability[firstCapability].chosen) ?? merged[0] ?? null
      return {
        task,
        capabilities: orderedIds,
        chosen,
        fallback: merged.filter((candidate) => candidate.id !== chosen?.id).slice(0, safeLimit - 1),
        skipped,
        perCapability
      }
    }
  }

  matches = filterMatches(matches)
  let candidates = []
  for (const match of matches) candidates.push(...collect(match.id, match.matchScore))

  if (!candidates.length && !matches.length) {
    // No capability matched: fall back to full-text search and each API's top strength.
    const page = queryCatalogData(data, { query: task, limit: 500 })
    for (const api of page.items) {
      const top = (api.bestFor ?? [])[0]
      if (!top) continue
      const built = makeCandidate(api, top.capability, 0, options)
      if (built?.skipped) { if (!seen.has(api.id)) { seen.add(api.id); skipped.push(built.skipped) } continue }
      if (built?.candidate) candidates.push(built.candidate)
      if (built?.candidate) matches.push({ id: top.capability, matchScore: 0 })
    }
    matches = [...new Map(matches.map((match) => [match.id, match])).values()]
  }

  // One entry per API id: keep the highest-scoring capability for that API.
  const uniqueCandidates = new Map()
  for (const candidate of sortCandidates(candidates)) if (!uniqueCandidates.has(candidate.id)) uniqueCandidates.set(candidate.id, candidate)
  candidates = [...uniqueCandidates.values()]
  return {
    task,
    capabilities: matches.map((match) => match.id),
    chosen: candidates[0] ?? null,
    fallback: candidates.slice(1, safeLimit),
    skipped
  }
}
