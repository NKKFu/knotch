import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ADAPTERS } from '../src/main/agents/adapters'
import { AntigravityWatcher } from '../src/main/agents/antigravity'
import { AntigravityCloud, cloudEnded, type CloudChats } from '../src/main/agents/antigravity-cloud'
import { CodexWatcher } from '../src/main/agents/codex'
import * as owners from '../src/main/agents/owners'
import { hookEvents, transcriptEvents } from '../src/main/agents/claude'
import { cleaned, merged, setPlugin } from '../src/main/agents/hooks'
import { AgentStore } from '../src/main/agents/store'
import * as processes from '../src/main/agents/processes'
import type { HookMessage, Reply } from '../src/main/agents/server'
import { AgentService } from '../src/main/agents/service'
import { Hub, settingsPatch } from '../src/main/hub'
import { merge, PrefsFile } from '../src/main/prefs'
import type { StatePatch } from '../src/shared/types'
import { applyPatch, applyWidgets } from '../src/shared/updates'
import { emptyWidgets, type MediaSource } from '../src/shared/widgets'
import { fakeHub } from './helpers'

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'knotch-lifecycle-')) })
afterEach(() => { vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })

it('delivers a phase change before the next event-loop turn, including pending data once', async () => {
  const hub = new Hub(fakeHub().state), patches: StatePatch[] = []
  hub.onPatch(patch => patches.push(patch))
  hub.set({ agents: { ...hub.state.agents, fetchingUsage: true } })
  hub.set({ phase: 'expanded' })
  await Promise.resolve()
  expect(patches).toEqual([{ agents: { fetchingUsage: true }, phase: 'expanded' }])
  await tick()
  expect(patches).toHaveLength(1)
})

it('skips maintenance and tool launches on brief opens', () => {
  vi.useFakeTimers()
  const hub = fakeHub()
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  const sweep = vi.spyOn(store, 'sweep')
  const agents = new AgentService(hub, store, folder, () => '')
  try {
    hub.set({ phase: 'expanded' })
    agents.setVisible(true)
    vi.advanceTimersByTime(450)
    expect(sweep).not.toHaveBeenCalled()
    hub.set({ phase: 'idle' })
    agents.setVisible(false)
    vi.advanceTimersByTime(10000)
    expect(sweep).not.toHaveBeenCalled()
  } finally { agents.stop(); store.stop() }
})

it('reuses current log limits, except after expiration or reset', async () => {
  const hub = fakeHub(), now = Date.now()
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  const agents = new AgentService(hub, store, folder, () => '')
  try {
    store.setTools(['codex'], [])
    store.setUsage('codex', [{ label: 'Weekly', usedPercent: 25, resetsAt: now + 60000 }], now)
    expect(store.hasRecentUsage('codex', now + 30000)).toBe(true)
    expect(store.hasRecentUsage('codex', now + 60000)).toBe(false)
    store.setUsage('codex', [{ label: 'Weekly', usedPercent: 26 }], now)
    expect(store.hasRecentUsage('codex', now + 180000)).toBe(true)
    expect(store.hasRecentUsage('codex', now + 300000)).toBe(false)
    const fetching = vi.spyOn(store, 'setFetching')
    await agents.refreshUsage(true)
    expect(fetching).not.toHaveBeenCalled()
  } finally { agents.stop(); store.stop() }
})

it('coalesces changes without transferring history, unrelated fields or private approvals to settings', async () => {
  const hub = new Hub(fakeHub().state), patches: StatePatch[] = []
  const stop = hub.onPatch(patch => patches.push(patch))
  hub.set({ agents: { ...hub.state.agents, fetchingUsage: true } })
  hub.set({ agents: { ...hub.state.agents, problem: 'offline' }, phase: 'live' })
  await tick()
  expect(patches).toEqual([{ agents: { fetchingUsage: true, problem: 'offline' }, phase: 'live' }])
  expect(settingsPatch(patches[0]!)).toEqual({ agents: { problem: 'offline' } })
  expect(settingsPatch({ agents: { sessions: [], pending: [], history: [] }, notice: null })).toEqual({ historyCount: 0, pendingCount: 0 })
  hub.set({ agents: { ...hub.state.agents } })
  await tick()
  expect(patches).toHaveLength(1)
  stop()
})

