import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { safeStorage } from 'electron'
import { ACCOUNT_PROVIDERS, type Account, type AccountProvider, type AccountReading, type Provider, type UsageWindow } from '@shared/types'
import { readJSON, writeSecure } from '../files'
import { claudeHome, codexHome } from './hooks'
import { fetchUsage, windowsOf } from './processes'
import { asObject } from './summary'
import { USAGE_TTL } from './store'

type Connection = Account & { profile?: string; encrypted?: string }
const canonical = (path: string) => { try { return realpathSync(path) } catch { return resolve(path) } }
const defaultHome = (p: AccountProvider) => canonical(p === 'codex' ? codexHome() : claudeHome())
// Only file metadata is read. The CLI retains ownership of its credentials.
export function loginRevision(provider: Provider, profile?: string): number {
  if (provider !== 'codex' && provider !== 'claude') return 0
  try {
    const file = join(profile ?? (provider === 'codex' ? codexHome() : claudeHome()), provider === 'codex' ? 'auth.json' : '.credentials.json')
    return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
  } catch { return 0 }
}
const validReset = (at: number) => Number.isFinite(new Date(at).getTime()) && at > 0 ? at : undefined

export function subscriptionWindows(provider: 'cursor' | 'opencode', body: unknown): UsageWindow[] {
  const data = asObject(body), cursor = provider === 'cursor'
  const usage = asObject(data?.[cursor ? 'planUsage' : 'usage'])
  if (!usage) return []
  const fields = cursor ? { totalPercentUsed: 'Total', autoPercentUsed: 'Auto', apiPercentUsed: 'API' }
    : { rolling: '5 hours', weekly: 'Weekly', monthly: 'Monthly' }
  return Object.entries(fields).flatMap(([field, label]) => {
    const row = asObject(usage[field]), percent = cursor ? usage[field] : row?.['percent']
    if (typeof percent !== 'number' || !Number.isFinite(percent)) return []
    const end = cursor ? Number(data?.['billingCycleEnd']) : Date.parse(String(row?.['resetsAt'] ?? ''))
    return [{ label, usedPercent: Math.max(0, Math.min(100, percent)), resetsAt: validReset(end) }]
  })
}

const MAX_WAIT = 6 * 3600_000
/** The provider asked for a pause. A request before it ends would only start it over. */
export class RateLimited extends Error { constructor(readonly wait: number) { super('Limits unavailable') } }
/** Seconds or a date, as the header allows; without it, the usual pause between checks. */
export function retryAfter(header: string | null, now = Date.now()): number {
  const value = header?.trim() ?? '', wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  return Math.min(MAX_WAIT, Math.max(0, Number.isFinite(wait) ? wait : USAGE_TTL))
}
/** Each failure in a row doubles the pause, up to half an hour. */
export const retryDelay = (failures: number) => Math.min(6, 2 ** Math.max(0, failures - 1)) * USAGE_TTL

// Only fixed provider origins receive keys. Never follow redirects or forward error bodies.
export async function subscriptionUsage(provider: 'cursor' | 'opencode', key: string): Promise<UsageWindow[]> {
  const signal = AbortSignal.timeout(10000)
  async function request(url: string, token: string, post = false) {
    const response = await fetch(url, {
      method: post ? 'POST' : 'GET', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + token, ...(post ? { 'Content-Type': 'application/json', 'connect-protocol-version': '1', 'x-cursor-client-type': 'cli' } : {}) },
      body: post ? '{}' : undefined
    })
    const pause = response.headers.get('retry-after')
    if (response.status === 429 || (!response.ok && pause)) throw new RateLimited(retryAfter(pause))
    if (!response.ok) throw new Error('Limits unavailable')
    return response.json() as Promise<unknown>
  }
  if (provider === 'opencode') return subscriptionWindows(provider, await request('https://opencode.ai/zen/go/v1/usage', key))
  const base = 'https://api2.cursor.sh'
  const token = asObject(await request(base + '/auth/exchange_user_api_key', key, true))?.['accessToken']
  if (typeof token !== 'string' || !token) return []
  return subscriptionWindows(provider, await request(base + '/aiserver.v1.DashboardService/GetCurrentPeriodUsage', token, true))
}

function secureStorage() {
  return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' ||
    !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
}

