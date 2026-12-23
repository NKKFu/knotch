import { execFile } from 'node:child_process'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { windowLabel } from '@shared/format'
import type { UsageWindow } from '@shared/types'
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

interface Log { path: string; meta?: Meta; tail?: LineTail; pid?: number; ignored?: boolean; size: number }

/** Codex keeps its logs open, and systems only announce a change when the file closes: the recent ones are checked by size. */
export class CodexWatcher {
  private logs = new Map<string, Log>()
  private timers: NodeJS.Timeout[] = []
  private stopped = false
  constructor(private folder: string, private sink: (e: AgentEvent) => void) {}

  async start(): Promise<void> {
    await this.discover(true)
    if (this.stopped) return
    this.timers.push(setInterval(() => { for (const log of this.logs.values()) this.check(log) }, 1000), setInterval(() => void this.discover(false), 15000))
  }
  stop(): void { this.stopped = true; this.timers.forEach(clearInterval) }

  private async discover(first: boolean): Promise<void> {
    const files: { path: string; time: number }[] = []
    try {
      for (const entry of await readdir(this.folder, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
        const path = join(entry.parentPath, entry.name)
        const info = await stat(path).catch(() => null)
        if (info) files.push({ path, time: info.mtimeMs })
      }
    } catch { return }
    if (this.stopped) return
    const recent = files.sort((a, b) => b.time - a.time).slice(0, 12)
    for (const [index, { path, time }] of recent.entries()) {
      if (this.logs.has(path)) continue
      const log: Log = { path, size: -1 }
      this.logs.set(path, log)
      // The latest one carries the current limits even when it is stopped.
      if (!first) this.check(log)
      else if (index === 0 || Date.now() - time < 3600000) {
        log.pid = await holder(path)
        const live = log.pid !== undefined || (process.platform === 'win32' && Date.now() - time < 120000)
        this.check(log, live ? undefined : e => e.kind.type === 'usage')
      } else log.size = statSync(path, { throwIfNoEntry: false })?.size ?? -1
    }
    for (const path of this.logs.keys()) if (!recent.some(r => r.path === path)) this.logs.delete(path)
  }
  private check(log: Log, only: (e: AgentEvent) => boolean = () => true): void {
    if (log.ignored) return
    const size = statSync(log.path, { throwIfNoEntry: false })?.size
    if (size === undefined || size === log.size) return
    const resumedAt = log.size
    log.size = size
    if (!log.meta) {
      const line = firstLine(log.path), meta = line === null ? null : parseMeta(line)
      if (!meta) return
      if (meta.subagent) { log.ignored = true; return } // Subagents already show up in the main session.
      log.meta = meta
      log.tail = new LineTail(log.path, resumedAt > 0 ? resumedAt : undefined, 400_000)
      if (log.pid === undefined) void holder(log.path).then(pid => { log.pid = pid })
    }
    for (const line of log.tail!.readNew()) for (const e of rolloutEvents(line, log.meta, log.pid)) if (only(e)) this.sink(e)
  }
}
function firstLine(path: string): string | null {
  const fd = openSync(path, 'r')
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
/** The process that keeps the log open. Windows has no command for it. */
function holder(path: string): Promise<number | undefined> {
  if (process.platform === 'win32') return Promise.resolve(undefined)
  return new Promise(resolve => execFile('lsof', ['-t', '--', path], { timeout: 4000 }, (_, out) => resolve(Number(String(out).split('\n')[0]) || undefined)))
}