it('replays coalesced row updates against the last delivered list and handles reordering and replacement', async () => {
  const hub = new Hub(fakeHub().state), patches: StatePatch[] = []
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  let view = structuredClone(hub.state)
  hub.onPatch(patch => {
    patches.push(patch)
    view = { ...view, ...applyPatch(view.agents, structuredClone(patch)) }
  })
  const now = Date.now(), session = (sessionID: string) => ({ sessionID, provider: 'codex', time: now, origin: 'hook' } as const)
  try {
    store.applyBatch(['b', 'a', 'c', 'd'].map(id => ({ ...session(id), kind: { type: 'turnStarted' } })))
    await tick()
    const [first, second] = view.agents.sessions
    store.apply({ ...session('c'), kind: { type: 'toolStarted', name: 'Read' } })
    store.apply({ ...session('d'), kind: { type: 'toolStarted', name: 'Edit' } })
    store.apply({ ...session('c'), kind: { type: 'toolFinished' } })
    hub.set({ phase: 'expanded' })
    await tick()
    expect(patches).toHaveLength(2)
    expect(patches[1]!.sessionChanges?.map(([index]) => index)).toEqual([2, 3])
    expect(patches[1]!.agents).toBeUndefined()
    expect(settingsPatch(patches[1]!)).toEqual({})
    expect(view).toStrictEqual(hub.state)
    expect(view.agents.sessions[0]).toBe(first)
    expect(view.agents.sessions[1]).toBe(second)
    store.apply({ ...session('d'), kind: { type: 'waiting' } })
    await tick()
    expect(patches[2]!.agents?.sessions?.[0]?.id).toBe('codex:d')
    expect(view).toStrictEqual(hub.state)
    const reordered = view.agents
    store.applyBatch([{ ...session('b'), kind: { type: 'sessionEnded' } },
      { ...session('e'), kind: { type: 'turnStarted' } }])
    await tick()
    expect(patches[3]!.agents?.sessions?.map(s => s.sessionID)).toEqual(['d', 'a', 'c', 'e'])
    expect(view).toStrictEqual(hub.state)
    expect(applyPatch(reordered, patches[1]!).agents?.sessions).toEqual(reordered.sessions)
    store.removeAll('codex')
    await tick()
    expect(view.agents.sessions).toEqual([])
    expect(view).toStrictEqual(hub.state)
  } finally { store.stop() }
})

it('sends covers and icons once, and gives them back to every later state of the same app', async () => {
  const hub = new Hub({ ...fakeHub().state, widgets: emptyWidgets() }), sizes: number[] = []
  let view = structuredClone(hub.state)
  hub.onPatch(({ widgets, ...patch }) => {
    const sent = structuredClone(widgets)
    sizes.push(JSON.stringify(sent).length)
    view = { ...view, ...applyPatch(view.agents, patch), ...(sent && { widgets: applyWidgets(view.widgets!, sent) }) }
  })
  const source = (id: string, more: Partial<MediaSource> = {}): MediaSource => ({ id, app: id, bundle: id, elected: true, control: true, skips: true, title: 'T', artist: '', album: '', playing: true, duration: 60, elapsed: 0, at: 1, rate: 1, ...more })
  const show = async (...sources: MediaSource[]) => {
    hub.set({ widgets: { ...hub.state.widgets!, media: { available: true, sources, main: sources[0]?.id } } })
    await tick()
    expect(view.widgets).toEqual(hub.state.widgets)
    return sizes.at(-1)!
  }
  const cover = 'data:image/jpeg;base64,' + 'a'.repeat(200_000), other = cover.replace('aaa', 'bbb'), icon = 'data:image/png;base64,' + 'i'.repeat(20_000)
  expect(await show(source('a', { artwork: cover }))).toBeGreaterThan(200_000)
  expect(await show(source('a', { artwork: cover, icon }))).toBeLessThan(21_000)
  expect(await show(source('a', { artwork: cover, icon, playing: false }))).toBeLessThan(500)
  expect(await show(source('b', { artwork: cover }), source('a', { artwork: cover, icon }))).toBeGreaterThan(200_000)
  expect(await show(source('a', { artwork: other, icon }), source('b'))).toBeGreaterThan(200_000)
  await show()
  expect(await show(source('a', { artwork: other }))).toBeGreaterThan(200_000)
  // Two changes in one delivery: compared to what the window has, not to the one in between.
  hub.set({ widgets: { ...hub.state.widgets!, media: { available: true, sources: [] } } })
  expect(await show(source('a', { artwork: other, playing: false }))).toBeLessThan(500)
})

