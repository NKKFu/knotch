import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Accounts, retryAfter, retryDelay } from '../src/main/agents/accounts'
import { parseCodexExtras, parseCodexUsage, rolloutEvents } from '../src/main/agents/codex'
import { LimitAlerts } from '../src/main/agents/limits'
import * as processes from '../src/main/agents/processes'
import { AgentService } from '../src/main/agents/service'
import { AgentStore, USAGE_TTL } from '../src/main/agents/store'
import { spoken } from '../src/renderer/notice'
import { runsOutAt, usageTint } from '../src/shared/format'
import { translate } from '../src/shared/locale'
import type { Notice } from '../src/shared/types'
import { fakeHub } from './helpers'

vi.mock('../src/renderer/widgets/Widgets', () => ({ SF: () => null }))
vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptStringAsync: async (s: string) => Buffer.from(s), decryptStringAsync: async (b: Buffer) => ({ result: b.toString() })
} }))
const HOUR = 3600_000
let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'knotch-limits-')) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })

it('says when a limit runs out at the average pace, only if that is before the reset', () => {
  const at = (label: string, usedPercent: number, left: number) => runsOutAt({ label, usedPercent, resetsAt: left }, 0)
  expect(at('5 hours', 50, 4 * HOUR)).toBe(HOUR)
  expect(at('Weekly', 80, 84 * HOUR)).toBe(21 * HOUR)
  expect(at('5 hours', 20, 4 * HOUR)).toBeUndefined() // Lasts exactly until the reset.
  expect(at('5 hours', 10, 4.8 * HOUR)).toBeUndefined() // Too early to tell.
  expect(at('5 hours', 0, HOUR)).toBeUndefined()
  expect(at('5 hours', 100, HOUR)).toBeUndefined()
  expect(at('5 hours', 99.6, HOUR)).toBeUndefined() // Shown as 100%.
  expect(at('Monthly', 90, HOUR)).toBeUndefined()
  expect(at('1 hour', 50, 2 * HOUR)).toBeUndefined() // The label cannot be right.
  expect(runsOutAt({ label: 'Weekly', usedPercent: 90 }, 0)).toBeUndefined()
})

it('colors a limit by what is left, as shown on screen', () => {
  const tint = (left: number, yellow = 40, red = 20) => usageTint({ label: 'Weekly', usedPercent: 100 - left }, yellow, red)
  expect([100, 40, 39, 21, 20, 0].map(left => tint(left))).toEqual(['green', 'green', 'yellow', 'yellow', 'red', 'red'])
  expect(tint(20.4)).toBe('red') // Shown as 20%.
  expect(tint(65, 70, 10)).toBe('yellow')
  expect(tint(45, 40, 50)).toBe('red') // Red wins when the two cross.
})

it('tells of each window once at 90% and once at the end, across restarts, until it starts over', () => {
  const now = 1000 * HOUR, reset = now + 3 * HOUR
  let alerts = new LimitAlerts(folder, now)
  const check = (usedPercent: number, resetsAt = reset, time = now) => alerts.check('codex', [{ label: '5 hours', usedPercent, resetsAt }], time).map(a => a.out)
  expect(check(89)).toEqual([])
  expect(check(91)).toEqual([false])
  expect(check(88)).toEqual([])
  expect(check(93, reset + 60000)).toEqual([])
  alerts = new LimitAlerts(folder, now)
  expect(check(95)).toEqual([])
  expect(check(100)).toEqual([true])
  expect(check(100)).toEqual([])
  expect(check(92, reset + 5 * HOUR)).toEqual([false])
  expect(check(100, reset, reset + 1)).toEqual([]) // Already over.
  // An hour-long window that starts over between checks moves less than a sliding one may.
  const hourly = (usedPercent: number, resetsAt: number, time: number) => alerts.check('codex', [{ label: '1 hour', usedPercent, resetsAt }], time).length
  expect(hourly(95, now + HOUR, now)).toBe(1)
  expect(hourly(95, now + 2 * HOUR, now + HOUR - 1)).toBe(0)
  alerts.forget('codex')
  expect(hourly(95, now + HOUR, now)).toBe(1)
  expect(hourly(95, now + HOUR + 2000, now + HOUR + 1000)).toBe(0) // The same one, a little off.
  expect(hourly(95, now + 2 * HOUR, now + HOUR + 60000)).toBe(1)
  alerts.forget('codex')
  expect(check(92, reset + 5 * HOUR)).toEqual([false])
  expect(alerts.check('claude', [{ label: '5 hours', usedPercent: 99, resetsAt: reset }], now)).toHaveLength(1)
})

