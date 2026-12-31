import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { safeStorage } from 'electron'
import { Accounts, subscriptionUsage, subscriptionWindows } from '../src/main/agents/accounts'
import { transcriptEvents } from '../src/main/agents/claude'
import { AgentStore, USAGE_TTL } from '../src/main/agents/store'
import { AgentService } from '../src/main/agents/service'
import * as processes from '../src/main/agents/processes'
import { Widgets } from '../src/main/widgets'
import { fakeHub } from './helpers'

vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: vi.fn(() => true), getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptStringAsync: async (s: string) => Buffer.from(s), decryptStringAsync: async (b: Buffer) => ({ result: b.toString() })
} }))
let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'knotch-accounts-')) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); rmSync(folder, { recursive: true, force: true }) })

it('keeps independent Go accounts, avoids duplicate keys and never publishes keys', async () => {
  const accounts = new Accounts(folder)
  expect(await accounts.add('opencode', 'Personal', 'test-one')).toBeUndefined()
  expect(await accounts.add('opencode', 'Work', 'test-two')).toBeUndefined()
  expect(await accounts.add('opencode', 'Duplicate', 'test-one')).toBeTruthy()
  expect(readFileSync(join(folder, 'subscriptions.json'), 'utf8')).not.toContain('test-one')
  const restored = new Accounts(folder)
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const percent = new Headers(init.headers).get('authorization') === 'Bearer test-one' ? 10 : 80
    return Response.json({ usage: { rolling: { percent, resetsAt: '2099-01-01T00:00:00Z' } } })
  })
  vi.stubGlobal('fetch', fetcher)
  for (const row of restored.list()) await restored.refresh(row, () => true)
  const readings = restored.readings(['opencode'])
  expect(readings.map(a => a.windows[0]?.usedPercent)).toEqual([10, 80])
  expect(JSON.stringify(readings)).not.toContain('test-one')
  expect(restored.readings(['claude'])).toEqual([])
  const first = readings[0]!
  expect(restored.due(first.id, first.checkedAt! + USAGE_TTL - 1)).toBe(false)
  expect(restored.due(first.id, first.checkedAt! + USAGE_TTL)).toBe(true)
  fetcher.mockResolvedValueOnce(new Response('', { status: 429 }))
  await restored.refresh(restored.list()[0]!, () => true)
  expect(restored.readings(['opencode'])[0]).toMatchObject({ failed: true, windows: first.windows })
  restored.remove(first.id)
  expect(new Accounts(folder).list().map(a => a.label)).toEqual(['Work'])
})

it('requires secure storage and a distinct CLI profile', async () => {
  const accounts = new Accounts(folder)
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValueOnce(false)
  expect(await accounts.add('cursor', 'Work', 'test-key')).toBe('Secure storage unavailable')
  const path = join(folder, 'cli')
  mkdirSync(path)
  await accounts.add('codex', 'Work', path)
  expect(await accounts.add('codex', 'Work 2', path)).toBe('Account already connected')
  expect(JSON.stringify(accounts.list())).not.toContain(path)
  const probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue([{ label: 'Weekly', usedPercent: 3 }])
  await accounts.refresh(accounts.list()[0]!, () => true)
  expect(probe).toHaveBeenCalledWith('codex', folder, expect.stringContaining('knotch-accounts-'))
  writeFileSync(join(path, 'auth.json'), '{}')
  expect(accounts.invalidateChangedProfiles()).toEqual([accounts.list()[0]!.id])
  expect(accounts.readings(['codex'])[0]?.windows).toEqual([])
})

it('uses the exchanged Cursor token only for the fixed dashboard RPC', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ accessToken: 'session' }))
    .mockResolvedValueOnce(Response.json({ billingCycleEnd: '1893456000000', planUsage: { totalPercentUsed: 14, apiPercentUsed: 101 } }))
  vi.stubGlobal('fetch', fetcher)
  const windows = await subscriptionUsage('cursor', 'fake-key')
  expect(windows.map(w => w.usedPercent)).toEqual([14, 100])
  expect(windows[0]?.resetsAt).toBe(1893456000000)
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://api2.cursor.sh/auth/exchange_user_api_key')
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer session' } })
  expect(subscriptionWindows('cursor', { planUsage: { totalPercentUsed: 'bad' } })).toEqual([])
})

