import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { isActive } from '@shared/phase'
import { PROVIDERS, type AgentSession, type Decision, type Provider } from '@shared/types'
import type { Hub } from '../hub'
import { Accounts, loginRevision, retryDelay } from './accounts'
import { ADAPTERS } from './adapters'
import { CLOUD_HOST } from './reducer'
import { CLAUDE_CLOUD, ClaudeCloudSessions } from './claude-cloud'
import { ClaudeRemoteSessions } from './claude-remote'
import { KNOTCH_HOME } from './hooks'
import { Monitor } from './monitor'
import { agentPid, fetchClaudeCloud, fetchUsage, focusProcess, insideApp, openApp, queryFolder, runningTools, windowsOf } from './processes'
import { HookServer, type HookMessage, type Reply } from './server'
import type { AgentStore } from './store'
import { asObject } from './summary'
import { t3ThreadLink } from './t3'

const WATCH = 15 * 60_000

/** The decision in each tool's own format. An empty answer hands the question back to it. */
export function replyText(decision: Decision, provider: Provider = 'claude'): string {
  if (decision === 'defer') return ''
  if (provider === 'opencode') return decision === 'allow' ? 'once' : 'reject'
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest',
    decision: decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'Denied by the user in Knotch.' } } })
}

/** Link to the session's chat in the tool's own app. The ids come from files, so only their exact shape is accepted. */
export function chatLink(s: Pick<AgentSession, 'provider' | 'host' | 'sessionID'>): string | null {
  if (s.provider === 'claude' && s.host === CLAUDE_CLOUD) return /^session_[A-Za-z0-9]{1,64}$/.test(s.sessionID) ? `claude://claude.ai/code/${s.sessionID}` : null
  if (s.provider === 'claude') return s.host && /^local_[A-Za-z0-9-]{1,64}$/.test(s.host) ? `claude://code/continue?session=${s.host}` : null
  if (s.provider !== 'codex') return null
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s.sessionID)) return null
  // A thread on another computer is only found along with its host.
  const host = s.host && /^[A-Za-z0-9_.:@-]{1,200}$/.test(s.host) ? `?hostId=${encodeURIComponent(s.host)}` : ''
  return `codex://threads/${s.sessionID}${host}`
}

/** Connects the tools' logs and hooks to the store. */
export class AgentService {
  readonly accounts: Accounts
  private generation = 0
  private limitsVisible = false
  private usageTimer?: NodeJS.Timeout
  private watching?: NodeJS.Timeout
  private revisions = new Map<Provider, number>()
  private attempts = new Map<Provider, number>()
  private failures = new Map<Provider, number>()
  private monitor: Monitor
  private claudeRemote: ClaudeRemoteSessions
  private claudeCloud: ClaudeCloudSessions
  private opening?: NodeJS.Timeout
  private stopped = false
  private server: HookServer
  private sleeping = false
  private visible = false
  private lastCheck = 0
  private checking?: Promise<void>
  private looking?: NodeJS.Timeout
  /** When the process of a session was last looked for. An agent calls many tools a second, and each search runs `ps` several times. */
  private searched = new Map<string, number>()
  constructor(private hub: Hub, private store: AgentStore, private folder: string, private control: (args: string[]) => string) {
    this.accounts = new Accounts(folder)
    this.monitor = new Monitor(queryFolder(folder), events => { const logins = new Map<Provider, number>(); this.store.applyBatch(events.filter(e => {
      if (e.kind.type !== 'usage') return true
      if (!this.hub.state.prefs.agentUsage) return false
      // A log can bring a thousand readings at once: the login is looked at once for all of them.
      const revision = logins.get(e.provider) ?? this.checkLogin(e.provider)
      logins.set(e.provider, revision)
      // A session already running through a login change can keep its old allowance.
      if (revision) return (e.kind.startedAt ?? 0) >= revision && e.time >= revision
      // A keychain-only login has no revision. Show a standalone provisional
      // reading until the CLI answers, without merging it or delaying the probe.
      e.kind.provisional = true
      return !this.store.hasRecentUsage(e.provider)
    })) }, message => this.store.setProblem(message))
    this.claudeRemote = new ClaudeRemoteSessions(events => this.store.applyBatch(events))
    this.claudeCloud = new ClaudeCloudSessions(() => fetchClaudeCloud(folder), events => this.store.applyBatch(events))
    this.server = new HookServer(KNOTCH_HOME, (m, r) => this.receive(m, r))
  }
  async start(): Promise<void> {
    this.update()
    this.watching = setInterval(() => void this.watchClaude(), 60_000)
    await this.server.start().then(() => this.store.setProblem(null), (error: Error) => {
      this.store.setProblem(`Hooks cannot reach Knotch: ${error.message}`)
      throw error
    })
  }
  stop(): void {
    this.stopped = true
    clearTimeout(this.usageTimer)
    clearInterval(this.watching)
    clearTimeout(this.opening)
    clearInterval(this.looking)
    this.monitor.stop()
    this.claudeRemote.clear()
    this.claudeCloud.update(false)
    this.store.deferAll()
    this.server.stop()
  }

