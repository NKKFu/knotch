import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Accounts, retryAfter, retryDelay } from '../src/main/agents/accounts'
import { parseCodexExtras, parseCodexUsage } from '../src/main/agents/codex'
import { LimitAlerts } from '../src/main/agents/limits'
import * as processes from '../src/main/agents/processes'
import { AgentService } from '../src/main/agents/service'
import { AgentStore, USAGE_TTL } from '../src/main/agents/store'
import { runsOutAt } from '../src/shared/format'
import { translate } from '../src/shared/locale'
import type { Notice } from '../src/shared/types'
import { fakeHub } from './helpers'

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
  expect(at('Monthly', 90, HOUR)).toBeUndefined()
  expect(at('1 hour', 50, 2 * HOUR)).toBeUndefined() // The label cannot be right.
  expect(runsOutAt({ label: 'Weekly', usedPercent: 90 }, 0)).toBeUndefined()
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
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {}), now = Date.now()
  try {
    store.setUsage('codex', windows, now)
    store.setUsage('codex', [{ label: '5 hours', usedPercent: 8 }], now + USAGE_TTL, false, true)
    expect(hub.state.agents.usage.codex?.map(w => w.usedPercent)).toEqual([8, 40, 5])
    expect(store.hasRecentUsage('codex', now + USAGE_TTL)).toBe(false) // The models still have to be asked.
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
