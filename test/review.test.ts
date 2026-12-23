import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ADAPTERS } from '../src/main/agents/adapters'
import { AntigravityWatcher } from '../src/main/agents/antigravity'
import { AgentStore } from '../src/main/agents/store'
import type { Decision, Notice } from '../src/shared/types'
import { fakeHub } from './helpers'

let folder: string
beforeEach(() => {
  vi.useFakeTimers()
  folder = mkdtempSync(join(tmpdir(), 'knotch-review-'))
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

function start() {
  const hub = fakeHub()
  hub.state.prefs.agentShowCommands = false
  const notices: Omit<Notice, 'id'>[] = []
  const store = new AgentStore(hub, folder, n => notices.push(n), () => {}, () => {})
  const base = { provider: 'claude', sessionID: 's', origin: 'hook' } as const
  function ask(id: string, externalID?: string) {
    const payload = { hook_event_name: 'PermissionRequest', session_id: 's', tool_name: 'Bash', tool_input: { command: 'TOKEN=EXAMPLE_ONLY npm test' } }
    const answer = vi.fn<(decision: Decision) => void>()
    store.applyBatch(ADAPTERS.claude.events(payload).map(kind => ({ ...base, time: Date.now(), kind })), true)
    store.enqueue({ ...base, id, externalID, ...ADAPTERS.claude.asks!(payload)!, receivedAt: Date.now(), deadline: Date.now() + 60000 }, answer)
    return answer
  }
  return { store, hub, notices, base, ask }
}

it('keeps private command arguments out of automatic approval banners', () => {
  const { ask, notices } = start()
  ask('A')
  expect(notices).toHaveLength(1)
  expect(notices.map(n => n.detail).join(' ')).not.toContain('EXAMPLE_ONLY')
})

it('matches external answers independently and defers an expired click once', () => {
  const { ask, store, hub, base } = start()
  const a = ask('a', 'one'), b = ask('b', 'two')
  store.apply({ ...base, time: Date.now(), externalID: 'two', kind: { type: 'toolFinished' } })
  expect(b).toHaveBeenCalledWith('defer')
  expect(a).not.toHaveBeenCalled()
  expect(hub.state.agents.pending.map(r => r.id)).toEqual(['a'])
  expect(store.get('claude:s')?.status).toBe('waiting')
  vi.setSystemTime(Date.now() + 61000)
  store.decide('a', 'allow')
  store.decide('a', 'allow')
  expect(a).toHaveBeenCalledExactlyOnceWith('defer')
})

it('does not revive an ended session with a late tool notification', () => {
  const { store, base, ask } = start()
  const answer = ask('a')
  store.apply({ ...base, time: Date.now() + 10, kind: { type: 'sessionEnded' } })
  store.apply({ ...base, time: Date.now() + 5, kind: { type: 'toolFinished' } })
  expect(store.get('claude:s')).toBeUndefined()
  expect(answer).toHaveBeenCalledExactlyOnceWith('defer')
})

it('honors disabled usage tracking and shorter retention immediately', () => {
  const { store, hub, base } = start()
  hub.state.prefs.agentUsage = false
  store.apply({ ...base, time: Date.now(), kind: { type: 'usage', windows: [{ label: 'Weekly', usedPercent: 50 }] } })
  expect(hub.state.agents.usage).toEqual({})
  store.apply({ ...base, time: Date.now() - 1000, kind: { type: 'turnStarted' } })
  store.apply({ ...base, time: Date.now(), kind: { type: 'turnFinished' } })
  expect(hub.state.agents.history).toHaveLength(1)
  vi.setSystemTime(Date.now() + 2 * 86400000)
  hub.state.prefs.agentHistoryDays = 1
  store.pruneHistory()
  expect(hub.state.agents.history).toHaveLength(0)
})

it('keeps an independent second request pending when the first is answered', () => {
  const { ask, hub, store } = start()
  const first = ask('A'), second = ask('B')
  store.decide('A', 'allow')
  expect(first).toHaveBeenCalledWith('allow')
  expect.soft(second).not.toHaveBeenCalled()
  expect(hub.state.agents.pending.map(r => r.id)).toEqual(['B'])
})

it('ignores stale sessionEnd after the next turn starts', () => {
  const { store, base } = start()
  store.apply({ ...base, kind: { type: 'turnStarted' }, time: Date.now() })
  store.apply({ ...base, kind: { type: 'sessionEnded' }, time: Date.now() - 1000 })
  expect(store.get('claude:s')?.status).toBe('processing')
})

it('expires history on restart after the retention period', () => {
  const { store, base } = start()
  store.apply({ ...base, kind: { type: 'turnStarted' }, time: Date.now() - 2000 })
  store.apply({ ...base, kind: { type: 'turnFinished' }, time: Date.now() })
  store.save()
  vi.setSystemTime(Date.now() + 15 * 86400000)
  const { hub, store: restarted } = start()
  restarted.sweep()
  expect(hub.state.agents.history).toHaveLength(0)
})

it('handles an Antigravity turn completed immediately after answering a question', async () => {
  const { store } = start()
  const root = join(folder, 'antigravity')
  const log = join(root, 'brain/c1/.system_generated/logs')
  mkdirSync(log, { recursive: true })
  mkdirSync(join(root, 'conversations'))
  const line = (type: string) => JSON.stringify({ type, created_at: new Date().toISOString(), content: 'sample' }) + '\n'
  const transcript = join(log, 'transcript.jsonl')
  writeFileSync(transcript, line('USER_INPUT'))
  const db = new DatabaseSync(join(root, 'conversations/c1.db'))
  const events: string[] = []
  const watcher = new AntigravityWatcher(folder, e => {
    events.push(e.kind.type)
    store.apply(e)
  })
  try {
    db.exec('pragma journal_mode = wal; create table steps (idx integer primary key, step_type integer, status integer, step_payload blob); insert into steps values (1,138,9,null)')
    await watcher.start()
    vi.advanceTimersByTime(2200)
    expect(store.get('antigravity:c1')?.status).toBe('waiting')
    db.exec('update steps set status=3')
    appendFileSync(transcript, line('PLANNER_RESPONSE'))
    vi.advanceTimersByTime(4000)
    expect(events).toContain('turnFinished')
    expect(store.get('antigravity:c1')?.status).toBe('done')
  } finally { watcher.stop(); db.close() }
})
