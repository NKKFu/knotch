import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { UsageWindow } from '@shared/types'
import { every } from './beat'
import { ClaudeDesktopSessions } from './claude-desktop'
import type { AgentEvent, EventKind } from './reducer'
import { alive } from './store'
import { asObject, redact, toolDetail, toolName } from './summary'
import { LineTail } from './tail'

export type Payload = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

const ERRORS: Record<string, string> = {
  rate_limit: 'Usage limit reached', authentication_failed: 'Authentication failed', oauth_org_not_allowed: 'Authentication failed',
  billing_error: 'Billing problem on the account', account_on_hold: 'Billing problem on the account', server_error: 'Server overloaded or unavailable',
  max_output_tokens: 'The reply went over the maximum size', model_not_found: 'Model not found'
}
/** Tools that need an answer in Claude Code itself. */
const QUESTIONS: Record<string, string> = { AskUserQuestion: 'Has a question for you', ExitPlanMode: 'Plan ready for review' }
export const needsTool = (tool: string) => Object.hasOwn(QUESTIONS, tool)

/** Hook events of Claude Code; Codex uses the same shape. */
export function hookEvents(p: Payload): EventKind[] {
  const raw = str(p['tool_name']) ?? '', tool = toolName(raw)
  switch (p['hook_event_name']) {
    case 'SessionStart': return [{ type: 'sessionStarted' }, { type: 'info', model: str(p['model']) }]
    case 'UserPromptSubmit': return [{ type: 'turnStarted' }]
    case 'PreToolUse':
      if (needsTool(raw)) return [{ type: 'waiting', reason: QUESTIONS[raw] }]
      return [{ type: 'toolStarted', name: p['agent_id'] ? `Subagent · ${tool}` : tool, summary: toolDetail(p['tool_input']) }]
    case 'PostToolUse':
    case 'PostToolUseFailure': return [{ type: 'toolFinished' }]
    case 'PermissionRequest': return [{ type: 'waiting', reason: `Permission for ${tool}` }]
    case 'Notification':
      if (p['notification_type'] === 'permission_prompt') return [{ type: 'waiting', reason: 'Needs your permission' }]
      return ['elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'].includes(str(p['notification_type']) ?? '')
        ? [{ type: 'waiting', reason: 'Needs your input' }] : []
    case 'Stop': {
      // Commands or subagents still running: the reply is over, the work is not.
      return [{ type: Array.isArray(p['background_types']) && p['background_types'].length ? 'background' : 'turnFinished' }]
    }
    case 'StopFailure': return [{ type: 'failed', message: ERRORS[str(p['error']) ?? ''] ?? 'The task stopped with an error' }]
    case 'Interrupt': return [{ type: 'interrupted' }]
    case 'SessionEnd': return [{ type: 'sessionEnded' }]
    default: return []
  }
}

/** From transcripts, only the tool name and its target. Other lines are dropped without being interpreted. */
export function transcriptEvents(line: string, session: string): AgentEvent[] {
  if (!line.includes('"type":"tool_use"') && !line.includes('"type":"tool_result"') && !line.includes('"rate_limit_event"')) return []
  let o: Payload
  try { o = JSON.parse(line) as Payload } catch { return [] }
  const time = Date.parse(str(o['timestamp']) ?? ''), blocks = asObject(o['message'])?.['content']
  if (o['type'] === 'rate_limit_event' && time && !o['isSidechain']) {
    const info = asObject(o['rate_limit_info']), used = info?.['utilization'], reset = info?.['resetsAt'] ?? info?.['resets_at']
    const type = info?.['rateLimitType'] ?? info?.['rate_limit_type']
    if ((type !== 'five_hour' && type !== 'seven_day') || typeof used !== 'number' || !Number.isFinite(used)) return []
    const window = { label: type === 'five_hour' ? '5 hours' : 'Weekly', usedPercent: Math.min(100, Math.max(0, used * 100)),
      resetsAt: typeof reset === 'number' ? reset * 1000 : undefined }
    return [{ provider: 'claude', sessionID: session, kind: { type: 'usage', windows: [window], partial: true }, time, origin: 'passive' }]
  }
  if ((o['type'] !== 'assistant' && o['type'] !== 'user') || o['isSidechain'] === true || !time || !Array.isArray(blocks)) return []
  return blocks.flatMap((block: unknown): AgentEvent[] => {
    const b = asObject(block)
    if (!b) return []
    const kind: EventKind | null = b['type'] === 'tool_use' && o['type'] === 'assistant'
      ? { type: 'toolStarted', name: toolName(str(b['name']) ?? 'Tool'), summary: toolDetail(b['input']) }
      : b['type'] === 'tool_result' && o['type'] === 'user' ? { type: 'toolFinished' } : null
    return kind ? [{ provider: 'claude', sessionID: session, kind, time, origin: 'passive' }] : []
  })
}

