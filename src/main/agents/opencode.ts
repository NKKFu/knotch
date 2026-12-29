import { existsSync, realpathSync } from 'node:fs'
import { every } from './beat'
import type { Payload } from './claude'
import { rows, stampOf } from './database'
import { ownersOf } from './owners'
import type { AgentEvent, EventKind } from './reducer'
import { alive } from './store'
import { asObject, redact, toolDetail, toolName } from './summary'

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
interface Session { id: string; cwd: string; title?: string; busy: number; idle: number; outcome?: string }
const isBusy = (s: Session) => s.busy > s.idle

/** Only the session tables; the account and credential tables, in the same file, never enter a query. */
export function openCodeSessions(path: string, since: number): Session[] {
  return (rows(path, `select id, directory, title, time_busy, time_idle, idle_outcome from session_v2
    where parent_id is null and time_archived is null and time_updated > ? order by time_updated desc limit 20`, since) ?? []).flatMap(r =>
    str(r['id']) && str(r['directory']) ? [{ id: String(r['id']), cwd: String(r['directory']), title: str(r['title']), busy: Number(r['time_busy'] ?? 0), idle: Number(r['time_idle'] ?? 0), outcome: str(r['idle_outcome']) }] : [])
}
/** The session's last tool and whether it is still running. */
export function openCodeTool(path: string, session: string): { key: string; kind: EventKind } | null {
  const data = str(rows(path, "select data from session_part where session_id = ? and type = 'tool' order by time_updated desc limit 1", session)?.[0]?.['data'])
  if (!data) return null
  try {
    const o = JSON.parse(data) as Payload, state = asObject(o['state'])
    if (!state) return null
    const status = str(state['status']) ?? '', key = `${str(o['id']) ?? ''}·${status}`
    if (status === 'completed' || status === 'error') return { key, kind: { type: 'toolFinished' } }
    return { key, kind: { type: 'toolStarted', name: toolName(str(o['name']) ?? 'Tool'), summary: toolDetail(state['input']) } }
  } catch { return null }
}
/** OpenCode uses each provider's key and has no limit of its own; its card shows today's use. */
export function openCodeToday(path: string, now = new Date()): string[] | null {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), n = (key: string) => `coalesce(json_extract(data,'$.tokens.${key}'),0)`
  const row = rows(path, `select coalesce(sum(json_extract(data,'$.cost')),0) cost, coalesce(sum(${['input', 'output', 'reasoning', 'cache.read', 'cache.write'].map(n).join('+')}),0) tokens
    from session_message where type = 'assistant' and time_created >= ?`, start)?.[0]
  if (!row) return null
  if (!Number(row['tokens'])) return ['No usage today']
  return [`${Number(row['tokens']).toLocaleString('en', { notation: 'compact', maximumFractionDigits: 1 })} tokens today`, Number(row['cost']).toLocaleString('en', { style: 'currency', currency: 'USD' })]
}

/** OpenCode 2.x keeps its sessions in one database, checked by size and time because it stays open. */
export class OpenCodeWatcher {
  private known = new Map<string, { session: Session; tool?: string }>()
  private pid?: number
  private stamp = ''
  private timers: (() => void)[] = []
  private scanning = false
  private again = false
  private stopped = false
  constructor(private database: string, private sink: (e: AgentEvent) => void) {}

  async start(): Promise<void> {
    this.check()
    this.timers.push(every(1000, () => this.check()), every(10000, () => { if (this.known.size && this.pid && !alive(this.pid)) void this.scan() }))
  }
  stop(): void { this.stopped = true; for (const stop of this.timers) stop() }

  private check(): void {
    const stamp = stampOf(this.database, this.database + '-wal')
    if (stamp === this.stamp || !existsSync(this.database)) return
    this.stamp = stamp
    void this.scan()
  }
  private async owner(): Promise<number | undefined> {
    if (this.pid && alive(this.pid)) return this.pid
    const path = realpathSync(this.database)
    return this.pid = (await ownersOf([path])).get(path)
  }
  private async scan(): Promise<void> {
    if (this.scanning) { this.again = true; return }
    this.scanning = true
    try {
      const pid = await this.owner()
      // Windows cannot say who has the file open: a recent change is the only sign.
      if (!this.stopped) this.compare(pid, pid !== undefined || process.platform === 'win32')
    } catch { /* The database went away. */ } finally {
      this.scanning = false
      if (this.again) { this.again = false; void this.scan() }
    }
  }
  private compare(pid: number | undefined, live: boolean): void {
    // Short runs close the database right after finishing: the result still has to be read.
    if (!live && !this.known.size) return
    const now = Date.now()
    for (const session of openCodeSessions(this.database, now - 1800000)) {
      const old = this.known.get(session.id)
      if (!live && !old) continue
      const send = (kind: EventKind, time = Date.now()) => this.sink({ provider: 'opencode', sessionID: session.id, kind, time, origin: 'passive', cwd: session.cwd, pid })
      let tool = old?.tool
      if (!old) send({ type: 'sessionStarted' }, Math.min(session.busy, session.idle))
      if (isBusy(session)) {
        const latest = openCodeTool(this.database, session.id)
        if (!old || !isBusy(old.session)) { send({ type: 'turnStarted' }, session.busy); tool = latest?.key }
        else if (latest && latest.key !== tool) { tool = latest.key; send(latest.kind) }
      } else if (old && isBusy(old.session)) {
        if (session.outcome === 'failed' || session.outcome === 'error') send({ type: 'failed', message: 'The task stopped with an error' })
        else send({ type: ['interrupted', 'aborted', 'cancelled'].includes(session.outcome ?? '') ? 'interrupted' : 'turnFinished' })
      }
      if (session.title && session.title !== old?.session.title) send({ type: 'info', title: redact(session.title, 60) })
      this.known.set(session.id, { session, tool })
    }
    if (!live) {
      for (const [id, last] of this.known) if (isBusy(last.session)) this.sink({ provider: 'opencode', sessionID: id, kind: { type: 'interrupted' }, time: Date.now(), origin: 'passive' })
      this.known.clear()
    }
  }
}