it('posts a notice from a session log, quiet when turned off or when the panel is open', () => {
  const hub = fakeHub(), posted: Omit<Notice, 'id'>[] = [], sound = vi.fn(), now = Date.now()
  const store = new AgentStore(hub, folder, n => posted.push(n), () => {}, sound)
  const log = (usedPercent: number, label = '5 hours') => store.apply({ provider: 'codex', sessionID: 's', origin: 'passive', time: Date.now(),
    kind: { type: 'usage', windows: [{ label, usedPercent, resetsAt: now + HOUR }], main: true } })
  try {
    log(92); log(93)
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ kind: 'waiting', provider: 'codex', title: 'Codex · 92% used' })
    expect(sound).not.toHaveBeenCalled()
    log(100)
    expect(posted[1]).toMatchObject({ kind: 'error', title: 'Codex · Limit reached' })
    expect(sound).toHaveBeenCalledWith('error')
    hub.state.prefs.agentNotifyLimits = false
    log(95, 'Weekly')
    hub.state.prefs.agentNotifyLimits = true
    log(96, 'Weekly')
    hub.set({ phase: 'expanded' })
    log(91, '3 days')
    expect(posted).toHaveLength(2)
    // What was read with the panel open is told once it closes, and only once.
    hub.set({ phase: 'idle' })
    store.tellLimits(); store.tellLimits()
    expect(posted.slice(2)).toMatchObject([{ title: 'Codex · 91% used' }])
    hub.set({ phase: 'expanded' })
    log(100, '3 days')
    store.forgetLimits('codex')
    store.tellLimits()
    expect(posted).toHaveLength(3)
  } finally { store.stop() }
})

it('keeps an old reading with its time after a failure, and asks less and less often', async () => {
  vi.useFakeTimers({ now: 1000 * HOUR })
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  const agents = new AgentService(hub, store, folder, () => ''), start = Date.now()
  const probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue([{ label: 'Weekly', usedPercent: 20 }])
  // Moves the clock alone: the panel's own timers would ask too.
  const tryAfter = async (ms: number) => { vi.setSystemTime(Date.now() + ms); probe.mockClear(); await agents.refreshUsage(true); return probe.mock.calls.length }
  try {
    store.setTools(['claude'], [])
    hub.set({ phase: 'expanded' })
    agents.setVisible(true); agents.setLimitsVisible(true)
    expect(await tryAfter(0)).toBe(1)
    probe.mockResolvedValue(null)
    expect(await tryAfter(USAGE_TTL)).toBe(1)
    expect(hub.state.agents.staleUsage.claude).toBe(start)
    expect(hub.state.agents.usage.claude).toHaveLength(1)
    expect(await tryAfter(USAGE_TTL)).toBe(1)
    expect(await tryAfter(USAGE_TTL)).toBe(0)
    probe.mockResolvedValue([{ label: 'Weekly', usedPercent: 20 }])
    expect(await tryAfter(USAGE_TTL)).toBe(1)
    expect(hub.state.agents.staleUsage.claude).toBeUndefined()
    expect(await tryAfter(USAGE_TTL)).toBe(1)
  } finally { agents.stop(); store.stop() }
  expect([0, 1, 2, 3, 4, 9].map(n => retryDelay(n) / USAGE_TTL)).toEqual([1, 1, 2, 4, 6, 6])
})

it('waits as long as the provider asks, even when asked to refresh', async () => {
  expect(retryAfter('990', 0)).toBe(990_000)
  expect(retryAfter('Thu, 01 Jan 1970 00:10:00 GMT', 0)).toBe(600_000)
  expect(retryAfter('999999999', 0)).toBe(6 * HOUR)
  expect(retryAfter(null, 0)).toBe(USAGE_TTL)
  expect(retryAfter('soon', 0)).toBe(USAGE_TTL)
  vi.useFakeTimers({ now: 1000 * HOUR })
  const accounts = new Accounts(folder), fetcher = vi.fn(async () => new Response('', { status: 429, headers: { 'retry-after': '1200' } }))
  vi.stubGlobal('fetch', fetcher)
  await accounts.add('opencode', 'Personal', 'test-one')
  const row = accounts.list()[0]!
  await accounts.refresh(row, () => true)
  await accounts.refresh(row, () => true)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(accounts.due(row.id, Date.now() + 1199_000)).toBe(false)
  expect(accounts.due(row.id, Date.now() + 1200_000)).toBe(true)
})