it('looks for the process of a session once, however many tools the agent calls meanwhile', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  const agents = new AgentService(hub, store, folder, () => '') as unknown as { receive(m: HookMessage, reply: Reply): void; stop(): void }
  const search = vi.spyOn(processes, 'agentPid').mockResolvedValue(undefined)
  const call = async () => {
    agents.receive({ provider: 'claude', ppid: 50, payload: { hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash' } } as unknown as HookMessage, { send() {}, onHangup() {} } as unknown as Reply)
    await tick()
  }
  try {
    for (let i = 0; i < 20; i++) await call()
    expect(search).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 5001)
    search.mockResolvedValue(77)
    await call()
    expect(search).toHaveBeenCalledTimes(2)
    expect(store.get('claude:s')?.pid).toBe(77)
    vi.setSystemTime(Date.now() + 60000)
    await call()
    expect(search).toHaveBeenCalledTimes(2)
  } finally { search.mockRestore(); agents.stop(); store.stop() }
})

it('skips repeated metadata and usage readings while updating freshness and accepting a new owner', async () => {
  const hub = new Hub(fakeHub().state), patches: StatePatch[] = []
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  const time = Date.now(), base = { sessionID: 's', provider: 'codex', time, origin: 'passive' } as const
  const update = (at: number, log = false) => {
    store.apply({ ...base, kind: { type: 'info', title: 'Example' } })
    store.apply({ ...base, kind: { type: 'context', percent: 10 } })
    store.setUsage('codex', [{ label: 'Weekly', usedPercent: 25 }], at, false, log)
    store.setNote('codex', ['Ready'])
  }
  try {
    store.apply({ ...base, kind: { type: 'turnStarted' } })
    update(time)
    await tick()
    hub.onPatch(patch => patches.push(patch))
    update(time + 90000, true)
    store.setUsage('codex', [{ label: 'Weekly', usedPercent: 10 }], time + 1)
    await tick()
    expect(patches).toHaveLength(0)
    expect(store.hasRecentUsage('codex', time + 200000)).toBe(true)
    store.apply({ ...base, pid: 123, kind: { type: 'info' } })
    store.setUsage('codex', [{ label: 'Weekly', group: 'New', usedPercent: 25 }], time + 90001)
    await tick()
    expect(patches[0]?.agents).toMatchObject({ sessions: [{ pid: 123 }], usage: { codex: [{ group: 'New' }] } })
  } finally { store.stop() }
})

it('publishes one sorted list for a batch, none on an idle sweep, and resumes passive tracking on disconnect', async () => {
  const hub = new Hub(fakeHub().state), patches: StatePatch[] = []
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  hub.onPatch(patch => patches.push(patch))
  const base = { provider: 'claude', sessionID: 'one', time: Date.now(), origin: 'hook' } as const
  try {
    store.applyBatch([{ ...base, kind: { type: 'turnStarted' } }, { ...base, sessionID: 'two', kind: { type: 'waiting' } }])
    await tick()
    expect(patches).toHaveLength(1)
    expect(Object.keys(patches[0]!.agents!)).toEqual(['sessions'])
    expect(hub.state.agents.sessions.map(s => s.sessionID)).toEqual(['two', 'one'])
    store.sweep()
    await tick()
    expect(patches).toHaveLength(1)
    store.disconnect('claude')
    store.apply({ ...base, origin: 'passive', kind: { type: 'turnFinished' } })
    expect(store.get('claude:one')?.status).toBe('done')
  } finally { store.stop() }
})

it('ignores invalid settings, deduplicates providers and flushes the last slider value at shutdown', () => {
  vi.useFakeTimers()
  const file = new PrefsFile(folder), base = file.load('linux')
  const next = merge(base, { motion: 'bad', trigger: 'bad', agentProviders: ['codex', 'codex', 'other'], expandedWidth: 601 })
  expect(next).toMatchObject({ motion: base.motion, trigger: base.trigger, agentProviders: ['codex'] })
  file.schedule(base)
  file.schedule(next)
  expect(existsSync(join(folder, 'preferences.json'))).toBe(false)
  file.flush()
  expect(file.load('linux')).toEqual(next)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps malformed event groups and another program’s configuration intact', () => {
  const owned = { 'knotch-desktop': { Stop: [{ command: 'mine' }] } }
  expect(() => merged('antigravity', owned)).toThrow(/kept/)
  expect(() => cleaned('antigravity', owned)).toThrow(/kept/)
  expect(() => merged('claude', { hooks: [] })).toThrow(/kept/)
  expect(() => merged('codex', { hooks: { Stop: { command: 'mine' } } })).toThrow(/kept/)
  const file = join(folder, 'plugin.js'), other = '// mentioning app.knotch.desktop.bridge in another file'
  writeFileSync(file, other)
  expect(() => setPlugin(file, true)).toThrow(/kept/)
  expect(readFileSync(file, 'utf8')).toBe(other)
})

it('leaves a request with no actionable input in the original tool', () => {
  for (const tool_input of [undefined, {}, [], { command: '  ' }]) {
    expect(ADAPTERS.codex.asks!({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input })).toBeNull()
  }
})

it('ignores invalid transcript blocks without losing the next valid event', () => {
  const message = { content: [null, { type: 'tool_use', name: 'Read', input: { path: '/tmp/example' } }] }
  const line = JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message })
  expect(transcriptEvents(line, 'one').map(e => e.kind.type)).toEqual(['toolStarted'])
})