  /** Follows the settings: starts what was turned on, clears what was turned off. */
  update(): void {
    const { agentProviders: wanted, agentPassive, agentCloud, agentsOnly, agentUsage } = this.hub.state.prefs
    this.generation++
    this.publishAccounts()
    this.monitor.update(agentPassive ? wanted : [], agentsOnly ? 'off' : this.sleeping ? 'paused' : 'on')
    // The thread that would tell is gone too.
    if (!agentPassive) this.store.loseCloud('antigravity')
    if (agentsOnly || !agentPassive || !wanted.includes('claude')) this.claudeRemote.clear()
    if (!this.sleeping) this.claudeCloud.update(!agentsOnly && agentPassive && agentCloud && wanted.includes('claude'))
    for (const p of PROVIDERS) if (!wanted.includes(p)) {
      this.store.removeAll(p)
      this.attempts.delete(p)
      this.failures.delete(p)
    }
    for (const { id, provider } of this.accounts.list()) if (!agentUsage || !wanted.includes(provider)) {
      this.store.dropNotices(id)
      this.accounts.retry(id)
    }
    if (!agentUsage) for (const p of wanted) this.store.dropNotices(p)
    this.lastCheck = 0
    void this.look()
    this.scheduleUsage()
  }
  removeAccount(id: string): void {
    this.accounts.remove(id)
    this.store.forgetLimits(id)
  }
  accountsChanged(): void {
    this.generation++
    this.publishAccounts()
    this.scheduleUsage()
  }
  private publishAccounts(): void {
    const { agents, prefs } = this.hub.state
    const accounts = this.accounts.readings(prefs.agentUsage ? prefs.agentProviders : [])
    this.hub.set({ agents: { ...agents, accounts } })
  }
  setLimitsVisible(on: boolean): void {
    this.limitsVisible = on
    this.scheduleUsage()
  }
  private scheduleUsage(): void {
    clearTimeout(this.usageTimer)
    if (this.limitsVisible && this.visible && !this.sleeping) this.usageTimer = setTimeout(() => void this.refreshUsage(true), 550)
  }
  /** Which tools are installed and which are open. */
  private async look(): Promise<void> {
    if (this.checking) return this.checking
    if (this.sleeping || Date.now() - this.lastCheck < 30000 || this.stopped) return
    this.checking = this.discoverTools()
    try { await this.checking } finally { this.checking = undefined }
  }
  private async discoverTools(): Promise<void> {
    const open = await runningTools(), wanted = this.hub.state.prefs.agentProviders
    if (this.stopped) return
    this.lastCheck = Date.now()
    this.store.setTools(wanted.filter(p => open.has(p) || ADAPTERS[p].installed()), wanted.filter(p => open.has(p)))
  }

  private receive(m: HookMessage, reply: Reply): void {
    if (Array.isArray(m.ctl)) { reply.send(this.control(m.ctl.map(String))); return }
    const provider = PROVIDERS.find(p => p === m.provider), payload = asObject(m.payload), { prefs } = this.hub.state
    const adapter = provider && ADAPTERS[provider], session = payload && adapter?.session(payload)
    if (!provider || !payload || !session || !prefs.agentProviders.includes(provider)) { reply.send(''); return }
    const time = typeof m.time === 'number' ? Math.min(m.time, Date.now()) : Date.now()
    const externalID = [payload['tool_use_id'], payload['tool_call_id'], payload['request_id']].find((v): v is string => typeof v === 'string' && !!v)
    const turn = typeof payload['turn_id'] === 'string' ? payload['turn_id'] : undefined
    const base = { provider, sessionID: session, turn, time, origin: 'hook' as const, cwd: adapter!.cwd(payload), externalID }
    const request = m.reply && prefs.agentApprovals ? adapter!.asks?.(payload) : null
    this.store.applyBatch(adapter!.events(payload).map(kind => ({ ...base, kind })), !!request)
    const key = `${provider}:${session}`
    if (typeof m.ppid === 'number' && !this.store.get(key)?.pid && Date.now() - (this.searched.get(key) ?? 0) > 5000) {
      this.searched.set(key, Date.now())
      void agentPid(m.ppid).then(pid => {
        if (!pid) return
        this.searched.delete(key)
        this.store.apply({ ...base, pid, kind: { type: 'info' } })
      })
    }

    if (!request || this.store.get(key)?.status !== 'waiting') { reply.send(''); return }
    const id = randomUUID(), now = Date.now()
    reply.onHangup(() => this.store.withdraw(id))
    this.store.enqueue({ id, provider, sessionID: session, externalID, ...request, receivedAt: now, deadline: now + prefs.agentApprovalTimeout * 1000 },
      decision => reply.send(replyText(decision, provider)))
  }