it('reads the limits of each Codex model, credits and saved resets, and keeps them when a log renews the main ones', () => {
  const window = (usedPercent: number) => ({ primary: { usedPercent, windowDurationMins: 300, resetsAt: null } })
  const reply = JSON.stringify({ id: 2, result: { rateLimits: { limitId: 'codex', ...window(3), credits: { hasCredits: true, unlimited: false, balance: '12.7' } },
    rateLimitsByLimitId: { codex: window(3), codex_other: { limitName: 'Other', ...window(40) }, plain: window(5) }, rateLimitResetCredits: { availableCount: 2 } } })
  const windows = parseCodexUsage(reply)!
  expect(windows.map(w => [w.group, w.usedPercent])).toEqual([[undefined, 3], ['Other', 40], ['plain', 5]])
  expect(parseCodexExtras(reply)).toEqual(['12 credits left', '2 saved resets'])
  expect(parseCodexExtras(reply).map(s => translate('pt-BR', s))).toEqual(['12 créditos restantes', '2 resets guardados'])
  expect(parseCodexExtras('{"id":2,"result":{"rateLimits":{}}}')).toEqual([])
  const credits = (balance: string) => parseCodexExtras(JSON.stringify({ id: 2, result: { rateLimits: { credits: { hasCredits: true, balance } } } }))
  expect([credits('0.5'), credits('1.5'), credits('?')]).toEqual([[], ['1 credit left'], []])
  expect(translate('pt-BR', '1 credit left')).toBe('1 crédito restante')
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {}), now = Date.now()
  try {
    store.setUsage('codex', windows, now)
    store.setUsage('codex', [{ label: '5 hours', usedPercent: 8 }], now + USAGE_TTL, false, true)
    expect(hub.state.agents.usage.codex?.map(w => w.usedPercent)).toEqual([8, 40, 5])
    expect(store.hasRecentUsage('codex', now + USAGE_TTL)).toBe(false) // The models still have to be asked.
    // The models stay marked as old, with their own time, however often a log renews the main windows.
    const failed = now + USAGE_TTL + 1000, stale = () => hub.state.agents.staleUsage.codex
    store.markStale('codex', failed)
    expect(stale()).toBe(now)
    store.setUsage('codex', [{ label: '5 hours', usedPercent: 9 }], failed + 1000, false, true)
    expect(stale()).toBe(now)
    store.setUsage('codex', windows, failed + 2000)
    expect(stale()).toBeUndefined()
  } finally { store.stop() }
})

it('asks Claude every 15 minutes with the panel closed, only while it works and notices are on', async () => {
  vi.useFakeTimers({ now: 1000 * HOUR })
  const hub = fakeHub(), posted: Omit<Notice, 'id'>[] = [], store = new AgentStore(hub, folder, n => posted.push(n), () => {}, () => {})
  const agents = new AgentService(hub, store, folder, () => '')
  const probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue([{ label: '5 hours', usedPercent: 94 }])
  const asked = async (minutes = 0) => { vi.setSystemTime(Date.now() + minutes * 60000); probe.mockClear(); await agents.watchClaude(); return probe.mock.calls.length }
  const session = (type: 'turnStarted' | 'waiting' | 'turnFinished', provider: 'claude' | 'codex' = 'claude') =>
    store.apply({ provider, sessionID: 's', origin: 'hook', time: Date.now(), kind: { type } })
  try {
    store.setTools(['claude', 'codex'], [])
    session('turnStarted', 'codex')
    expect(await asked()).toBe(0)
    session('turnStarted')
    expect(await asked()).toBe(1)
    expect(probe).toHaveBeenCalledWith('claude', folder)
    expect(posted.filter(n => n.key.startsWith('limit-'))).toMatchObject([{ title: 'Claude Code · 94% used' }])
    expect(await asked(14)).toBe(0)
    expect(await asked(1)).toBe(1)
    session('waiting')
    expect(await asked(15)).toBe(0)
    session('turnStarted')
    hub.state.prefs.agentNotifyLimits = false
    expect(await asked()).toBe(0)
    hub.state.prefs.agentNotifyLimits = true
    hub.set({ phase: 'expanded' })
    expect(await asked()).toBe(0)
    hub.set({ phase: 'idle' })
    agents.setSleeping(true)
    expect(await asked()).toBe(0)
    agents.setSleeping(false)
    expect(await asked()).toBe(1)
    session('turnFinished')
    expect(await asked(15)).toBe(0)
    expect(hub.state.agents.fetchingUsage).toBe(false)
  } finally { agents.stop(); store.stop() }
})

