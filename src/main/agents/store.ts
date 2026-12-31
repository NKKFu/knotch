import { translate } from '@shared/locale'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { baseName, elapsed, shortWindow, untilReset, usagePercent } from '@shared/format'
import { isActive } from '@shared/phase'
import { PROVIDERS, PROVIDER_TITLES, type AgentsState, type AgentSession, type Decision, type HistoryEntry, type Notice, type PermissionRequest, type Provider, type SoundName, type UsageWindow } from '@shared/types'
import { readJSON, writeSecure } from '../files'
import type { Hub } from '../hub'
import { LimitAlerts, limitKey } from './limits'
import { CLOUD_HOST, ordered, reduce, type AgentEvent } from './reducer'

export const USAGE_TTL = 5 * 60_000
export const emptyAgents = (): AgentsState => ({ sessions: [], pending: [], history: [], usage: {}, staleUsage: {}, notes: {}, tools: [], running: [], problem: null, unseen: [], fetchingUsage: false })
const REMOVED_LIMIT = 100
const project = (s: AgentSession) => (s.cwd ? baseName(s.cwd) : PROVIDER_TITLES[s.provider])

const windowKey = (w: UsageWindow) => JSON.stringify([w.label, w.group])

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

interface Waiting { id: string; name: string; provider: Provider; window: UsageWindow }

export class AgentStore {
  private sessions = new Map<string, AgentSession>()
  private endedAt = new Map<string, number>()
  /** Rows taken off the list whose session goes on. The logs tell a title and a folder only once. */
  private removed = new Map<string, AgentSession>()
  private replies = new Map<string, { respond: (d: Decision) => void; timer: NodeJS.Timeout; parallel: boolean }>()
  private unseen = new Map<string, NodeJS.Timeout>()
  private provisionalTime: Partial<Record<Provider, number>> = {}
  /** The last full reading. The log of a Codex session only has the main windows. */
  private completeTime: Partial<Record<Provider, number>> = {}
  private usageTime: Partial<Record<Provider, Map<string, number>>> = {}
  /** When the last failed check began. */
  private failedAt: Partial<Record<Provider, number>> = {}
  private file: string
  private limits: LimitAlerts
  /** Read with the panel open: told when it closes. */
  private untold = new Map<string, Waiting>()
  private batch?: Map<string, Waiting>
  private saving?: NodeJS.Timeout
  private cleanup: NodeJS.Timeout
  constructor(private hub: Hub, folder: string, private post: (n: Omit<Notice, 'id'>) => void, private dismiss: (key: string) => void,
    private sound: (name: SoundName) => void) {
    this.file = join(folder, 'agent-history.json')
    this.limits = new LimitAlerts(folder, Date.now(), key => this.dismiss('limit-' + key))
    const saved = readJSON<HistoryEntry[]>(this.file, [])
    if (Array.isArray(saved) && saved.length) {
      this.set({ history: saved })
      this.pruneHistory()
    }
    this.cleanup = setInterval(() => this.sweep(), 60000)
    this.cleanup.unref()
  }
  private get state(): AgentsState { return this.hub.state.agents }
  private get prefs() { return this.hub.state.prefs }
  private set(patch: Partial<AgentsState>): void { this.hub.set({ agents: { ...this.state, ...patch } }) }
  private publish(): void {
    const unseen = this.state.unseen
    const changed = unseen.length !== this.unseen.size || unseen.some(id => !this.unseen.has(id))
    this.set({ sessions: ordered(this.sessions, this.state.sessions), unseen: changed ? [...this.unseen.keys()] : unseen })
  }
  get(id: string): AgentSession | undefined { return this.sessions.get(id) }

  apply(e: AgentEvent): void {
    if (this.accept(e, false)) this.publish()
  }

  /** Keep every transition, but sort and publish only once per log read. */
  applyBatch(events: AgentEvent[], willAsk = false): void {
    let changed = false
    // A log can bring many readings at once. Only the latest counts.
    const batch = this.batch = new Map<string, Waiting>()
    try { for (const e of events) if (this.accept(e, willAsk)) changed = true } finally { this.batch = undefined }
    // The ones waiting for the panel to close stay out of it: the login is checked before they are told.
    for (const { id, name, provider, window } of batch.values()) this.warn(id, name, provider, [window])
    if (changed) this.publish()
  }

