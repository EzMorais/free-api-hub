import {
  atom, Badge, Box, Button, Callout, Card, Code, CodeView, Collapsible, EmptyState, Grid, Heading,
  host, Input, KeyValue, Link, List, ListItem, Markdown, plugin, Progress, read,
  RelativeTime, Row, Select, set, Spinner, Stack, Tab, Table, Tabs, Text,
  type OrcaNode, type PanelContext, type TableRow, type Tone
} from 'orca'
import type { AccountInfo, AccountNext, AccountProviderInfo, AccountsState, ApiRecord, CapabilityInfo, CatalogPage, HealthState, KeyItem, PickResult, StackWithSteps } from './protocol'

const PAGE_SIZE = 100
const SEARCH_DEBOUNCE_MS = 250
const COPIED_MS = 2000
const ALL = 'all'

type CopyState = { id: string; state: 'copied' | 'manual' } | null
type Notice = { tone: Tone; text: string } | null

// Navigation and filters
// Remembered per workspace, so the panel reopens on the last tab.
const tab = atom('tab', 'Catalog', { persist: 'workspace' })
const searchText = atom('search', '')
const categoryFilter = atom('category', ALL)
// Catalog
const catalogPage = atom<CatalogPage | null>(null)
const catalogRows = atom<readonly ApiRecord[]>([])
const catalogLoading = atom(true)
const catalogError = atom('')
const selectedApi = atom<ApiRecord | null>(null)
const lastOpened = atom('')
const capabilityNames = atom<ReadonlyMap<string, string>>(new Map())
// Pick
const pickTask = atom('pick-task', '')
const pickResult = atom<PickResult | null>(null)
const pickBusy = atom(false)
const pickError = atom('')
// Health
const health = atom<HealthState | null>(null)
const healthApis = atom<readonly ApiRecord[]>([])
const healthTotal = atom(0)
const healthSelected = atom('')
const checking = atom<readonly string[] | 'all' | null>(null)
const healthError = atom('')
// Stacks
const stacks = atom<readonly StackWithSteps[] | null>(null)
const stacksError = atom('')
// Keys
const keys = atom<readonly KeyItem[] | null>(null)
const keysError = atom('')
const selectedKey = atom('selected-key', '')
const secretDraft = atom('secret-draft', '')
const keyBusy = atom(false)
const keyNotice = atom<Notice>(null)
const secretsProtection = atom<'os-keyring' | 'unavailable' | null>(null)
// Accounts
const accountsState = atom<AccountsState | null>(null)
const accountsError = atom('')
const selectedAccount = atom('selected-account', '')
const accountBusy = atom(false)
const accountNotice = atom<Notice>(null)
const accountKeyDraft = atom('account-key-draft', '')
const lastNext = atom<AccountNext | null>(null)
const addProvider = atom('add-provider', '')
const addLabel = atom('add-label', '')
const addKey = atom('add-key', '')
// Shared
const copied = atom<CopyState>(null)

let catalogSeq = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined
let copiedTimer: ReturnType<typeof setTimeout> | undefined

function errorText(cause: unknown): string {
  const code = (cause as { code?: string } | null)?.code
  if (code === 'unavailable') return 'The Free API Hub worker is not running. Close and reopen the panel, or run: orca plugin restart local.free-api-hub'
  if (code === 'timeout') return 'The worker took too long to answer. Try again.'
  return cause instanceof Error ? cause.message : String(cause)
}

// `stale`: the last probe is older than the 6 h cache TTL, so it says nothing about today.
const STATUS_LABEL: Record<string, string> = { 'probe-ok': 'Up', 'probe-failed': 'Down', 'needs-key': 'Needs key', 'docs-only': 'Docs only', stale: 'Stale' }
const STATUS_TONE: Record<string, Tone> = { 'probe-ok': 'success', 'probe-failed': 'danger', 'needs-key': 'warning' }
const statusLabel = (status: string | null | undefined): string => (status && STATUS_LABEL[status]) || 'Not checked'
const statusTone = (status: string | null | undefined): Tone => (status && STATUS_TONE[status]) || 'neutral'

/** The live probe result when there is one (`stale` once it expires), else the research-time verification. */
function statusOf(api: ApiRecord): string {
  const live = read(health)?.results?.[api.id]
  if (live?.stale) return 'stale'
  return live?.result ?? api.verification
}

function isChecking(id: string): boolean {
  const current = read(checking)
  return current === 'all' || Boolean(current?.includes(id))
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

const timeOf = (iso: string | null | undefined): number | null => {
  const at = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(at) ? at : null
}

// ---------- data loading ----------

async function loadCatalogPage(reset = true): Promise<void> {
  const seq = ++catalogSeq
  set(catalogLoading, true); set(catalogError, '')
  try {
    const query = read(searchText).trim(), category = read(categoryFilter)
    const offset = reset ? 0 : read(catalogRows).length
    const page = await plugin.request('catalog.get', { ...(query ? { query } : {}), ...(category !== ALL ? { category } : {}), limit: PAGE_SIZE, offset })
    if (seq !== catalogSeq) return // a newer search answered first or is pending
    set(catalogPage, page)
    set(catalogRows, reset ? page.items : [...read(catalogRows), ...page.items])
  } catch (cause) {
    if (seq === catalogSeq) set(catalogError, errorText(cause))
  } finally {
    if (seq === catalogSeq) set(catalogLoading, false)
  }
}

function scheduleSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { searchTimer = undefined; void loadCatalogPage(true) }, SEARCH_DEBOUNCE_MS)
}

function openRow(id: string): void {
  const api = read(catalogRows).find((item) => item.id === id)
  if (!api) return
  set(lastOpened, id)
  set(selectedApi, api)
}

async function openFirstResult(): Promise<void> {
  // A pending debounce or an in-flight search means the rows on screen are stale.
  if (searchTimer || read(catalogLoading)) { if (searchTimer) clearTimeout(searchTimer); searchTimer = undefined; await loadCatalogPage(true) }
  const first = read(catalogRows)[0]
  if (first) openRow(first.id)
}

function clearFilters(): void {
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = undefined }
  set(searchText, ''); set(categoryFilter, ALL)
  void loadCatalogPage(true)
}