it('dates each reading for the forecast, and marks it old as soon as a manual refresh fails', async () => {
  vi.useFakeTimers({ now: 1000 * HOUR })
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {}), agents = new AgentService(hub, store, folder, () => '')
  const start = Date.now(), probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue([{ label: '5 hours', usedPercent: 50, resetsAt: start + 4 * HOUR }])
  const shown = () => hub.state.agents.usage.claude![0]!
  try {
    store.setTools(['claude'], [])
    await agents.refreshUsage()
    vi.setSystemTime(start + 60000)
    probe.mockResolvedValueOnce(null)
    await agents.refreshUsage()
    expect(hub.state.agents.staleUsage.claude).toBe(start)
    expect(shown().readAt).toBe(start)
    expect(runsOutAt(shown(), shown().readAt!)).toBe(start + HOUR)
    vi.setSystemTime(start + USAGE_TTL)
    await agents.refreshUsage()
    expect(shown().readAt).toBe(start + USAGE_TTL)
    // A log that got there first is newer than the check that failed.
    probe.mockImplementationOnce(async () => { store.setUsage('claude', [shown()], Date.now() + 1, true); return null })
    await agents.refreshUsage()
    expect(hub.state.agents.staleUsage.claude).toBeUndefined()
  } finally { agents.stop(); store.stop() }
})

it('drops a waiting notice that no longer holds when the panel closes', async () => {
  const hub = fakeHub(), posted: string[] = [], store = new AgentStore(hub, folder, n => posted.push(n.title), () => {}, () => {})
  const agents = new AgentService(hub, store, folder, () => ''), resetsAt = Date.now() + HOUR
  const read = (usedPercent: number, id = 'a') => store.warn(id, 'Work', 'opencode', [{ label: 'Weekly', usedPercent, resetsAt }])
  const close = () => { hub.set({ phase: 'idle' }); store.tellLimits(); hub.set({ phase: 'expanded' }); return posted.splice(0) }
  try {
    hub.set({ phase: 'expanded' })
    read(92); read(20)
    expect(close()).toEqual([])
    read(92); read(100)
    expect(close()).toEqual(['Work · Limit reached'])
    read(20); read(92); read(20); read(95)
    expect(close()).toEqual(['Work · 95% used'])
    // Only the latest reading counts, and what was never told is still news later.
    read(100); read(92)
    expect(close()).toEqual([])
    read(100)
    expect(close()).toEqual(['Work · Limit reached'])
    read(20); read(100); read(92)
    expect(close()).toEqual(['Work · 92% used'])
    read(20); read(92); read(85)
    expect(close()).toEqual([])
    read(91)
    expect(close()).toEqual(['Work · 91% used'])
    await agents.accounts.add('opencode', 'Work', 'test-one')
    const { id } = agents.accounts.list()[0]!
    read(92, id)
    agents.removeAccount(id)
    expect(close()).toEqual([])
    read(92, 'b')
    hub.state.prefs.agentProviders = ['claude']
    store.removeAll('opencode')
    expect(close()).toEqual([])
  } finally { agents.stop(); store.stop() }
})

const logLine = (used_percent: number, at: number, resetsAt: number) => JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg',
  payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent, window_minutes: 300, resets_at: Math.round(resetsAt / 1000) } } } })
function limitsSetup() {
  const hub = fakeHub(), posted: string[] = [], dismissed: string[] = []
  const store = new AgentStore(hub, folder, n => posted.push(n.title), key => dismissed.push(key), () => {}), agents = new AgentService(hub, store, folder, () => '')
  return { hub, posted, dismissed, store, agents, open: () => hub.set({ phase: 'expanded' }), stop: () => { agents.stop(); store.stop() },
    close: () => { hub.set({ phase: 'idle' }); store.tellLimits(); return posted.splice(0) } }
}

