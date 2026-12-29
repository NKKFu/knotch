import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { PROVIDERS, type AgentSession, type Decision, type Provider } from '@shared/types'
import type { Hub } from '../hub'
import { ADAPTERS } from './adapters'
import { ANTIGRAVITY_CLOUD } from './antigravity-cloud'
import { CLAUDE_CLOUD, ClaudeCloudSessions } from './claude-cloud'
import { ClaudeRemoteSessions } from './claude-remote'
import { KNOTCH_HOME } from './hooks'
import { Monitor } from './monitor'
import { agentPid, fetchClaudeCloud, fetchUsage, focusProcess, insideApp, openApp, queryFolder, runningTools } from './processes'
import { HookServer, type HookMessage, type Reply } from './server'
import type { AgentStore } from './store'
import { asObject } from './summary'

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
  private monitor: Monitor
  private claudeRemote: ClaudeRemoteSessions
  private claudeCloud: ClaudeCloudSessions
  private opening?: NodeJS.Timeout
  private stopped = false
  private server: HookServer
  private asked = 0
  private lastCheck = 0
  private checking?: Promise<void>
  private looking?: NodeJS.Timeout
  /** When the process of a session was last looked for. An agent calls many tools a second, and each search runs `ps` several times. */
  private searched = new Map<string, number>()
  constructor(private hub: Hub, private store: AgentStore, private folder: string, private control: (args: string[]) => string) {
    this.monitor = new Monitor(queryFolder(folder), events => this.store.applyBatch(events), message => this.store.setProblem(message))
    this.claudeRemote = new ClaudeRemoteSessions(events => this.store.applyBatch(events))
    this.claudeCloud = new ClaudeCloudSessions(() => fetchClaudeCloud(folder), events => this.store.applyBatch(events))
    this.server = new HookServer(KNOTCH_HOME, (m, r) => this.receive(m, r))
  }
  async start(): Promise<void> {
    this.update()
    await this.server.start().then(() => this.store.setProblem(null), (error: Error) => {
      this.store.setProblem(`Hooks cannot reach Knotch: ${error.message}`)
      throw error
    })
  }
  stop(): void {
    this.stopped = true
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
    const { agentProviders: wanted, agentPassive, agentCloud } = this.hub.state.prefs
    this.monitor.update(agentPassive ? wanted : [])
    if (!agentPassive || !wanted.includes('claude')) this.claudeRemote.clear()
    this.claudeCloud.update(agentPassive && agentCloud && wanted.includes('claude'))
    for (const p of PROVIDERS) if (!wanted.includes(p)) this.store.removeAll(p)
    this.asked = 0
    this.lastCheck = 0
    void this.look()
  }
  /** Which tools are installed and which are open. */
  private async look(): Promise<void> {
    if (this.checking) return this.checking
    if (Date.now() - this.lastCheck < 5000 || this.stopped) return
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
    const base = { provider, sessionID: session, time, origin: 'hook' as const, cwd: adapter!.cwd(payload), externalID }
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
  setVisible(on: boolean): void {
    clearInterval(this.looking)
    clearTimeout(this.opening)
    if (!on) {
      this.store.markSeen()
      // Opening a session collapses the panel before looking the row up.
      setImmediate(() => { if (this.hub.state.phase !== 'expanded') this.claudeRemote.clear() })
      return
    }
    // Keep process checks, disk writes and provider launches out of the first frames.
    const check = async () => {
      if (this.stopped || this.hub.state.phase !== 'expanded') return
      const { agentPassive, agentProviders } = this.hub.state.prefs
      if (process.platform === 'win32' && agentPassive && agentProviders.includes('claude')) void this.claudeRemote.refresh()
      this.claudeCloud.refresh()
      await this.look()
      if (this.hub.state.phase === 'expanded' && Date.now() - this.asked > 180000) void this.refreshUsage(true)
    }
    this.opening = setTimeout(() => {
      if (this.stopped || this.hub.state.phase !== 'expanded') return
      this.store.sweep()
      void check()
    }, 500)
    this.looking = setInterval(check, 8000)
  }
  async refreshUsage(automatic = false): Promise<void> {
    if (this.stopped || !this.hub.state.prefs.agentUsage || this.hub.state.agents.fetchingUsage) return
    const tools = this.hub.state.agents.tools.filter(p => ADAPTERS[p].features.usage && this.hub.state.prefs.agentProviders.includes(p)
      && (!automatic || !this.store.hasRecentUsage(p)))
    if (!tools.length) return
    this.asked = Date.now()
    this.store.setFetching(true)
    try {
      await Promise.all(tools.map(async p => {
        const wanted = () => !this.stopped && this.hub.state.prefs.agentUsage && this.hub.state.prefs.agentProviders.includes(p)
        if (p === 'opencode') {
          const note = await this.monitor.openCodeUsage()
          if (wanted()) this.store.setNote(p, note ?? ['Usage unavailable'])
          return
        }
        const usage = await fetchUsage(p, this.folder).catch(() => null)
        if (!wanted()) return
        if (Array.isArray(usage)) {
          this.store.setUsage(p, usage, Date.now())
          this.store.setNote(p, [])
          return
        }
        if (usage === 'claude-signed-out' || usage === 'claude-cli-missing') this.store.clearUsage(p)
        const notes = usage === 'claude-signed-out' ? ['Sign in to see limits', 'Run claude auth login']
          : usage === 'claude-cli-missing' ? ['Claude Code CLI not found']
          : [p === 'antigravity' && !this.hub.state.agents.running.includes(p) ? 'Open it to see limits' : 'Limits unavailable']
        this.store.setNote(p, notes)
      }))
    } finally { this.store.setFetching(false) }
  }
  async open(id: string): Promise<void> {
    const session = this.store.get(id)
    if (!session) return
    // Antigravity has no link to a conversation, and one in the cloud belongs to the app, whichever process told of it.
    if (session.provider === 'antigravity' && session.host === ANTIGRAVITY_CLOUD && await openApp('antigravity')) return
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