async function openApi(id: string): Promise<void> {
  const known = [...read(catalogRows), ...read(healthApis)].find((api) => api.id === id)
  set(tab, 'Catalog')
  set(lastOpened, id)
  if (known) { set(selectedApi, known); return }
  try {
    const page = await plugin.request('catalog.get', { query: id, limit: 50 })
    set(selectedApi, page.items.find((api) => api.id === id) ?? null)
  } catch (cause) { set(catalogError, errorText(cause)) }
}

let healthApisLoading = false
async function loadHealthApis(reset = true): Promise<void> {
  if (healthApisLoading) return
  healthApisLoading = true
  try {
    const offset = reset ? 0 : read(healthApis).length
    const page = await plugin.request('catalog.get', { limit: PAGE_SIZE, offset })
    set(healthApis, reset ? page.items : [...read(healthApis), ...page.items])
    set(healthTotal, page.total)
  } catch (cause) { set(healthError, errorText(cause)) }
  finally { healthApisLoading = false }
}

async function runCheck(ids?: string[]): Promise<void> {
  if (read(checking)) return
  set(checking, ids?.length ? ids : 'all'); set(healthError, '')
  try {
    set(health, await plugin.request('health.check', ids?.length ? { ids } : {}, { timeoutMs: 120000 }))
    void refreshStacks()
  } catch (cause) { set(healthError, errorText(cause)) }
  finally { set(checking, null) }
}

async function refreshStacks(): Promise<void> {
  try { set(stacks, (await plugin.request('stacks.list')).stacks); set(stacksError, '') }
  catch (cause) { set(stacksError, errorText(cause)) }
}

async function refreshKeys(): Promise<void> {
  try { set(keys, (await plugin.request('keys.list')).keys); set(keysError, '') }
  catch (cause) { set(keysError, errorText(cause)) }
}

async function refreshAccounts(): Promise<void> {
  try { set(accountsState, await plugin.request('accounts.refresh')); set(accountsError, '') }
  catch (cause) { set(accountsError, errorText(cause)) }
}

// Runs one accounts request, keeps the returned state and shows its outcome.
async function accountAction(run: () => Promise<AccountsState>, done: string): Promise<void> {
  if (read(accountBusy)) return
  set(accountBusy, true); set(accountNotice, null)
  try { set(accountsState, await run()); set(accountNotice, { tone: 'success', text: done }) }
  catch (cause) { set(accountNotice, { tone: 'danger', text: errorText(cause) }) }
  finally { set(accountBusy, false) }
}

async function rotateAccount(provider: string): Promise<void> {
  if (read(accountBusy)) return
  set(accountBusy, true); set(accountNotice, null)
  try {
    const result = await plugin.request('accounts.next', { provider })
    set(accountsState, result.state)
    set(lastNext, result)
    if (result.account) set(selectedAccount, result.account.id)
  } catch (cause) { set(accountNotice, { tone: 'danger', text: errorText(cause) }) }
  finally { set(accountBusy, false) }
}

async function addPanelAccount(): Promise<void> {
  const provider = read(addProvider)
  if (!provider) return
  const value = read(addKey)
  await accountAction(() => plugin.request('accounts.add', { provider, label: read(addLabel) || undefined, value: value.trim() ? value : undefined }), 'Account added. Its key is in Orca secrets and is never shown again.')
  if (read(accountNotice)?.tone === 'success') { set(addKey, ''); set(addLabel, '') }
}

async function saveKey(): Promise<void> {
  const envKey = read(selectedKey), value = read(secretDraft)
  if (!envKey || !value.trim() || read(keyBusy)) return
  set(keyBusy, true); set(keyNotice, null)
  try {
    await plugin.request('keys.set', { envKey, value })
    set(secretDraft, '')
    set(keyNotice, { tone: 'success', text: `Saved ${envKey}. The value stays hidden, and no probe was sent.` })
    await Promise.all([refreshKeys(), refreshStacks()])
  } catch (cause) { set(keyNotice, { tone: 'danger', text: `Could not save ${envKey}: ${errorText(cause)}` }) }
  finally { set(keyBusy, false) }
}

async function clearKey(): Promise<void> {
  const envKey = read(selectedKey)
  if (!envKey || read(keyBusy)) return
  set(keyBusy, true); set(keyNotice, null)
  try {
    await plugin.request('keys.clear', { envKey })
    set(keyNotice, { tone: 'neutral', text: `Cleared ${envKey}.` })
    await Promise.all([refreshKeys(), refreshStacks()])
  } catch (cause) { set(keyNotice, { tone: 'danger', text: `Could not clear ${envKey}: ${errorText(cause)}` }) }
  finally { set(keyBusy, false) }
}

async function runPick(): Promise<void> {
  const task = read(pickTask).trim()
  if (!task || read(pickBusy)) return
  set(pickBusy, true); set(pickError, '')
  try { set(pickResult, await plugin.request('pick', { task, limit: 5 })) }
  catch (cause) { set(pickError, errorText(cause)) }
  finally { set(pickBusy, false) }
}

async function copyText(id: string, value: string): Promise<void> {
  if (copiedTimer) clearTimeout(copiedTimer)
  try {
    const clipboard = (globalThis as { navigator?: { clipboard?: { writeText?: (text: string) => Promise<void> } } }).navigator?.clipboard
    if (!clipboard?.writeText) throw new Error('Clipboard unavailable')
    await clipboard.writeText(value)
    set(copied, { id, state: 'copied' })
    copiedTimer = setTimeout(() => { copiedTimer = undefined; set(copied, null) }, COPIED_MS)
  } catch { set(copied, { id, state: 'manual' }) }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('health.changed', (next) => set(health, next)))
  void loadCatalogPage(true)
  void loadHealthApis(true)
  void plugin.request('health.get').then((value) => set(health, value)).catch((cause) => set(healthError, errorText(cause)))
  void refreshStacks()
  void refreshKeys()
  void refreshAccounts()
  void plugin.request('capabilities.list')
    .then(({ capabilities }: { capabilities: CapabilityInfo[] }) => set(capabilityNames, new Map(capabilities.map((item) => [item.id, item.name]))))
    .catch(() => { /* names fall back to capability ids */ })
  if (host.has('secrets.protection')) void host.call('secrets.protection').then(({ status }) => set(secretsProtection, status)).catch(() => {})
  ctx.signal.addEventListener('abort', () => {
    if (searchTimer) clearTimeout(searchTimer)
    if (copiedTimer) clearTimeout(copiedTimer)
  }, { once: true })
}

// ---------- shared pieces ----------