/** Whether a transcript line ends the reply (its time), starts or continues one (0), or says nothing about it (null). */
export function replyEnd(line: string): number | null {
  if (!/"type":"(user|assistant)"/.test(line) || line.includes('"isSidechain":true')) return null
  if (!line.includes('"stop_reason":"end_turn"')) return 0
  try { return Date.parse(str((JSON.parse(line) as Payload)['timestamp']) ?? '') || null } catch { return null }
}

/** A background command, monitor or subagent that a transcript line starts or ends. Only its identifier is used. */
export function backgroundTask(line: string): { id: string; running: boolean; time: number } | null {
  if (!/"(backgroundTaskId|taskId|task_id|agentId)":|<task-id>/.test(line)) return null
  let o: Payload
  try { o = JSON.parse(line) as Payload } catch { return null }
  const time = Date.parse(str(o['timestamp']) ?? ''), r = asObject(o['toolUseResult'])
  if (!time || o['isSidechain'] === true) return null
  if (r) {
    // `taskId` alone is also an item of the to-do list.
    const started = str(r['backgroundTaskId']) ?? ('persistent' in r ? str(r['taskId']) : undefined) ?? (r['isAsync'] === true || r['status'] === 'async_launched' ? str(r['agentId']) : undefined)
    const stopped = str(r['task_id'])
    return started ? { id: started, running: true, time } : stopped ? { id: stopped, running: false, time } : null
  }
  const notified = o['type'] === 'queue-operation' ? o['content'] : asObject(o['origin'])?.['kind'] === 'task-notification' ? asObject(o['message'])?.['content'] : null
  if (!notified) return null
  // Without a final status it is only news from a task that goes on.
  const text = typeof notified === 'string' ? notified : JSON.stringify(notified), id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1]
  return id && /<status>\w+<\/status>/.test(text) ? { id, running: false, time } : null
}

export interface Record_ { started: number; session: string; status: 'idle' | 'busy' | 'background' | 'waiting'; cwd: string; time: number; pid: number; title?: string; waitingFor?: string; host?: string }
/** `~/.claude/sessions/<pid>.json`. Undocumented: with any field missing, the session is ignored. */
export function parseRecord(o: Payload): Record_ | null {
  const session = str(o['sessionId']), raw = str(o['status']), cwd = str(o['cwd']), pid = o['pid']
  if (!session || !raw || !cwd || typeof pid !== 'number') return null
  const stamp = o['statusUpdatedAt'] ?? o['updatedAt']
  return {
    session, cwd, pid, started: typeof o['startedAt'] === 'number' ? o['startedAt'] : 0, title: str(o['name']), waitingFor: str(o['waitingFor']), host: str(o['hostSessionId']), time: typeof stamp === 'number' ? stamp : Date.now(),
    // `shell`: the reply is over and a background command is still running.
    status: raw === 'idle' ? 'idle' : raw === 'shell' ? 'background' : raw.includes('wait') || raw.includes('input') ? 'waiting' : 'busy'
  }
}
const reason = (raw = '') => (raw.includes('permission') ? 'Needs your permission' : raw.includes('input') ? 'Asked you a question' : 'Waiting for you')

