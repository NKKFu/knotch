import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { every } from './beat'
import { fileStat, rows, stampOf } from './database'
import type { AgentEvent, EventKind } from './reducer'
import { asObject, redact } from './summary'
import { LineTail } from './tail'

/**
 * A Codex conversation running on another computer leaves no rollout here. The desktop app does keep two local traces:
 * a thread catalog that says which threads are remote, and its own log, which names a thread and its turn state.
 * A conversation in Codex Cloud is missing from that catalog: the log names its host, and the app's saved state describes it.
 * Only ids, the state, the title or description and the folder are read. No conversation text.
 */

export const codexDesktopLogs = () => join(homedir(), 'Library/Logs/com.openai.codex')

export interface Signal { time: number; thread: string; turn?: string; state: 'running' | 'done' | 'interrupted' | 'failed' }

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) \w+ \[(host-app-server-manager|electron-message-handler)\] (.*)$/
const field = (text: string, name: string) => new RegExp(`(?:^| )${name}=(${UUID})(?: |$)`, 'i').exec(text)?.[1]

export function parseSignal(line: string): Signal | null {
  const match = LINE.exec(line)
  if (!match) return null
  const time = Date.parse(match[1]!), source = match[2]!, text = match[3]!
  const signal = (state: Signal['state'], thread?: string, turn?: string): Signal | null => thread && time ? { time, thread, turn, state } : null
  if (source === 'electron-message-handler') {
    return text.startsWith('[desktop-notifications] received turn-complete ')
      ? signal('done', field(text, 'conversationId'), field(text, 'turnId')) : null
  }
  // Written when the app attaches to a thread, with the state of its latest turn.
  if (text.startsWith('maybe_resume_success ')) {
    const status = / latestTurnStatus=(\w+)/.exec(text)?.[1]
    const state = status === 'inProgress' ? 'running' : status === 'completed' ? 'done'
      : status === 'interrupted' ? 'interrupted' : status === 'failed' ? 'failed' : null
    return state && signal(state, field(text, 'conversationId'), field(text, 'latestTurnId'))
  }
  // Stopped from this app. Nothing else in the log says that the turn is over.
  if (text.startsWith('Sending turn interrupt ')) return signal('interrupted', field(text, 'threadId'), field(text, 'turnId'))
  // A turn sent from this Mac, then the steps streamed back from the other computer.
  if (text.startsWith('Reasoning summary turn-start ')) return signal('running', field(text, 'conversationId'))
  if (text.startsWith('Reasoning summary item ')) return signal('running', field(text, 'threadId'), field(text, 'turnId'))
  return null
}

/** The app's name for the host of every Codex Cloud conversation. */
const CLOUD = 'durable'
/** The conversation a log line places in Codex Cloud. */
export function parseCloudThread(line: string): string | null {
  const text = LINE.exec(line)?.[3]
  return text && / hostId=durable(?: |$)/.test(text) ? field(text, 'threadId') ?? field(text, 'conversationId') ?? null : null
}

/** Turn ids are UUIDv7: the first 48 bits are the time the turn began. */
function turnStart(turn: string | undefined, seen: number): number {
  if (!turn || turn[14] !== '7') return seen
  return Math.min(seen, parseInt(turn.slice(0, 8) + turn.slice(9, 13), 16))
}

/** A step can still arrive this long after a stop. One that comes later means that the stop did not work. */
const LATE = 10000
/** Older than this, a state in the log says nothing about now. */
const FRESH = 20 * 60000

export class CodexRemoteWatcher {
  private tails = new Map<string, LineTail>()
  private waiting: Signal[] = []
  private finished = new Map<string, { turn: string; until: number }>()
  private cloud = new Set<string>()
  private stamp = ''
  private timer?: () => void
  constructor(private logs: string, private database: string, private sink: (event: AgentEvent) => void, private state?: string) {}

  start(): void {
    this.poll()
    this.timer = every(2000, () => this.poll())
  }

  stop(): void { this.timer?.() }