it('does not repeat a notice when the logs are read again after a restart', () => {
  const start = Date.now(), resetsAt = start + HOUR
  const read = (...rows: [number, number][]) => {
    const s = limitsSetup()
    try { s.store.applyBatch(rows.flatMap(([used, at]) => rolloutEvents(logLine(used, start + at, resetsAt), { id: 's', subagent: false }))); return s.posted } finally { s.stop() }
  }
  expect(read([80, -400], [92, -300], [94, -200])).toEqual(['Codex · 94% used'])
  expect(read([80, -400], [92, -300], [94, -200])).toEqual([])
  expect(read([92, -300], [20, -100])).toEqual([])
  expect(read([92, -300])).toEqual([]) // Another log, older than the recovery.
  expect(read([91, -50])).toEqual(['Codex · 91% used'])
  // A corrected reset is not a new window after a restart either.
  const window = (usedPercent: number, minutes: number) => ({ label: 'Weekly', usedPercent, resetsAt: start + minutes * 60000 })
  const first = new LimitAlerts(folder, start)
  expect(first.check('x', [window(92, 1)], start)).toHaveLength(1)
  expect(first.check('x', [window(93, 3)], start + 30000)).toHaveLength(0)
  expect(new LimitAlerts(folder, start + 120000).check('x', [window(94, 3)], start + 120000)).toHaveLength(0)
  writeFileSync(join(folder, 'limit-alerts.json'), JSON.stringify([['bad key', { level: 1 }]]))
  expect(() => new LimitAlerts(folder).forget('claude')).not.toThrow()
})

it('still asks for the limits of each Codex model while its log renews the main ones', async () => {
  vi.useFakeTimers({ now: 1000 * HOUR })
  const s = limitsSetup(), start = Date.now(), window = (usedPercent: number, group?: string) => ({ label: '5 hours', usedPercent, group })
  const probe = vi.spyOn(processes, 'fetchUsage')
  try {
    s.store.setTools(['codex'], []); s.open()
    s.store.setUsage('codex', [window(5)], start, false, true)
    expect(s.store.hasRecentUsage('codex')).toBe(false)
    // The log writes while the CLI is still reading.
    probe.mockImplementationOnce(async () => {
      vi.setSystemTime(start + 1000)
      s.store.setUsage('codex', [window(30)], start + 1000, false, true)
      return { windows: [window(10), window(95, 'Other')], notes: ['10 credits left'] }
    })
    await s.agents.refreshUsage()
    expect(s.hub.state.agents.usage.codex?.map(w => w.usedPercent).sort()).toEqual([30, 95])
    // A model that is gone takes its notice along.
    s.store.setUsage('codex', [window(31)], start + 2000)
    expect(s.close()).toEqual([])
    // Without models, a busy log is enough for half an hour.
    s.store.setUsage('codex', [window(32)], start + 4 * USAGE_TTL, false, true)
    expect(s.store.hasRecentUsage('codex', start + 4 * USAGE_TTL)).toBe(true)
    s.store.setUsage('codex', [window(33)], start + 7 * USAGE_TTL, false, true)
    expect(s.store.hasRecentUsage('codex', start + 7 * USAGE_TTL)).toBe(false)
  } finally { s.stop() }
})

it('keeps the notices of one login away from the next', async () => {
  const s = limitsSetup(), profile = join(folder, 'profile'), auth = join(profile, 'auth.json')
  const probe = vi.spyOn(processes, 'fetchUsage'), window = (usedPercent: number) => [{ label: 'Weekly', usedPercent }]
  try {
    mkdirSync(profile); writeFileSync(auth, '1')
    await s.agents.accounts.add('codex', 'Work', profile)
    const { id } = s.agents.accounts.list()[0]!, reading = () => s.hub.state.agents.accounts![0]!
    s.open()
    probe.mockResolvedValueOnce({ windows: window(95), notes: ['1 credit left'] }).mockResolvedValueOnce(null)
    await s.agents.refreshUsage(); await s.agents.refreshUsage()
    expect(reading()).toMatchObject({ failed: true, windows: window(95), notes: ['1 credit left'], checkedAt: expect.any(Number) })
    expect(s.close()).toEqual(['Work · 95% used'])
    s.open(); utimesSync(auth, 1000, 1000)
    probe.mockResolvedValueOnce(window(96))
    await s.agents.refreshUsage()
    expect(s.dismissed.some(key => key.includes(id))).toBe(true)
    expect(s.close()).toEqual(['Work · 96% used'])
    s.open(); utimesSync(auth, 2000, 2000)
    probe.mockResolvedValueOnce(window(100)).mockResolvedValueOnce(null)
    await s.agents.refreshUsage(); utimesSync(auth, 3000, 3000); await s.agents.refreshUsage()
    expect(reading().windows).toEqual([])
    expect(s.close()).toEqual([])
    s.store.setTools(['claude'], []); s.agents.removeAccount(id); s.open()
    probe.mockResolvedValueOnce(window(100)).mockResolvedValueOnce('claude-signed-out')
    await s.agents.refreshUsage(); await s.agents.refreshUsage()
    expect(s.close()).toEqual([])
    // A newer reading between the panel closing and the notices wins.
    s.open(); s.store.warn('a', 'Work', 'codex', window(95)); s.hub.set({ phase: 'idle' }); s.store.warn('a', 'Work', 'codex', window(10))
    expect(s.close()).toEqual([])
  } finally { s.stop() }
})

