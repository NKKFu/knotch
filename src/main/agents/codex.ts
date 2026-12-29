import { ownersOf } from './owners'
import { closeSync, openSync, readSync, statSync, watch, type FSWatcher } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { windowLabel } from '@shared/format'
import type { UsageWindow } from '@shared/types'
import { every } from './beat'
import type { Payload } from './claude'
import type { AgentEvent, EventKind } from './reducer'
import { asObject, redact, toolDetail, toolName } from './summary'
import { LineTail } from './tail'

export interface Meta { id: string; cwd?: string; subagent: boolean }
export function parseMeta(line: string): Meta | null {
  try {
    const o = JSON.parse(line) as Payload, p = asObject(o['payload'])
    const id = p?.['id'] ?? p?.['session_id']
    if (o['type'] !== 'session_meta' || typeof id !== 'string') return null
    return { id, cwd: typeof p?.['cwd'] === 'string' ? p['cwd'] : undefined, subagent: !!asObject(p?.['source']) }
  } catch { return null }
}

/** The format is not a stable interface: only known types are read, and conversation text is dropped. */
export function rolloutEvents(line: string, meta: Meta, pid?: number, now = Date.now()): AgentEvent[] {
  const head = line.slice(0, 260)
  if (!head.includes('"event_msg"') && !head.includes('_call"')) return []
  let o: Payload
  try { o = JSON.parse(line) as Payload } catch { return [] }
  const p = asObject(o['payload'])
  if (!p) return []
  const time = Date.parse(String(o['timestamp'] ?? '')) || now
  const make = (kind: EventKind): AgentEvent => ({ provider: 'codex', sessionID: meta.id, kind, time, origin: 'passive', cwd: meta.cwd, pid })
  switch (p['type']) {
    case 'task_started': case 'turn_started': return [make({ type: 'turnStarted' })]
    case 'task_complete': case 'turn_complete': return [make({ type: 'turnFinished' })]
    case 'turn_aborted': return [make({ type: 'interrupted' })]
    case 'error': return [make({ type: 'failed', message: redact(typeof p['message'] === 'string' ? p['message'] : 'The task stopped with an error') })]
    case 'function_call': case 'custom_tool_call': case 'local_shell_call': {
      let input: unknown
      try { input = typeof p['arguments'] === 'string' ? JSON.parse(p['arguments']) : undefined } catch { /* Free-form arguments. */ }
      return [make({ type: 'toolStarted', name: toolName(typeof p['name'] === 'string' ? p['name'] : 'shell'), summary: toolDetail(input) })]
    }
    case 'token_count': {
      const out: AgentEvent[] = [], limits = asObject(p['rate_limits']), info = asObject(p['info'])
      if (limits && (limits['limit_id'] ?? 'codex') === 'codex') {
        const windows = windowsFrom(limits, 'used_percent', 'window_minutes', 'resets_at').filter(w => !w.resetsAt || w.resetsAt > now)
        if (windows.length) out.push(make({ type: 'usage', windows }))
      }
      const size = info?.['model_context_window'], total = asObject(info?.['last_token_usage'])?.['total_tokens']
      if (typeof size === 'number' && size > 0 && typeof total === 'number') out.push(make({ type: 'context', percent: Math.min(100, (total / size) * 100) }))
      return out
    }
    default: return []
  }
}
/** A command that a log line leaves running, or that ended. Only its number is used. */
export function codexCommand(line: string): { id: string; running: boolean; time: number } | null {
  const head = line.slice(0, 260), ended = head.includes('"item_completed"')
  if (!ended && !head.includes('_call_output"')) return null
  if (!/process_id|session_id|session ID/.test(line)) return null
  try {
    const o = JSON.parse(line) as Payload, p = asObject(o['payload']), time = Date.parse(String(o['timestamp'] ?? '')) || Date.now()
    if (ended) {
      const item = asObject(p?.['item']), id = item?.['process_id']
      return item?.['type'] === 'CommandExecution' && (typeof id === 'string' || typeof id === 'number') ? { id: String(id), running: false, time } : null
    }
    // The tool answers with a number to come back to when the command outlives the call.
    const id = /session_id[\\"\s]*:\s*(\d{1,9})\b|running with session ID (\d{1,9})\b/.exec(JSON.stringify(p?.['output'] ?? ''))
    return id ? { id: (id[1] ?? id[2])!, running: true, time } : null
  } catch { return null }
}
function windowsFrom(limits: Payload, used: string, minutes: string, resets: string): UsageWindow[] {
  return ['primary', 'secondary'].flatMap(key => {
    const w = asObject(limits[key])
    if (!w || typeof w[used] !== 'number') return []
    return [{ label: windowLabel(Number(w[minutes] ?? 0)), usedPercent: w[used], resetsAt: typeof w[resets] === 'number' ? w[resets] * 1000 : undefined }]
  })
}
/** Reply to `account/rateLimits/read` from `codex app-server`. */
export function parseCodexUsage(output: string): UsageWindow[] | null {
  for (const line of output.split('\n')) {
    try {
      const o = JSON.parse(line) as Payload, limits = asObject(asObject(o['result'])?.['rateLimits'])
      if (o['id'] !== 2 || !limits) continue
      const windows = windowsFrom(limits, 'usedPercent', 'windowDurationMins', 'resetsAt')
      return windows.length ? windows : null
    } catch { /* Not the line we want. */ }
  }
  return null
}

interface Log { path: string; meta?: Meta; tail?: LineTail; pid?: number; size: number; time: number; commands: Set<string>; background?: boolean }
const RECENT = 24

// File notifications make new sessions visible immediately. Some systems do
// not report appends until close, so also sample the most recent open logs.
export class CodexWatcher {
  private logs = new Map<string, Log>()
  private offsets = new Map<string, number>()
  private timers: (() => void)[] = []
  private watcher?: FSWatcher
  private dirty = new Set<string>()
  private flush?: NodeJS.Timeout
  private pendingOwners = new Map<string, Log>()
  private ownerQuery?: NodeJS.Immediate
  private stopped = false
  private scanning = false
  private lastScan = 0
  constructor(private folder: string, private sink: (e: AgentEvent) => void, private since = Date.now()) {}

  async start(): Promise<void> {
    this.listen()
    await this.discover(true)
    if (this.stopped) return
    this.timers.push(every(750, () => {
      for (const log of this.logs.values()) this.check(log.path)
    }), every(3000, () => {
      if (!this.watcher) {
        this.listen()
        if (this.watcher) { void this.discover(false); return }
      }
      if (Date.now() - this.lastScan > (this.watcher ? 300000 : 15000)) void this.discover(false)
    }))
  }

  stop(): void {
    this.stopped = true
    for (const stop of this.timers) stop()
    clearTimeout(this.flush)
    clearImmediate(this.ownerQuery)
    this.pendingOwners.clear()
    this.watcher?.close()
  }

  private listen(): void {
    try {
      this.watcher = watch(this.folder, { recursive: true }, (event, name) => {
        if (this.stopped) return
        if (!name || (event === 'rename' && !name.endsWith('.jsonl'))) {
          // A newly created date directory may contain files before its watcher attaches.
          this.dirty.add(name ? join(this.folder, name) : this.folder)
        } else if (name.endsWith('.jsonl')) this.dirty.add(join(this.folder, name))
        else return
        // Coalesce writes without postponing an active stream indefinitely.
        this.flush ??= setTimeout(() => {
          this.flush = undefined
          for (const path of this.dirty) {
            if (path.endsWith('.jsonl')) this.check(path)
            else if (path === this.folder) void this.discover(false)
            else void this.newFolder(path)
          }
          this.dirty.clear()
        }, 30)
      })
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = undefined })
    } catch { /* The folder may appear after the app starts. */ }
  }

  private async newFolder(path: string): Promise<void> {
    try {
      for (const entry of await readdir(path, { recursive: true, withFileTypes: true })) {
        if (this.stopped) return
        if (entry.isFile() && entry.name.endsWith('.jsonl')) this.check(join(entry.parentPath, entry.name))
      }
    } catch { /* Removed or unrelated file. */ }
  }

  private async discover(first: boolean): Promise<void> {
    if (this.scanning) return
    this.scanning = true
    this.lastScan = Date.now()
    try {
      const files: { path: string; time: number; size: number }[] = []
      const entries = await readdir(this.folder, { recursive: true, withFileTypes: true })
      if (this.stopped) return
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
        const path = join(entry.parentPath, entry.name), info = fileInfo(path)
        if (info) files.push({ path, time: info.mtimeMs, size: info.size })
      }
      const recent = files.sort((a, b) => b.time - a.time).slice(0, RECENT)
      if (first) {
        // One process query for all candidates, including conversations still open after a restart.
        const paths = recent.filter((f, i) => !i || Date.now() - f.time < 3600000).map(f => f.path)
        const owners = await ownersOf(paths)
        if (this.stopped) return
        for (const file of files) {
          if (this.logs.has(file.path)) continue
          if (paths.includes(file.path)) {
            const pid = owners.get(file.path)
            const live = !!pid || file.time >= this.since || (process.platform === 'win32' && Date.now() - file.time < 120000)
            this.check(file.path, live ? 'live' : 'limits', pid)
          } else this.offsets.set(file.path, file.size)
        }
      } else {
        for (const file of recent) this.check(file.path)
        const existing = new Set(files.map(f => f.path))
        for (const path of this.offsets.keys()) if (!existing.has(path)) this.offsets.delete(path)
      }
    } catch { /* The directory does not exist or was moved while scanning. */ }
    finally { this.scanning = false }
  }

  /** Process the events immediately, then look up all new owners in one lsof call. */
  private findOwner(log: Log): void {
    this.pendingOwners.set(log.path, log)
    this.ownerQuery ??= setImmediate(async () => {
      this.ownerQuery = undefined
      const batch = this.pendingOwners
      this.pendingOwners = new Map()
      const paths = [...batch.keys()].filter(path => this.logs.get(path) === batch.get(path))
      const owners = await ownersOf(paths)
      if (this.stopped) return
      for (const [path, pid] of owners) {
        const current = batch.get(path)
        if (!current?.meta || this.logs.get(path) !== current) continue
        current.pid = pid
        this.sink({ provider: 'codex', sessionID: current.meta.id, pid, time: Date.now(), origin: 'passive', kind: { type: 'info' } })
      }
    })
  }

  private check(path: string, mode: 'new' | 'live' | 'limits' = 'new', pid?: number): void {
    const info = fileInfo(path)
    if (!info) { this.logs.delete(path); this.offsets.delete(path); return }
    const size = info.size
    let log = this.logs.get(path)
    if (log && (size < log.size || (!log.meta && size !== log.size))) { this.logs.delete(path); this.offsets.delete(path); log = undefined }
    if (!log) {
      const offset = this.offsets.get(path)
      if (offset === size) return
      const line = firstLine(path), meta = line === null ? null : parseMeta(line)
      if (meta?.subagent) { this.offsets.set(path, size); return }
      // An incomplete session header is retried by the size poll.
      const tail = meta ? new LineTail(path, offset && offset > 0 && offset < size ? offset : undefined, 400_000) : undefined
      log = { path, size: -1, time: info.mtimeMs, meta: meta ?? undefined, pid, tail, commands: new Set() }
      this.logs.set(path, log)
      this.offsets.delete(path)
      if (this.logs.size > RECENT) {
        let oldest: Log | undefined
        for (const candidate of this.logs.values()) if (!oldest || candidate.time < oldest.time) oldest = candidate
        if (oldest) { this.offsets.set(oldest.path, oldest === log ? size : oldest.size); this.logs.delete(oldest.path) }
      }
      if (mode === 'new' && meta && process.platform !== 'win32') this.findOwner(log)
    }
    if (log.size === size) return
    if (!log.meta || !log.tail) { log.size = size; return }
    // An old log can name a command that died with its app: only with a known process, or from now on, is it running.
    const current = log.size >= 0 || !!log.pid
    log.size = size
    log.time = info.mtimeMs
    for (const line of log.tail.lines()) {
      const command = codexCommand(line)
      if (command?.running) log.commands.add(command.id)
      else if (command && log.commands.delete(command.id) && !log.commands.size && log.background) {
        log.background = false
        this.sink({ provider: 'codex', sessionID: log.meta.id, kind: { type: 'turnFinished' }, time: command.time, origin: 'passive', cwd: log.meta.cwd, pid: log.pid })
      }
      for (const e of rolloutEvents(line, log.meta, log.pid)) {
        // The log never tells the end of a command that was running when you stopped the turn.
        if (e.kind.type === 'interrupted') log.commands.clear()
        if (mode === 'limits' && e.kind.type !== 'usage') continue
        if (e.kind.type === 'turnFinished' && current && log.commands.size) { log.background = true; e.kind = { type: 'background' } }
        else if (e.kind.type !== 'usage' && e.kind.type !== 'context') log.background = false
        this.sink(e)
      }
    }
  }
}

function fileInfo(path: string) {
  try {
    const info = statSync(path, { throwIfNoEntry: false })
    return info?.isFile() ? info : undefined
  } catch { return undefined }
}

function firstLine(path: string): string | null {
  let fd: number
  try { fd = openSync(path, 'r') } catch { return null }
  try {
    const parts: Buffer[] = []
    for (let at = 0; at < 2_000_000;) {
      const chunk = Buffer.alloc(65536), n = readSync(fd, chunk, 0, chunk.length, at)
      if (n <= 0) return null
      const end = chunk.subarray(0, n).indexOf(10)
      parts.push(chunk.subarray(0, end < 0 ? n : end))
      if (end >= 0) return Buffer.concat(parts).toString('utf8')
      at += n
    }
    return null
  } catch { return null } finally { closeSync(fd) }
}