function copyButton(id: string, value: string, label: string): OrcaNode {
  const state = read(copied)
  return (
    <Stack gap="xs" align="start">
      <Row gap="sm" align="center" wrap>
        <Button size="sm" variant="outline" icon={state?.id === id && state.state === 'copied' ? 'check' : 'copy'} onPress={() => void copyText(id, value)}>{label}</Button>
        {state?.id === id && state.state === 'copied' ? <Text size="xs" tone="success">Copied</Text> : null}
      </Row>
      {state?.id === id && state.state === 'manual' ? <Text size="xs" tone="warning">Clipboard is not available here. Select the text above and press Ctrl+C.</Text> : null}
    </Stack>
  )
}

function statusBadge(status: string | null | undefined, busy = false): OrcaNode {
  return busy ? <Badge tone="accent">Checking…</Badge> : <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>
}

// ---------- header ----------

function header(): OrcaNode {
  const page = read(catalogPage)
  const summary = read(health)?.summary
  const at = timeOf(read(health)?.generatedAt)
  const busy = read(checking) === 'all'
  const probed = summary ? summary.probeOk + summary.probeFailed : 0
  const stale = summary?.stale ?? 0
  const badge = probed
    ? <Badge tone={summary?.probeFailed ? 'warning' : 'success'}>{`${summary?.probeOk ?? 0}/${probed} up${summary?.probeFailed ? ` · ${summary.probeFailed} down` : ''}${stale ? ` · ${stale} stale` : ''}`}</Badge>
    : stale ? <Badge>{`${stale} stale`}</Badge> : null
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Heading level={1}>Free API Hub</Heading>
        <Button icon="refresh" tooltip="Probe every no-key API now (keyed APIs are never called)" disabled={Boolean(read(checking))} onPress={() => void runCheck()}>{busy ? 'Checking…' : 'Check all'}</Button>
      </Row>
      <Row wrap gap="xs" align="center">
        <Text muted size="xs">{page ? `${plural(page.counts.apis, 'API')} · ${plural(page.counts.categories, 'category', 'categories')} · ` : 'Loading catalog… · '}{at !== null && summary ? <>checked <RelativeTime at={at} format="short" muted /></> : 'not checked yet'}</Text>
        {badge}
      </Row>
    </Stack>
  )
}

// ---------- catalog ----------

function pickPanel(): OrcaNode {
  const result = read(pickResult)
  const names = read(capabilityNames)
  // Reasons end in "missing KEY" or "missing KEY, KEY_2, KEY_3" (up to three account keys).
  const unlock = [...new Set((result?.skipped ?? []).flatMap((item) => /missing ([A-Z0-9_]+(?:, [A-Z0-9_]+)*)$/.exec(item.reason)?.[1]?.split(', ') ?? []))]
  return (
    <Collapsible title="Pick the best API for a task" description="Uses your saved keys and the last health check">
      <Stack gap="sm">
        <Input label="Task" type="search" value={read(pickTask)} placeholder="e.g. weather forecast, embeddings, OCR" onChange={(value) => set(pickTask, value)} onSubmit={() => void runPick()} />
        <Row gap="sm" align="center" wrap>
          <Button icon="zap" disabled={!read(pickTask).trim() || read(pickBusy)} onPress={() => void runPick()}>{read(pickBusy) ? 'Picking…' : 'Pick'}</Button>
          {result ? <Text muted size="xs">Matched: {result.capabilities.map((id) => names.get(id) ?? id).join(', ') || 'no capability'}</Text> : null}
        </Row>
        {read(pickError) ? <Callout tone="danger" title="Pick failed">{read(pickError)}</Callout> : null}
        {result && !result.chosen ? <Callout tone="warning" title="No ready API matched">{unlock.length ? `Save one of these keys to unlock more options: ${unlock.join(', ')}.` : 'Try other words, or browse the catalog below.'}</Callout> : null}
        {result?.chosen ? (
          <List label="Recommended order">
            {[result.chosen, ...result.fallback].map((candidate, index) => (
              <ListItem key={candidate.id} icon={index === 0 ? 'star' : 'next'} title={`${index + 1}. ${candidate.name}${index === 0 ? ' — best pick' : ''}`}
                description={`${candidate.why} · ${candidate.ready ? (candidate.account ? `account ${candidate.account.label}` : candidate.envKey ? `${candidate.envKey} saved` : 'no key needed') : `needs ${candidate.envKey}`} · ${statusLabel(candidate.health)}`}
                onPress={() => void openApi(candidate.id)} />
            ))}
          </List>
        ) : null}
        {result?.chosen && unlock.length ? <Text muted size="xs">{`${result.skipped.length} skipped for missing keys or card requirements. Unlock more with ${unlock.join(', ')}.`}</Text> : null}
      </Stack>
    </Collapsible>
  )
}

