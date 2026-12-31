import { request, type ClientRequest } from 'node:http'
import { fileURLToPath } from 'node:url'
import { antigravityServers, type AntigravityServer, type AntigravityWork } from './antigravity'
import { CLOUD_HOST, type AgentEvent, type EventKind } from './reducer'
import { asObject, redact } from './summary'

const SUBSCRIBE = '/exa.language_server_pb.LanguageServerService/JetboxSubscribeToSummaries'
/** The app asks the same method for the conversations on this computer (1), in the cloud (2) and through Remote Control (4). */
const LOCAL = 1, CLOUD = 2
const RETRY = 10_000, MAX_RETRY = 120_000, MAX_MESSAGE = 16_000_000

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const timeOf = (v: unknown) => Date.parse(str(v) ?? '') || undefined

export interface CloudChat { state: 'running' | 'background' | 'waiting' | 'done' | 'stopped'; permission?: boolean; turn?: number; changed?: number; title?: string; cwd?: string }

/** What one summary says of a conversation; null for subagents, which already show up in the main one. */
export function cloudChat(value: unknown): CloudChat | null {
  const s = asObject(value), metadata = asObject(s?.['trajectoryMetadata']), notes = asObject(s?.['annotations'])
  if (!s || str(metadata?.['parentConversationId'])) return null
  const waiting = Array.isArray(s['waitingSteps']) ? s['waitingSteps'] : [], status = s['status']
  const step = asObject(asObject(waiting[0])?.['step']), title = str(notes?.['title']) ?? str(s['summary'])
  const chat: CloudChat = {
    state: s['killed'] === true ? 'stopped' : waiting.length ? 'waiting'
      : ['RUNNING', 'BUSY', 'CANCELING'].some(name => status === 'CASCADE_RUN_STATUS_' + name) ? 'running' : s['notFullyIdle'] === true ? 'background' : 'done',
    permission: !!asObject(step?.['requestedInteraction'])?.['permission'],
    turn: timeOf(s['lastUserInputTime']), changed: timeOf(s['lastModifiedTime']), title: title && redact(title, 60)
  }
  const folder = asObject(Array.isArray(s['workspaces']) ? s['workspaces'][0] : undefined)?.['workspaceFolderAbsoluteUri']
  // The bare home folder of the cloud machine names no project.
  try { const path = fileURLToPath(String(folder), { windows: false }).replace(/(.)\/$/, '$1'); if (!/^\/(home\/[^/]+|root)?$/.test(path)) chat.cwd = path } catch { /* No folder. */ }
  return chat
}

/** Follows a server's list of conversations: all of them first, then what changes. `closed` comes once, however it ends. */
function summaries(server: AntigravityServer, backend: number, receive: (message: Record<string, unknown>, first: boolean) => void, closed: () => void): ClientRequest {
  let first = true, buffer = Buffer.alloc(0), over = false
  const finish = () => {
    if (over) return
    over = true
    asked.destroy()
    closed()
  }
  const body = Buffer.from(JSON.stringify({ backend })), head = Buffer.alloc(5)
  head.writeUInt32BE(body.length, 1)
  const asked = request({ host: '127.0.0.1', port: server.port, path: SUBSCRIBE, method: 'POST',
    headers: { 'Content-Type': 'application/connect+json', 'Connect-Protocol-Version': '1', 'X-Codeium-Csrf-Token': server.key } }, reply => {
    if (reply.statusCode !== 200) { reply.resume(); finish(); return }
    reply.on('data', (chunk: Buffer) => {
      if (over) return
      buffer = Buffer.concat([buffer, chunk])
      // Each message: a byte of flags, four of length, and JSON. Any flag means the end, or compression nobody asked for.
      while (buffer.length >= 5) {
        const size = buffer.readUInt32BE(1)
        if (buffer[0] || size > MAX_MESSAGE) { finish(); return }
        if (buffer.length < 5 + size) return
        const text = buffer.toString('utf8', 5, 5 + size)
        buffer = buffer.subarray(5 + size)
        try { receive(asObject(JSON.parse(text)) ?? {}, first) } catch { finish(); return }
        first = false
      }
    }).on('end', finish).on('error', finish)
  })
  asked.on('error', finish).on('close', finish)
  asked.end(Buffer.concat([head, body]))
  return asked
}

/**
 * Conversations on this computer that are replying, or whose reply is over while a command or subagent goes on. Their
 * transcripts do not tell; the local servers of the app and the CLI do, each for its own.
 */
export class AntigravityTasks {
  private open = new Map<number, { asked?: ClientRequest; work: Map<string, 'running' | 'background'>; delay: number; next: number }>()
  private timer?: NodeJS.Timeout
  private stopped = false
  private last = ''
  constructor(private gemini: string, private changed: (work: AntigravityWork) => void, private retry = RETRY) {}

  start(): void { this.look(); this.timer = setInterval(() => this.look(), this.retry) }
  stop(): void { this.stopped = true; clearInterval(this.timer); for (const { asked } of this.open.values()) asked?.destroy() }

