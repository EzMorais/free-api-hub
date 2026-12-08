export {}

export interface BestFor { capability: string; score: number; why: string }
export interface ApiRecord {
  id: string; name: string; category: string; subcategory: string; description: string
  homepage: string; docsUrl: string; signupUrl: string | null; auth: string; envKey: string | null
  baseUrl: string; freeTier: { summary: string; limits: string; recurring: boolean; cardRequired: boolean; commercialUse: string; dataPolicy: string }
  probe: { url: string; method: string; expectStatus: readonly number[]; requiresKey: boolean }
  example: { language: string; code: string }; tags: readonly string[]; stacks: readonly string[]
  sources: readonly { label: string; url: string; accessedAt: string }[]; verifiedAt: string; verification: string; notes: string
  bestFor?: readonly BestFor[]
}
export interface Category { id: string; name: string; description: string }
export interface StackInfo { id: string; name: string; description: string; useCases?: readonly string[]; fallback: readonly string[]; envKeys: readonly string[]; notes: string }
/** A fallback step: `ready` means no key is needed or Orca holds one; it says nothing about uptime. */
export interface StackStep { id: string; name: string; envKey: string | null; ready: boolean; health: HealthOutcome | null }
export interface StackWithSteps extends StackInfo { steps: readonly StackStep[]; firstReady: string | null }
export interface CapabilityInfo { id: string; name: string; category: string; description: string; count?: number }
export interface CatalogCounts { apis: number; categories: number; stacks: number; capabilities: number }
export interface CatalogPage {
  items: readonly ApiRecord[]; total: number; limit: number; offset: number
  categories: readonly Category[]; stacks: readonly StackInfo[]; generatedAt: string; counts: CatalogCounts
}
export type HealthOutcome = 'probe-ok' | 'probe-failed' | 'needs-key'
/** `stale` is set by the worker when a probe result is older than the six-hour cache TTL. */
export interface HealthResult { id: string; status: number | null; latencyMs: number; checkedAt: string; result: HealthOutcome; cached: boolean; attempts: number; error: string | null; stale?: boolean }
/** probeOk/probeFailed/probed/cached count fresh results only; `stale` counts the expired ones. */
export interface HealthSummary { total: number; probed: number; cached: number; probeOk: number; probeFailed: number; needsKey: number; stale?: number }
/** `summary` describes every stored result; `lastRun` only the most recent check (all or one API). */
export interface HealthState { generatedAt: string | null; summary: HealthSummary; lastRun: HealthSummary | null; results: Record<string, Omit<HealthResult, 'id'>> }
/** Only the key name, whether Orca holds a value, and the APIs that use it; never the value. */
export interface KeyItem { envKey: string; configured: boolean; apis: readonly string[] }
export interface PickCandidate { id: string; name: string; capability: string; score: number; reasons: readonly string[]; why: string; envKey: string | null; ready: boolean; health: string | null; baseUrl: string | null; docsUrl: string | null; account?: { id: string; label: string; resetAt: string | null }; accounts?: readonly { id: string; status: AccountStatus; resetAt: string | null }[] }
/** `panel-only` appears only in CLI/MCP output (key only in Orca secrets); the panel can read those secrets. */
export type AccountStatus = 'ready' | 'exhausted' | 'cooldown' | 'login-required' | 'panel-only' | 'disabled'
/** Whether the surface that computed the status can use the credential now; never a value. */
export interface CredentialAvailability { available: boolean; credential: CredentialType; source?: 'env' | 'env-unchecked' | 'cli' | 'orca'; reason?: 'env-missing' | 'orca-secret' | 'orca-secret-missing' | 'no-credential'; store?: 'orca' }
export type CredentialType = 'env' | 'orca' | 'cli' | 'none'
/** One account profile plus computed status and timers. Never contains a secret. */
export interface AccountInfo {
  id: string; provider: string; label: string; kind: string; envKey: string | null
  credential: { type: CredentialType; ref: string | null }
  window: { unit: string; limit: number; used: number; tokens: number; startedAt: string | null; resetAt: string | null; cooldownUntil: string | null }
  disabled: boolean; loginRequired: boolean; createdAt: string | null; lastUsedAt: string | null; notes: string
  status: AccountStatus; active: boolean; usage: string; resetIn: string | null; resetInMs: number | null
  availability?: CredentialAvailability | null
}
/** Registry facts the panel needs: no paths, no tokens. */
export interface AccountProviderInfo { id: string; name: string; kind: 'api-key' | 'cli' | 'oauth'; envKey: string | null; signupUrl: string | null; login: readonly string[] | null; cli: string | null; notes: string }
export interface AccountsSummary { total: number; ready: number; exhausted: number; cooldown: number; 'login-required': number; 'panel-only'?: number; disabled: number; nextResetAt: string | null; nextResetIn: string | null }
export interface AccountsState { file: string; summary: AccountsSummary; accounts: AccountInfo[]; providers: AccountProviderInfo[] }
export interface AccountNext { provider: string; account: AccountInfo | null; switched: boolean; exportAs: string | null; nextReadyIn: string | null }
export interface PickResult { task: string; capabilities: readonly string[]; chosen: PickCandidate | null; fallback: readonly PickCandidate[]; skipped: readonly { id: string; reason: string }[] }

declare module 'orca' {
  interface PluginRequests {
    'catalog.get': { input: { query?: string; category?: string; tag?: string; limit?: number; offset?: number }; output: CatalogPage }
    'health.get': { output: HealthState }
    'health.check': { input: { ids?: string[] }; output: HealthState }
    'keys.list': { output: { keys: KeyItem[] } }
    'keys.set': { input: { envKey: string; value: string }; output: { ok: true } }
    'keys.clear': { input: { envKey: string }; output: { ok: true } }
    'stacks.list': { output: { stacks: StackWithSteps[] } }
    'pick': { input: { task?: string; capability?: string; limit?: number; includeMissingKeys?: boolean }; output: PickResult }
    'capabilities.list': { output: { capabilities: CapabilityInfo[] } }
    'accounts.list': { output: AccountsState }
    'accounts.refresh': { output: AccountsState }
    'accounts.add': { input: { provider: string; label?: string; value?: string }; output: AccountsState }
    'accounts.setKey': { input: { account: string; value: string }; output: AccountsState }
    'accounts.use': { input: { provider: string; account: string }; output: AccountsState }
    'accounts.mark': { input: { account: string; used?: number }; output: AccountsState }
    'accounts.reset': { input: { account: string }; output: AccountsState }
    'accounts.next': { input: { provider: string }; output: AccountNext & { state: AccountsState } }
  }
  interface PluginPanelEvents { 'health.changed': HealthState }
}
