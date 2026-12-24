import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backgroundTask, ClaudeWatcher, parseRecord, replyEnd } from '../src/main/agents/claude'
import { ClaudeDesktopSessions } from '../src/main/agents/claude-desktop'
import { ClaudeRemoteSessions, parseClaudeRemoteSnapshot } from '../src/main/agents/claude-remote'
import { reduce } from '../src/main/agents/reducer'
import { ADAPTERS } from '../src/main/agents/adapters'
import { createServer } from 'node:http'
import { antigravityAppUsage, antigravityEvent, antigravityState, AntigravityWatcher, parseAntigravityUsage } from '../src/main/agents/antigravity'
import { cleaned, commandFor, merged, setPlugin } from '../src/main/agents/hooks'
import { openCodeToday, OpenCodeWatcher } from '../src/main/agents/opencode'
import { CodexRemoteWatcher, parseSignal } from '../src/main/agents/codex-remote'
import { claudeSignedOut, providerOf } from '../src/main/agents/processes'
import type { AgentEvent } from '../src/main/agents/reducer'
import { HookServer, socketPath, type HookMessage } from '../src/main/agents/server'
import { chatLink, replyText } from '../src/main/agents/service'
import { wingOf } from '../src/shared/phase'
import { emptyAgents } from '../src/main/agents/store'
import { PROVIDERS } from '../src/shared/types'

vi.mock('electron', () => ({ shell: {} }))
const temp = () => mkdtempSync(join(tmpdir(), 'knotch-'))
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 50)); expect(ok()).toBe(true) }
let stop: (() => void) | undefined
afterEach(() => { stop?.(); stop = undefined })

it('only identifies Claude sign-out from an explicit authentication status', () => {
  expect(claudeSignedOut('{"loggedIn":false}')).toBe(true)
  for (const result of ['{"loggedIn":true}', '{}', 'null', '', 'Timed out']) expect(claudeSignedOut(result)).toBe(false)
})

