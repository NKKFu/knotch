import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UsageWindow } from '@shared/types'
import { every } from './beat'
import type { Payload } from './claude'
import { fileStat, rows, stampOf } from './database'
import { geminiHome } from './hooks'
import { searchOwners } from './owners'
import type { AgentEvent, EventKind } from './reducer'
import { asObject, redact, toolDetail, toolName } from './summary'
import { LineTail } from './tail'

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** Transcripts keep each argument encoded once more, as JSON inside the string. */
function plain(args: unknown): Payload {
  return Object.fromEntries(Object.entries(asObject(args) ?? {}).map(([key, value]) => {
    if (typeof value === 'string' && value.startsWith('"')) try { return [key, JSON.parse(value)] } catch { /* An ordinary string. */ }
    return [key, value]
  }))
}

/** One transcript line. The conversation's text is never used, only whether there is any. */
export function antigravityEvent(line: string): { kind: EventKind; time: number } | null {
  let o: Payload
  try { o = JSON.parse(line) as Payload } catch { return null }
  const time = Date.parse(str(o?.['created_at']) ?? '')
  if (!str(o?.['type']) || !time) return null
  if (o['type'] === 'USER_INPUT') return { kind: { type: 'turnStarted' }, time }
  if (o['type'] !== 'PLANNER_RESPONSE') return { kind: { type: 'toolFinished' }, time }
  const call = Array.isArray(o['tool_calls']) ? asObject(o['tool_calls'].at(-1)) : undefined
  if (!call) return { kind: { type: str(o['content']) ? 'turnFinished' : 'thinking' }, time }
  return { kind: { type: 'toolStarted', name: toolName(str(call['name']) ?? 'Tool'), summary: toolDetail(plain(call['args'])) }, time }
}

/** What `agy usage --json` prints, or what the app answers: the same groups, with names in a different style. */
export function parseAntigravityUsage(output: string): UsageWindow[] | null {
  try {
    const o = JSON.parse(output) as Payload, groups = (asObject(asObject(o['command'])?.['data']) ?? asObject(o['response']))?.['groups']
    if (!Array.isArray(groups)) return null
    const windows = groups.flatMap((g: Payload) => (Array.isArray(g['buckets']) ? g['buckets'] : []).flatMap((b: Payload): UsageWindow[] => {
      const window = str(b['window']), reset = str(b['reset_time']) ?? str(b['resetTime'])
      const left = b['remaining_fraction'] ?? b['remainingFraction']
      if (typeof left !== 'number' || !window) return []
      return [{ label: window === 'weekly' ? 'Weekly' : window === '5h' ? '5 hours' : window, group: str(g['name']) ?? str(g['displayName']), usedPercent: (1 - left) * 100, resetsAt: Date.parse(reset ?? '') || undefined }]
    }))
    return windows.length ? windows : null
  } catch { return null }
}

export interface AntigravityServer { pid: number; port: number; key: string }
/**
 * The local servers of the open app and CLI. Each leaves its port and key in a file only this user can read.
 * The key goes nowhere but back to that server, on this computer, and is not kept.
 */
export function antigravityServers(home = geminiHome()): AntigravityServer[] {
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(f => join(home, f, 'daemon')).flatMap(folder => {
    let names: string[]
    try { names = readdirSync(folder).filter(f => f.endsWith('.json')) } catch { return [] }
    return names.flatMap(name => {
      try {
        const o = JSON.parse(readFileSync(join(folder, name), 'utf8')) as Payload, pid = o['pid'], port = o['httpPort'], key = str(o['csrfToken'])
        if (typeof pid !== 'number' || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || !key) return []
        process.kill(pid, 0) // Throws when the app is gone and only its file was left.
        return [{ pid, port, key }]
      } catch { return [] }
    })
  })
}