it('honors a pause with any error, also when the accounts change during the request', async () => {
  const s = limitsSetup()
  const fetcher = vi.fn(async () => { s.agents.accountsChanged(); return new Response('', { status: 503, headers: { 'Retry-After': '1800' } }) })
  vi.stubGlobal('fetch', fetcher)
  try {
    await s.agents.accounts.add('opencode', 'Work', 'test-one')
    await s.agents.refreshUsage()
    expect(s.hub.state.agents.accounts).toMatchObject([{ label: 'Work', failed: true, windows: [] }])
    await s.agents.refreshUsage()
    expect(fetcher).toHaveBeenCalledTimes(1)
  } finally { s.stop() }
})

it('drops the failure once everything shown is current, and dates a repeated reading asked by hand', async () => {
  vi.useFakeTimers({ now: 1000 * HOUR })
  const s = limitsSetup(), start = Date.now(), window = { label: '5 hours', usedPercent: 50, resetsAt: start + 281 * 60000 }
  const other = { ...window, group: 'Other', resetsAt: start + 180000 }, probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue([window])
  try {
    s.store.setTools(['codex'], [])
    await s.agents.refreshUsage()
    vi.setSystemTime(start + 120000)
    await s.agents.refreshUsage()
    expect(s.hub.state.agents.usage.codex![0]!.readAt).toBe(start + 120000)
    s.store.setUsage('codex', [window, other], start + 121000)
    probe.mockResolvedValueOnce(null)
    vi.setSystemTime(start + 130000)
    await s.agents.refreshUsage()
    s.store.setUsage('codex', [window], start + 140000, false, true)
    expect(s.hub.state.agents.staleUsage.codex).toBe(start + 121000)
    s.store.sweep(start + 181000) // The old one has reset.
    expect(s.hub.state.agents.staleUsage.codex).toBeUndefined()
    expect(s.hub.state.agents.notes.codex).not.toContain('Limits unavailable')
  } finally { s.stop() }
})

it('remembers a recovery only the CLI saw, even when the high reading was never told', () => {
  const start = Date.now(), reading = (usedPercent: number) => [{ label: 'Weekly', usedPercent }]
  const run = (act: (s: ReturnType<typeof limitsSetup>) => void) => { const s = limitsSetup(); try { act(s); return s.close() } finally { s.stop() } }
  expect(run(s => { s.open(); s.store.setUsage('codex', reading(95), start - 900, false, true); s.store.setUsage('codex', reading(12), start - 800) })).toEqual([])
  expect(run(s => s.store.setUsage('codex', reading(95), start - 900, false, true))).toEqual([])
  expect(run(s => { s.open(); s.store.setUsage('codex', reading(98), start - 700, false, true); s.store.setUsage('codex', reading(85), start - 600) })).toEqual([])
  // The same numbers as the old log line, read later, are news.
  expect(run(s => { for (const at of [700, 500]) s.store.setUsage('codex', reading(98), start - at, false, true) })).toEqual(['Codex · 98% used'])
})