  poll(now = Date.now()): void {
    const fresh: Signal[] = []
    for (const path of this.recentLogs(now)) {
      let tail = this.tails.get(path)
      if (!tail) this.tails.set(path, tail = new LineTail(path, undefined, 2_000_000))
      for (const line of tail.lines()) {
        const signal = parseSignal(line)
        if (signal) fresh.push(signal)
        const thread = parseCloudThread(line)
        if (thread && !this.cloud.has(thread)) { this.cloud.add(thread); this.stamp = '' }
      }
    }
    this.waiting = [...this.waiting, ...fresh].filter(s => now - s.time < FRESH).sort((a, b) => a.time - b.time).slice(-500)
    if (!this.waiting.length) return
    // The catalog may learn of a thread after the log does: ask again only when something changed.
    const stamp = [this.database, this.state].map(path => path && stampOf(path, path + '-wal')).join()
    if (!fresh.length && stamp === this.stamp) return
    this.stamp = stamp
    this.deliver()
  }

  /** The app files its logs by UTC day, one per process. */
  private recentLogs(now: number): string[] {
    const found: string[] = []
    for (const day of new Set([now - FRESH, now].map(t => new Date(t).toISOString().slice(0, 10)))) {
      const folder = join(this.logs, ...day.split('-'))
      let names: string[]
      try { names = readdirSync(folder) } catch { continue }
      for (const name of names) {
        const path = join(folder, name), info = name.endsWith('.log') ? fileStat(path) : undefined
        if (info && now - info.mtimeMs < FRESH) found.push(path)
      }
    }
    return found
  }

  private deliver(): void {
    const ids = [...new Set(this.waiting.map(s => s.thread))]
    const catalog = rows(this.database, `SELECT t.thread_id, t.host_id, h.host_kind, t.display_title, t.cwd
      FROM local_thread_catalog t JOIN local_thread_catalog_hosts h ON h.host_id = t.host_id
      WHERE t.thread_id IN (${ids.map(() => '?').join(',')})`, ...ids)
    const cloud = this.cloudThreads(ids)
    if (!catalog && !cloud.size) return
    // A thread that also exists on this Mac has a rollout, and the rollout reader follows it.
    const local = new Set((catalog ?? []).filter(r => r['host_kind'] === 'local').map(r => r['thread_id']))
    const remote = new Map<string, Record<string, unknown>>([...cloud, ...(catalog ?? []).filter(r => (r['host_kind'] === 'remote-control' || r['host_kind'] === 'ssh') && !local.has(r['thread_id']))
      .map(r => [String(r['thread_id']), r] as const)])
    this.waiting = this.waiting.filter(signal => {
      if (local.has(signal.thread)) return false
      const row = remote.get(signal.thread)
      if (!row) return true
      this.send(signal, row)
      return false
    })
  }

  /** Which of these run in Codex Cloud, from the log or, when that line is long gone, from the app's saved state. */
  private cloudThreads(ids: string[]): Map<string, Record<string, unknown>> {
    const saved = (this.state && rows(this.state, `SELECT key, value FROM settings
      WHERE key IN ('thread-project-membership-host-ids', 'thread-descriptions-v1')`)) || []
    const values = (key: string) => saved.filter(r => r['key'] === key).flatMap((r): Record<string, unknown>[] => {
      try { const value = asObject(JSON.parse(String(r['value']))); return value ? [value] : [] } catch { return [] }
    })
    const hosts = values('thread-project-membership-host-ids'), titles = values('thread-descriptions-v1')
    return new Map(ids.filter(id => this.cloud.has(id) || hosts.some(h => h[id] === CLOUD))
      .map(id => [id, { host_id: CLOUD, display_title: titles.find(t => typeof t[id] === 'string')?.[id] }]))
  }

  private send({ thread, turn, state, time }: Signal, row: Record<string, unknown>): void {
    // A step that arrives after the end of its own turn does not restart it.
    const over = this.finished.get(thread)
    if (state === 'running' && turn && over?.turn === turn && time < over.until) return
    if (state !== 'running' && turn) this.finished.set(thread, { turn, until: state === 'interrupted' ? time + LATE : Infinity })
    const base = {
      provider: 'codex', sessionID: thread, origin: 'passive', host: String(row['host_id']),
      cwd: typeof row['cwd'] === 'string' && row['cwd'] ? row['cwd'] : undefined
    } as const
    const emit = (kind: EventKind, at = time) => this.sink({ ...base, kind, time: at })
    if (state === 'running') {
      emit({ type: 'turnStarted' }, turnStart(turn, time))
      emit({ type: 'thinking' })
    } else if (state === 'failed') emit({ type: 'failed', message: 'The task stopped with an error' })
    else emit({ type: state === 'done' ? 'turnFinished' : 'interrupted' })
    const title = row['display_title']
    if (typeof title === 'string' && title.trim()) emit({ type: 'info', title: redact(title, 60) })
  }
}