  private accept(e: AgentEvent, willAsk: boolean): boolean {
    if (!this.prefs.agentProviders.includes(e.provider)) return false
    if (e.kind.type === 'usage') {
      if (!this.prefs.agentUsage) return false
      const { partial, provisional, windows, main } = e.kind
      if (provisional) {
        if (e.time < (this.completeTime[e.provider] ?? 0) || e.time < Date.now() - USAGE_TTL) return false
        if (e.time < (this.provisionalTime[e.provider] ?? 0)) return false
        this.provisionalTime[e.provider] = e.time
        const dated = windows.map(w => ({ ...w, readAt: e.time }))
        this.set({ usage: { ...this.state.usage, [e.provider]: dated } })
        // It may be another login: nothing of the last one stays.
        this.dropNotices(e.provider, dated)
        this.setNote(e.provider, [])
        this.updateStale(e.provider)
        this.warn(e.provider, PROVIDER_TITLES[e.provider], e.provider, dated)
      } else this.setUsage(e.provider, windows, e.time, partial, main)
      return false
    }
    const id = `${e.provider}:${e.sessionID}`, known = this.sessions.get(id)
    if ((known && e.again) || (!known && e.time < (this.endedAt.get(id) ?? 0))) return false
    // A hook knows more than a list that is no longer read.
    if (e.kind.type === 'sessionEnded' && e.kind.lost && (!known || known.lastHookAt)) return false
    if (e.kind.type === 'sessionEnded') { this.removed.delete(id); if (!known) this.endedAt.set(id, e.time) }
    const before = known ? undefined : this.removed.get(id)
    if (before && e.kind.type === 'info') this.removed.set(id, reduce(e, before))
    // The end or the metadata of an unknown session does not create an empty row.
    if (!known && (['sessionEnded', 'info', 'context', 'interrupted'].includes(e.kind.type) || (e.kind.type === 'turnFinished' && e.origin === 'passive'))) return false
    const old: AgentSession = known ?? { ...before, id, provider: e.provider, sessionID: e.sessionID, status: 'idle', lastEventAt: 0 }
    const next = reduce(e, old)
    if (next === old) return false
    this.removed.delete(id)
    if (old.status === 'waiting' && next.status !== 'waiting') {
      if (['turnStarted', 'turnFinished', 'sessionEnded', 'failed', 'interrupted'].includes(e.kind.type)) this.dropRequests(next)
      else {
        // An answer in the tool can resolve one request while another still waits.
        for (const request of this.requestsFor(next)) {
          if (e.externalID ? request.externalID === e.externalID : !this.replies.get(request.id)?.parallel && !request.externalID) {
            this.decide(request.id, 'defer')
          }
        }
        if (this.requestsFor(next).length) { next.status = 'waiting'; next.activity = old.activity }
      }
    }
    if (e.kind.type === 'sessionEnded') {
      if (!e.kind.lost) this.endedAt.set(id, e.time)
      this.sessions.delete(id); this.forget(id); this.dismiss('agent-' + id)
    } else this.sessions.set(id, next)
    // Old log lines update the list but trigger no notice and no history entry.
    if (next.status !== old.status && !e.again && Date.now() - e.time < 20000) {
      this.record(next, old)
      if (willAsk && next.status === 'waiting') this.forget(id)
      else this.transition(next, old)
    }
    return true
  }