function apiDetail(api: ApiRecord): OrcaNode {
  const status = statusOf(api)
  const live = read(health)?.results?.[api.id]
  const names = read(capabilityNames)
  const checkedAt = timeOf(live?.checkedAt)
  return (
    <Card>
      <Stack gap="sm">
        <Stack gap="xs">
          <Heading level={2}>{api.name}</Heading>
          <Text muted size="xs">{`${read(catalogPage)?.categories.find((item) => item.id === api.category)?.name ?? api.category} · ${api.subcategory} · ${api.id}`}</Text>
        </Stack>
        <Text>{api.description}</Text>
        <Row wrap gap="xs">
          {statusBadge(status, isChecking(api.id))}
          <Badge tone={api.envKey ? 'warning' : 'success'}>{api.envKey ? `Key: ${api.envKey}` : 'No key'}</Badge>
          <Badge tone={api.freeTier.recurring ? 'success' : 'warning'}>{api.freeTier.recurring ? 'Recurring free tier' : 'One-time credits'}</Badge>
          {api.freeTier.cardRequired ? <Badge tone="warning">Card required</Badge> : <Badge>No card</Badge>}
        </Row>
        {api.bestFor?.length ? (
          <Stack gap="xs">
            <Text weight="semibold">Best for</Text>
            {api.bestFor.map((entry) => <Text key={entry.capability} size="sm">{`${names.get(entry.capability) ?? entry.capability} (${entry.score}/10) — ${entry.why}`}</Text>)}
          </Stack>
        ) : null}
        <KeyValue label="Free tier" items={[
          { label: 'Summary', value: api.freeTier.summary },
          { label: 'Limits', value: api.freeTier.limits },
          { label: 'Commercial use', value: api.freeTier.commercialUse, tone: /not allowed|paid/i.test(api.freeTier.commercialUse) ? 'warning' : undefined },
          { label: 'Data policy', value: api.freeTier.dataPolicy, tone: /training/i.test(api.freeTier.dataPolicy) && !/no training/i.test(api.freeTier.dataPolicy) ? 'warning' : undefined },
          { label: 'Auth', value: api.auth },
          ...(api.envKey ? [{ label: 'Env key', value: api.envKey, code: true }] : []),
          { label: 'Base URL', value: api.baseUrl, code: true }
        ]} />
        {api.notes ? <Callout tone="warning" title="Caveats">{api.notes}</Callout> : null}
        {live
          ? <Text muted size="xs">{`${live.stale ? 'Last probe (stale, over 6 h old)' : 'Last probe'}: ${[statusLabel(live.result), live.status ? `HTTP ${live.status}` : '', live.result !== 'needs-key' ? `${live.latencyMs} ms` : '', live.error ?? ''].filter(Boolean).join(' · ')} · `}{checkedAt !== null ? <RelativeTime at={checkedAt} format="short" muted /> : null}</Text>
          : <Text muted size="xs">{`Research verification: ${statusLabel(api.verification)} on ${api.verifiedAt}`}</Text>}
        <Row wrap gap="sm">
          <Link href={api.docsUrl}>Open docs</Link>
          <Link href={api.homepage}>Homepage</Link>
          {api.signupUrl ? <Link href={api.signupUrl}>Sign up</Link> : null}
          <Button size="sm" variant="outline" icon="refresh" tooltip={api.probe.requiresKey ? 'Keyed APIs are reported as Needs key without a network call' : 'Probe this API now'} disabled={Boolean(read(checking))} onPress={() => void runCheck([api.id])}>{isChecking(api.id) ? 'Checking…' : 'Check now'}</Button>
        </Row>
        <Text weight="semibold">Example</Text>
        <CodeView code={api.example.code} language={api.example.language} label={`${api.name} example`} wrap maxHeight="sm" />
        {copyButton(`example:${api.id}`, api.example.code, 'Copy example')}
        {api.tags.length ? <Text muted size="xs">{`Tags: ${api.tags.join(', ')}`}</Text> : null}
        <Stack gap="xs">
          <Text weight="semibold">Sources</Text>
          {api.sources.map((source) => <Row key={source.url} gap="xs" align="center" wrap><Link href={source.url}>{source.label}</Link><Text muted size="xs">{`checked ${source.accessedAt}`}</Text></Row>)}
        </Stack>
      </Stack>
    </Card>
  )
}

function catalogTab(): OrcaNode {
  const page = read(catalogPage)
  const rows = read(catalogRows)
  const categories = page?.categories ?? []
  const categoryName = new Map(categories.map((item) => [item.id, item.name]))
  const filtered = Boolean(read(searchText).trim()) || read(categoryFilter) !== ALL
  const selected = read(selectedApi)
  const tableRows: TableRow[] = rows.map((api) => ({ key: api.id, cells: {
    api: api.name,
    category: categoryName.get(api.category) ?? api.category,
    auth: api.envKey ? 'Key' : 'No key',
    free: api.freeTier.summary,
    status: isChecking(api.id) ? 'Checking…' : statusLabel(statusOf(api))
  } }))
  if (selected) {
    // Master/detail: the detail replaces the list so it is never below the fold in a narrow sidebar.
    return (
      <Stack gap="sm">
        <Row justify="between" align="center" gap="sm">
          <Button size="sm" variant="ghost" icon="close" onPress={() => set(selectedApi, null)}>Back to results</Button>
          {page ? <Text muted size="xs">{filtered ? `${page.total} matching` : plural(page.total, 'API')}</Text> : null}
        </Row>
        {apiDetail(selected)}
      </Stack>
    )
  }
  if (!page && read(catalogError)) {
    return <Callout tone="danger" title="Catalog unavailable">
      <Stack gap="sm"><Text>{read(catalogError)}</Text><Button icon="refresh" onPress={() => void loadCatalogPage(true)}>Retry</Button></Stack>
    </Callout>
  }
  return (
    <Stack gap="sm">
      {pickPanel()}
      <Row wrap gap="sm" align="start">
        <Box grow minWidth={180}>
          <Input label="Search APIs" type="search" value={read(searchText)} placeholder="Name, capability or tag" onChange={(value) => { set(searchText, value); scheduleSearch() }} onSubmit={() => void openFirstResult()} />
        </Box>
        <Box minWidth={150}>
          <Select label="Category" value={read(categoryFilter)} options={[{ value: ALL, label: 'All categories' }, ...categories.map((item) => ({ value: item.id, label: item.name }))]} disabled={!categories.length} onChange={(value) => { set(categoryFilter, value); void loadCatalogPage(true) }} />
        </Box>
      </Row>
      <Row justify="between" align="center" gap="sm">
        <Text muted size="xs">{`${page ? (filtered ? `${page.total} of ${plural(page.counts.apis, 'API')} match` : plural(page.total, 'API')) : 'Loading…'}${rows.length < (page?.total ?? 0) ? ` · showing ${rows.length}` : ''}`}</Text>
        {filtered ? <Button size="sm" variant="ghost" icon="close" onPress={clearFilters}>Clear filters</Button> : null}
      </Row>
      {read(catalogError) ? <Callout tone="danger" title="Search failed">{read(catalogError)}</Callout> : null}
      {page && !rows.length && !read(catalogLoading)
        ? <EmptyState icon="search" title="No APIs match" description={filtered ? 'Try fewer words, another category, or clear the filters.' : 'The catalog is empty. Run npm run sync and reinstall the plugin.'} />
        : <Table label="Free APIs" maxHeight="md" selectionMode="single" selected={read(lastOpened) ? [read(lastOpened)] : []}
            loading={read(catalogLoading)} hasMore={rows.length < (page?.total ?? 0)} onLoadMore={() => { if (!read(catalogLoading)) void loadCatalogPage(false) }}
            emptyText="Loading catalog…"
            columns={[
              { key: 'api', label: 'API', minWidth: 'sm' },
              { key: 'category', label: 'Category', hideBelow: 'md' },
              { key: 'auth', label: 'Key', width: 'xs', hideBelow: 'sm' },
              { key: 'free', label: 'Free tier', hideBelow: 'md' },
              { key: 'status', label: 'Status', width: 'sm' }
            ]}
            rows={tableRows}
            onSelectionChange={({ keys: picked }) => { if (picked[0]) openRow(picked[0]) }}
            onRowAction={({ key }) => openRow(key)} />}
      {page && rows.length ? <Text muted size="xs">Select a row for limits, caveats, examples and sources.</Text> : null}
      <Collapsible title="About Free API Hub" description="Provenance, updates, CLI and MCP tools">{aboutContent()}</Collapsible>
    </Stack>
  )
}