it('does not repeat a permission prompt as a public notification', () => {
  const events = hookEvents({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Approve echo private text?' })
  expect(events).toEqual([{ type: 'waiting', reason: 'Needs your permission' }])
})

const header = JSON.stringify({ type: 'session_meta', payload: { id: 'one', cwd: '/project' } }) + '\n'
const event = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type } }) + '\n'

it('detects a session created while the worker was starting and does not replay a split line', async () => {
  const path = join(folder, 'rollout-one.jsonl'), seen: string[] = []
  const watcher = new CodexWatcher(folder, e => { if (e.kind.type !== 'info') seen.push(e.kind.type) }, Date.now() - 1000)
  const complete = event('task_complete')
  try {
    writeFileSync(path, header + event('task_started') + complete.slice(0, 9))
    await watcher.start()
    expect(seen).toEqual(['turnStarted'])
    appendFileSync(path, complete.slice(9))
    await vi.waitFor(() => expect(seen).toEqual(['turnStarted', 'turnFinished']), { timeout: 3000 })
    appendFileSync(path, event('turn_aborted'))
    await vi.waitFor(() => expect(seen).toEqual(['turnStarted', 'turnFinished', 'interrupted']), { timeout: 3000 })
  } finally { watcher.stop() }
}, 12000)

it('finds logs when the sessions directory is created after startup, including incomplete headers', async () => {
  const sessions = join(folder, 'sessions'), path = join(sessions, 'rollout-test.jsonl')
  const seen: string[] = []
  const watcher = new CodexWatcher(sessions, e => seen.push(e.kind.type))
  try {
    await watcher.start()
    mkdirSync(sessions)
    writeFileSync(path, header.slice(0, 15))
    await new Promise(resolve => setTimeout(resolve, 3250))
    expect(seen).toEqual([])
    appendFileSync(path, header.slice(15) + event('task_started'))
    await vi.waitFor(() => expect(seen).toContain('turnStarted'), { timeout: 3000 })
  } finally { watcher.stop() }
}, 10000)

it.runIf(process.platform !== 'win32')('looks up new log owners together without delaying activity or posting after stop', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const sessions = join(folder, 'later'), seen: string[] = []
  let reply!: (owners: Map<string, number>) => void
  const lookup = vi.spyOn(owners, 'ownersOf').mockImplementation(() => new Promise(resolve => { reply = resolve }))
  const watcher = new CodexWatcher(sessions, e => seen.push(e.kind.type))
  try {
    await watcher.start()
    mkdirSync(sessions)
    const paths = ['a', 'b', 'c'].map(id => {
      const path = join(sessions, id + '.jsonl')
      writeFileSync(path, header.replace('one', id) + event('task_started'))
      return path
    })
    vi.advanceTimersByTime(3000)
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce())
    expect(lookup.mock.calls[0]![0].sort()).toEqual(paths)
    expect(seen).toEqual(['turnStarted', 'turnStarted', 'turnStarted'])
    watcher.stop()
    reply(new Map(paths.map(path => [path, 123])))
    await tick()
    expect(seen).toHaveLength(3)
  } finally { watcher.stop(); lookup.mockRestore() }
})

