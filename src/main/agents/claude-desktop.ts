import { readdirSync, readFileSync, statSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import type { AgentEvent } from './reducer'
import { asObject, redact } from './summary'
import { LineTail } from './tail'

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const CLI_ID = new RegExp(`^${ID}$`, 'i')
const DESKTOP_ID = new RegExp(`^local_${ID}$`, 'i')
const RECENT = 20 * 60_000
const INDEX_AGE = 24 * 3600_000

function entries(folder: string): Dirent[] {
  try { return readdirSync(folder, { withFileTypes: true }) }
  catch { return [] }
}

function fileStat(path: string) {
  try { return statSync(path, { throwIfNoEntry: false }) }
  catch { return undefined }
}

export function claudeDesktopRoots(): string[] {
  if (process.platform !== 'win32') return []
  const { APPDATA, LOCALAPPDATA } = process.env
  const roots: string[] = []
  if (LOCALAPPDATA) roots.push(
    join(LOCALAPPDATA, 'Claude-Data', 'claude_pzs8sxrjxfjjc'),
    join(LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude')
  )
  if (APPDATA) roots.push(join(APPDATA, 'Claude'))
  return roots.map(root => join(root, 'claude-code-sessions'))
}

type DesktopRecord = { session: string; host: string; cwd: string; title?: string }

function readRecord(file: string, host: string): DesktopRecord | null {
  try {
    const value = asObject(JSON.parse(readFileSync(file, 'utf8')))
    if (value?.['sessionId'] !== host || value['isArchived'] === true) return null
    const session = value['cliSessionId'], cwd = value['cwd'], title = value['title']
    if (typeof session !== 'string' || !CLI_ID.test(session) || typeof cwd !== 'string' || !cwd) return null
    return { session, host, cwd, title: typeof title === 'string' ? redact(title, 60) : undefined }
  } catch { return null } // Desktop may replace the index while Knotch is reading it.
}

function transcriptState(line: string, session: string): { time: number; busy: boolean } | null {
  if (!/"type":"(?:user|assistant)"/.test(line)) return null
  try {
    const value = asObject(JSON.parse(line))
    if (value?.['sessionId'] !== session || value['isSidechain'] === true || value['isMeta'] === true) return null
    const time = typeof value['timestamp'] === 'string' ? Date.parse(value['timestamp']) : NaN
    const message = asObject(value['message'])
    if (!Number.isFinite(time) || !message) return null
    if (value['type'] === 'user') return { time, busy: true }
    return value['type'] === 'assistant' ? { time, busy: message['stop_reason'] !== 'end_turn' } : null
  } catch { return null }
}

/** Desktop's index has no live status or PID. Only recent turns in its linked local transcript can create a row. */
export class ClaudeDesktopSessions {
  private indices = new Map<string, { stamp: number; record: DesktopRecord | null }>()
  private tails = new Map<string, { path: string; tail: LineTail; stamp: string; time: number; busy: boolean }>()
  constructor(private roots: string[], private projects: string, private ignore: (cwd: string) => boolean, private sink: (event: AgentEvent) => void) {}

  scan(now: number, tracked: ReadonlySet<string>): void {
    if (!this.roots.length) return
    const records = new Map<string, DesktopRecord>(), scanned = new Set<string>()
    for (const root of this.roots) {
      for (const account of entries(root).filter(entry => entry.isDirectory())) {
        const accountDir = join(root, account.name)
        for (const profile of entries(accountDir).filter(entry => entry.isDirectory())) {
          const folder = join(accountDir, profile.name)
          for (const entry of entries(folder)) {
            const host = entry.name.slice(0, -5)
            if (!entry.isFile() || !entry.name.endsWith('.json') || !DESKTOP_ID.test(host)) continue
            const file = join(folder, entry.name)
            const stat = fileStat(file)
            if (!stat || now - stat.mtimeMs > INDEX_AGE || stat.size > 1_000_000) continue
            const stamp = stat.mtimeMs
            scanned.add(file)
            const cached = this.indices.get(file)
            const record = cached?.stamp === stamp ? cached.record : readRecord(file, host)
            if (!cached || cached.stamp !== stamp) this.indices.set(file, { stamp, record })
            if (record && !records.has(record.session) && !this.ignore(record.cwd)) records.set(record.session, record)
          }
        }
      }
    }
    for (const file of this.indices.keys()) if (!scanned.has(file)) this.indices.delete(file)
    for (const session of this.tails.keys()) if (!records.has(session) || tracked.has(session)) this.tails.delete(session)

    let projectFolders: Dirent[] | undefined
    for (const record of records.values()) {
      // Use the same CLI ID as the live registry and hooks. A registry record is the stronger signal.
      if (tracked.has(record.session)) continue
      let state = this.tails.get(record.session)
      if (!state) {
        projectFolders ??= entries(this.projects).filter(entry => entry.isDirectory())
        for (const project of projectFolders) {
          const path = join(this.projects, project.name, record.session + '.jsonl')
          const stat = fileStat(path)
          if (!stat?.isFile() || now - stat.mtimeMs > RECENT) continue
          state = { path, tail: new LineTail(path), stamp: '', time: 0, busy: false }
          this.tails.set(record.session, state)
          break
        }
      }
      if (!state) continue
      const stat = fileStat(state.path)
      if (!stat?.isFile() || now - stat.mtimeMs > RECENT) {
        this.tails.delete(record.session)
        continue
      }
      const stamp = `${stat.size}:${stat.mtimeMs}`
      if (state.stamp === stamp) continue
      state.stamp = stamp
      let latest: ReturnType<typeof transcriptState> = null
      for (const line of state.tail.readNew()) {
        const activity = transcriptState(line, record.session)
        if (activity && activity.time >= (latest?.time ?? state.time)) latest = activity
      }
      if (!latest || now - latest.time > RECENT) continue
      if (latest.busy) {
        this.emit(record, latest.time, 'thinking')
        this.sink({ provider: 'claude', sessionID: record.session, origin: 'passive', time: latest.time, host: record.host,
          kind: { type: 'info', title: record.title } })
      } else if (state.busy) this.emit(record, latest.time, 'turnFinished')
      state.time = latest.time
      state.busy = latest.busy
    }
  }

  private emit(record: DesktopRecord, time: number, type: 'thinking' | 'turnFinished'): void {
    this.sink({ provider: 'claude', sessionID: record.session, origin: 'passive', time, cwd: record.cwd, host: record.host, kind: { type } })
  }
}