// ---------- stacks ----------

function stacksTab(): OrcaNode {
  const items = read(stacks)
  if (read(stacksError) && !items) return <Callout tone="danger" title="Stacks unavailable"><Stack gap="sm"><Text>{read(stacksError)}</Text><Button icon="refresh" onPress={() => void refreshStacks()}>Retry</Button></Stack></Callout>
  if (!items) return <Spinner label="Loading stacks" />
  if (!items.length) return <EmptyState icon="layers" title="No stacks in the catalog" description="Add stacks to catalog/stacks.json, then run npm run sync." />
  return (
    <Stack gap="md">
      <Callout tone="neutral" icon="info" title="How a stack works">
        Start at the first ready step: it needs no key, or its key is saved in Keys. Move down on HTTP 429, 5xx or a timeout. Ready means you can call it now, not that it is up; check Health for that.
      </Callout>
      {items.map((stack) => {
        const block = stack.envKeys.map((key) => `${key}=`).join('\n')
        return (
          <Card key={stack.id} title={stack.name} description={stack.description}>
            <Stack gap="sm">
              {stack.useCases?.length ? <Row wrap gap="xs">{stack.useCases.map((useCase) => <Badge key={useCase}>{useCase}</Badge>)}</Row> : null}
              <List label={`${stack.name} fallback order`}>
                {stack.steps.map((step, index) => {
                  const first = step.id === stack.firstReady
                  const keyText = step.envKey ? (step.ready ? `${step.envKey} saved` : `needs ${step.envKey}`) : 'no key needed'
                  return <ListItem key={step.id} current={first} icon={first ? 'play' : step.ready ? 'check' : 'warning'}
                    title={`${index + 1}. ${step.name}${first ? ' — start here' : ''}`}
                    description={`${keyText} · ${statusLabel(step.health)}`}
                    onPress={() => void openApi(step.id)} />
                })}
              </List>
              {!stack.firstReady ? <Text tone="warning" size="sm">No step is ready yet. Save one of the keys below in Keys.</Text> : null}
              {stack.envKeys.length ? (
                <Stack gap="xs">
                  <Text weight="semibold" size="sm">.env for the CLI and MCP server</Text>
                  <Code block>{block}</Code>
                  {copyButton(`env:${stack.id}`, block, 'Copy .env block')}
                </Stack>
              ) : <Text muted size="sm">No API keys needed.</Text>}
              {stack.notes ? <Text muted size="xs">{stack.notes}</Text> : null}
            </Stack>
          </Card>
        )
      })}
    </Stack>
  )
}

// ---------- health ----------

function summaryTile(label: string, value: number, tone: Tone): OrcaNode {
  return (
    <Box border={value ? tone : true} radius="md" padding="sm" gap="none">
      <Text size="md" weight="semibold" tone={value ? tone : undefined}>{value}</Text>
      <Text muted size="xs">{label}</Text>
    </Box>
  )
}

function healthTab(): OrcaNode {
  const state = read(health)
  const summary = state?.summary
  const apis = read(healthApis)
  const results = state?.results ?? {}
  const at = timeOf(state?.generatedAt)
  const busy = read(checking)
  const probed = summary ? summary.probeOk + summary.probeFailed : 0
  const stale = summary?.stale ?? 0
  // A stale failure is history, not an outage: only fresh failures are listed as down.
  const failures = apis.filter((api) => results[api.id]?.result === 'probe-failed' && !results[api.id]?.stale)
  const selected = apis.find((api) => api.id === read(healthSelected))
  const rows: TableRow[] = apis.map((api) => {
    const item = results[api.id]
    const checkedAt = timeOf(item?.checkedAt)
    return { key: api.id, cells: {
      api: api.name,
      status: isChecking(api.id) ? 'Checking…' : item?.stale ? 'Stale' : item ? `${statusLabel(item.result)}${item.status ? ` · ${item.status}` : ''}` : 'Not checked',
      latency: item && item.result !== 'needs-key' ? `${item.latencyMs} ms` : '—',
      source: item ? (item.stale ? 'Expired' : item.cached ? 'Cached' : 'Fresh') : '—',
      checked: checkedAt !== null ? { type: 'relative', at: checkedAt, format: 'short' } : '—'
    } }
  })
  return (
    <Stack gap="sm">
      {summary && summary.total ? (
        <Grid minItemWidth="xs" gap="sm">
          {summaryTile('Up', summary.probeOk, 'success')}
          {summaryTile('Down', summary.probeFailed, 'danger')}
          {summaryTile('Need a key', summary.needsKey, 'warning')}
          {summaryTile('Cached', summary.cached, 'accent')}
          {stale ? summaryTile('Stale', stale, 'neutral') : null}
        </Grid>
      ) : null}
      {busy ? <Progress label={busy === 'all' ? 'Checking every no-key API (up to 2 per host, 8 s timeout)…' : 'Checking selected API…'} /> : null}
      <Text muted size="xs">
        {at !== null ? <>Last check <RelativeTime at={at} format="long" muted />. </> : 'No check has run yet. '}
        Fresh: probed in that run. Cached: reused because under 6 h old. Stale: over 6 h old, so not counted as up or down. Keyed APIs are never called.
      </Text>
      {read(healthError) ? <Callout tone="danger" title="Check failed">{read(healthError)}</Callout> : null}
      {stale && !busy ? <Callout tone="neutral" icon="info" title={`${plural(stale, 'result')} older than 6 h`}>They are kept for reference but no longer count as up or down. Press Check all for fresh results.</Callout> : null}
      {probed > 0 && summary?.probeOk === 0 ? <Callout tone="danger" title="Every probe failed">This usually means this machine is offline or a proxy blocks outgoing requests. Check the connection, then run Check all again.</Callout> : null}
      {failures.length ? (
        <Callout tone="warning" title={`${failures.length} down`}>
          <Stack gap="xs">{failures.slice(0, 8).map((api) => <Text key={api.id} size="sm">{`${api.name}: ${results[api.id]?.error ?? 'unexpected response'}`}</Text>)}</Stack>
        </Callout>
      ) : null}
      {!state && !read(healthError) ? <Spinner label="Loading health" /> : !summary?.total && !busy ? (
        <EmptyState icon="activity" title="No health data yet" description="Check all probes every no-key API from this machine. Opening the panel never starts probes.">
          <Button icon="refresh" onPress={() => void runCheck()}>Check all</Button>
        </EmptyState>
      ) : null}
      {selected ? (
        <Row justify="between" align="center" gap="sm" wrap>
          <Text size="sm">{`${selected.name}: ${results[selected.id]?.stale ? 'stale, check again' : results[selected.id]?.error ?? statusLabel(results[selected.id]?.result ?? null)}`}</Text>
          <Row gap="xs">
            <Button size="sm" variant="ghost" icon="info" onPress={() => void openApi(selected.id)}>Details</Button>
            <Button size="sm" variant="outline" icon="refresh" disabled={Boolean(busy)} onPress={() => void runCheck([selected.id])}>{isChecking(selected.id) ? 'Checking…' : 'Check now'}</Button>
          </Row>
        </Row>
      ) : <Text muted size="xs">Select a row to check one API. Enter or double-click checks it directly.</Text>}
      <Table label="API health" maxHeight="md" selectionMode="single" selected={selected ? [selected.id] : []}
        hasMore={apis.length < read(healthTotal)} onLoadMore={() => void loadHealthApis(false)} emptyText="Loading APIs…"
        columns={[
          { key: 'api', label: 'API', minWidth: 'sm' },
          { key: 'status', label: 'Status', width: 'sm' },
          { key: 'latency', label: 'Latency', width: 'sm', align: 'end', hideBelow: 'sm' },
          { key: 'source', label: 'Result', width: 'xs', hideBelow: 'md' },
          { key: 'checked', label: 'Checked', width: 'xs', hideBelow: 'md' }
        ]}
        rows={rows}
        onSelectionChange={({ keys: picked }) => set(healthSelected, picked[0] ?? '')}
        onRowAction={({ key }) => void runCheck([key])} />
    </Stack>
  )
}