it.runIf(process.platform !== 'win32')('asks known apps first, and searches every process less and less for files nobody owns', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const root = join(folder, 'antigravity/presence')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'old.lock'), '')
  const all: number[] = [], start = Date.now()
  let found: Map<string, number> | null = new Map()
  const search = vi.spyOn(owners, 'searchOwners').mockImplementation(async (_paths, among = []) => { if (!among.length) all.push((Date.now() - start) / 1000); return found })
  const seen: string[] = [], watcher = new AntigravityWatcher(folder, e => seen.push(e.sessionID + ' ' + e.kind.type)), inner = watcher as unknown as { roots: string[]; presence(): Promise<void> }
  try {
    inner.roots = [join(folder, 'antigravity')]
    for (let s = 0; s <= 600; s += 3) { vi.setSystemTime(start + s * 1000); await inner.presence() }
    expect(all.length).toBeLessThan(7)
    // A new file is looked up at once.
    const path = join(root, 'new.lock')
    writeFileSync(path, ''); all.length = 0; found = new Map([[path, 42]])
    await inner.presence()
    expect(all).toHaveLength(1)
    expect(seen).toEqual(['new sessionStarted'])
    // Once known apps had every file, one that goes to an unknown app is looked for at once.
    rmSync(join(root, 'old.lock')); await inner.presence(); all.length = 0
    search.mockImplementation(async (_paths, among = []) => { if (among.length) return new Map(); all.push(1); return new Map([[path, 43]]) })
    await inner.presence()
    expect(all).toHaveLength(1)
    expect(seen).toEqual(['new sessionStarted'])
    search.mockImplementation(async () => found)
    // A search that failed says nothing about who left.
    found = null
    await inner.presence()
    expect(seen).toHaveLength(1)
    found = new Map()
    await inner.presence()
    expect(seen.at(-1)).toBe('new sessionEnded')
  } finally { watcher.stop(); search.mockRestore() }
})

it('takes a cloud conversation out and back without ending it, and moves it to the server that shows it', () => {
  vi.useFakeTimers({ now: Date.now() })
  let noise = 0
  const hub = fakeHub(), store = new AgentStore(hub, folder, () => { noise++ }, () => {}, () => {}), chats: CloudChats = new Map()
  const connect = () => { const cloud = new AntigravityCloud(folder, e => store.apply(e), 1000, chats) as unknown as { receive(m: object, s: object, first: boolean): boolean }; return (updates: object, pid: number) => cloud.receive(updates, { pid, port: 1, key: '' }, true) }
  const changed = new Date(Date.now() - 9000).toISOString()
  const list = { updates: { a: { status: 'CASCADE_RUN_STATUS_IDLE', cloud: true, lastModifiedTime: changed, lastUserInputTime: changed, waitingSteps: [{ step: {} }], annotations: { title: 'Fix it' } } } }
  const row = () => store.get('antigravity:a')
  try {
    connect()(list, process.pid)
    expect(row()).toMatchObject({ status: 'waiting', pid: process.pid })
    // Agents only turned on and off.
    store.apply(cloudEnded('a', true)); chats.clear()
    expect(row()).toBeUndefined()
    connect()(list, process.pid)
    expect(row()?.status).toBe('waiting')
    noise = 1
    // The app opened again while the computer slept.
    connect()(list, process.ppid)
    expect(row()?.pid).toBe(process.ppid)
    store.sweep()
    expect(row()?.status).toBe('waiting')
    // Told again as it was, it makes no noise.
    expect(noise).toBe(1)
    // The question became a request for permission meanwhile.
    const step = { step: { requestedInteraction: { permission: {} } } }
    connect()({ updates: { a: { ...list.updates.a, waitingSteps: [step] } } }, process.ppid)
    expect(row()?.activity).toBe('Needs your permission')
    // More empty messages do not put off the end.
    const send = connect()
    send({}, process.ppid)
    expect(row()).toBeDefined()
    vi.advanceTimersByTime(600)
    send({}, process.ppid)
    vi.advanceTimersByTime(400)
    expect(row()).toBeUndefined()
    connect()(list, process.ppid)
    expect(row()?.status).toBe('waiting')
    connect()({ updates: { b: { status: 'CASCADE_RUN_STATUS_IDLE', cloud: true } } }, process.ppid)
    expect(row()).toBeUndefined()
    // Detection turned off.
    connect()({ updates: { c: list.updates.a } }, process.ppid)
    store.loseCloud('antigravity')
    expect(store.get('antigravity:c')).toBeUndefined()
  } finally { store.stop() }
})
