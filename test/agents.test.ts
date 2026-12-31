import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { hookEvents, parseClaudeUsage, parseRecord, transcriptEvents } from '../src/main/agents/claude'
import { parseCodexUsage, parseMeta, rolloutEvents } from '../src/main/agents/codex'
import type { AgentEvent, EventKind } from '../src/main/agents/reducer'
import { chatLink } from '../src/main/agents/service'
import { AgentStore } from '../src/main/agents/store'
import { redact, toolDetail, toolFull, toolName } from '../src/main/agents/summary'
import { every } from '../src/main/agents/beat'
import { LineTail } from '../src/main/agents/tail'
import type { Notice } from '../src/shared/types'
import { fakeHub } from './helpers'

const temp = () => mkdtempSync(join(tmpdir(), 'knotch-'))
function setup() {
  const hub = fakeHub(), notices: Omit<Notice, 'id'>[] = []
  const store = new AgentStore(hub, temp(), n => notices.push(n), () => {}, () => {})
  const now = Date.now()
  const send = (kind: EventKind, at = 0, origin: AgentEvent['origin'] = 'hook') => store.apply({ provider: 'claude', sessionID: 's', kind, time: now + at, origin, cwd: '/work/site' })
  return { hub, store, notices, send, status: () => hub.state.agents.sessions[0]?.status }
}

vi.mock('electron', () => ({ shell: {} }))

describe('sessions', () => {
  it('follow a turn from start to finish, with a notice and history', () => {
    const { hub, notices, send, status } = setup()
    send({ type: 'turnStarted' }, -10000)
    send({ type: 'toolStarted', name: 'Terminal', summary: 'npm test' }, -9000)
    expect(hub.state.agents.sessions[0]).toMatchObject({ status: 'working', activity: 'Terminal · npm test' })
    send({ type: 'turnFinished' })
    expect(status()).toBe('done')
    expect(notices.at(-1)).toMatchObject({ title: 'Claude Code finished', detail: 'site · 10s' })
    expect(hub.state.agents.history[0]).toMatchObject({ project: 'site', outcome: 'done' })
    expect(hub.state.agents.unseen).toEqual(['claude:s'])
  })
  it('announce a reply once when something goes on in the background', () => {
    const { hub, notices, send } = setup()
    send({ type: 'turnStarted' }, -15000); send({ type: 'background' }, 0)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ kind: 'done', detail: expect.stringContaining('still running') })
    send({ type: 'turnFinished' }, 0)
    expect(notices).toHaveLength(1)
    expect(hub.state.agents.history).toHaveLength(1)
  })
  it('ignore events that arrive late', () => {
    const { send, status } = setup()
    send({ type: 'turnStarted' }, -100); send({ type: 'turnFinished' }, 0); send({ type: 'toolFinished' }, -50)
    expect(status()).toBe('done')
  })
  it('keep their title and folder when a removed row works again', () => {
    const { store, hub } = setup()
    const log = (type: 'thinking' | 'turnFinished' | 'sessionEnded', cwd?: string) => store.apply({ provider: 'claude', sessionID: 'r', kind: { type }, time: Date.now(), origin: 'passive', cwd, host: 'local_1' })
    const title = (title: string) => store.apply({ provider: 'claude', sessionID: 'r', kind: { type: 'info', title }, time: Date.now(), origin: 'passive' })
    const row = () => hub.state.agents.sessions.find(s => s.sessionID === 'r')
    log('thinking', '/work/site'); title('Fix the login'); log('turnFinished')
    store.sweep(Date.now() + 700000)
    expect(row()).toBeUndefined()
    // The logs say it only when it changes, so this is all that comes.
    title('Fix the sign-in')
    expect(row()).toBeUndefined()
    log('thinking')
    expect(row()).toMatchObject({ status: 'processing', title: 'Fix the sign-in', cwd: '/work/site', host: 'local_1' })
    store.remove('claude:r'); log('sessionEnded'); log('thinking')
    expect(row()?.title).toBeUndefined()
  })
  it('stop trusting logs once hooks speak', () => {
    const { send, status } = setup()
    send({ type: 'waiting' }, -10); send({ type: 'thinking' }, 0, 'passive')
    expect(status()).toBe('waiting')
  })
  it('do not notify about old log lines', () => {
    const { notices, send } = setup()
    send({ type: 'turnStarted' }, -90000, 'passive'); send({ type: 'turnFinished' }, -60000, 'passive')
    expect(notices).toEqual([])
  })
})