// ---------- keys ----------

function keysTab(): OrcaNode {
  const items = read(keys)
  const envKey = read(selectedKey)
  const current = items?.find((item) => item.envKey === envKey)
  const notice = read(keyNotice)
  const protection = read(secretsProtection)
  if (read(keysError) && !items) return <Callout tone="danger" title="Keys unavailable"><Stack gap="sm"><Text>{read(keysError)}</Text><Button icon="refresh" onPress={() => void refreshKeys()}>Retry</Button></Stack></Callout>
  if (!items) return <Spinner label="Loading keys" />
  if (!items.length) return <EmptyState icon="plug" title="No keyed APIs" description="Every API in this catalog works without a key." />
  const saved = items.filter((item) => item.configured).length
  return (
    <Stack gap="sm">
      <Callout tone="neutral" icon="info" title="Where keys live">
        Keys saved here go to Orca's encrypted plugin secrets and are never shown again. The CLI and MCP server read free-api-hub/.env instead. Saving a key sends no request.
      </Callout>
      {protection === 'unavailable' ? <Callout tone="warning" title="Secrets unavailable">Orca has no OS key store on this machine, so keys cannot be saved here. Use .env for the CLI instead.</Callout> : null}
      <Text muted size="xs">{`${saved} of ${plural(items.length, 'key')} saved in Orca`}</Text>
      <Table label="API keys" maxHeight="sm" selectionMode="single" selected={current ? [current.envKey] : []}
        columns={[
          { key: 'key', label: 'Env key', minWidth: 'md' },
          { key: 'state', label: 'Status', width: 'sm' },
          { key: 'apis', label: 'Used by', hideBelow: 'md' }
        ]}
        rows={items.map((item) => ({ key: item.envKey, cells: { key: item.envKey, state: item.configured ? 'Saved' : 'Not set', apis: item.apis.join(', ') } }))}
        onSelectionChange={({ keys: picked }) => { set(selectedKey, picked[0] ?? ''); set(secretDraft, ''); set(keyNotice, null) }}
        onRowAction={({ key }) => { set(selectedKey, key); set(secretDraft, ''); set(keyNotice, null) }} />
      {current ? (
        <Card>
          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm" wrap>
              <Code>{current.envKey}</Code>
              <Badge tone={current.configured ? 'success' : 'neutral'}>{current.configured ? 'Saved' : 'Not set'}</Badge>
            </Row>
            {current.apis.length ? <Text muted size="xs">Used by {current.apis.join(', ')}</Text> : null}
            <Input label={current.configured ? 'Replace value' : 'Value'} type="password" value={read(secretDraft)} placeholder="Paste the API key" disabled={read(keyBusy) || protection === 'unavailable'} onChange={(value) => set(secretDraft, value)} onSubmit={() => void saveKey()} />
            <Row gap="sm" wrap>
              <Button icon="check" disabled={!read(secretDraft).trim() || read(keyBusy) || protection === 'unavailable'} onPress={() => void saveKey()}>{read(keyBusy) ? 'Saving…' : 'Save key'}</Button>
              <Button variant="outline" tone="danger" icon="delete" disabled={!current.configured || read(keyBusy)} onPress={() => void clearKey()}>Clear</Button>
            </Row>
          </Stack>
        </Card>
      ) : <Text muted size="xs">Select a key to save or clear its value.</Text>}
      {notice ? <Text size="sm" tone={notice.tone}>{notice.text}</Text> : null}
    </Stack>
  )
}

// ---------- accounts ----------

const ACCOUNT_TONE: Record<string, Tone> = { ready: 'success', exhausted: 'danger', cooldown: 'warning', 'login-required': 'warning', 'panel-only': 'warning', disabled: 'neutral' }
const ACCOUNT_LABEL: Record<string, string> = { ready: 'Ready', exhausted: 'Exhausted', cooldown: 'Cooldown', 'login-required': 'Needs login', 'panel-only': 'Panel only', disabled: 'Disabled' }

function credentialText(account: AccountInfo): string {
  if (account.credential.type === 'cli') return `CLI ${account.credential.ref ?? ''}`.trim()
  if (account.credential.type === 'orca') return `Orca secret ${account.envKey}`
  // The panel cannot read .env; such accounts work from the CLI and MCP.
  if (account.credential.type === 'env') return `.env ${account.envKey} (CLI/MCP)`
  return 'No credential yet'
}