/** Watches the records Claude Code keeps on disk. The `.key` files beside them are secrets and are never opened. */
export class ClaudeWatcher {
  private known = new Map<string, Record_>()
  private tails = new Map<string, LineTail>()
  private paths = new Map<string, string>()
  private retryAfter = new Map<string, number>()
  /** When the reply ended in sessions still marked busy, and whether that was already told. */
  private ended = new Map<string, { at: number; told: boolean }>()
  private sizes = new Map<string, number>()
  private tasks = new Map<string, { running: Set<string>; since: number; lastEnd: number }>()
  private watchers: FSWatcher[] = []
  private timer?: () => void
  private debounce?: NodeJS.Timeout
  private desktop: ClaudeDesktopSessions
  constructor(private home: string, private ignore: (cwd: string) => boolean, private sink: (e: AgentEvent) => void, desktopRoots: string[] = []) {
    this.desktop = new ClaudeDesktopSessions(desktopRoots, join(home, 'projects'), ignore, sink)
  }

  start(): void {
    this.scan()
    this.scanDesktop()
    const soon = () => { this.debounce ??= setTimeout(() => { this.debounce = undefined; this.scan() }, 40) }
    try { this.watchers.push(watch(join(this.home, 'sessions'), soon).on('error', () => {})) } catch { /* Not there yet: the timer finds it. */ }
    let round = 0
    this.timer = every(1000, () => {
      if (++round % 10 === 0) {
        this.scan()
        this.scanDesktop()
      }
      let changed = false
      for (const r of this.known.values()) {
        this.readTranscript(r)
        if (r.status === 'busy') this.checkSubagents(r)
        else if (r.status !== 'waiting' && this.inBackground(r) !== (r.status === 'background')) changed = true
      }
      if (changed) this.scan()
    })
  }
  stop(): void { this.timer?.(); clearTimeout(this.debounce); for (const w of this.watchers) w.close() }

  private scanDesktop(): void {
    this.desktop.scan(Date.now(), new Set([...this.known.values()].map(record => record.session)))
  }

  private scan(): void {
    const folder = join(this.home, 'sessions'), present = new Set<string>()
    let files: string[] = []
    try { files = readdirSync(folder).filter(f => f.endsWith('.json')) } catch { return }
    for (const name of files) {
      let r: Record_ | null = null
      try { r = parseRecord(JSON.parse(readFileSync(join(folder, name), 'utf8')) as Payload) } catch { if (this.known.has(name)) present.add(name); continue }
      if (!r || !alive(r.pid) || this.ignore(r.cwd)) continue
      present.add(name)
      const old = this.known.get(name), same = old?.session === r.session
      // Claude's app marks as idle a session whose reply is over, even with tasks still running.
      if (r.status === 'idle') { this.readTranscript(r); if (this.inBackground(r)) r.status = 'background' }
      // The record itself did not change: what did is what we know about its tasks.
      if (same && old && old.status !== r.status && r.time <= old.time) r.time = Date.now()
      this.known.set(name, r)
      if (old && !same) this.end(old)
      if (!same || old?.status !== r.status) {
        if (r.status !== 'busy') this.ended.delete(r.session)
        const wasBusy = same && old?.status !== 'idle'
        this.emit(r, r.status === 'waiting' ? { type: 'waiting', reason: reason(r.waitingFor) } : r.status === 'busy' ? { type: 'thinking' } : r.status === 'background' ? { type: 'background' } : { type: wasBusy ? 'turnFinished' : 'sessionStarted' })
        if (r.status === 'busy') this.readTranscript(r)
      }
      if (r.title && (!same || old?.title !== r.title)) this.emit(r, { type: 'info', title: redact(r.title, 60) })
    }
    for (const [name, r] of this.known) if (!present.has(name)) { this.known.delete(name); this.end(r) }
  }
  private emit(r: Record_, kind: EventKind): void { this.sink({ provider: 'claude', sessionID: r.session, kind, time: r.time, origin: 'passive', cwd: r.cwd, pid: r.pid, host: r.host }) }
  private inBackground(r: Record_): boolean {
    const t = this.tasks.get(r.session)
    // Tasks do not outlive the process that started them. After the last one, a new reply usually begins at once.
    return !!t && t.since >= r.started && (t.running.size > 0 || Date.now() - t.lastEnd < 3000)
  }
  /** With subagents in the background, the record stays busy after the reply. The pause skips the moment before it turns idle. */
  private checkSubagents(r: Record_): void {
    const e = this.ended.get(r.session)
    if (!e || e.told || e.at < r.time || Date.now() - e.at < 2000) return
    e.told = true
    this.emit({ ...r, time: Date.now() }, { type: 'background' })
  }
  private end(r: Record_): void {
    this.ended.delete(r.session); this.tasks.delete(r.session); this.retryAfter.delete(r.session)
    this.sizes.delete(r.session); this.tails.delete(r.session); this.paths.delete(r.session)
    this.sink({ provider: 'claude', sessionID: r.session, kind: { type: 'sessionEnded' }, time: Date.now(), origin: 'passive' })
  }