describe('approvals', () => {
  const request = (id: string, seconds = 60) => ({ id, provider: 'claude' as const, sessionID: 's', tool: 'Terminal', detail: 'rm x', receivedAt: Date.now(), deadline: Date.now() + seconds * 1000 })
  it('answer once, with what was clicked', () => {
    const { hub, store, send } = setup(), answers: string[] = []
    send({ type: 'waiting' })
    store.enqueue(request('1'), d => answers.push(d))
    store.decide('1', 'allow'); store.decide('1', 'deny')
    expect(answers).toEqual(['allow'])
    expect(hub.state.agents.pending).toEqual([])
  })
  it('decide nothing when time runs out', () => {
    vi.useFakeTimers()
    const { store } = setup(), answers: string[] = []
    store.enqueue(request('1', 5), d => answers.push(d))
    vi.advanceTimersByTime(5100)
    expect(answers).toEqual(['defer'])
    vi.useRealTimers()
  })
  it('go away when answered in the tool itself', () => {
    const { store, send } = setup(), answers: string[] = []
    send({ type: 'waiting' }, -10)
    store.enqueue(request('1'), d => answers.push(d))
    send({ type: 'toolFinished' }, 0)
    expect(answers).toEqual(['defer'])
  })
})

describe('Claude Code', () => {
  it('reads hooks', () => {
    expect(hookEvents({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/a/b.ts' } })).toEqual([{ type: 'toolStarted', name: 'Editing', summary: 'b.ts' }])
    expect(hookEvents({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' })[0]).toMatchObject({ type: 'waiting' })
    expect(hookEvents({ hook_event_name: 'Stop', background_types: ['shell'] })).toEqual([{ type: 'background' }])
    expect(hookEvents({ hook_event_name: 'Stop', background_types: [] })).toEqual([{ type: 'turnFinished' }])
    expect(hookEvents({ hook_event_name: 'Something new' })).toEqual([])
  })
  it('reads session records and transcripts', () => {
    expect(parseRecord({ sessionId: 'a', status: 'waiting', cwd: '/x', pid: 5, statusUpdatedAt: 9 })).toMatchObject({ status: 'waiting', time: 9 })
    expect(parseRecord({ sessionId: 'a', status: 'idle' })).toBeNull()
    const line = JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'text', text: 'private' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } })
    expect(transcriptEvents(line, 's').map(e => e.kind)).toEqual([{ type: 'toolStarted', name: 'Terminal', summary: 'ls' }])
  })
  it('reads limits', () => {
    const out = 'noise\n' + JSON.stringify({ usage_report: { rate_limits: { limits: [{ kind: 'session', group: 'session', percent: 40, resets_at: '2026-01-01T00:00:00Z' }, { kind: 'weekly_model', group: 'weekly', percent: 7, scope: { model: { display_name: 'Opus' } } }] } } })
    expect(parseClaudeUsage(out)).toEqual([{ label: '5 hours', usedPercent: 40, resetsAt: Date.UTC(2026, 0, 1), group: undefined }, { label: 'Weekly', group: 'Opus', usedPercent: 7, resetsAt: undefined }])
  })
})

describe('Codex', () => {
  const meta = { id: 'c', cwd: '/w', subagent: false }
  it('reads logs', () => {
    expect(parseMeta(JSON.stringify({ type: 'session_meta', payload: { id: 'c', cwd: '/w', source: { subagent: 'x' } } }))).toEqual({ id: 'c', cwd: '/w', subagent: true })
    const event = (payload: object) => rolloutEvents(JSON.stringify({ timestamp: '2026-01-01T00:00:00.5Z', type: 'event_msg', payload }), meta, 1, 0).map(e => e.kind)
    expect(event({ type: 'task_started' })).toEqual([{ type: 'turnStarted' }])
    expect(event({ type: 'agent_message', message: 'private' })).toEqual([])
    expect(event({ type: 'token_count', rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: 100 } }, info: { model_context_window: 200, last_token_usage: { total_tokens: 50 } } }))
      .toEqual([{ type: 'usage', windows: [{ label: '5 hours', usedPercent: 12, resetsAt: 100000 }], main: true }, { type: 'context', percent: 25 }])
  })
  it('reads limits', () => expect(parseCodexUsage('{"id":1}\n{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":3,"windowDurationMins":10080}}}}\n')).toEqual([{ label: 'Weekly', usedPercent: 3, resetsAt: undefined }]))
})

describe('summaries', () => {
  it('hide secrets', () => {
    for (const secret of ['ghp_abcdefghijklmnop1234', 'curl -H "Authorization: Bearer abcdefghijkl"', 'API_KEY=hunter2222', 'git clone https://me:hunter2222@host/x']) expect(redact(secret)).not.toMatch(/abcdefghijkl|hunter2222/)
  })
  it('hide them in options and JSON too, and nothing else', () => {
    for (const command of ['{"password": "hunter2222"}', `curl -d '{"api_key":"hunter2222"}' x`, 'curl -d "{\\"password\\":\\"hunter2222\\"}"', 'mysql --password hunter2222 db', 'x --token "hunter2222 y"', 'TOKEN="a\\"hunter2222" x', '"token": "hunter2222\\'])
      expect(redact(command)).not.toContain('hunter2222')
    for (const command of ['docker login --password-stdin registry.io', 'gh auth token --verbose', 'x --token --json', 'npm test -- --max 3']) expect(redact(command)).toBe(command)
    const start = performance.now()
    redact('token'.repeat(400))
    expect(performance.now() - start).toBeLessThan(200)
  })
  it('name tools and show approvals in full', () => {
    expect(toolName('mcp__github__search')).toBe('github · search')
    expect(toolDetail({ file_path: 'C:\\work\\a.ts' })).toBe('a.ts')
    const command = 'x'.repeat(5000)
    expect(toolFull({ command, description: 'd' })).toBe(command)
    expect(toolFull({ command: 'ls', run_in_background: true })).toContain('run_in_background')
  })
})

it('the tail returns only new, whole lines and skips huge ones', () => {
  const path = join(temp(), 'log')
  writeFileSync(path, 'one\ntw')
  const tail = new LineTail(path)
  expect(tail.readNew()).toEqual(['one'])
  appendFileSync(path, `o é\n${'x'.repeat(500_000)}\nthree\n`)
  expect(tail.readNew()).toEqual(['two é', 'three'])
  writeFileSync(path, 'new\n')
  expect(tail.readNew()).toEqual(['new'])
})

it('the tail hands lines over one at a time, whole across its reads', () => {
  const path = join(temp(), 'log'), lines = Array.from({ length: 4000 }, (_, i) => `${i} ${'é'.repeat(i % 170)}`)
  writeFileSync(path, lines.join('\n') + '\npart')
  const tail = new LineTail(path, 0), reading = tail.lines()
  expect(reading.next().value).toBe(lines[0])
  appendFileSync(path, 'ial\n') // Written meanwhile: left for the next reading.
  expect([...reading]).toEqual(lines.slice(1))
  expect([...tail.lines()]).toEqual(['partial'])
  expect([...new LineTail(join(path, 'missing')).lines()]).toEqual([])
})

it('readers with different periods share their wakeups, and stop', () => {
  vi.useFakeTimers({ now: 123_456_789 })
  const wakeups: number[] = [], stops = [1000, 1500, 3000].map((ms, i) => { vi.advanceTimersByTime(i * 70); return every(ms, () => wakeups.push(Date.now() % 3000)) })
  vi.advanceTimersByTime(30_000)
  expect(wakeups).toHaveLength(30 + 20 + 10)
  expect([...new Set(wakeups)].sort((a, b) => a - b)).toEqual([0, 1000, 1500, 2000])
  for (const stop of stops) stop()
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

describe('opening a chat', () => {
  const id = '019a1b2c-0000-7000-8000-0123456789ab'
  it('goes to the chat in the desktop app', () => {
    expect(chatLink({ provider: 'claude', sessionID: 's', host: 'local_40b16119-ecb9' })).toBe('claude://code/continue?session=local_40b16119-ecb9')
    expect(chatLink({ provider: 'codex', sessionID: id })).toBe(`codex://threads/${id}`)
  })
  it('accepts no other shape of id', () => {
    expect(chatLink({ provider: 'claude', sessionID: 's' })).toBeNull()
    expect(chatLink({ provider: 'claude', sessionID: 's', host: 'local_x&source=y' })).toBeNull()
    expect(chatLink({ provider: 'codex', sessionID: '../x' })).toBeNull()
  })
  it('keeps the chat id from the session record', () => expect(parseRecord({ sessionId: 'a', status: 'idle', cwd: '/x', pid: 5, hostSessionId: 'local_1' })).toMatchObject({ host: 'local_1' }))
})
