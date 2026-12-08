export function endpointKey(api) {
  try {
    const url = new URL(api.baseUrl || api.probe?.url)
    return `${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, '') || '/'}`
  } catch { return '' }
}

export function endpointHost(api) {
  try { return new URL(api.baseUrl || api.probe?.url).hostname.toLowerCase() } catch { return '' }
}

export function validateCandidate(api, label = 'candidate', { allowedCategories, allowedStacks } = {}) {
  if (!api || typeof api !== 'object' || Array.isArray(api)) return [`${label}: candidate must be an object`]
  const errors = []
  for (const key of ['id', 'name', 'category', 'description', 'auth', 'homepage', 'docsUrl']) if (typeof api[key] !== 'string' || !api[key]) errors.push(`${label}/${api.id ?? '?'}: missing ${key}`)
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(api.id ?? '')) errors.push(`${label}/${api.id ?? '?'}: id must be kebab-case`)
  if (allowedCategories && !allowedCategories.has(api.category)) errors.push(`${label}/${api.id ?? '?'}: unknown category ${api.category}`)
  if (!['none', 'api-key', 'bearer', 'oauth', 'query-key', 'unknown'].includes(api.auth)) errors.push(`${label}/${api.id ?? '?'}: unsupported auth value ${api.auth}`)
  if (!api.freeTier || typeof api.freeTier.summary !== 'string' || typeof api.freeTier.limits !== 'string' || typeof api.freeTier.recurring !== 'boolean' || typeof api.freeTier.cardRequired !== 'boolean' || typeof api.freeTier.commercialUse !== 'string' || typeof api.freeTier.dataPolicy !== 'string') errors.push(`${label}/${api.id ?? '?'}: freeTier fields are incomplete`)
  if (!api.probe?.url || typeof api.probe.method !== 'string' || !Array.isArray(api.probe.expectStatus) || api.probe.expectStatus.some((status) => !Number.isInteger(status)) || typeof api.probe.requiresKey !== 'boolean') errors.push(`${label}/${api.id ?? '?'}: probe URL, method, numeric expectStatus and requiresKey required`)
  if (!api.example || typeof api.example.language !== 'string' || typeof api.example.code !== 'string') errors.push(`${label}/${api.id ?? '?'}: example language and code required`)
  if (!Array.isArray(api.tags) || !Array.isArray(api.stacks) || !Array.isArray(api.sources)) errors.push(`${label}/${api.id ?? '?'}: tags, stacks and sources arrays are required`)
  if (allowedStacks) for (const stack of api.stacks ?? []) if (!allowedStacks.has(stack)) errors.push(`${label}/${api.id ?? '?'}: unknown stack ${stack}`)
  for (const value of [api.homepage, api.docsUrl, api.probe?.url]) { try { if (new URL(value).protocol !== 'https:') errors.push(`${label}/${api.id ?? '?'}: URLs must use HTTPS`) } catch { errors.push(`${label}/${api.id ?? '?'}: invalid URL ${value}`) } }
  if (!Array.isArray(api.sources) || !api.sources.some((item) => typeof item.url === 'string' && item.url.startsWith('https://'))) errors.push(`${label}/${api.id ?? '?'}: official HTTPS source required`)
  if (api.envKey != null && !/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(api.envKey)) errors.push(`${label}/${api.id ?? '?'}: invalid envKey`)
  if (api.auth !== 'none' && !api.envKey) errors.push(`${label}/${api.id ?? '?'}: keyed APIs require envKey`)
  return errors
}

export function mergeCandidate(apis, candidate, { force = false, allowedCategories, allowedStacks } = {}) {
  const errors = validateCandidate(candidate, 'candidate', { allowedCategories, allowedStacks })
  if (errors.length) return { action: 'skipped', errors }
  const index = apis.findIndex((api) => api.id === candidate.id)
  if (index >= 0) {
    const current = apis[index]
    if (endpointHost(current) !== endpointHost(candidate) && !force) return { action: 'conflict', errors: [`${candidate.id}: host changed from ${endpointHost(current)} to ${endpointHost(candidate)}; pass --force to replace`] }
    apis[index] = candidate
    return { action: 'updated', errors: [] }
  }
  const duplicate = apis.find((api) => endpointKey(api) && endpointKey(api) === endpointKey(candidate))
  if (duplicate) return { action: 'conflict', errors: [`${candidate.id}: endpoint duplicates ${duplicate.id} (${endpointKey(candidate)})`] }
  apis.push(candidate)
  return { action: 'added', errors: [] }
}