it('checks the login before any waiting notice, and drops what an extra account no longer has', async () => {
  const s = limitsSetup(), profile = join(folder, 'profile'), auth = join(profile, 'auth.json')
  const probe = vi.spyOn(processes, 'fetchUsage'), window = (usedPercent: number, group?: string) => ({ label: 'Weekly', usedPercent, group })
  const collapse = async () => { s.hub.set({ phase: 'idle' }); s.agents.setVisible(false); s.store.applyBatch([]); await new Promise(done => setImmediate(done)); return s.posted.splice(0) }
  try {
    mkdirSync(profile); writeFileSync(auth, '1')
    await s.agents.accounts.add('codex', 'Work', profile)
    s.open()
    probe.mockResolvedValueOnce([window(15), window(100, 'Other')]).mockResolvedValueOnce([window(16)])
    await s.agents.refreshUsage(); await s.agents.refreshUsage()
    expect(await collapse()).toEqual([])
    s.open(); probe.mockResolvedValueOnce([window(100)])
    await s.agents.refreshUsage(); utimesSync(auth, 1000, 1000)
    expect(await collapse()).toEqual([])
    // The login changes while the account waits for its turn.
    s.open(); probe.mockResolvedValueOnce({ windows: [window(100)], notes: ['123 credits left'] })
    await s.agents.refreshUsage()
    s.store.setTools(['claude', 'codex'], [])
    probe.mockImplementation(async (_provider, _folder, home) => { if (!home) utimesSync(auth, 2000, 2000); return home ? null : [window(1)] })
    await s.agents.refreshUsage()
    const reading = s.hub.state.agents.accounts![0]!
    expect(reading).toMatchObject({ failed: true, windows: [] })
    expect(reading.notes).toBeUndefined()
    expect(await collapse()).toEqual([])
  } finally { s.stop() }
})

it('keeps credits, old notices and failures out of a reading they do not belong to', async () => {
  const s = limitsSetup(), now = Date.now(), window = (usedPercent: number, group?: string) => ({ label: '5 hours', usedPercent, group })
  try {
    s.store.setTools(['codex'], []); s.open()
    s.store.setUsage('codex', [window(45), window(100, 'Other')], now - 1000); s.store.setNote('codex', ['123 credits left'])
    s.store.apply({ provider: 'codex', sessionID: 's', origin: 'passive', time: now, kind: { type: 'usage', windows: [window(10)], main: true, provisional: true } })
    expect(s.hub.state.agents.notes.codex).toEqual([])
    vi.spyOn(processes, 'fetchUsage').mockImplementationOnce(async () => { s.store.setUsage('codex', [window(11)], Date.now() + 1, false, true); return null })
    await s.agents.refreshUsage()
    expect(s.hub.state.agents.notes.codex).toEqual([])
    expect(s.hub.state.agents.staleUsage.codex).toBeUndefined()
    expect(s.close()).toEqual([])
  } finally { s.stop() }
})

it('names the account in its notice, and leaves 100% for a limit that is reached', () => {
  const hub = fakeHub(), posted: Omit<Notice, 'id'>[] = [], store = new AgentStore(hub, folder, n => posted.push(n), () => {}, () => {})
  try {
    hub.state.prefs.language = 'pt-BR'
    store.warn('a', 'Work', 'opencode', [{ label: 'Monthly', usedPercent: 99.6 }])
    store.setUsage('codex', [{ label: 'Weekly', usedPercent: 100 }], Date.now())
    store.warn('a', 'Work', 'opencode', [{ label: 'Monthly', usedPercent: 100 }])
    expect(posted).toMatchObject([{ kind: 'waiting', short: '99% usado', detail: 'Mês', account: { name: 'Work', used: '99%' } }, { kind: 'error', detail: '7 d' },
      { kind: 'error', account: { name: 'Work', used: '100%' } }])
    expect(posted[1]!.account).toBeUndefined()
    // Named like its tool, it is still not the main account.
    hub.state.prefs.language = 'en'
    store.warn('b', 'Cursor', 'cursor', [{ label: 'Monthly', usedPercent: 92 }])
    expect(posted[3]).toMatchObject({ detail: 'Month', account: { name: 'Cursor', used: '92%' } })
    expect([posted[1]!, posted[3]!].map(n => spoken(n as Notice))).toEqual(['Codex · Limite atingido, 7 d', 'Cursor · 92% used, Month'])
  } finally { store.stop() }
})

it('starts over when a provider is turned off and on', async () => {
  const s = limitsSetup(), probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue(null)
  vi.spyOn(processes, 'runningTools').mockResolvedValue(new Set())
  try {
    s.hub.state.prefs.agentPassive = false
    s.store.setTools(['codex'], []); s.open()
    s.agents.setVisible(true); s.agents.setLimitsVisible(true)
    await s.agents.refreshUsage(true); await s.agents.refreshUsage(true)
    expect(probe).toHaveBeenCalledTimes(1)
    const wanted = s.hub.state.prefs.agentProviders
    s.hub.state.prefs.agentProviders = []; s.agents.update()
    s.hub.state.prefs.agentProviders = wanted; s.agents.update()
    s.store.setTools(['codex'], [])
    await s.agents.refreshUsage(true)
    expect(probe).toHaveBeenCalledTimes(2)
  } finally { s.stop() }
})