  private transition(s: AgentSession, old: AgentSession): void {
    const t = (text: string) => translate(this.prefs.language, text)
    const where = [project(s), s.title].filter(Boolean).join(' · '), title = PROVIDER_TITLES[s.provider], seconds = s.turnStartedAt ? ((s.turnEndedAt ?? Date.now()) - s.turnStartedAt) / 1000 : 0
    if (s.status === 'waiting') {
      this.forget(s.id)
      if (this.prefs.agentNotifyWaiting) this.notify(s, 'waiting', `${title} ${t("is waiting for you")}`, where, 7)
    } else if (s.status === 'done' || s.status === 'background') {
      if (s.status === 'done') this.keep(s.id)
      else this.forget(s.id)
      // Going on in the background, the reply was already announced.
      if (isActive(old) && old.status !== 'background' && this.prefs.agentNotifyDone && seconds >= this.prefs.agentMinimumDuration) this.notify(s, 'done', `${title} ${t("finished")}`, `${where} · ${elapsed(seconds)}${s.status === 'background' ? ' · ' + t('still running in the background') : ''}`, 4)
    } else if (s.status === 'error') {
      this.keep(s.id)
      if (this.prefs.agentNotifyError) this.notify(s, 'error', `${title} ${t("hit an error")}`, [project(s), s.activity && t(s.activity)].filter(Boolean).join(' · '), 7)
    } else {
      this.forget(s.id)
      if (old.status === 'waiting') this.dismiss('agent-' + s.id)
    }
  }
  private notify(s: AgentSession, kind: SoundName, title: string, detail: string, duration: number, card = false): void {
    this.sound(kind)
    if (this.hub.state.phase === 'expanded') return
    const short = translate(this.prefs.language, kind === 'waiting' ? 'Your turn' : kind === 'error' ? 'Error' : s.status === 'background' ? 'Still running' : 'Finished')
    this.post({ key: 'agent-' + s.id, kind, title, detail, short, provider: s.provider, duration, session: card ? undefined : s.id })
  }
  /** Finished but not seen: stays beside the notch until you open the tab, or for 10 minutes. */
  private keep(id: string): void { clearTimeout(this.unseen.get(id)); this.unseen.set(id, setTimeout(() => { this.forget(id); this.set({ unseen: [...this.unseen.keys()] }) }, 600000)) }
  private forget(id: string): void { clearTimeout(this.unseen.get(id)); this.unseen.delete(id) }
  markSeen(): void {
    if (!this.unseen.size) return
    for (const id of this.unseen.keys()) this.forget(id)
    this.set({ unseen: [] })
  }