  /** While the panel is open, keeps the tools and their limits current. */
  setSleeping(on: boolean): void {
    this.sleeping = on
    if (on) {
      this.claudeCloud.pause()
      const { agentProviders, agentPassive } = this.hub.state.prefs
      if (agentPassive) this.monitor.update(agentProviders, this.hub.state.prefs.agentsOnly ? 'off' : 'paused')
    }
    else this.update()
    this.setVisible(this.visible)
  }

  setVisible(on: boolean): void {
    this.visible = on
    this.scheduleUsage()
    clearInterval(this.looking)
    clearTimeout(this.opening)
    if (this.sleeping) return
    if (!on) {
      this.store.markSeen()
      // Opening a session collapses the panel before looking the row up.
      setImmediate(() => {
        if (this.stopped || this.hub.state.phase === 'expanded') return
        this.claudeRemote.clear()
        this.checkLogins()
        this.store.tellLimits()
      })
      return
    }
    // Keep process checks, disk writes and provider launches out of the first frames.
    const check = async () => {
      if (this.stopped || this.hub.state.phase !== 'expanded') return
      const { agentPassive, agentProviders } = this.hub.state.prefs
      if (!this.hub.state.prefs.agentsOnly && process.platform === 'win32' && agentPassive && agentProviders.includes('claude')) void this.claudeRemote.refresh()
      this.claudeCloud.refresh()
      await this.look()
      if (this.hub.state.phase === 'expanded' && !this.sleeping && this.limitsVisible) void this.refreshUsage(true)
    }
    this.opening = setTimeout(() => {
      if (this.stopped || this.hub.state.phase !== 'expanded') return
      this.store.sweep()
      void check()
    }, 500)
    this.looking = setInterval(check, 30000)
  }
  private checkLogins(): void {
    const changed = this.accounts.invalidateChangedProfiles()
    for (const id of changed) this.store.forgetLimits(id)
    if (changed.length) this.publishAccounts()
    for (const p of this.hub.state.agents.tools) this.checkLogin(p)
  }
  private checkLogin(provider: Provider): number {
    const revision = loginRevision(provider)
    if (this.revisions.has(provider) && this.revisions.get(provider) !== revision) {
      this.store.clearUsage(provider)
      this.store.forgetLimits(provider)
      this.store.setNote(provider, [])
      this.attempts.delete(provider)
      this.failures.delete(provider)
    }
    this.revisions.set(provider, revision)
    return revision
  }
  private async readLimits(p: Provider, current: () => boolean): Promise<void> {
    const wanted = () => current() && this.hub.state.prefs.agentUsage && this.hub.state.prefs.agentProviders.includes(p)
    const started = Date.now()
    if (p === 'opencode') {
      const note = await this.monitor.openCodeUsage()
      if (wanted()) {
        this.attempts.set(p, started)
        this.store.setNote(p, note ?? ['Usage unavailable'])
      }
      return
    }
    const revision = this.checkLogin(p)
    const usage = await fetchUsage(p, this.folder).catch(() => null)
    if (!wanted() || revision !== this.checkLogin(p)) return
    this.attempts.set(p, started)
    const windows = windowsOf(usage)
    if (windows) {
      this.failures.delete(p)
      this.store.setUsage(p, windows, started)
      this.store.setNote(p, usage && typeof usage === 'object' && 'notes' in usage ? usage.notes : [])
      return
    }
    // Each try starts a whole CLI. Antigravity answers as soon as it is opened, and a login can come at any time.
    if (!usage && p !== 'antigravity') this.failures.set(p, (this.failures.get(p) ?? 0) + 1)
    const shown = this.store.markStale(p, started)
    if (usage === 'claude-signed-out' || usage === 'claude-cli-missing') this.store.clearUsage(p)
    else if (shown) return // The card marks what is old by itself, and its credits stay with it.
    if (usage === 'claude-signed-out') this.store.forgetLimits(p)
    const notes = usage === 'claude-signed-out' ? ['Sign in to see limits', 'Run claude auth login']
      : usage === 'claude-cli-missing' ? ['Claude Code CLI not found']
      : [p === 'antigravity' && !this.hub.state.agents.running.includes(p) ? 'Open it to see limits' : 'Limits unavailable']
    this.store.setNote(p, notes)
  }
  /** Claude's logs say nothing about its limits. While it works with the panel closed, its CLI is asked now and then, for the notices. */
  async watchClaude(now = Date.now()): Promise<void> {
    const { prefs, agents, phase } = this.hub.state
    if (this.stopped || this.sleeping || phase === 'expanded' || agents.fetchingUsage || !prefs.agentUsage || !prefs.agentNotifyLimits ||
      !prefs.agentProviders.includes('claude') || !agents.sessions.some(s => s.provider === 'claude' && isActive(s) && s.status !== 'waiting')) return
    this.checkLogin('claude')
    if (now - (this.attempts.get('claude') ?? -Infinity) < Math.max(WATCH, retryDelay(this.failures.get('claude') ?? 0))) return
    const generation = this.generation
    this.store.setFetching(true)
    try { await this.readLimits('claude', () => !this.stopped && generation === this.generation) }
    finally {
      this.store.setFetching(false)
      // The panel may have opened meanwhile, and still needs the other tools.
      if (!this.stopped) this.scheduleUsage()
    }
  }
  async refreshUsage(automatic = false): Promise<void> {
    const { prefs, agents } = this.hub.state
    const visible = () => this.limitsVisible && this.visible && this.hub.state.phase === 'expanded'
    if (this.stopped || this.sleeping || !prefs.agentUsage || agents.fetchingUsage || (automatic && !visible())) return
    const now = Date.now(), generation = this.generation
    const current = () => !this.stopped && generation === this.generation
    this.checkLogins()
    const due = (p: Provider) => {
      const at = this.attempts.get(p) ?? -Infinity
      return !this.store.hasRecentUsage(p, now) && (now - at >= retryDelay(this.failures.get(p) ?? 0) ||
        agents.usage[p]?.some(w => w.resetsAt && w.resetsAt > at && w.resetsAt <= now))
    }
    const extra = this.accounts.list().filter(a => prefs.agentProviders.includes(a.provider) && (!automatic || this.accounts.due(a.id, now)))
    const tools = this.hub.state.agents.tools.filter(p => ADAPTERS[p].features.usage && this.hub.state.prefs.agentProviders.includes(p)
      && p !== 'cursor' && (!automatic || due(p)))
    if (!tools.length && !extra.length) return
    this.store.setFetching(true)
    try {
      const jobs = tools.map(p => () => this.readLimits(p, current))
      for (const account of extra) jobs.push(async () => {
        const otherLogin = await this.accounts.refresh(account, current)
        if (!this.stopped) this.publishAccounts()
        if (!current()) return
        if (otherLogin) this.store.forgetLimits(account.id)
        const reading = this.accounts.readings([account.provider]).find(a => a.id === account.id)
        if (reading) this.store.dropNotices(account.id, reading.windows)
        if (reading && !reading.failed) this.store.warn(account.id, reading.label, account.provider, reading.windows)
      })
      // Bound simultaneous CLI launches, even with many profiles.
      const run = async () => {
        while (current() && !this.sleeping && (!automatic || visible())) {
          const job = jobs.shift()
          if (!job) break
          await job()
        }
      }
      await Promise.all([run(), run()])
    } finally {
      this.store.setFetching(false)
      if (!this.stopped && !current()) this.scheduleUsage()
    }
  }
  async open(id: string): Promise<void> {
    const session = this.store.get(id)
    if (!session) return
    const t3Link = session.provider === 'codex' && !session.host ? t3ThreadLink(session.sessionID) : null
    if (t3Link) {
      try { await shell.openExternal(t3Link); return } catch { /* An unavailable T3 app leaves the usual routing in place. */ }
    }
    // Antigravity has no link to a conversation, and one in the cloud belongs to the app, whichever process told of it.
    if (session.provider === 'antigravity' && session.host === CLOUD_HOST && await openApp('antigravity')) return
    const link = chatLink(session)
    // A session in a terminal or an editor goes to that window; one in the tool's app, straight to its chat.
    if (link && (session.provider === 'claude' || session.host || await insideApp(session.provider, session.pid))) {
      // Without Claude's app, a cloud session still opens on the web.
      try { await shell.openExternal(link) } catch {
        if (session.host === CLAUDE_CLOUD) await shell.openExternal(link.replace('claude://', 'https://')).catch(() => {})
        else await openApp(session.provider)
      }
      return
    }
    if (!(session.pid && await focusProcess(session.pid, session.cwd))) await openApp(session.provider)
  }
  /** Opens the tool's app or, without one, the window of its first session. */
  async openTool(provider: Provider): Promise<void> {
    if (await openApp(provider)) return
    const pid = this.hub.state.agents.sessions.find(s => s.provider === provider && s.pid)?.pid
    if (pid) await focusProcess(pid)
  }
}