it('never probes a hidden panel or history and reuses visible readings', async () => {
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  const agents = new AgentService(hub, store, folder, () => '')
  const probe = vi.spyOn(processes, 'fetchUsage').mockResolvedValue([{ label: 'Weekly', usedPercent: 20 }])
  try {
    store.setTools(['codex'], [])
    await agents.refreshUsage(true)
    hub.set({ phase: 'expanded' })
    agents.setVisible(true)
    await agents.refreshUsage(true)
    expect(probe).not.toHaveBeenCalled()
    agents.setLimitsVisible(true)
    await agents.refreshUsage(true)
    await agents.refreshUsage(true)
    expect(probe).toHaveBeenCalledTimes(1)
    await agents.refreshUsage()
    expect(probe).toHaveBeenCalledTimes(2)
    agents.setSleeping(true)
    await agents.refreshUsage()
    expect(probe).toHaveBeenCalledTimes(2)
  } finally { agents.stop(); store.stop() }
})

it('merges partial Claude usage without renewing the other windows', () => {
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  try {
    store.setUsage('claude', [{ label: 'Weekly', usedPercent: 52 }], Date.now() - USAGE_TTL)
    store.applyBatch(transcriptEvents(JSON.stringify({ type: 'rate_limit_event', timestamp: new Date().toISOString(),
      rate_limit_info: { rate_limit_type: 'five_hour', utilization: 0.25 } }), 'sample'))
    expect(hub.state.agents.usage.claude?.map(w => w.usedPercent)).toEqual([25, 52])
    expect(store.hasRecentUsage('claude')).toBe(false)
  } finally { store.stop() }
})

it('keeps newer partial data while accepting the rest of a full reading', () => {
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  try {
    const now = Date.now()
    store.setUsage('claude', [{ label: '5 hours', usedPercent: 31 }], now + 5, true)
    store.setUsage('claude', [{ label: '5 hours', usedPercent: 10 }, { label: 'Weekly', usedPercent: 20 }], now)
    expect(store.hasRecentUsage('claude', now + 10)).toBe(true)
    expect(hub.state.agents.usage.claude).toEqual(expect.arrayContaining([
      { label: '5 hours', usedPercent: 31, readAt: now + 5 }, { label: 'Weekly', usedPercent: 20, readAt: now }
    ]))
  } finally { store.stop() }
})

it('removes only matching key entries even when history is disabled', () => {
  const hub = fakeHub(), path = join(folder, 'clipboard.json')
  hub.state.prefs.agentsOnly = true
  writeFileSync(path, JSON.stringify([{ text: ' example-key ', favorite: true }, { text: 'keep me' }]))
  const widgets = new Widgets(hub, folder, folder, () => {}, () => {}, () => {})
  try {
    widgets.forgetKey('example-key')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([{ text: 'keep me' }])
    expect(hub.state.widgets?.clips).toEqual([])
  } finally { widgets.stop() }
})

it('pauses running clocks in Agents only and restores their remaining time', () => {
  vi.useFakeTimers()
  const hub = fakeHub()
  hub.state.prefs.tabs = ['agents', 'time']
  const ring = vi.fn()
  const widgets = new Widgets(hub, folder, folder, ring, () => {}, () => {})
  try {
    widgets.handle({ kind: 'timer.start', minutes: 1 })
    vi.advanceTimersByTime(10000)
    hub.state.prefs.agentsOnly = true
    widgets.update()
    vi.advanceTimersByTime(100000)
    expect(ring).not.toHaveBeenCalled()
    hub.state.prefs.agentsOnly = false
    widgets.update()
    vi.advanceTimersByTime(50000)
    expect(ring).toHaveBeenCalledTimes(1)
  } finally { widgets.stop(); vi.useRealTimers() }
})