  private record(s: AgentSession, old: AgentSession): void {
    if (!isActive(old) || old.status === 'background' || !['done', 'error', 'background'].includes(s.status) || !s.turnStartedAt) return
    const entry: HistoryEntry = { id: randomUUID(), provider: s.provider, project: project(s), outcome: s.status === 'error' ? 'error' : 'done', startedAt: s.turnStartedAt, endedAt: s.turnEndedAt ?? Date.now(), message: s.status === 'error' ? s.activity : undefined }
    this.set({ history: this.retained([entry, ...this.state.history], Date.now()) })
    clearTimeout(this.saving)
    this.saving = setTimeout(() => this.save(), 1000)
  }
  private retained(entries: HistoryEntry[], now: number): HistoryEntry[] {
    const limit = now - this.prefs.agentHistoryDays * 86400000
    return entries.filter(h => h && Number.isFinite(h.endedAt) && h.endedAt > limit && Number.isFinite(h.startedAt)
      && PROVIDERS.includes(h.provider) && typeof h.project === 'string' && typeof h.id === 'string'
      && ['done', 'error'].includes(h.outcome) && Math.abs(h.endedAt) <= 8.64e15
      && (h.message === undefined || typeof h.message === 'string')).slice(0, 500)
  }
  pruneHistory(now = Date.now()): void {
    const history = this.retained(this.state.history, now)
    if (history.length === this.state.history.length) return
    this.set({ history })
    this.save()
  }
  save(): void {
    clearTimeout(this.saving)
    this.saving = undefined
    const problem = 'Could not save the local task history.'
    try {
      writeSecure(this.file, JSON.stringify(this.state.history))
      if (this.state.problem === problem) this.setProblem(null)
    } catch { this.setProblem(problem) }
  }
  stop(): void {
    clearInterval(this.cleanup)
    for (const timer of this.unseen.values()) clearTimeout(timer)
    this.deferAll()
    if (this.saving) this.save()
  }
  clearHistory(): void { this.set({ history: [] }); this.save() }
  disconnect(provider: Provider): void {
    let changed = false
    for (const s of this.sessions.values()) if (s.provider === provider && s.lastHookAt) {
      this.dropRequests(s)
      this.sessions.set(s.id, { ...s, lastHookAt: undefined })
      changed = true
    }
    if (changed) this.publish()
  }
  private discard(s: AgentSession): void {
    this.dropRequests(s)
    const { id, provider, sessionID, title, model, cwd, host } = s
    this.removed.set(id, { id, provider, sessionID, title, model, cwd, host, pid: s.pid && alive(s.pid) ? s.pid : undefined, status: 'idle', lastEventAt: 0 })
    if (this.removed.size > REMOVED_LIMIT) this.removed.delete(this.removed.keys().next().value!)
    this.sessions.delete(s.id)
    this.forget(s.id)
    this.dismiss('agent-' + s.id)
  }
  remove(id: string): void { const s = this.sessions.get(id); if (s) { this.discard(s); this.publish() } }
  removeAll(provider: Provider): void {
    const count = this.sessions.size
    for (const s of this.sessions.values()) if (s.provider === provider) this.discard(s)
    for (const s of this.removed.values()) if (s.provider === provider) this.removed.delete(s.id)
    if (count !== this.sessions.size) this.publish()
    this.dropNotices(provider)
    this.fresh(provider)
    delete this.usageTime[provider]
    delete this.completeTime[provider]
    delete this.provisionalTime[provider]
    if (this.state.usage[provider] || this.state.notes[provider])
      this.set({ usage: { ...this.state.usage, [provider]: undefined }, notes: { ...this.state.notes, [provider]: undefined } })
  }
  setTools(tools: Provider[], running: Provider[]): void {
    if (String(tools) !== String(this.state.tools) || String(running) !== String(this.state.running)) this.set({ tools, running })
  }
  setProblem(problem: string | null): void { this.set({ problem }) }
  setNote(provider: Provider, note: string[]): void {
    const old = this.state.notes[provider]
    if (old?.length === note.length && old.every((line, i) => line === note[i])) return
    this.set({ notes: { ...this.state.notes, [provider]: note } })
  }
  setFetching(on: boolean): void { this.set({ fetchingUsage: on }) }
  hasRecentUsage(provider: Provider, now = Date.now()): boolean {
    const at = this.completeTime[provider], windows = this.state.usage[provider], times = this.usageTime[provider]
    // The log of a session renews the main windows and says nothing about the ones of each model, nor about credits.
    const busy = provider === 'codex' && !windows?.some(w => w.group)
    return !!at && now - at < (busy ? 6 : 1) * USAGE_TTL && !!windows?.length && windows.every(w => (!w.resetsAt || w.resetsAt > now) &&
      now - (times?.get(windowKey(w)) ?? at) < USAGE_TTL)
  }
  /** A check begun at `started` failed: what is on screen stays, with its age. Returns whether there is any. */
  markStale(provider: Provider, started: number): boolean {
    this.failedAt[provider] = started
    return this.updateStale(provider)
  }
  /** A session log can renew some windows and leave others old: the oldest one on screen counts. */
  private updateStale(provider: Provider, now = Date.now()): boolean {
    const failed = this.failedAt[provider], times = this.usageTime[provider]
    const read = (this.state.usage[provider] ?? []).filter(w => !w.resetsAt || w.resetsAt > now).map(w => Math.max(times?.get(windowKey(w)) ?? 0, w.readAt ?? 0))
    const oldest = Math.min(...read), at = failed !== undefined && oldest < failed ? oldest : undefined
    if (this.state.staleUsage[provider] !== at) this.set({ staleUsage: { ...this.state.staleUsage, [provider]: at } })
    if (failed !== undefined && !at) {
      // Everything on screen is newer than the failure, so its message goes too. With nothing left on screen, the message takes its place.
      if (read.length) {
        delete this.failedAt[provider]
        if (this.state.notes[provider]?.[0] === 'Limits unavailable') this.setNote(provider, [])
      } else if (this.state.usage[provider]?.length) this.setNote(provider, ['Limits unavailable'])
    }
    return read.length > 0
  }
  private fresh(provider: Provider): void {
    delete this.failedAt[provider]
    if (this.state.staleUsage[provider]) this.set({ staleUsage: { ...this.state.staleUsage, [provider]: undefined } })
  }
  /** `id`: the provider, or the extra account the reading is from. */
  warn(id: string, name: string, provider: Provider, windows: UsageWindow[]): void {
    // With the panel open the limits are on screen. The latest reading of each window waits for it to close.
    const waiting = this.batch ?? (this.hub.state.phase === 'expanded' ? this.untold : undefined)
    if (waiting) {
      this.limits.check(id, windows, Date.now(), true)
      for (const window of windows) waiting.set(limitKey(id, window), { id, name, provider, window })
    } else {
      for (const window of windows) this.untold.delete(limitKey(id, window))
      this.tell(id, name, provider, windows)
    }
  }
  /** The panel closed. */
  tellLimits(now = Date.now()): void {
    const waiting = [...this.untold.values()]
    this.untold.clear()
    if (!this.prefs.agentUsage) return
    for (const { id, name, provider, window } of waiting) if (this.prefs.agentProviders.includes(provider)) this.tell(id, name, provider, [window], now)
  }
  private tell(id: string, name: string, provider: Provider, windows: UsageWindow[], now = Date.now()): void {
    // Checked with the notice turned off too, so turning it on does not bring old news.
    for (const { key, window, out } of this.limits.check(id, windows, now)) {
      if (!this.prefs.agentNotifyLimits) continue
      if (out) this.sound('error')
      const t = (text: string) => translate(this.prefs.language, text), reset = untilReset(window, now)
      const percent = `${out ? 100 : Math.min(99, usagePercent(window, false))}%`, used = out ? t('Limit reached') : `${percent} ${t('used')}`
      const extra = id !== provider
      this.post({ key: 'limit-' + key, kind: out ? 'error' : 'waiting', title: `${name} · ${used}`, short: used, provider, duration: 7, account: extra ? { name, used: percent } : undefined,
        // What does not fit is cut at the end, and when it resets matters most.
        detail: [reset && `${t('resets in')} ${reset}`, window.group, t(window.label === 'Monthly' ? 'Month' : shortWindow(window.label))].filter(Boolean).join(' · ') })
    }
  }
  /** The notices were turned off: the ones in line go too. */
  muteLimits(): void { this.limits.withdraw() }
  /** The account is gone, or has another login. */
  forgetLimits(id: string): void { this.dropNotices(id); this.limits.forget(id) }
  /** Takes back the notices of `id` not shown yet, except those of the windows in `keep`. */
  dropNotices(id: string, keep?: UsageWindow[]): void {
    const keys = keep && new Set(keep.map(w => limitKey(id, w)))
    for (const map of [this.untold, this.batch]) for (const [key, waiting] of map ?? []) if (waiting.id === id && !keys?.has(key)) map!.delete(key)
    this.limits.withdraw(id, keys)
  }
  clearUsage(provider: Provider): void {
    this.dropNotices(provider)
    this.fresh(provider)
    delete this.usageTime[provider]
    delete this.completeTime[provider]
    delete this.provisionalTime[provider]
    if (this.state.usage[provider]) this.set({ usage: { ...this.state.usage, [provider]: undefined } })
  }
  /** An old log line never replaces a newer reading. */
  setUsage(provider: Provider, windows: UsageWindow[], time: number, partial = false, main = false): void {
    if (time < (this.completeTime[provider] ?? 0)) return
    delete this.provisionalTime[provider]
    const old = this.state.usage[provider]
    // A live five-hour update can arrive while the CLI is reading the weekly quota.
    const times = this.usageTime[provider] ??= new Map<string, number>()
    const key = windowKey
    const newer = (w: UsageWindow) => (times.get(key(w)) ?? 0) > time
    const accepted = windows.filter(w => !newer(w)).map(w => ({ ...w, readAt: time }))
    const kept = old?.filter(w => newer(w) || ((partial || (main && w.group)) && !accepted.some(n => key(n) === key(w)))) ?? []
    if (!partial && !main) {
      this.completeTime[provider] = time
      if ((this.failedAt[provider] ?? 0) <= time) this.fresh(provider)
      for (const [id, at] of times) if (at <= time) times.delete(id)
    }
    for (const w of accepted) times.set(key(w), time)
    windows = [...accepted, ...kept]
    this.dropNotices(provider, windows)
    if (old?.length === windows.length && old.every((w, i) => {
      const next = windows[i]!
      return w.label === next.label && w.group === next.group && w.usedPercent === next.usedPercent && w.resetsAt === next.resetsAt &&
        // The same numbers later mean a slower pace. A busy log repeats them too often to publish each time.
        (next.readAt ?? 0) - (w.readAt ?? 0) < (partial || main ? USAGE_TTL : 1)
    })) {
      this.updateStale(provider)
      this.warn(provider, PROVIDER_TITLES[provider], provider, accepted)
      return
    }
    this.set({ usage: { ...this.state.usage, [provider]: windows } })
    this.updateStale(provider)
    this.warn(provider, PROVIDER_TITLES[provider], provider, accepted)
  }