it('takes back notices in line when they are muted or no longer true, and forgets a failure after a full reading', async () => {
  const s = limitsSetup(), now = Date.now(), window = (usedPercent: number) => [{ label: '5 hours', usedPercent, resetsAt: now + HOUR }]
  try {
    s.store.setUsage('codex', window(100), now - 5000)
    s.dismissed.length = 0
    s.store.setUsage('codex', window(92), now - 4000)
    expect(s.dismissed).toHaveLength(1)
    s.store.muteLimits()
    expect(s.dismissed).toHaveLength(2)
    s.store.markStale('codex', now - 3000)
    expect(s.hub.state.agents.staleUsage.codex).toBe(now - 4000)
    s.store.setUsage('codex', window(93), now - 2000); s.store.setNote('codex', ['1 credit left'])
    s.store.sweep(now + 2 * HOUR)
    expect(s.hub.state.agents.notes.codex).toEqual(['1 credit left'])
    // Closed, Antigravity keeps saying how to see its limits.
    s.store.setUsage('antigravity', [{ label: '5 hours', usedPercent: 5, resetsAt: now - 1000 }], now - 2000)
    s.store.setTools(['antigravity'], [])
    vi.spyOn(processes, 'fetchUsage').mockResolvedValueOnce(null)
    await s.agents.refreshUsage()
    s.store.sweep()
    expect(s.hub.state.agents.notes.antigravity).toEqual(['Open it to see limits'])
    // Turned off and on, an extra account is asked again too, but a pause still holds.
    const fetcher = vi.fn(async () => new Response('', { status: 500 }))
    vi.stubGlobal('fetch', fetcher)
    await s.agents.accounts.add('opencode', 'Work', 'test-one')
    const account = s.agents.accounts.list()[0]!
    await s.agents.accounts.refresh(account, () => true)
    expect(s.agents.accounts.due(account.id, Date.now())).toBe(false)
    s.agents.accounts.retry(account.id)
    expect(s.agents.accounts.due(account.id, Date.now())).toBe(true)
    fetcher.mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '60' } }))
    await s.agents.accounts.refresh(account, () => true)
    s.agents.accounts.retry(account.id)
    expect(s.agents.accounts.due(account.id, Date.now())).toBe(false)
  } finally { s.stop() }
})

it('remembers a failed check until a newer reading, also with nothing on screen', () => {
  const s = limitsSetup(), now = Date.now(), log = (at: number) => s.store.setUsage('codex', [{ label: '5 hours', usedPercent: 25, resetsAt: now + HOUR }], at, false, true)
  const fail = () => { s.store.markStale('codex', now); s.store.setNote('codex', ['Limits unavailable']) }
  try {
    fail(); log(now - 1000) // Written before the failure, read after it.
    expect(s.hub.state.agents.staleUsage.codex).toBe(now - 1000)
    log(now + 1000)
    expect(s.hub.state.agents.staleUsage.codex).toBeUndefined()
    expect(s.hub.state.agents.notes.codex).toEqual([])
    s.store.removeAll('codex')
    fail(); log(now + 1000)
    expect(s.hub.state.agents.notes.codex).toEqual([])
    // The old reading expires, and the next one is current.
    s.store.markStale('codex', now + 2000)
    s.store.sweep(now + 2 * HOUR)
    expect(s.hub.state.agents.notes.codex).toEqual(['Limits unavailable'])
    log(now + 3000)
    expect(s.hub.state.agents.notes.codex).toEqual([])
  } finally { s.stop() }
})

it('looks at the login once for many logged readings, and not at all with usage off', () => {
  const s = limitsSetup(), agents = s.agents as unknown as { checkLogin(p: string): number; monitor: { receive(events: unknown[]): void } }
  try {
    const check = vi.spyOn(agents, 'checkLogin'), now = Date.now()
    const events = Array.from({ length: 50 }, (_, i) => ({ provider: 'codex', sessionID: 's', origin: 'passive', time: now + i, kind: { type: 'usage', windows: [{ label: 'Weekly', usedPercent: 5 }], main: true, startedAt: now } }))
    agents.monitor.receive(events)
    expect(check).toHaveBeenCalledTimes(1)
    s.hub.state.prefs.agentUsage = false
    agents.monitor.receive(events)
    expect(check).toHaveBeenCalledTimes(1)
  } finally { s.stop() }
})