/** Asks the open app for its limits. */
export async function antigravityAppUsage(home = geminiHome()): Promise<UsageWindow[] | null> {
  for (const { port, key } of antigravityServers(home)) {
    try {
      const reply = await fetch(`http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`,
        { method: 'POST', body: '{}', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', 'X-Codeium-Csrf-Token': key } })
      const windows = reply.ok ? parseAntigravityUsage(await reply.text()) : null
      if (windows) return windows
    } catch { /* Closed, or a version that answers differently. */ }
  }
  return null
}

const SEARCH = 30000, MAX_SEARCH = 4 * 60000
const WAITING = 9, CANCELED = 6, INTERRUPTED = 12, ERROR_MESSAGE = 17, ASK_QUESTION = 138
/**
 * What the transcript leaves out: it only mentions a step after it is allowed, and never the error or the
 * cancellation that ended the work. The conversation's own database has both. Only the latest steps count:
 * abandoned ones stay as they were. Of the error, only whether it is about the quota leaves the database.
 */
export function antigravityState(database: string): EventKind | null {
  const steps = rows(database, `select step_type type, status, step_type = ${ERROR_MESSAGE} and (instr(step_payload, cast('quota' as blob)) or instr(step_payload, cast('RESOURCE_EXHAUSTED' as blob))) quota from steps order by idx desc limit 12`)
  const waiting = steps?.find(s => s['status'] === WAITING), last = steps?.[0]
  if (waiting) return { type: 'waiting', reason: waiting['type'] === ASK_QUESTION ? 'Has a question for you' : 'Needs your permission' }
  if (last?.['type'] === ERROR_MESSAGE) return { type: 'failed', message: last['quota'] ? 'Usage limit reached' : 'The task stopped with an error' }
  return last?.['status'] === CANCELED || last?.['status'] === INTERRUPTED ? { type: 'interrupted' } : null
}

interface Chat { id: string; database: string; stamp?: string; seen?: EventKind | null; state?: EventKind | null; waitingSince?: number; root: string; path: string; tail: LineTail; size: number; pid?: number; open: boolean; title?: string; cwd?: string; child?: boolean
  /** Whether the transcript's last reply is over (unknown until something is read), what was told since, and when. */
  over?: boolean; shown?: 'running' | 'background' | 'done'; told?: number }
/** What the local servers say goes on: a reply, or only something that one started. */
export type AntigravityWork = ReadonlyMap<string, 'running' | 'background'>

/**
 * Antigravity's app, CLI and IDE. Conversations live in `~/.gemini/<app>/brain/<id>`, and the process that owns one
 * keeps its presence file open.
 */
export class AntigravityWatcher {
  private roots: string[] = []
  private discovering = false
  private chats = new Map<string, Chat>()
  private timers: (() => void)[] = []
  private stopped = false
  private busy = false
  private searched = 0
  private locks = ''
  /** Between two searches of every process. Files left behind by a closed app have no owner to find: each search in vain waits longer. */
  private pause = SEARCH
  private work: AntigravityWork = new Map()
  constructor(private gemini: string, private sink: (e: AgentEvent) => void) {}
  async start(): Promise<void> {
    await this.recent()
    await this.presence()
    if (this.stopped) return
    this.timers.push(every(1000, () => this.check()), every(10000, () => void this.presence()), every(20000, () => void this.recent()))
  }
  stop(): void { this.stopped = true; for (const stop of this.timers) stop() }

  setWork(work: AntigravityWork): void { this.work = work; for (const chat of this.chats.values()) this.checkWork(chat) }
  /** After a reply, the transcript is silent until the next step: only the server tells that a task ended or a new reply began. */
  private checkWork(chat: Chat): void {
    const now = this.work.get(chat.id) ?? 'done'
    if (chat.size < 0 || chat.over === false || now === (chat.shown ?? 'done')) return
    if (now === 'running') {
      chat.shown = now
      this.sendAs(chat, { type: 'thinking' })
    } else this.send(chat, [{ kind: { type: 'turnFinished' }, time: chat.told = Math.max(Date.now(), chat.told ?? 0) }])
  }
  private sendAs(chat: Chat, kind: EventKind): void {
    if (chat.child) return
    chat.told = Math.max(Date.now(), chat.told ?? 0)
    this.sink({ provider: 'antigravity', sessionID: chat.id, origin: 'passive', cwd: chat.cwd, pid: chat.pid, time: chat.told, kind })
  }

  private chat(root: string, id: string): Chat {
    let chat = this.chats.get(id)
    if (!chat) {
      const path = join(root, 'brain', id, '.system_generated/logs/transcript.jsonl')
      this.chats.set(id, chat = { id, root, path, database: join(root, 'conversations', id + '.db'), tail: new LineTail(path), size: -1, open: false })
    }
    return chat
  }
  /** Conversations with activity in the last 20 minutes. */
  private async recent(): Promise<void> {
    if (this.discovering || this.stopped) return
    this.discovering = true
    try {
      this.roots = ['antigravity', 'antigravity-cli', 'antigravity-ide'].flatMap(name => {
        try { return [realpathSync(join(this.gemini, name))] } catch { return [] }
      })
      const cutoff = Date.now() - 1200000
      for (const [id, chat] of this.chats) {
        if (!chat.open && chat.state?.type !== 'waiting' && (fileStat(chat.path)?.mtimeMs ?? 0) < cutoff) this.chats.delete(id)
      }
      for (const root of this.roots) {
        const ids = await readdir(join(root, 'brain')).catch(() => [])
        // Limit concurrent disk work on installations with years of logs.
        for (let index = 0; index < ids.length; index += 16) {
          if (this.stopped) return
          await Promise.all(ids.slice(index, index + 16).map(async id => {
            if (this.chats.has(id)) return
            const info = await stat(join(root, 'brain', id, '.system_generated/logs/transcript.jsonl')).catch(() => null)
            if (!this.stopped && info && info.mtimeMs >= cutoff) this.chat(root, id)
          }))
        }
      }
    } finally { this.discovering = false }
  }
  private async presence(): Promise<void> {
    if (this.stopped || this.busy || process.platform === 'win32') return
    this.busy = true
    try {
      const files: { root: string; id: string; path: string }[] = []
      for (const root of this.roots) {
        const entries = await readdir(join(root, 'presence')).catch(() => null)
        if (!entries || this.stopped) continue
        const present = new Set<string>()
        for (const f of entries) if (f.endsWith('.lock')) {
          const id = f.slice(0, -5)
          present.add(id)
          files.push({ root, id, path: join(root, 'presence', f) })
        }
        for (const [id, chat] of this.chats) if (chat.open && chat.root === root && !present.has(id)) this.end(id)
      }
      if (!files.length) { this.locks = ''; return }
      // The apps that left their address, and the ones already found, are asked first: it is several times cheaper.
      const known = [...new Set([...antigravityServers(this.gemini).map(s => s.pid), ...[...this.chats.values()].flatMap(c => (c.open && c.pid ? [c.pid] : []))])].sort((a, b) => a - b)
      const owners = known.length ? await searchOwners(files.map(f => f.path), known) : new Map<string, number>()
      if (this.stopped || !owners) return
      const orphans = files.filter(f => !owners.has(f.path)).map(f => f.path), now = Date.now()
      // A new file, another app or an owner that left: look at every process again right away.
      const names = [...known, ...orphans].join()
      if (names !== this.locks) this.pause = SEARCH
      if (orphans.length && (names !== this.locks || now - this.searched > this.pause)) {
        const found = await searchOwners(orphans)
        if (this.stopped || !found) return
        this.pause = names === this.locks && !found.size ? Math.min(this.pause * 2, MAX_SEARCH) : SEARCH
        this.searched = now; this.locks = names
        for (const [path, pid] of found) owners.set(path, pid)
      }
      if (!orphans.length) this.locks = names
      for (const { root, id, path } of files) {
        const pid = owners.get(path), old = this.chats.get(id)
        if (pid) {
          const chat = this.chat(root, id), arrived = !chat.open
          chat.open = true; chat.pid = pid
          if (arrived) {
            const quiet = Date.now() - (fileStat(chat.path)?.mtimeMs ?? 0)
            // Recent steps come first, or they would look older than the arrival.
            if (quiet < 1200000) this.read(chat)
            else { chat.tail.readNew(); chat.size = fileStat(chat.path)?.size ?? -1; this.send(chat, [{ kind: { type: 'sessionStarted' }, time: Date.now() }]); this.checkWork(chat) }
          }
        } else if (old?.open) this.end(id)
      }
    } finally { this.busy = false }
  }
  private end(id: string): void {
    this.chats.delete(id)
    this.sink({ provider: 'antigravity', sessionID: id, kind: { type: 'sessionEnded' }, time: Date.now(), origin: 'passive' })
  }
  private check(): void {
    for (const chat of this.chats.values()) {
      if (chat.state?.type !== 'waiting') this.read(chat) // What was logged meanwhile must not hide the question.
      this.checkState(chat)
    }
  }
  private checkState(chat: Chat): void {
    const stamp = stampOf(chat.database, chat.database + '-wal')
    const same = (a?: EventKind | null, b?: EventKind | null) => (a ?? null) === (b ?? null) || JSON.stringify(a) === JSON.stringify(b)
    const before = chat.seen
    if (stamp !== chat.stamp) { chat.stamp = stamp; chat.seen = antigravityState(chat.database) }
    // Seen twice in a row: steps that are allowed on their own, and errors it retries, may pass through the same state.
    if (!same(chat.seen, before) || same(chat.seen, chat.state)) return
    const answered = chat.state?.type === 'waiting'
    chat.state = chat.seen
    if (answered && !chat.state) {
      // Prefer the real event. The database can confirm an answer seconds after
      // the transcript already finished, or just before that log is flushed.
      const since = chat.waitingSince ?? 0
      const last = this.read(chat)
      if (!last || last.time < since || last.kind.type === 'toolFinished') {
        this.send(chat, [{ kind: { type: 'thinking' }, time: Math.max(since, last?.time ?? 0) }])
      }
      chat.waitingSince = undefined
      return
    }
    const kind = chat.state
    if (!kind) return
    if (kind.type === 'waiting') chat.waitingSince = Date.now()
    // An error may be found long after it happened, when Knotch opens.
    const ended = kind.type === 'failed' || kind.type === 'interrupted'
    this.send(chat, [{ kind, time: ended ? Math.max(...[chat.database, chat.database + '-wal'].map(f => fileStat(f)?.mtimeMs ?? 0)) : chat.waitingSince! }])
  }
  private read(chat: Chat): { kind: EventKind; time: number } | undefined {
    const size = fileStat(chat.path)?.size
    if (size === undefined || size === chat.size) return
    const first = chat.size < 0
    chat.size = size
    const events = chat.tail.readNew().map(antigravityEvent).filter(e => e !== null)
    if (first && events.length) events.unshift({ kind: { type: 'sessionStarted' }, time: events[0]!.time })
    // Times are cut to the second and lines can come out of order: a new line is never older than what was already told.
    this.send(chat, events.map(e => ({ ...e, time: chat.told = Math.max(e.time, chat.told ?? 0) })))
    return events.at(-1)
  }
  private send(chat: Chat, events: { kind: EventKind; time: number }[]): void {
    if (!events.length) return
    if (!chat.title || !chat.cwd) this.describe(chat)
    if (chat.child) return // Subagents already show up in the main conversation.
    const base = { provider: 'antigravity' as const, sessionID: chat.id, origin: 'passive' as const, cwd: chat.cwd, pid: chat.pid }
    for (const { kind, time } of events) {
      if (kind.type !== 'sessionStarted') chat.over = kind.type === 'turnFinished'
      chat.shown = chat.over ? this.work.get(chat.id) ?? 'done' : undefined
      // A reply the server still works on is not over yet: it tells when it is.
      if (chat.shown !== 'running') this.sink({ ...base, time, kind: chat.shown === 'background' ? { type: 'background' } : kind })
    }
    if (chat.title) this.sink({ ...base, kind: { type: 'info', title: chat.title }, time: Date.now() })
  }
  private describe(chat: Chat): void {
    const row = rows(join(chat.root, 'conversation_summaries.db'), 'select title, workspace_uris, parent_conversation_id from conversation_summaries where conversation_id = ?', chat.id)?.[0]
    if (!row) return
    const title = str(row['title'])
    chat.title = title && redact(title, 60)
    chat.child = !!str(row['parent_conversation_id'])
    try { chat.cwd = fileURLToPath(String((JSON.parse(str(row['workspace_uris']) ?? '[]') as string[])[0])).replace(/(.)[\\/]$/, '$1') } catch { /* No folder open. */ }
  }
}