  // MARK: Approvals. Only ever by an explicit click.

  enqueue(request: PermissionRequest, respond: (d: Decision) => void): void {
    // No answer in time: the tool asks as usual.
    const others = this.requestsFor(request)
    for (const p of others) {
      const reply = this.replies.get(p.id)
      if (reply) reply.parallel = true
    }
    this.replies.set(request.id, { respond, parallel: !!others.length, timer: setTimeout(() => this.decide(request.id, 'defer'), Math.max(0, request.deadline - Date.now())) })
    this.set({ pending: [...this.state.pending, request] })
    const s = this.sessions.get(`${request.provider}:${request.sessionID}`)
    // Full arguments belong only in the card opened deliberately by the user.
    if (s && this.prefs.agentNotifyWaiting) this.notify(s, 'waiting', `${PROVIDER_TITLES[request.provider]} ${translate(this.prefs.language, "asks for permission")}`, request.tool, 9, true)
  }
  decide(id: string, decision: Decision): void {
    const request = this.take(id), reply = this.replies.get(id)
    this.replies.delete(id)
    if (!request || !reply) return
    clearTimeout(reply.timer)
    if (request.deadline <= Date.now()) decision = 'defer'
    reply.respond(decision)
    if (decision !== 'defer' && !this.requestsFor(request).length) this.apply({ provider: request.provider, sessionID: request.sessionID, kind: { type: 'thinking' }, time: Date.now(), origin: 'hook' })
  }
  /** The other side hung up: the request was settled elsewhere. */
  withdraw(id: string): void { clearTimeout(this.replies.get(id)?.timer); this.replies.delete(id); this.take(id) }
  private take(id: string): PermissionRequest | undefined {
    const request = this.state.pending.find(p => p.id === id)
    if (request) {
      this.set({ pending: this.state.pending.filter(p => p.id !== id) })
      if (!this.requestsFor(request).length) this.dismiss('agent-' + request.provider + ':' + request.sessionID)
    }
    return request
  }
  private requestsFor(s: Pick<AgentSession, 'provider' | 'sessionID'>): PermissionRequest[] {
    return this.state.pending.filter(p => p.provider === s.provider && p.sessionID === s.sessionID)
  }
  private dropRequests(s: AgentSession): void { for (const p of this.requestsFor(s)) this.decide(p.id, 'defer') }
  deferAll(): void { for (const p of this.state.pending) this.decide(p.id, 'defer') }

