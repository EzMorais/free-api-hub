const SORTS = new Set(['name', 'id', 'category', 'verification'])
const MAX_LIMIT = 500
const DEFAULT_LIMIT = 100

// Exact-match filters compare trimmed, case-folded strings so `--tag No-Key` behaves like `no-key`.
const fold = (value) => (typeof value === 'string' ? value.trim().toLocaleLowerCase() : value == null ? '' : String(value).toLocaleLowerCase())

function bounded(value, fallback, min, max) {
  const number = Math.trunc(Number(value))
  return Number.isFinite(number) && value !== null && value !== '' ? Math.max(min, Math.min(max, number)) : fallback
}

export function queryCatalogData(data, { query, category, tag, auth, recurring, cardRequired, hasKey, verification, limit = DEFAULT_LIMIT, offset = 0, sort = 'name' } = {}) {
  if (!SORTS.has(sort)) throw new Error(`Unsupported sort field ${sort}; use name, id, category, or verification`)
  const normalized = fold(query)
  const [categoryId, tagId, authId, verificationId] = [category, tag, auth, verification].map(fold)
  const found = data.apis.filter((api) => {
    const searchText = api.searchText ?? [api.id, api.name, api.description, api.subcategory, ...(api.tags ?? [])].join(' ').toLocaleLowerCase()
    return (!normalized || searchText.includes(normalized))
      && (!categoryId || fold(api.category) === categoryId)
      && (!tagId || (api.tags ?? []).some((item) => fold(item) === tagId))
      && (!authId || fold(api.auth) === authId)
      && (recurring === undefined || api.freeTier?.recurring === recurring)
      && (cardRequired === undefined || api.freeTier?.cardRequired === cardRequired)
      && (hasKey === undefined || Boolean(api.envKey) === hasKey)
      && (!verificationId || fold(api.verification) === verificationId)
  })
  found.sort((a, b) => String(a[sort] ?? '').localeCompare(String(b[sort] ?? '')) || String(a.id).localeCompare(String(b.id)))
  const safeLimit = bounded(limit, DEFAULT_LIMIT, 1, MAX_LIMIT)
  const safeOffset = bounded(offset, 0, 0, Number.MAX_SAFE_INTEGER)
  return { items: found.slice(safeOffset, safeOffset + safeLimit), total: found.length, limit: safeLimit, offset: safeOffset }
}
