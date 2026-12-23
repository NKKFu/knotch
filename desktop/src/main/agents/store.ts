import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { baseName, elapsed } from '@shared/format'
import { isActive } from '@shared/phase'
import { PROVIDER_TITLES, type AgentsState, type AgentSession, type Decision, type HistoryEntry, type Notice, type PermissionRequest, type Provider, type SoundName, type UsageWindow } from '@shared/types'
import { readJSON, writeSecure } from '../files'
import type { Hub } from '../hub'
import { ordered, reduce, type AgentEvent } from './reducer'

export const emptyAgents = (): AgentsState => ({ sessions: [], pending: [], history: [], usage: {}, notes: {}, tools: [], running: [], problem: null, unseen: [], fetchingUsage: false })
const project = (s: AgentSession) => (s.cwd ? baseName(s.cwd) : PROVIDER_TITLES[s.provider])

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

export class AgentStore {
  private sessions = new Map<string, AgentSession>()
  private replies = new Map<string, { respond: (d: Decision) => void; timer: NodeJS.Timeout }>()
  private unseen = new Map<string, NodeJS.Timeout>()
  private usageTime: Partial<Record<Provider, number>> = {}
  private file: string
  private saving?: NodeJS.Timeout
  constructor(private hub: Hub, folder: string, private post: (n: Omit<Notice, 'id'>) => void, private dismiss: (key: string) => void,
    private sound: (name: SoundName) => void) {
    this.file = join(folder, 'agent-history.json')
    const saved = readJSON<HistoryEntry[]>(this.file, [])
    if (Array.isArray(saved)) this.set({ history: saved })
    setInterval(() => { if (this.sessions.size) this.sweep() }, 60000)
  }
  private get state(): AgentsState { return this.hub.state.agents }
  private get prefs() { return this.hub.state.prefs }
  private set(patch: Partial<AgentsState>): void { this.hub.set({ agents: { ...this.state, ...patch } }) }
  private publish(): void { this.set({ sessions: ordered([...this.sessions.values()]), unseen: [...this.unseen.keys()] }) }
  get(id: string): AgentSession | undefined { return this.sessions.get(id) }

  apply(e: AgentEvent): void {
    if (!this.prefs.agentProviders.includes(e.provider)) return
    if (e.kind.type === 'usage') return this.setUsage(e.provider, e.kind.windows, e.time)
    const id = `${e.provider}:${e.sessionID}`, known = this.sessions.get(id)
    // The end or the metadata of an unknown session does not create an empty row.
    if (!known && (['sessionEnded', 'info', 'context', 'interrupted'].includes(e.kind.type) || (e.kind.type === 'turnFinished' && e.origin === 'passive'))) return
    const old: AgentSession = known ?? { id, provider: e.provider, sessionID: e.sessionID, status: 'idle', lastEventAt: 0 }
    const next = reduce(e, old)
    // The agent moved on: the answer was given in the tool itself.
    if (old.status === 'waiting' && next.status !== 'waiting') this.dropRequests(next)
    if (e.kind.type === 'sessionEnded') { this.sessions.delete(id); this.forget(id) } else this.sessions.set(id, next)
    // Old log lines update the list but trigger no notice and no history entry.
    if (next.status !== old.status && Date.now() - e.time < 20000) { this.record(next, old); this.transition(next, old) }
    this.publish()
  }

  private transition(s: AgentSession, old: AgentSession): void {
    const where = [project(s), s.title].filter(Boolean).join(' · '), title = PROVIDER_TITLES[s.provider], seconds = s.turnStartedAt ? ((s.turnEndedAt ?? Date.now()) - s.turnStartedAt) / 1000 : 0
    if (s.status === 'waiting') {
      this.forget(s.id)
      if (this.prefs.agentNotifyWaiting) this.notify(s, 'waiting', `${title} is waiting for you`, s.activity ? [project(s), s.activity].join(' · ') : where, 7)
    } else if (s.status === 'done' || s.status === 'background') {
      if (s.status === 'done') this.keep(s.id)
      else this.forget(s.id)
      // Going on in the background, the reply was already announced.
      if (isActive(old) && old.status !== 'background' && this.prefs.agentNotifyDone && seconds >= this.prefs.agentMinimumDuration) this.notify(s, 'done', `${title} finished`, `${where} · ${elapsed(seconds)}${s.status === 'background' ? ' · still running in the background' : ''}`, 4)
    } else if (s.status === 'error') {
      this.keep(s.id)
      if (this.prefs.agentNotifyError) this.notify(s, 'error', `${title} hit an error`, [project(s), s.activity].filter(Boolean).join(' · '), 7)
    } else {
      this.forget(s.id)
      if (old.status === 'waiting') this.dismiss('agent-' + s.id)
    }
  }
  private notify(s: AgentSession, kind: SoundName, title: string, detail: string, duration: number, card = false): void {
    this.sound(kind)
    if (this.hub.state.phase === 'expanded') return
    this.post({ key: 'agent-' + s.id, kind, title, detail, duration, session: card ? undefined : s.id })
  }
  /** Finished but not seen: stays beside the notch until you open the tab, or for 10 minutes. */
  private keep(id: string): void { clearTimeout(this.unseen.get(id)); this.unseen.set(id, setTimeout(() => { this.forget(id); this.publish() }, 600000)) }
  private forget(id: string): void { clearTimeout(this.unseen.get(id)); this.unseen.delete(id) }
  markSeen(): void { for (const id of [...this.unseen.keys()]) this.forget(id); this.publish() }