  /** What runs in the cloud is no longer read. Sessions with hooks go on. */
  loseCloud(provider: Provider): void {
    this.applyBatch([...this.sessions.values()].filter(s => s.provider === provider && s.host === CLOUD_HOST && !s.lastHookAt)
      .map(s => ({ provider, sessionID: s.sessionID, origin: 'passive', time: Date.now(), kind: { type: 'sessionEnded', lost: true } })))
  }
  sweep(now = Date.now()): void {
    this.pruneHistory(now)
    for (const p of Object.keys(this.failedAt) as Provider[]) if (this.state.staleUsage[p]) this.updateStale(p, now)
    for (const [id, time] of this.endedAt) if (now - time > 600000) this.endedAt.delete(id)
    let changed = false
    for (const s of this.sessions.values()) {
      const quiet = now - s.lastEventAt
      if ((s.pid && !alive(s.pid)) || (!isActive(s) && quiet > (s.pid ? 3 * 3600000 : 600000))) {
        this.discard(s); changed = true
      }
      // One Codex server can own many threads. Its PID alone does not prove
      // a silent foreground turn is still running. Preserve approvals and
      // specifically identified background commands.
      else if (isActive(s) && s.status !== 'waiting' && quiet > 20 * 60000 &&
          (!s.pid || (s.provider === 'codex' && s.status !== 'background'))) {
        this.sessions.set(s.id, { ...s, status: 'idle', activity: 'No recent signal' }); changed = true
      }
    }
    if (changed) this.publish()
  }
}
