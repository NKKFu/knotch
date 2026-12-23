import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UsageWindow } from '@shared/types'
import type { Payload } from './claude'
import { rows, stampOf } from './database'
import { geminiHome } from './hooks'
import { ownersOf } from './owners'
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

/**
 * Asks the open app for its limits. It leaves the port and key of its local server in a file only this user can read.
 * The key goes nowhere but back to that server, on this computer, and is not kept.
 */
export async function antigravityAppUsage(home = geminiHome()): Promise<UsageWindow[] | null> {
  for (const folder of ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(f => join(home, f, 'daemon'))) {
    for (const name of existsSync(folder) ? readdirSync(folder).filter(f => f.endsWith('.json')) : []) {
      try {
        const o = JSON.parse(readFileSync(join(folder, name), 'utf8')) as Payload, port = o['httpPort'], key = str(o['csrfToken'])
        if (typeof o['pid'] !== 'number' || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || !key) continue
        process.kill(o['pid'], 0) // Throws when the app is gone and only its file was left.
        const reply = await fetch(`http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`,
          { method: 'POST', body: '{}', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', 'X-Codeium-Csrf-Token': key } })
        const windows = reply.ok ? parseAntigravityUsage(await reply.text()) : null
        if (windows) return windows
      } catch { /* Closed, or a version that answers differently. */ }
    }
  }
  return null
}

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

interface Chat { id: string; database: string; stamp?: string; seen?: EventKind | null; state?: EventKind | null; root: string; path: string; lock: string; tail: LineTail; size: number; pid?: number; open: boolean; title?: string; cwd?: string; child?: boolean }

/**
 * Antigravity's app, CLI and IDE. Conversations live in `~/.gemini/<app>/brain/<id>`, and the process that owns one
 * keeps its presence file open.
 */
export class AntigravityWatcher {
  private roots: string[]
  private chats = new Map<string, Chat>()
  private timers: NodeJS.Timeout[] = []
  private stopped = false
  private busy = false
  private searched = 0
  private locks = ''
  constructor(gemini: string, private sink: (e: AgentEvent) => void) {
    this.roots = ['antigravity', 'antigravity-cli', 'antigravity-ide'].map(f => join(gemini, f)).filter(existsSync).map(f => realpathSync(f))
  }
  async start(): Promise<void> {
    if (!this.roots.length) return
    await this.recent()
    await this.presence()
    if (this.stopped) return
    this.timers.push(setInterval(() => this.check(), 1000), setInterval(() => void this.presence(), 10000), setInterval(() => void this.recent(), 20000))
  }
  stop(): void { this.stopped = true; this.timers.forEach(clearInterval) }

  private chat(root: string, id: string): Chat {
    let chat = this.chats.get(id)
    if (!chat) {
      const path = join(root, 'brain', id, '.system_generated/logs/transcript.jsonl')
      this.chats.set(id, chat = { id, root, path, database: join(root, 'conversations', id + '.db'), lock: join(root, 'presence', id + '.lock'), tail: new LineTail(path), size: -1, open: false })
    }
    return chat
  }
  /** Conversations with activity in the last 20 minutes. */
  private async recent(): Promise<void> {
    for (const root of this.roots) for (const id of await readdir(join(root, 'brain')).catch(() => [])) {
      if (this.chats.has(id)) continue
      const info = await stat(join(root, 'brain', id, '.system_generated/logs/transcript.jsonl')).catch(() => null)
      if (info && Date.now() - info.mtimeMs < 1200000) this.chat(root, id)
    }
  }
  private async presence(): Promise<void> {
    if (this.busy || process.platform === 'win32') return
    this.busy = true
    try {
      const files: { root: string; id: string; path: string }[] = []
      for (const root of this.roots) for (const f of await readdir(join(root, 'presence')).catch(() => []))
        if (f.endsWith('.lock')) files.push({ root, id: f.slice(0, -5), path: join(root, 'presence', f) })
      const names = files.map(f => f.path).join(), known = [...new Set([...this.chats.values()].flatMap(c => (c.open && c.pid ? [c.pid] : [])))]
      // Every process is only searched now and then; in between, just the ones already known.
      const all = names !== this.locks || Date.now() - this.searched > 30000
      if (!all && !known.length) return
      if (all) { this.searched = Date.now(); this.locks = names }
      const owners = await ownersOf(files.map(f => f.path), all ? [] : known)
      if (this.stopped) return
      for (const { root, id, path } of files) {
        const pid = owners.get(path), old = this.chats.get(id)
        if (pid) {
          const chat = this.chat(root, id), arrived = !chat.open
          chat.open = true; chat.pid = pid
          if (arrived) {
            const quiet = Date.now() - (statSync(chat.path, { throwIfNoEntry: false })?.mtimeMs ?? 0)
            // Recent steps come first, or they would look older than the arrival.
            if (quiet < 1200000) this.read(chat)
            else { chat.tail.readNew(); chat.size = statSync(chat.path, { throwIfNoEntry: false })?.size ?? -1; this.send(chat, [{ kind: { type: 'sessionStarted' }, time: Date.now() }]) }
          }
        } else if (old?.open) {
          this.chats.delete(id)
          this.sink({ provider: 'antigravity', sessionID: id, kind: { type: 'sessionEnded' }, time: Date.now(), origin: 'passive' })
        }
      }
    } finally { this.busy = false }
  }
  private check(): void {
    for (const chat of this.chats.values()) {
      if (chat.state?.type !== 'waiting') this.read(chat) // What was logged meanwhile must not hide the question.
      this.checkState(chat)
    }
  }
  private checkState(chat: Chat): void {
    const stamp = stampOf(chat.database, chat.database + '-wal'), same = (a?: EventKind | null, b?: EventKind | null) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    const before = chat.seen
    if (stamp !== chat.stamp) { chat.stamp = stamp; chat.seen = antigravityState(chat.database) }
    // Seen twice in a row: steps that are allowed on their own, and errors it retries, may pass through the same state.
    if (!same(chat.seen, before) || same(chat.seen, chat.state)) return
    const answered = chat.state?.type === 'waiting'
    chat.state = chat.seen
    // When work starts again after an error, the transcript tells.
    const kind = chat.state ?? (answered ? { type: 'thinking' as const } : null)
    if (!kind) return
    // An error may be found long after it happened, when Knotch opens.
    const ended = kind.type === 'failed' || kind.type === 'interrupted'
    this.send(chat, [{ kind, time: ended ? Math.max(...[chat.database, chat.database + '-wal'].map(f => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0)) : Date.now() }])
  }
  private read(chat: Chat): void {
    const size = statSync(chat.path, { throwIfNoEntry: false })?.size
    if (size === undefined || size === chat.size) return
    const first = chat.size < 0
    chat.size = size
    const events = chat.tail.readNew().map(antigravityEvent).filter(e => e !== null)
    if (first && events.length) events.unshift({ kind: { type: 'sessionStarted' }, time: events[0]!.time })
    this.send(chat, events)
  }
  private send(chat: Chat, events: { kind: EventKind; time: number }[]): void {
    if (!events.length) return
    if (!chat.title || !chat.cwd) this.describe(chat)
    if (chat.child) return // Subagents already show up in the main conversation.
    const base = { provider: 'antigravity' as const, sessionID: chat.id, origin: 'passive' as const, cwd: chat.cwd, pid: chat.pid }
    for (const e of events) this.sink({ ...base, ...e })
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