  private record(s: AgentSession, old: AgentSession): void {
    if (!isActive(old) || old.status === 'background' || !['done', 'error', 'background'].includes(s.status) || !s.turnStartedAt) return
    const limit = Date.now() - this.prefs.agentHistoryDays * 86400000
    const entry: HistoryEntry = { id: randomUUID(), provider: s.provider, project: project(s), outcome: s.status === 'error' ? 'error' : 'done', startedAt: s.turnStartedAt, endedAt: s.turnEndedAt ?? Date.now(), message: s.status === 'error' ? s.activity : undefined }
    this.set({ history: [entry, ...this.state.history].filter(h => h.endedAt > limit).slice(0, 500) })
    clearTimeout(this.saving)
    this.saving = setTimeout(() => this.save(), 1000)
  }
  save(): void { clearTimeout(this.saving); writeSecure(this.file, JSON.stringify(this.state.history)) }
  clearHistory(): void { this.set({ history: [] }); this.save() }
  remove(id: string): void { const s = this.sessions.get(id); if (s) { this.dropRequests(s); this.sessions.delete(id); this.forget(id); this.publish() } }
  removeAll(provider: Provider): void {
    for (const s of [...this.sessions.values()]) if (s.provider === provider) this.remove(s.id)
    delete this.usageTime[provider]
    this.set({ usage: { ...this.state.usage, [provider]: undefined }, notes: { ...this.state.notes, [provider]: undefined } })
  }
  setTools(tools: Provider[], running: Provider[]): void {
    if (String(tools) !== String(this.state.tools) || String(running) !== String(this.state.running)) this.set({ tools, running })
  }
  setProblem(problem: string | null): void { this.set({ problem }) }
  setNote(provider: Provider, note: string[]): void { this.set({ notes: { ...this.state.notes, [provider]: note } }) }
  setFetching(on: boolean): void { this.set({ fetchingUsage: on }) }
  /** An old log line never replaces a newer reading. */
  setUsage(provider: Provider, windows: UsageWindow[], time: number): void {
    if (time < (this.usageTime[provider] ?? 0)) return
    this.usageTime[provider] = time
    this.set({ usage: { ...this.state.usage, [provider]: windows } })
  }

  // MARK: Approvals. Only ever by an explicit click.

  enqueue(request: PermissionRequest, respond: (d: Decision) => void): void {
    // No answer in time: the tool asks as usual.
    this.replies.set(request.id, { respond, timer: setTimeout(() => this.decide(request.id, 'defer'), Math.max(0, request.deadline - Date.now())) })
    this.set({ pending: [...this.state.pending, request] })
    const s = this.sessions.get(`${request.provider}:${request.sessionID}`)
    if (s && this.prefs.agentNotifyWaiting) this.notify(s, 'waiting', `${PROVIDER_TITLES[request.provider]} asks for permission`, `${request.tool}: ${request.detail.slice(0, 120)}`, 9, true)
  }
  decide(id: string, decision: Decision): void {
    const request = this.take(id), reply = this.replies.get(id)
    this.replies.delete(id)
    if (!request || !reply) return
    clearTimeout(reply.timer)
    reply.respond(decision)
    if (decision !== 'defer') this.apply({ provider: request.provider, sessionID: request.sessionID, kind: { type: 'thinking' }, time: Date.now(), origin: 'hook' })
  }
  /** The other side hung up: the request was settled elsewhere. */
  withdraw(id: string): void { clearTimeout(this.replies.get(id)?.timer); this.replies.delete(id); this.take(id) }
  private take(id: string): PermissionRequest | undefined {
    const request = this.state.pending.find(p => p.id === id)
    if (request) this.set({ pending: this.state.pending.filter(p => p.id !== id) })
    return request
  }
  private dropRequests(s: AgentSession): void {
    for (const p of this.state.pending) if (p.provider === s.provider && p.sessionID === s.sessionID) this.decide(p.id, 'defer')
  }
  deferAll(): void { for (const p of this.state.pending) this.decide(p.id, 'defer') }

  sweep(now = Date.now()): void {
    for (const s of [...this.sessions.values()]) {
      const quiet = now - s.lastEventAt
      if ((s.pid && !alive(s.pid)) || (!isActive(s) && quiet > (s.pid ? 3 * 3600000 : 600000))) { this.dropRequests(s); this.sessions.delete(s.id); this.forget(s.id) }
      // No known process and no signal for 20 min: we do not claim it is still working.
      else if (isActive(s) && s.status !== 'waiting' && !s.pid && quiet > 20 * 60000) this.sessions.set(s.id, { ...s, status: 'idle', activity: 'No recent signal' })
    }
    this.publish()
  }
}