function untilOf(account: AccountInfo): number | null {
  return timeOf(account.status === 'cooldown' ? account.window.cooldownUntil : account.window.resetAt)
}

function loginInfo(provider: AccountProviderInfo | undefined): OrcaNode {
  if (!provider) return null
  const command = provider.login?.join(' ')
  return (
    <Stack gap="xs">
      {command ? <Text size="sm">Sign in from a terminal (the panel never runs it):</Text> : null}
      {command ? <Code block>{command}</Code> : null}
      {command ? copyButton(`login:${provider.id}`, command, 'Copy login command') : null}
      <Row gap="sm" wrap>
        {provider.signupUrl ? <Link href={provider.signupUrl}>{provider.kind === 'cli' ? 'Account page' : 'Get an API key'}</Link> : null}
      </Row>
      <Text muted size="xs">{provider.notes}</Text>
    </Stack>
  )
}

function accountsTab(): OrcaNode {
  const state = read(accountsState)
  if (read(accountsError) && !state) return <Callout tone="danger" title="Accounts unavailable"><Stack gap="sm"><Text>{read(accountsError)}</Text><Button icon="refresh" onPress={() => void refreshAccounts()}>Retry</Button></Stack></Callout>
  if (!state) return <Spinner label="Loading accounts" />
  const busy = read(accountBusy)
  const providers = new Map(state.providers.map((provider) => [provider.id, provider]))
  const items = state.accounts
  const selected = items.find((account) => account.id === read(selectedAccount))
  const provider = selected ? providers.get(selected.provider) : undefined
  const notice = read(accountNotice)
  const next = read(lastNext)
  const adding = providers.get(read(addProvider))
  const protection = read(secretsProtection)
  const rows: TableRow[] = items.map((account) => {
    const until = untilOf(account)
    return { key: account.id, cells: {
      account: `${account.active ? '● ' : ''}${account.label} · ${providers.get(account.provider)?.name ?? account.provider}`,
      status: ACCOUNT_LABEL[account.status] ?? account.status,
      usage: account.usage,
      reset: until !== null ? { type: 'relative', at: until, format: 'short' } : '—',
      credential: credentialText(account)
    } }
  })
  const { summary } = state
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="sm" wrap>
        <Text muted size="xs">{`${plural(summary.total, 'account')} · ${summary.ready} ready${summary.exhausted ? ` · ${summary.exhausted} exhausted` : ''}${summary.cooldown ? ` · ${summary.cooldown} cooling down` : ''}${summary['login-required'] ? ` · ${summary['login-required']} need login` : ''}${summary.nextResetIn ? ` · next reset in ${summary.nextResetIn}` : ''}`}</Text>
        <Button size="sm" variant="ghost" icon="refresh" disabled={busy} onPress={() => void refreshAccounts()}>Refresh</Button>
      </Row>
      {items.length ? (
        <Table label="Accounts" maxHeight="sm" selectionMode="single" selected={selected ? [selected.id] : []}
          columns={[
            { key: 'account', label: 'Account', minWidth: 'sm' },
            { key: 'status', label: 'Status', width: 'sm' },
            { key: 'usage', label: 'Used', width: 'sm', hideBelow: 'sm' },
            { key: 'reset', label: 'Resets', width: 'xs', hideBelow: 'sm' },
            { key: 'credential', label: 'Credential', hideBelow: 'md' }
          ]}
          rows={rows}
          onSelectionChange={({ keys: picked }) => { set(selectedAccount, picked[0] ?? ''); set(accountKeyDraft, ''); set(accountNotice, null) }}
          onRowAction={({ key }) => { set(selectedAccount, key); set(accountKeyDraft, ''); set(accountNotice, null) }} />
      ) : <EmptyState icon="agent" title="No accounts yet" description="Add one below, or run node cli/hub.mjs account discover in the free-api-hub folder to find CLI logins you already have." />}
      {next ? (
        <Callout tone={next.account ? 'success' : 'warning'} title={next.account ? `Active ${providers.get(next.provider)?.name ?? next.provider} account: ${next.account.label}` : `No ready ${providers.get(next.provider)?.name ?? next.provider} account`}>
          {next.account
            ? `${next.switched ? 'Switched.' : 'Already the best choice.'} Export ${next.account.envKey ?? 'its CLI login'}${next.exportAs && next.exportAs !== next.account.envKey ? ` as ${next.exportAs}` : ''}${next.account.resetIn ? ` · resets in ${next.account.resetIn}` : ''}.`
            : next.nextReadyIn ? `The next one frees up in ${next.nextReadyIn}.` : 'Add another account or wait for a reset.'}
        </Callout>
      ) : null}
      {selected ? (
        <Card>
          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm" wrap>
              <Heading level={3}>{`${selected.label}${selected.active ? ' (active)' : ''}`}</Heading>
              <Badge tone={ACCOUNT_TONE[selected.status] ?? 'neutral'}>{ACCOUNT_LABEL[selected.status] ?? selected.status}</Badge>
            </Row>
            <KeyValue label="Account" items={[
              { label: 'Provider', value: provider?.name ?? selected.provider },
              { label: 'Credential', value: credentialText(selected), code: selected.credential.type !== 'cli' && Boolean(selected.envKey) },
              { label: 'Usage', value: `${selected.usage} this ${selected.window.unit === 'rolling' ? 'rolling window' : selected.window.unit === '5h' ? '5-hour window' : selected.window.unit}${selected.window.limit ? '' : ' (no known limit)'}` },
              { label: selected.status === 'cooldown' ? 'Cooldown ends' : 'Resets', value: selected.resetIn ? `in ${selected.resetIn}` : 'no timer running' },
              { label: 'Last used', value: selected.lastUsedAt ? new Date(selected.lastUsedAt).toLocaleString() : 'never' }
            ]} />
            {selected.notes ? <Text muted size="xs">{selected.notes}</Text> : null}
            <Row gap="sm" wrap>
              <Button size="sm" icon="check" disabled={busy || selected.active} onPress={() => void accountAction(() => plugin.request('accounts.use', { provider: selected.provider, account: selected.id }), `${selected.label} is now the active ${provider?.name ?? selected.provider} account.`)}>Use</Button>
              <Button size="sm" variant="outline" icon="add" disabled={busy} onPress={() => void accountAction(() => plugin.request('accounts.mark', { account: selected.id, used: 1 }), `Recorded one use on ${selected.label}.`)}>Mark used</Button>
              <Button size="sm" variant="outline" icon="refresh" disabled={busy} onPress={() => void accountAction(() => plugin.request('accounts.reset', { account: selected.id }), `${selected.label}: usage and timers cleared.`)}>Reset</Button>
              <Button size="sm" variant="outline" icon="next" disabled={busy} onPress={() => void rotateAccount(selected.provider)}>Next ready</Button>
            </Row>
            {selected.credential.type !== 'cli' && selected.envKey ? (
              <Stack gap="xs">
                <Input label={selected.credential.type === 'orca' ? 'Replace key (Orca secret)' : 'Store key in Orca secrets'} type="password" value={read(accountKeyDraft)} placeholder="Paste the API key" disabled={busy || protection === 'unavailable'} onChange={(value) => set(accountKeyDraft, value)}
                  onSubmit={() => { const value = read(accountKeyDraft); if (value.trim()) void accountAction(() => plugin.request('accounts.setKey', { account: selected.id, value }), `Saved the key for ${selected.label}. It stays hidden.`).then(() => set(accountKeyDraft, '')) }} />
                {selected.credential.type === 'env' ? <Text muted size="xs">{`Today this account reads ${selected.envKey} from free-api-hub/.env (CLI and MCP). Saving here moves it to Orca secrets for the panel.`}</Text> : null}
              </Stack>
            ) : <Text muted size="xs">This account signs in through its CLI. The panel shows how, but never stores or runs it.</Text>}
            <Collapsible title="Login info">{loginInfo(provider)}</Collapsible>
          </Stack>
        </Card>
      ) : items.length ? <Text muted size="xs">Select an account to use it, record usage, reset it or rotate to the next ready one.</Text> : null}
      {notice ? <Text size="sm" tone={notice.tone}>{notice.text}</Text> : null}
      <Collapsible title="Add an account" description="Several accounts per provider, each with its own key and quota timer" defaultOpen={!items.length}>
        <Stack gap="sm">
          <Select label="Provider" value={read(addProvider)} placeholder="Choose a provider" options={[...state.providers].sort((a, b) => a.name.localeCompare(b.name)).map((item) => ({ value: item.id, label: `${item.name} (${item.kind === 'cli' ? 'CLI login' : item.kind === 'oauth' ? 'OAuth token' : 'API key'})` }))} onChange={(value) => { set(addProvider, value); set(addKey, '') }} />
          <Input label="Label" value={read(addLabel)} placeholder="e.g. Work, Personal" onChange={(value) => set(addLabel, value)} />
          {adding && adding.kind !== 'cli' ? <Input label="API key (saved in Orca secrets)" type="password" value={read(addKey)} placeholder="Paste the key" disabled={protection === 'unavailable'} onChange={(value) => set(addKey, value)} onSubmit={() => void addPanelAccount()} /> : null}
          {adding?.kind === 'cli' ? loginInfo(adding) : null}
          <Button icon="add" disabled={busy || !adding || (adding.kind !== 'cli' && !read(addKey).trim())} onPress={() => void addPanelAccount()}>{busy ? 'Saving…' : 'Add account'}</Button>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

// ---------- about (a Catalog section) ----------

function aboutContent(): OrcaNode {
  const page = read(catalogPage)
  const counts = page?.counts
  const date = page?.generatedAt ? page.generatedAt.slice(0, 10) : 'unknown'
  const content = `**Free API Hub** is a local-first catalog of free and free-tier APIs: what each one is good for, its real limits, and the traps (card required, one-time credits, commercial use, data training). It never proxies your API traffic.

### Provenance
- Catalog generated **${date}** from official docs, pricing and signup pages.
- ${counts ? `${counts.apis} APIs · ${counts.categories} categories · ${counts.capabilities} capabilities · ${counts.stacks} stacks` : 'Counts load from the catalog.'}
- Health checks run from this machine through the plugin worker; the panel itself makes no network requests.

### Update the catalog
Run these in the \`free-api-hub\` folder:
1. Edit \`catalog/*.json\`, or drop candidates in \`catalog/incoming/\` and run \`npm run merge\`.
2. \`npm run validate\`.
3. Reinstall: \`npm run plugin:install\` (it syncs first).

### CLI
\`node cli/hub.mjs list | search <words> | show <id> | pick <task> | stacks | env <stack> | check --all | doctor\` — add \`--json\` for machine output.

### MCP tools
\`free_apis_search\`, \`free_apis_get\`, \`free_apis_pick\`, \`free_apis_capabilities\`, \`free_apis_stacks\`, \`free_apis_check\`, \`free_apis_categories\`, \`free_apis_accounts\`, \`free_apis_account_next\`, \`free_apis_account_mark\`, \`free_apis_account_paths\` — 11 tools that Orca registers as the \`free-api-hub\` MCP server (\`orca mcp list\`).

### Accounts
\`node cli/hub.mjs account paths | discover --import | add <provider> --key … | list | next <provider> | mark <account> | auto <provider> | env <provider> --shell\`. The store is \`~/.free-api-hub/accounts.json\`; it never holds a key. See docs/ACCOUNTS.md.

### Free tiers change
Limits, prices and terms move without notice. A failed probe can be your network, not the API. Check the linked source before you rely on an API in production.`
  return <Markdown content={content} />
}

// ---------- panel ----------

const TABS = ['Catalog', 'Stacks', 'Health', 'Keys', 'Accounts']

export default function Panel() {
  // A tab remembered from an older layout (the About tab is now a Catalog section) falls back to Catalog.
  const activeTab = TABS.includes(read(tab)) ? read(tab) : 'Catalog'
  return (
    <Stack gap="md">
      {header()}
      <Tabs label="Free API Hub sections" value={activeTab} onChange={(value) => set(tab, value)}>
        <Tab value="Catalog" label="APIs">{activeTab === 'Catalog' ? catalogTab() : null}</Tab>
        <Tab value="Stacks" label="Stacks">{activeTab === 'Stacks' ? stacksTab() : null}</Tab>
        <Tab value="Health" label="Health">{activeTab === 'Health' ? healthTab() : null}</Tab>
        <Tab value="Keys" label="Keys">{activeTab === 'Keys' ? keysTab() : null}</Tab>
        <Tab value="Accounts" label="Accounts">{activeTab === 'Accounts' ? accountsTab() : null}</Tab>
      </Tabs>
    </Stack>
  )
}