export class Accounts {
  private file: string
  private rows: Connection[]
  private cache = new Map<string, AccountReading>()
  private revisions = new Map<string, number>()
  private attempted = new Map<string, number>()
  private failures = new Map<string, number>()
  private blocked = new Map<string, number>()
  constructor(private folder: string) {
    this.file = join(folder, 'subscriptions.json')
    const rows = readJSON<Connection[]>(this.file, [])
    this.rows = Array.isArray(rows) ? rows.filter(r => r && ACCOUNT_PROVIDERS.includes(r.provider) &&
      typeof r.label === 'string' && typeof r.id === 'string' &&
      (r.provider === 'cursor' || r.provider === 'opencode' ? typeof r.encrypted === 'string' : typeof r.profile === 'string')) : []
  }
  list(): Account[] { return this.rows.map(({ id, label, provider }) => ({ id, label, provider })) }
  private save(rows: Connection[]) {
    writeSecure(this.file, JSON.stringify(rows))
    this.rows = rows
  }
  remove(id: string) {
    this.save(this.rows.filter(r => r.id !== id))
    this.reset(id)
  }
  private reset(id: string): void {
    for (const map of [this.cache, this.attempted, this.revisions, this.failures, this.blocked]) map.delete(id)
  }
  async add(provider: AccountProvider, name: string, value: string, protect?: (key: string) => void): Promise<string | undefined> {
    const label = name.trim()
    if (!label || label.length > 40 || !ACCOUNT_PROVIDERS.includes(provider)) return 'Invalid account'
    const row: Connection = { provider, label, id: randomUUID() }
    const others = this.rows.filter(r => r.provider === provider)
    if (others.some(r => r.label.toLowerCase() === label.toLowerCase())) return 'Account already connected'
    if (provider === 'cursor' || provider === 'opencode') {
      const key = value.trim()
      if (key.length < 8 || key.length > 4096 || /\s/.test(key) || label.includes(key)) return 'Invalid account'
      if (!secureStorage()) return 'Secure storage unavailable'
      for (const r of others) if (await this.key(r) === key) return 'Account already connected'
      row.encrypted = (await safeStorage.encryptStringAsync(JSON.stringify({ provider, key }))).toString('base64')
    } else {
      row.profile = realpathSync(value)
      if (!statSync(row.profile).isDirectory()) return 'Invalid account'
      if (row.profile === defaultHome(provider) || others.some(r => r.profile === row.profile)) return 'Account already connected'
    }
    if (row.encrypted) protect?.(value.trim())
    this.save([...this.rows, row])
  }
  private async key(row: Connection): Promise<string> {
    if (!secureStorage()) throw new Error('Secure storage unavailable')
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(row.encrypted!, 'base64'))
    const data = JSON.parse(result)
    if (data.provider !== row.provider || typeof data.key !== 'string') throw new Error('Invalid account')
    return data.key
  }
  readings(enabled: readonly string[]): AccountReading[] {
    return this.list().filter(a => enabled.includes(a.provider)).map(a => this.cache.get(a.id) ?? { ...a, windows: [] })
  }
  /** The accounts that now have another login. */
  invalidateChangedProfiles(): string[] {
    const changed: string[] = []
    for (const { id, provider, profile } of this.rows) {
      if (!profile || !this.revisions.has(id) || this.revisions.get(id) === loginRevision(provider, profile)) continue
      this.reset(id)
      changed.push(id)
    }
    return changed
  }
  /** Asks again at once, unless the provider wants a pause. */
  retry(id: string): void { this.attempted.delete(id); this.failures.delete(id) }
  due(id: string, now: number) {
    if (now < (this.blocked.get(id) ?? 0)) return false
    const reading = this.cache.get(id)
    return now - (this.attempted.get(id) ?? -Infinity) >= retryDelay(this.failures.get(id) ?? 0) ||
      !!reading?.windows.some(w => w.resetsAt && w.resetsAt > (this.attempted.get(id) ?? 0) && w.resetsAt <= now)
  }
  /** Whether the readings from before no longer count: signed out, or another login. */
  async refresh(account: Account, current: () => boolean): Promise<boolean | undefined> {
    const row = this.rows.find(r => r.id === account.id)
    const now = Date.now()
    if (!row || !current() || now < (this.blocked.get(row.id) ?? 0)) return
    const revision = loginRevision(row.provider, row.profile)
    let windows: UsageWindow[] = [], notes: string[] = [], wait = 0, signedOut = false
    try {
      if (row.provider === 'cursor' || row.provider === 'opencode') {
        const key = await this.key(row)
        if (current() && this.rows.includes(row)) windows = await subscriptionUsage(row.provider, key)
      } else if (row.profile && realpathSync(row.profile) === row.profile && row.profile !== defaultHome(row.provider)) {
        const usage = await fetchUsage(row.provider, this.folder, row.profile)
        windows = windowsOf(usage) ?? []
        if (usage && typeof usage === 'object' && 'notes' in usage) notes = usage.notes
        signedOut = usage === 'claude-signed-out'
      }
    } catch (error) { if (error instanceof RateLimited) wait = error.wait /* Keep provider errors and credentials out of IPC. */ }
    if (!this.rows.includes(row)) return
    // The pause holds even if the settings changed meanwhile, and nothing else would tell of the failure until it ends.
    if (wait) {
      this.blocked.set(row.id, Date.now() + wait)
      this.cache.set(row.id, { ...account, windows: [], ...this.cache.get(row.id), failed: true })
    }
    if (!current()) return
    let sameLogin = !!row.encrypted, otherLogin = signedOut
    if (row.profile) {
      // The login may have changed while this one waited for its turn, or during the request.
      const changed = revision !== loginRevision(row.provider, row.profile)
      if (changed) windows = []
      otherLogin ||= changed || (this.revisions.has(row.id) && this.revisions.get(row.id) !== revision)
      sameLogin = !!revision && !otherLogin
      this.revisions.set(row.id, revision)
    }
    this.attempted.set(row.id, now)
    if (windows.length) this.failures.delete(row.id)
    else this.failures.set(row.id, (this.failures.get(row.id) ?? 0) + 1)
    const previous = this.cache.get(row.id)
    this.cache.set(row.id, windows.length ? { ...account, windows, notes, checkedAt: now }
      : { ...account, ...(sameLogin && previous ? { windows: previous.windows, notes: previous.notes, checkedAt: previous.checkedAt } : { windows: [] }), failed: true })
    return otherLogin
  }
}