it('follows a Codex thread on another computer from the desktop log and thread catalog', () => {
  const root = temp(), logs = join(root, 'logs'), path = join(root, 'codex.db'), now = Date.now()
  const at = (ms: number) => new Date(now - ms).toISOString()
  const uuid7 = (ms: number) => { const hex = (now - ms).toString(16).padStart(12, '0'); return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000001` }
  const thread = '01a00000-0000-7000-8000-00000000000a', local = '01a00000-0000-7000-8000-00000000000b', turn = uuid7(60000)
  const manager = (ms: number, text: string) => `${at(ms)} info [host-app-server-manager] ${text}\n`
  const resumed = (id: string, status: string) => manager(3000, `maybe_resume_success conversationId=${id} latestTurnId=${turn} latestTurnStatus=${status} markedStreaming=true`)
  expect(parseSignal(resumed(thread, 'inProgress').trim())).toMatchObject({ thread, turn, state: 'running' })
  expect(parseSignal(`${at(0)} info [git] maybe_resume_success conversationId=${thread} latestTurnStatus=inProgress`)).toBeNull()

  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE local_thread_catalog_hosts (host_id TEXT, host_kind TEXT); CREATE TABLE local_thread_catalog (host_id TEXT, thread_id TEXT, display_title TEXT, cwd TEXT)')
  db.exec("INSERT INTO local_thread_catalog_hosts VALUES ('local', 'local'), ('remote-control:env_1', 'remote-control')")
  const insert = db.prepare('INSERT INTO local_thread_catalog VALUES (?, ?, ?, ?)')
  insert.run('local', local, 'On this Mac', '/tmp/here')

  const folder = join(logs, ...at(0).slice(0, 10).split('-')), log = join(folder, 'codex-desktop-1.log')
  mkdirSync(folder, { recursive: true })
  writeFileSync(log, resumed(thread, 'inProgress') + resumed(local, 'inProgress'))

  const events: AgentEvent[] = [], watcher = new CodexRemoteWatcher(logs, path, e => events.push(e))
  watcher.poll()
  expect(events).toEqual([])
  // The catalog can learn of the thread after the log does.
  insert.run('remote-control:env_1', thread, 'Remote task', 'C:\\Users\\a\\project')
  db.close()
  watcher.poll()
  expect(events.map(e => e.kind.type)).toEqual(['turnStarted', 'thinking', 'info'])
  expect(events[0]).toMatchObject({ provider: 'codex', sessionID: thread, host: 'remote-control:env_1', cwd: 'C:\\Users\\a\\project', time: now - 60000 })
  expect(events.at(-1)!.kind).toEqual({ type: 'info', title: 'Remote task' })

  events.length = 0
  appendFileSync(log, `${at(1000)} info [electron-message-handler] [desktop-notifications] received turn-complete conversationId=${thread} rendererWindowId=1 turnId=${turn}\n`
    + manager(500, `Reasoning summary item completed itemId=rs_1 summary=[] threadId=${thread} turnId=${turn}`))
  watcher.poll()
  expect(events.map(e => e.kind.type)).toEqual(['turnFinished', 'info'])
  expect(chatLink(events[0] as Parameters<typeof chatLink>[0])).toBe(`codex://threads/${thread}?hostId=remote-control%3Aenv_1`)
})

it('tracks the open Claude Remote Control view without reviving a closed panel', async () => {
  const row = { session: 'session_1234567890', title: 'Example Remote Control session', pid: 123 }
  expect(parseClaudeRemoteSnapshot(JSON.stringify([row, { ...row, session: 'local-example' }, { ...row, pid: -1 }]))).toEqual([row])
  expect(parseClaudeRemoteSnapshot('not a snapshot')).toBeNull()
  const events: AgentEvent[] = [], read = vi.fn().mockResolvedValue([row])
  const remote = new ClaudeRemoteSessions(batch => events.push(...batch), read)
  await remote.refresh()
  await remote.refresh()
  expect(events.map(event => event.kind.type)).toEqual(['thinking', 'info'])
  read.mockResolvedValueOnce(null)
  await remote.refresh()
  expect(events).toHaveLength(2)
  read.mockResolvedValueOnce([])
  await remote.refresh()
  expect(events.at(-1)).toMatchObject({ sessionID: row.session, kind: { type: 'sessionEnded' } })

  let finish!: (rows: typeof row[]) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = remote.refresh()
  remote.clear()
  finish([row])
  await pending
  expect(events).toHaveLength(3)
})

it('follows current Claude Desktop turns without reviving history or duplicating the CLI registry', () => {
  const home = temp(), root = join(home, 'claude-code-sessions'), folder = join(root, 'account', 'profile'), projects = join(home, 'projects')
  const cwd = join(home, 'project'), transcriptFolder = join(projects, 'project')
  mkdirSync(folder, { recursive: true })
  mkdirSync(transcriptFolder, { recursive: true })
  const session = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', host = 'local_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const transcript = join(transcriptFolder, session + '.jsonl'), now = Date.now(), events: AgentEvent[] = []
  const line = (type: 'user' | 'assistant', time: number, stopReason?: string) =>
    JSON.stringify({ type, sessionId: session, timestamp: new Date(time).toISOString(), message: { role: type, stop_reason: stopReason } }) + '\n'
  writeFileSync(join(folder, host + '.json'), JSON.stringify({ sessionId: host, cliSessionId: session, cwd, title: 'Desktop task' }))
  writeFileSync(transcript, line('user', now - 500) + line('assistant', now - 250, 'end_turn'))
  const desktop = new ClaudeDesktopSessions([root], projects, () => false, event => events.push(event))
  desktop.scan(now, new Set())
  expect(events).toEqual([])

  appendFileSync(transcript, line('user', now + 100))
  desktop.scan(now + 100, new Set([session]))
  expect(events).toEqual([])
  desktop.scan(now + 100, new Set())
  expect(events).toMatchObject([
    { sessionID: session, host, cwd, kind: { type: 'thinking' } },
    { sessionID: session, host, kind: { type: 'info', title: 'Desktop task' } }
  ])
  desktop.scan(now + 150, new Set())
  expect(events).toHaveLength(2)

  appendFileSync(transcript, line('assistant', now + 200, 'end_turn'))
  desktop.scan(now + 200, new Set())
  expect(events.at(-1)).toMatchObject({ sessionID: session, kind: { type: 'turnFinished' } })
})

describe('hook messages', () => {
  it('of every tool ignore what they do not know', () => {
    for (const p of PROVIDERS) { expect(ADAPTERS[p].events({})).toEqual([]); expect(ADAPTERS[p].session({ session_id: 4 })).toBeUndefined(); expect(ADAPTERS[p].asks?.({}) ?? null).toBeNull() }
  })
  it('of Antigravity', () => {
    const { events, session, cwd } = ADAPTERS.antigravity
    expect(session({ conversationId: 'child', rootConversationId: 'root' })).toBe('root')
    expect(cwd({ cwd: '', workspacePaths: ['/w'] })).toBe('/w')
    expect(events({ hookEventName: 'PostToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } })).toEqual([{ type: 'toolStarted', name: 'Terminal', summary: 'ls' }])
    expect(events({ hookEventName: 'Stop' })).toEqual([{ type: 'turnFinished' }])
    expect(events({ hookEventName: 'Stop', conversationId: 'child', rootConversationId: 'root' })).toEqual([])
    expect(events({ hookEventName: 'Stop', terminationReason: 'ERROR', error: 'token=abcdef' })).toEqual([{ type: 'failed', message: 'token=•••' }])
  })
  it('of Cursor and Gemini CLI', () => {
    expect(ADAPTERS.cursor.events({ hook_event_name: 'stop', status: 'aborted' })).toEqual([{ type: 'interrupted' }])
    expect(ADAPTERS.cursor.session({ conversation_id: 'c' })).toBe('c')
    expect(ADAPTERS.gemini.events({ hook_event_name: 'Notification', notification_type: 'ToolPermission', message: 'Allow?' })).toEqual([{ type: 'waiting', reason: 'Allow?' }])
    expect(ADAPTERS.gemini.events({ hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'ls' } })).toEqual([{ type: 'toolStarted', name: 'Terminal', summary: 'ls' }])
  })
  it('of OpenCode carry a request only when it says what is authorized', () => {
    const p = { hook_event_name: 'permission.asked', session_id: 's', tool_name: 'bash' }
    expect(ADAPTERS.opencode.asks!({ ...p, resources: ['rm x', 'rm y'] })).toEqual({ tool: 'Terminal', detail: 'rm x\nrm y' })
    expect(ADAPTERS.opencode.asks!(p)).toBeNull()
    expect([replyText('allow', 'opencode'), replyText('deny', 'opencode'), replyText('defer', 'opencode')]).toEqual(['once', 'reject', ''])
  })
})

describe('hooks of the other tools', () => {
  it.each(['antigravity', 'cursor', 'gemini'] as const)('%s: go in and out without touching the rest', provider => {
    const user = { other: { Stop: [{ type: 'command', command: 'mine' }] }, version: 1, hooks: { stop: [{ command: 'mine' }] } }
    const on = merged(provider, user)
    expect(on).not.toEqual(user)
    expect(merged(provider, on)).toEqual(on)
    expect(cleaned(provider, on)).toEqual(user)
  })
  it('OpenCode: only its own file is ever replaced or deleted', () => {
    const file = join(temp(), 'plugins/knotch-desktop.js')
    setPlugin(file, true, '/x.sock'); expect(readFileSync(file, 'utf8')).toContain('const SOCKET = "/x.sock"')
    setPlugin(file, false, '/x.sock'); expect(existsSync(file)).toBe(false)
    writeFileSync(file, 'theirs')
    expect(() => setPlugin(file, false, '/x.sock')).toThrow(/kept/)
    expect(() => setPlugin(file, true, '/x.sock')).toThrow(/kept/)
  })
  it.skipIf(process.platform === 'win32')('OpenCode: the plugin asks Knotch and passes the answer on', async () => {
    const home = mkdtempSync('/tmp/knotch-'), got: HookMessage[] = [], file = join(home, 'plugin.mjs')
    const server = new HookServer(home, (m, r) => { got.push(m); r.send(m.reply ? 'once' : '') })
    await server.start()
    stop = () => server.stop()
    setPlugin(file, true, socketPath(home))
    const plugin = ((await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: { setup(ctx: unknown): () => void } }).default
    const replies: unknown[] = []
    plugin.setup({
      location: { directory: '/w' }, session: { get: async () => ({ data: { location: { directory: '/w' } } }) }, permission: { reply: async (r: unknown) => { replies.push(r) } },
      event: { async *subscribe() {
        yield { type: 'session.tool.called', data: { sessionID: 's', tool: 'bash', input: { command: 'ls', secret: 'private' } } }
        yield { type: 'permission.asked', data: { sessionID: 's', id: 'p1', action: 'bash', resources: ['rm x'] } }
      } }
    })
    await until(() => replies.length === 1 && got.length === 2)
    expect(replies).toEqual([{ sessionID: 's', requestID: 'p1', decision: 'once' }])
    expect(got.find(m => !m.reply)).toMatchObject({ provider: 'opencode', ppid: process.pid, payload: { session_id: 's', cwd: '/w', tool_input: { command: 'ls' } } })
    expect(JSON.stringify(got)).not.toContain('private')
  })
  it('leave room for a JSON answer where the tool expects one', () => expect(commandFor('gemini', false, 'linux')).toContain('knotch-hook" gemini'))
})

describe('Antigravity', () => {
  const line = (o: object) => JSON.stringify({ created_at: new Date().toISOString(), ...o }) + '\n'
  it('reads transcript lines and limits', () => {
    expect(antigravityEvent(line({ type: 'USER_INPUT', content: 'private' }))?.kind).toEqual({ type: 'turnStarted' })
    expect(antigravityEvent(line({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '/a/b.ts' } }] }))?.kind).toEqual({ type: 'toolStarted', name: 'Reading', summary: 'b.ts' })
    expect(antigravityEvent(line({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"ls\\n-la"' } }] }))?.kind).toMatchObject({ summary: 'ls -la' })
    expect(antigravityEvent(line({ type: 'PLANNER_RESPONSE', content: 'private' }))?.kind).toEqual({ type: 'turnFinished' })
    expect(antigravityEvent('{')).toBeNull(); expect(antigravityEvent('null')).toBeNull()
    expect(parseAntigravityUsage('{"command":{"data":{"groups":[{"name":"G","buckets":[{"window":"weekly","remaining_fraction":0.75}]}]}}}')).toEqual([{ label: 'Weekly', group: 'G', usedPercent: 25, resetsAt: undefined }])
  })
  it('tells when the work stopped at the quota or was cancelled, and when it goes on', async () => {
    const root = join(temp(), 'antigravity'), logs = join(root, 'brain/c1/.system_generated/logs'), seen: AgentEvent[] = [], last = () => seen.at(-1)?.kind
    mkdirSync(logs, { recursive: true }); mkdirSync(join(root, 'conversations'))
    writeFileSync(join(logs, 'transcript.jsonl'), line({ type: 'USER_INPUT' }))
    const path = join(root, 'conversations/c1.db'), db = new DatabaseSync(path)
    db.exec('pragma journal_mode = wal; create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)')
    const add = db.prepare('insert into steps values (?, ?, ?, ?)')
    add.run(1, 132, 3, Buffer.from('all about a quota')) // Only the error itself counts.
    const w = new AntigravityWatcher(join(root, '..'), e => seen.push(e))
    stop = () => { w.stop(); db.close() }
    await w.start()
    await until(() => seen.some(e => e.kind.type === 'turnStarted'))
    expect(antigravityState(path)).toBeNull()
    add.run(2, 17, 3, Buffer.from([0, 1, ...Buffer.from('Individual quota reached'), 0]))
    await until(() => last()?.type === 'failed')
    expect(last()).toEqual({ type: 'failed', message: 'Usage limit reached' })
    appendFileSync(join(logs, 'transcript.jsonl'), line({ type: 'USER_INPUT', created_at: new Date().toISOString() })); add.run(3, 14, 3, null)
    await until(() => last()?.type === 'turnStarted')
    add.run(4, 17, 3, Buffer.from('Other'))
    expect(antigravityState(path)).toEqual({ type: 'failed', message: 'The task stopped with an error' })
    add.run(5, 21, 6, null)
    await until(() => last()?.type === 'interrupted')
  }, 20000)
  it('asks the open app for its limits, and only with the key it left', async () => {
    const home = temp(), folder = join(home, 'antigravity/daemon'), asked: (string | undefined)[] = []
    const server = createServer((q, r) => {
      asked.push(q.url); const ok = q.headers['x-codeium-csrf-token'] === 'key' && q.method === 'POST'
      r.writeHead(ok ? 200 : 401).end(JSON.stringify({ response: { groups: [{ displayName: 'Gemini Models', buckets: [
        { window: '5h', remainingFraction: 0.25, resetTime: '2026-01-01T00:00:00Z' }, { window: 'weekly', remainingFraction: 0, resetTime: '2026-01-02T00:00:00Z' }, { window: 'unknown', resetTime: '2026-01-02T00:00:00Z' }] }] } }))
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    stop = () => server.close()
    const httpPort = (server.address() as { port: number }).port, write = (o: object) => writeFileSync(join(folder, 'hub.json'), JSON.stringify({ pid: process.pid, httpPort, csrfToken: 'key', ...o }))
    expect(await antigravityAppUsage(home)).toBeNull()
    mkdirSync(folder, { recursive: true }); write({ pid: 99999999 })
    expect(await antigravityAppUsage(home)).toBeNull()
    write({ httpPort: '1@example.com' })
    expect(await antigravityAppUsage(home)).toBeNull()
    writeFileSync(join(folder, 'broken.json'), '{')
    expect(asked).toEqual([])
    write({ csrfToken: 'old' })
    expect(await antigravityAppUsage(home)).toBeNull()
    write({})
    expect(await antigravityAppUsage(home)).toEqual([
      { label: '5 hours', group: 'Gemini Models', usedPercent: 75, resetsAt: Date.parse('2026-01-01') }, { label: 'Weekly', group: 'Gemini Models', usedPercent: 100, resetsAt: Date.parse('2026-01-02') }])
  })
  it('follows an open conversation, with its title and folder', async () => {
    const root = join(temp(), 'antigravity'), logs = join(root, 'brain/c1/.system_generated/logs'), seen: AgentEvent[] = []
    mkdirSync(logs, { recursive: true }); mkdirSync(join(root, 'presence'))
    writeFileSync(join(logs, 'transcript.jsonl'), line({ type: 'USER_INPUT' }))
    const db = new DatabaseSync(join(root, 'conversation_summaries.db'))
    const workspace = join(root, 'my site')
    db.exec('create table conversation_summaries (conversation_id, title, workspace_uris, parent_conversation_id)')
    db.prepare("insert into conversation_summaries values ('c1', 'Fix it', ?, '')").run(JSON.stringify([pathToFileURL(workspace).href + '/']))
    db.close()
    const w = new AntigravityWatcher(join(root, '..'), e => seen.push(e))
    stop = () => w.stop()
    await w.start()
    await until(() => seen.some(e => e.kind.type === 'turnStarted'))
    expect(seen.map(e => e.kind.type)).toEqual(['sessionStarted', 'turnStarted', 'info'])
    expect(seen[2]).toMatchObject({ kind: { title: 'Fix it' }, cwd: workspace })
    appendFileSync(join(logs, 'transcript.jsonl'), line({ type: 'PLANNER_RESPONSE', content: 'x' }))
    await until(() => seen.some(e => e.kind.type === 'turnFinished'))
  })
  it('tells when a conversation waits for permission, and when it was answered', async () => {
    const root = join(temp(), 'antigravity'), logs = join(root, 'brain/c1/.system_generated/logs'), seen: AgentEvent[] = [], kinds = () => seen.map(e => e.kind.type)
    mkdirSync(logs, { recursive: true }); mkdirSync(join(root, 'conversations'))
    writeFileSync(join(logs, 'transcript.jsonl'), line({ type: 'USER_INPUT' }))
    const path = join(root, 'conversations/c1.db'), db = new DatabaseSync(path)
    db.exec('pragma journal_mode = wal; create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)')
    const step = db.prepare('insert or replace into steps (idx, step_type, status) values (?, ?, ?)')
    step.run(0, 132, 9) // Abandoned long ago.
    for (let i = 1; i < 20; i++) step.run(i, 132, 3)
    expect(antigravityState(path)).toBeNull()
    expect(antigravityState('/missing')).toBeNull()
    const w = new AntigravityWatcher(join(root, '..'), e => seen.push(e))
    stop = () => { w.stop(); db.close() }
    await w.start()
    await until(() => kinds().includes('turnStarted'))
    step.run(20, 132, 9)
    appendFileSync(join(logs, 'transcript.jsonl'), line({ type: 'GENERIC' }))
    await until(() => seen.at(-1)?.kind.type === 'waiting')
    expect(seen.at(-1)?.kind).toEqual({ type: 'waiting', reason: 'Needs your permission' })
    appendFileSync(join(logs, 'transcript.jsonl'), line({ type: 'GENERIC' }))
    await new Promise(r => setTimeout(r, 1300))
    expect(kinds().at(-1)).toBe('waiting')
    step.run(20, 132, 3)
    await until(() => kinds().includes('thinking'))
    step.run(21, 138, 9)
    expect(antigravityState(path)).toEqual({ type: 'waiting', reason: 'Has a question for you' })
  }, 15000)
})

describe('OpenCode', () => {
  const create = () => {
    const path = join(temp(), 'opencode.db'), db = new DatabaseSync(path)
    db.exec(`pragma journal_mode = wal; create table session_v2 (id, directory, title, time_busy integer, time_idle integer, idle_outcome, parent_id, time_archived, time_updated integer);
      create table session_part (session_id, type, data, time_updated integer); create table session_message (type, data, time_created integer)`)
    return { path, db }
  }
  it.skipIf(process.platform === 'win32')('follows a turn through the database', async () => {
    const { path, db } = create(), seen: AgentEvent[] = [], now = Date.now(), kinds = () => seen.map(e => e.kind.type)
    db.exec(`insert into session_v2 values ('s', '/w', 'Fix', ${now}, ${now - 5}, null, null, null, ${now}), ('child', '/w', 'x', ${now}, 0, null, 's', null, ${now})`)
    // Another process has to be the one holding it, as in real life.
    const { spawn } = await import('node:child_process')
    const holder = spawn('/bin/sh', ['-c', 'exec 3<"$1"; sleep 20', 'sh', path])
    await new Promise(r => setTimeout(r, 200))
    const w = new OpenCodeWatcher(path, e => seen.push(e))
    stop = () => { w.stop(); holder.kill(); db.close() }
    await w.start()
    await until(() => seen.length >= 3)
    expect(kinds()).toEqual(['sessionStarted', 'turnStarted', 'info'])
    expect(seen.every(e => e.sessionID === 's' && e.cwd === '/w' && !!e.pid)).toBe(true)
    db.prepare("insert into session_part values ('s', 'tool', ?, 1)").run(JSON.stringify({ id: 't', name: 'bash', state: { status: 'running', input: { command: 'ls' } } }))
    await until(() => kinds().includes('toolStarted'))
    db.exec(`update session_v2 set time_idle = ${now + 9}, idle_outcome = 'failed', time_updated = ${now + 9} where id = 's'`)
    await until(() => kinds().includes('failed'))
  })
  it("adds up today's use", () => {
    const { path, db } = create()
    expect(openCodeToday(path)).toEqual(['No usage today'])
    const add = db.prepare("insert into session_message values ('assistant', ?, ?)")
    add.run('{"cost":0.5,"tokens":{"input":1000,"output":500,"cache":{"read":1000}}}', Date.now()); add.run('{"cost":9,"tokens":{"input":9}}', 0)
    expect(openCodeToday(path)).toEqual(['2.5K tokens today', '$0.50'])
    db.close()
    expect(openCodeToday('/missing')).toBeNull()
  })
})

it('recognizes open tools by their program', () => {
  expect(['/Applications/Antigravity.app/Contents/MacOS/Antigravity', 'C:\\x\\opencode.exe', 'claude', '/Applications/Claude.app/Contents/MacOS/Claude', 'node'].map(providerOf)).toEqual(['antigravity', 'opencode', 'claude', null, null])
})
it('has no chat link for the tools that offer none', () => expect(chatLink({ provider: 'opencode', sessionID: '019a1b2c-0000-7000-8000-0123456789ab' })).toBeNull())
it('takes no room beside the notch when that is turned off', () => {
  const agents = { ...emptyAgents(), sessions: [{ id: 'a', provider: 'cursor' as const, sessionID: 'a', status: 'working' as const, lastEventAt: 0 }] }
  expect(wingOf(agents)).toBeGreaterThan(0); expect(wingOf(agents, false)).toBe(0)
})

describe('a reply that left something running', () => {
  const line = (type: string, more: object, at = Date.now()) => JSON.stringify({ type, timestamp: new Date(at).toISOString(), isSidechain: false, message: { content: 'private', ...more } }) + '\n'
  it('is told apart in records and transcripts', () => {
    expect(parseRecord({ sessionId: 'a', status: 'shell', cwd: '/x', pid: 5 })).toMatchObject({ status: 'background' })
    expect(replyEnd(line('assistant', { stop_reason: 'end_turn' }, 5000))).toBe(5000)
    expect(replyEnd(line('assistant', { stop_reason: 'tool_use' }))).toBe(0)
    expect(replyEnd(line('user', { content: '"stop_reason":"end_turn"' }))).toBe(0)
    expect(replyEnd('{"type":"queue-operation"}')).toBeNull()
  })
  it('turns to background, back to work with a new reply, and to finished', async () => {
    const home = temp(), record = join(home, 'sessions/1.json'), log = join(home, 'projects/p/s.jsonl'), seen: AgentEvent[] = [], last = () => seen.at(-1)?.kind.type
    const write = (status: string) => writeFileSync(record, JSON.stringify({ sessionId: 's', status, cwd: '/w', pid: process.pid, statusUpdatedAt: Date.now() }))
    mkdirSync(join(home, 'sessions')); mkdirSync(join(home, 'projects/p'), { recursive: true })
    writeFileSync(log, ''); write('busy')
    const w = new ClaudeWatcher(home, () => false, e => seen.push(e))
    stop = () => w.stop()
    w.start()
    expect(last()).toBe('thinking')
    appendFileSync(log, line('assistant', { stop_reason: 'end_turn' })) // Subagents: the record stays busy.
    await until(() => last() === 'background')
    appendFileSync(log, line('user', {}))
    await until(() => last() === 'thinking')
    write('shell')
    await until(() => last() === 'background')
    write('idle')
    await until(() => last() === 'turnFinished')
  }, 15000)
  it('knows each kind of task, and only by its identifier', () => {
    const at = '2026-01-01T00:00:00Z', time = Date.parse(at), note = (id: string, status: string) => `<task-notification><task-id>${id}</task-id>${status && `<status>${status}</status>`}</task-notification>`
    const read = (o: object) => backgroundTask(JSON.stringify({ timestamp: at, ...o }))
    expect(read({ toolUseResult: { stdout: '', backgroundTaskId: 'b' } })).toEqual({ id: 'b', running: true, time })
    expect(read({ toolUseResult: { taskId: 'm', persistent: false } })).toEqual({ id: 'm', running: true, time })
    expect(read({ toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a' } })).toEqual({ id: 'a', running: true, time })
    expect(read({ toolUseResult: { status: 'completed', agentId: 'a' } })).toBeNull()
    expect(read({ toolUseResult: { taskId: '3', updatedFields: [] } })).toBeNull()
    expect(read({ toolUseResult: { task_id: 'b', message: '' } })).toEqual({ id: 'b', running: false, time })
    expect(read({ type: 'queue-operation', operation: 'enqueue', content: note('b', 'completed') })).toEqual({ id: 'b', running: false, time })
    expect(read({ type: 'user', origin: { kind: 'task-notification' }, message: { content: note('b', 'failed') } })).toEqual({ id: 'b', running: false, time })
    expect(read({ type: 'queue-operation', content: note('m', '') })).toBeNull()
    expect(read({ type: 'user', message: { content: note('b', 'completed') } })).toBeNull() // Someone only wrote about it.
  })
  it("follows them in Claude's app, which marks the session as idle", async () => {
    const home = temp(), record = join(home, 'sessions/1.json'), log = join(home, 'projects/p/s.jsonl'), seen: AgentEvent[] = [], last = () => seen.at(-1)?.kind.type
    const write = (status: string) => writeFileSync(record, JSON.stringify({ sessionId: 's', status, cwd: '/w', pid: process.pid, startedAt: 1, statusUpdatedAt: Date.now() }))
    const add = (o: object) => appendFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n')
    mkdirSync(join(home, 'sessions')); mkdirSync(join(home, 'projects/p'), { recursive: true })
    writeFileSync(log, ''); write('busy')
    const w = new ClaudeWatcher(home, () => false, e => seen.push(e))
    stop = () => w.stop()
    w.start()
    add({ type: 'user', toolUseResult: { backgroundTaskId: 'b' }, message: { content: [{ type: 'tool_result' }] } })
    await until(() => last() === 'toolFinished')
    write('idle')
    await until(() => last() === 'background')
    add({ type: 'queue-operation', operation: 'enqueue', content: '<task-id>b</task-id><status>completed</status>' })
    await new Promise(r => setTimeout(r, 1500))
    expect(last()).toBe('background') // A new reply is about to begin; nothing is announced yet.
    await until(() => last() === 'turnFinished')
    expect(Date.now() - seen.at(-1)!.time).toBeLessThan(1000)
  }, 15000)
  it('leaves idle and waiting sessions as they are, whatever their transcript says', async () => {
    const home = temp(), seen: AgentEvent[] = []
    mkdirSync(join(home, 'sessions')); mkdirSync(join(home, 'projects/p'), { recursive: true })
    for (const [i, status] of ['idle', 'waiting'].entries()) {
      const log = join(home, `projects/p/${status}.jsonl`), old = (o: object) => appendFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n')
      old({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } })
      old({ type: 'user', toolUseResult: { backgroundTaskId: 'dead' }, message: { content: [{ type: 'tool_result' }] } })
      writeFileSync(join(home, `sessions/${i}.json`), JSON.stringify({ sessionId: status, status, cwd: '/w', pid: process.pid, startedAt: Date.now() + 1000, statusUpdatedAt: 5 }))
    }
    const w = new ClaudeWatcher(home, () => false, e => seen.push(e))
    stop = () => w.stop()
    w.start()
    await new Promise(r => setTimeout(r, 2300))
    expect(seen.map(e => `${e.sessionID} ${e.kind.type}`)).toEqual(['idle sessionStarted', 'waiting waiting'])
  })
  it('keeps its time running and, with hooks, still ends', () => {
    const base = { provider: 'claude' as const, sessionID: 's' }, old = { id: 's', ...base, status: 'working' as const, turnStartedAt: 1, lastEventAt: 1 }
    const waiting = reduce({ ...base, kind: { type: 'background' }, time: 2, origin: 'hook' }, old)
    expect(waiting).toMatchObject({ status: 'background', turnStartedAt: 1 })
    expect(reduce({ ...base, kind: { type: 'thinking' }, time: 9, origin: 'hook' }, waiting)).toMatchObject({ status: 'processing', turnStartedAt: 9 })
    expect(reduce({ ...base, kind: { type: 'thinking' }, time: 3, origin: 'passive' }, waiting).status).toBe('background')
    expect(reduce({ ...base, kind: { type: 'turnFinished' }, time: 3, origin: 'passive' }, waiting)).toMatchObject({ status: 'done', turnEndedAt: 3 })
  })
})