  private look(): void {
    const servers = antigravityServers(this.gemini), ports = new Set(servers.map(s => s.port))
    for (const [port, one] of this.open) if (!ports.has(port)) { this.open.delete(port); one.asked?.destroy() }
    for (const server of servers) {
      const one = this.open.get(server.port) ?? { work: new Map<string, 'running' | 'background'>(), delay: this.retry, next: 0 }
      if (one.asked || Date.now() < one.next) continue
      this.open.set(server.port, one)
      one.asked = summaries(server, LOCAL, (message, first) => {
        if (first) one.work.clear()
        one.delay = this.retry
        for (const id of Array.isArray(message['deletes']) ? message['deletes'] : []) one.work.delete(id)
        for (const [id, value] of Object.entries(asObject(message['updates']) ?? {})) {
          const state = cloudChat(value)?.state
          if (state === 'background') one.work.set(id, state)
          else if (state === 'running' || state === 'waiting') one.work.set(id, 'running')
          else one.work.delete(id)
        }
        this.tell()
      }, () => {
        // Another version may not answer: ask less and less often.
        one.asked = undefined
        one.next = Date.now() + one.delay
        one.delay = Math.min(one.delay * 2, MAX_RETRY)
        one.work.clear()
        this.tell()
      })
    }
  }
  private tell(): void {
    if (this.stopped) return
    const work = new Map([...this.open.values()].flatMap(one => [...one.work])), key = [...work].sort().join()
    if (key === this.last) return
    this.last = key
    this.changed(work)
  }
}

export type CloudChats = Map<string, CloudChat>
export const cloudEnded = (id: string, lost = false): AgentEvent => ({ provider: 'antigravity', sessionID: id, origin: 'passive', time: Date.now(), kind: { type: 'sessionEnded', lost } })
/**
 * Antigravity conversations that run in the cloud. Nothing about them is kept on this computer, but the open app's
 * local server passes their list on, and then each change. Knotch only talks to that server: the login stays in the app.
 */
export class AntigravityCloud {
  private open?: ClientRequest
  private timer?: NodeJS.Timeout
  private emptied?: NodeJS.Timeout
  private stopped = false
  private attempts = 0
  private delay: number
  constructor(private gemini: string, private sink: (e: AgentEvent) => void, private retry = RETRY, /** Kept by whoever starts another one after a pause. */ private seen: CloudChats = new Map()) { this.delay = retry }

  start(): void { this.connect() }
  stop(): void { this.stopped = true; clearTimeout(this.timer); clearTimeout(this.emptied); this.open?.destroy() }

  private connect(): void {
    if (this.stopped) return
    const servers = antigravityServers(this.gemini), server = servers[this.attempts % servers.length]
    if (!server) {
      // The app was closed: what goes on in the cloud can no longer be seen.
      for (const id of this.seen.keys()) this.end(id, true)
      this.again(this.retry)
      return
    }
    let listed = false
    this.open = summaries(server, CLOUD, message => {
      listed = this.receive(message, server, !listed) || listed
      this.delay = this.retry
    }, () => {
      this.listed()
      // Another version, or no access to the cloud: ask less and less often, and any other open server too.
      this.attempts++
      this.again(this.delay)
      this.delay = Math.min(this.delay * 2, MAX_RETRY)
    })
  }
  private listed(): void { clearTimeout(this.emptied); this.emptied = undefined }
  private again(delay: number): void {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.connect(), delay)
  }

  /** Whether the message had conversations. */
  private receive(message: Record<string, unknown>, server: AntigravityServer, first: boolean): boolean {
    const updates = Object.entries(asObject(message['updates']) ?? {}), present = new Set(updates.map(([id]) => id))
    // The first message lists every conversation; the rest, only what changed.
    if (first) {
      if (updates.length) { this.listed(); for (const id of this.seen.keys()) if (!present.has(id)) this.end(id) }
      // An empty one may come right before the list, which tells what finished meanwhile.
      else this.emptied ??= setTimeout(() => { for (const id of this.seen.keys()) this.end(id, true) }, this.retry)
    }
    for (const id of Array.isArray(message['deletes']) ? message['deletes'] : []) if (this.seen.has(id)) this.end(id)
    for (const [id, value] of updates) {
      const chat = cloudChat(value), old = this.seen.get(id), rest = chat?.state === 'done' || chat?.state === 'stopped'
      if (!chat || (!old && rest)) continue
      this.seen.set(id, chat)
      const now = Date.now(), base = { provider: 'antigravity', sessionID: id, origin: 'passive', host: CLOUD_HOST, cwd: chat.cwd, pid: server.pid } as const
      // Found again as it was, after a pause or in another server: its row may be gone, or belong to a process that is.
      const same = !!old && chat.state === old.state && chat.turn === old.turn && (chat.state !== 'waiting' || chat.permission === old.permission), again = first && same && !rest
      // What was already going on when Knotch arrived is old news.
      const time = first && (!old || again) ? Math.min(now, chat.changed ?? now) : now
      const emit = (kind: EventKind, at = time) => this.sink({ ...base, kind, time: at, again })
      if (first && old) this.sink({ ...base, kind: { type: 'info', title: chat.title }, time })
      if (!rest && chat.turn && chat.turn !== old?.turn) emit({ type: 'turnStarted' }, Math.min(chat.turn, time))
      if (again || !same) emit(
        chat.state === 'waiting' ? { type: 'waiting', reason: chat.permission ? 'Needs your permission' : 'Has a question for you' }
          : { type: chat.state === 'running' ? 'thinking' : chat.state === 'background' ? 'background' : chat.state === 'done' ? 'turnFinished' : 'interrupted' }, again && chat.turn ? Math.min(chat.turn, time) : time)
      if (chat.title && (again || chat.title !== old?.title)) this.sink({ ...base, time, kind: { type: 'info', title: chat.title } })
    }
    return updates.length > 0
  }
  private end(id: string, lost = false): void {
    this.seen.delete(id)
    this.sink(cloudEnded(id, lost))
  }
}
