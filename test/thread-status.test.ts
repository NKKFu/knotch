import { expect, it } from 'vitest'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { codexCommands, CodexWatcher } from '../src/main/agents/codex'
import { reduce } from '../src/main/agents/reducer'
import { fakeHub } from './helpers'
import { AgentStore } from '../src/main/agents/store'

it('tracks all command envelopes and ignores quoted IDs and completed output', () => {
  const row = (...blocks: unknown[]) => JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call_output',
    output: blocks.map(block => ({ type: 'input_text', text: JSON.stringify(block) })) } })
  expect(codexCommands(row({ output: 'Process running with session ID 123', exit_code: 0 },
    { output: '{"session_id":33}', session_id: 12, exit_code: 0 }, { session_id: 7 }))).toEqual([])
  expect(codexCommands(row({ output: '{"session_id":33}', session_id: 14 }, { output: '', session_id: 17 })).map(s => s.id)).toEqual(['14', '17'])
})

it('uses Codex turn boundaries after a missing stop hook, ignoring stale completions', () => {
  const base = { provider: 'codex', sessionID: 'thread', origin: 'passive' } as const
  const active = { ...base, id: 'codex:thread', turnID: 'new', lastEventAt: 10, lastHookAt: 10, status: 'working' as const }
  const end = { ...base, kind: { type: 'turnFinished' as const }, time: 14 }
  expect(reduce({ ...end, turn: 'old' }, active)).toBe(active)
  const done = reduce({ ...end, turn: 'new' }, active)
  expect(done.status).toBe('done')
  expect(reduce({ ...base, origin: 'hook', kind: { type: 'toolFinished' }, time: 16 }, done).status).toBe('done')
  expect(reduce({ ...base, kind: { type: 'turnStarted' }, turn: 'next', time: 20 }, done).status).toBe('processing')
})

it('a shared live server cannot keep a stale turn active or expire an approval', () => {
  const hub = fakeHub(), store = new AgentStore(hub, '/nonexistent-knotch-test', () => {}, () => {}, () => {})
  try {
    const base = { provider: 'codex', pid: process.pid, origin: 'passive', time: Date.now() - 21 * 60000 } as const
    store.apply({ ...base, sessionID: 'old', kind: { type: 'turnStarted' } })
    store.apply({ ...base, sessionID: 'ask', kind: { type: 'waiting' } })
    store.apply({ ...base, sessionID: 'cmd', kind: { type: 'background' } })
    store.sweep()
    expect(store.get('codex:old')?.status).toBe('idle')
    expect(store.get('codex:ask')?.status).toBe('waiting')
    expect(store.get('codex:cmd')?.status).toBe('background')
  } finally { store.stop() }
})

it('a delayed tool result cannot reopen a command that already finished', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'knotch-order-')), path = join(dir, 'rollout-one.jsonl')
  const row = (type: string, payload: object) => JSON.stringify({ type, payload }) + '\n'
  const seen: string[] = []
  const watcher = new CodexWatcher(dir, e => { if (e.kind.type !== 'info') seen.push(e.kind.type) }, Date.now() - 1000)
  try {
    writeFileSync(path, row('session_meta', { id: 'one' }) + row('event_msg', { type: 'task_started', turn_id: 'current' }))
    await watcher.start()
    appendFileSync(path, row('event_msg', { type: 'item_completed', item: { type: 'CommandExecution', process_id: '31' } }) +
      row('response_item', { type: 'custom_tool_call_output', output: [{ text: JSON.stringify({ output: '', session_id: 31 }) }] }) +
      row('event_msg', { type: 'task_complete', turn_id: 'past' }) +
      row('event_msg', { type: 'task_complete', turn_id: 'current' }))
    await vi.waitFor(() => expect(seen).toEqual(['turnStarted', 'turnFinished']), { timeout: 3000 })
  } finally { watcher.stop(); rmSync(dir, { recursive: true, force: true }) }
})
