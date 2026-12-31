import type { AgentEvent, EventKind } from './reducer'
import { asObject, redact } from './summary'

/** Marks a session that only opens on claude.ai. */
export const CLAUDE_CLOUD = 'cloud'
const ACTIVE = 20_000, QUIET = 60_000, IDLE = 300_000, MAX_RETRY = 600_000, RECENT = 1_800_000

export interface CloudSession { id: string; state: 'running' | 'waiting' | 'done' | 'failed' | 'archived' | 'unknown'; live: boolean; time?: number; title?: string; repository?: string }

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined)

/** The CLI's answer to `list_cloud_sessions`; null when it gave none, such as signed out or an older version. */
export function parseClaudeCloud(output: string): CloudSession[] | null {
  for (const line of output.split('\n')) {
    if (!line.includes('"cloud"')) continue
    let response: Record<string, unknown> | undefined
    try { response = asObject(asObject(JSON.parse(line))?.['response']) } catch { continue }
    if (response?.['request_id'] !== 'cloud') continue
    const answer = asObject(response['response'])
    if (answer?.['status'] !== 'ok' || !Array.isArray(answer['sessions'])) return null
    return answer['sessions'].flatMap(value => {
      const s = asObject(value), id = s?.['id']
      // Remote Control sessions ("bridge") run on a computer, where Knotch follows them from their own files.
      if (!s || typeof id !== 'string' || !/^session_[A-Za-z0-9]{1,64}$/.test(id) || s['environment_kind'] !== 'anthropic_cloud') return []
      const status = s['status'], worker = s['worker_status'], title = str(s['title'])
      const state = status === 'archived' || s['lifecycle_status'] === 'archived' ? 'archived'
        : status === 'requires_action' || worker === 'requires_action' ? 'waiting'
        : status === 'running' ? 'running'
        : status !== 'idle' ? 'unknown'
        : asObject(s['summary'])?.['status_category'] === 'failed' ? 'failed' : 'done'
      return [{ id, state, live: s['connection_status'] !== 'disconnected', time: Date.parse(str(s['last_event_at']) ?? '') || undefined,
        title: title && redact(title, 60), repository: str(asObject(s['repository'])?.['name']) }]
    })
  }
  return null
}

/**
 * Claude Code sessions in the cloud leave nothing on this computer. The CLI lists them with its own login:
 * Knotch asks it now and then, and never sees the login.
 */
export class ClaudeCloudSessions {
  private seen = new Map<string, CloudSession>()
  private timer?: NodeJS.Timeout
  private generation = 0
  private running = false
  /** Asks at once instead of at the next turn; only while waiting for one, after an answer. */
  private early?: () => void
  private answered = 0
  constructor(private read: () => Promise<CloudSession[] | null>, private sink: (events: AgentEvent[]) => void) {}

  update(on: boolean): void {
    if (on === this.running && (on || !this.seen.size)) return
    this.running = on
    this.generation++
    this.early = undefined
    clearTimeout(this.timer)
    if (on) { void this.poll(this.generation, true, QUIET); return }
    const events = [...this.seen.keys()].map(id => this.event(id, { type: 'sessionEnded', lost: true }))
    this.seen.clear()
    if (events.length) this.sink(events)
  }

  pause(): void {
    this.running = false
    this.generation++
    this.early = undefined
    clearTimeout(this.timer)
  }

  private async poll(generation: number, first: boolean, delay: number): Promise<void> {
    const rows = await this.read().catch(() => null)
    if (generation !== this.generation) return
    // No answer says nothing about the sessions: keep them, and ask less and less often.
    if (rows) this.receive(rows, first)
    const now = Date.now(), next = !rows ? Math.min(delay * 2, MAX_RETRY)
      : [...this.seen.values()].some(s => s.state === 'running' || s.state === 'waiting') ? ACTIVE
      // Each question starts the whole CLI: without activity in the last half hour it is asked less, and whenever the panel opens.
      : rows.some(r => now - (r.time ?? now) < RECENT) ? QUIET : Math.min(Math.max(delay, QUIET) * 2, IDLE)
    const ask = () => { this.early = undefined; clearTimeout(this.timer); void this.poll(generation, first && !rows, next) }
    this.timer = setTimeout(ask, next)
    if (rows) { this.answered = now; this.early = ask }
  }
  /** The panel opened: what it shows should not be older than a minute. */
  refresh(): void { if (Date.now() - this.answered >= QUIET) this.early?.() }

  private receive(rows: CloudSession[], first: boolean): void {
    const events: AgentEvent[] = [], present = new Set(rows.filter(r => r.state !== 'archived').map(r => r.id)), now = Date.now()
    for (const id of this.seen.keys()) if (!present.has(id)) { this.seen.delete(id); events.push(this.event(id, { type: 'sessionEnded' })) }
    for (const row of rows) {
      const old = this.seen.get(row.id), active = row.state === 'running' || row.state === 'waiting'
      if (row.state === 'archived' || row.state === 'unknown' || (!old && !active)) continue
      this.seen.set(row.id, row)
      // What was already going on when Knotch arrived is old news.
      const time = first ? Math.min(now, row.time ?? now) : now
      // Repeated while it runs, so that a long step does not look like silence. A lost machine stays "running" forever: that is silence.
      if (row.state !== old?.state || (row.state === 'running' && row.live)) events.push(this.event(row.id,
        row.state === 'running' ? { type: 'thinking' } : row.state === 'waiting' ? { type: 'waiting', reason: 'Needs your permission' }
          : row.state === 'failed' ? { type: 'failed', message: 'The task stopped with an error' } : { type: 'turnFinished' }, time, row.repository))
      if (row.title && row.title !== old?.title) events.push(this.event(row.id, { type: 'info', title: row.title }, time))
    }
    if (events.length) this.sink(events)
  }
  private event(sessionID: string, kind: EventKind, time = Date.now(), cwd?: string): AgentEvent {
    return { provider: 'claude', sessionID, kind, time, origin: 'passive', host: CLAUDE_CLOUD, cwd }
  }
}