  /** Tasks count in any state; steps only while the session works, or old ones would bring an idle session back. */
  private readTranscript({ session, status }: Record_): void {
    const path = this.paths.get(session) ?? this.locate(session)
    if (!path) return
    let size: number | undefined, startedAt: number | undefined
    try {
      const info = statSync(path, { throwIfNoEntry: false })
      size = info?.size
      startedAt = info?.birthtimeMs
    } catch { return }
    if (size === undefined) { this.paths.delete(session); this.sizes.delete(session); this.tails.delete(session); return }
    if (size === this.sizes.get(session)) return
    this.sizes.set(session, size)
    let tail = this.tails.get(session)
    // The first reading goes further back, to find tasks that are still running, but only its end is news.
    const first = !tail
    if (!tail) this.tails.set(session, tail = new LineTail(path, undefined, 3_000_000))
    const recent: string[] = []
    for (const line of tail.lines()) {
      if (!first) this.readStep(session, status, line, startedAt)
      else if (recent.push(line) > 200) recent.shift()
      const task = backgroundTask(line)
      if (!task) continue
      const t = this.tasks.get(session) ?? { running: new Set<string>(), since: 0, lastEnd: 0 }
      if (task.running) { t.running.add(task.id); t.since = task.time } else if (t.running.delete(task.id) && !t.running.size) t.lastEnd = task.time
      this.tasks.set(session, t)
    }
    for (const line of recent) this.readStep(session, status, line, startedAt)
  }
  private readStep(session: string, status: Record_['status'], line: string, startedAt?: number): void {
    if (status !== 'busy' && !line.includes('"rate_limit_event"')) return
    const end = replyEnd(line)
    if (end) this.ended.set(session, { at: end, told: this.ended.get(session)?.told ?? false })
    else if (end === 0) {
      // A result arrived and a new reply began.
      if (this.ended.get(session)?.told) this.sink({ provider: 'claude', sessionID: session, kind: { type: 'thinking' }, time: Date.now(), origin: 'passive' })
      this.ended.delete(session)
    }
    for (const e of transcriptEvents(line, session)) {
      if (e.kind.type === 'usage') e.kind.startedAt = startedAt
      this.sink(e)
    }
  }
  private locate(session: string): string | undefined {
    if ((this.retryAfter.get(session) ?? 0) > Date.now()) return
    const root = join(this.home, 'projects')
    try {
      for (const folder of readdirSync(root)) {
        const path = join(root, folder, `${session}.jsonl`)
        if (!existsSync(path) || !statSync(path).isFile()) continue
        this.paths.set(session, path); this.retryAfter.delete(session); return path
      }
    } catch { /* No projects yet. */ }
    this.retryAfter.set(session, Date.now() + 5000)
    return undefined
  }
}

/** Reply to `claude -p /usage`. */
export function parseClaudeUsage(output: string): UsageWindow[] | null {
  for (const line of output.split('\n')) {
    if (!line.includes('usage_report')) continue
    try {
      const limits = asObject(asObject((JSON.parse(line) as Payload)['usage_report'])?.['rate_limits'])?.['limits']
      if (!Array.isArray(limits)) continue
      const windows = limits.flatMap((w: Payload): UsageWindow[] => {
        if (typeof w['percent'] !== 'number' || typeof w['kind'] !== 'string') return []
        const model = str(asObject(asObject(w['scope'])?.['model'])?.['display_name'])
        return [{ label: w['group'] === 'session' ? '5 hours' : 'Weekly', group: w['kind'] === 'session' || w['kind'] === 'weekly_all' ? undefined : (model ?? w['kind']),
          usedPercent: w['percent'], resetsAt: Date.parse(str(w['resets_at']) ?? '') || undefined }]
      })
      if (windows.length) return windows
    } catch { /* Not the line we want. */ }
  }
  return null
}
