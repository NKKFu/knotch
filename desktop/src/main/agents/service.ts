import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { shell } from 'electron'
import { PROVIDERS, type AgentSession, type Decision, type Provider } from '@shared/types'
import type { Hub } from '../hub'
import { ADAPTERS } from './adapters'
import { AntigravityWatcher } from './antigravity'
import { ClaudeWatcher } from './claude'
import { CodexWatcher } from './codex'
import { claudeHome, codexHome, geminiHome, KNOTCH_HOME, openCodeDatabase } from './hooks'
import { OpenCodeWatcher, openCodeToday } from './opencode'
import { agentPid, fetchUsage, focusProcess, insideApp, openApp, queryFolder, runningTools } from './processes'
import { HookServer, type HookMessage, type Reply } from './server'
import type { AgentEvent } from './reducer'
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
  if (s.provider === 'claude') return s.host && /^local_[A-Za-z0-9-]{1,64}$/.test(s.host) ? `claude://code/continue?session=${s.host}` : null
  if (s.provider !== 'codex') return null
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s.sessionID) ? `codex://threads/${s.sessionID}` : null
}

/** Connects the tools' logs and hooks to the store. */
export class AgentService {
  private watchers: Partial<Record<Provider, { stop(): void }>> = {}
  private server: HookServer
  private asked = 0
  private looking?: NodeJS.Timeout
  constructor(private hub: Hub, private store: AgentStore, private folder: string, private control: (args: string[]) => string) {
    this.server = new HookServer(KNOTCH_HOME, (m, r) => this.receive(m, r))
  }
  async start(): Promise<void> {
    this.update()
    await this.server.start().then(() => this.store.setProblem(null), (error: Error) => {
      this.store.setProblem(`Hooks cannot reach Knotch: ${error.message}`)
      throw error
    })
  }
  stop(): void { clearInterval(this.looking); for (const w of Object.values(this.watchers)) w.stop(); this.store.deferAll(); this.server.stop() }

  /** Follows the settings: starts what was turned on, clears what was turned off. */
  update(): void {
    const { agentProviders: wanted, agentPassive } = this.hub.state.prefs
    for (const p of PROVIDERS) {
      const watching = wanted.includes(p) && agentPassive
      if (watching && !this.watchers[p]) {
        const w = this.watcher(p)
        if (w) { this.watchers[p] = w; void w.start() }
      } else if (!watching && this.watchers[p]) { this.watchers[p].stop(); delete this.watchers[p] }
      if (!wanted.includes(p)) this.store.removeAll(p)
    }
    void this.look()
  }
  /** Reads what the tool already writes to disk. Cursor and Gemini CLI keep nothing that can be followed. */
  private watcher(provider: Provider): { start(): unknown; stop(): void } | null {
    const sink = (e: AgentEvent) => this.store.apply(e)
    // Sessions opened by our own limit queries, here or in the Swift app, stay out of the list.
    const own = [queryFolder(this.folder), join('Application Support', 'Knotch', 'query')]
    switch (provider) {
      case 'claude': return new ClaudeWatcher(claudeHome(), cwd => own.some(f => cwd.includes(f)), sink)
      case 'codex': return new CodexWatcher(join(codexHome(), 'sessions'), sink)
      case 'antigravity': return new AntigravityWatcher(geminiHome(), sink)
      case 'opencode': return new OpenCodeWatcher(openCodeDatabase(), sink)
      default: return null
    }
  }
  /** Which tools are installed and which are open. */
  private async look(): Promise<void> {
    const open = await runningTools(), wanted = this.hub.state.prefs.agentProviders
    this.store.setTools(wanted.filter(p => open.has(p) || ADAPTERS[p].installed()), wanted.filter(p => open.has(p)))
  }

  private receive(m: HookMessage, reply: Reply): void {
    if (Array.isArray(m.ctl)) { reply.send(this.control(m.ctl.map(String))); return }
    const provider = PROVIDERS.find(p => p === m.provider), payload = asObject(m.payload), { prefs } = this.hub.state
    const adapter = provider && ADAPTERS[provider], session = payload && adapter?.session(payload)
    if (!provider || !payload || !session || !prefs.agentProviders.includes(provider)) { reply.send(''); return }
    const time = typeof m.time === 'number' ? Math.min(m.time, Date.now()) : Date.now()
    const base = { provider, sessionID: session, time, origin: 'hook' as const, cwd: adapter!.cwd(payload) }
    for (const kind of adapter!.events(payload)) this.store.apply({ ...base, kind })
    if (typeof m.ppid === 'number' && !this.store.get(`${provider}:${session}`)?.pid)
      void agentPid(m.ppid).then(pid => { if (pid) this.store.apply({ ...base, pid, kind: { type: 'info' } }) })

    const request = m.reply && prefs.agentApprovals ? adapter!.asks?.(payload) : null
    if (!request) { reply.send(''); return }
    const id = randomUUID(), now = Date.now()
    reply.onHangup(() => this.store.withdraw(id))
    this.store.enqueue({ id, provider, sessionID: session, ...request, receivedAt: now, deadline: now + prefs.agentApprovalTimeout * 1000 },
      decision => reply.send(replyText(decision, provider)))
  }

  /** While the panel is open, keeps the tools and their limits current. */
  setVisible(on: boolean): void {
    clearInterval(this.looking)
    if (!on) { this.store.markSeen(); return }
    this.store.sweep()
    // After the opening: these start other programs.
    const check = () => { if (this.hub.state.phase !== 'expanded') return; void this.look(); if (Date.now() - this.asked > 180000) void this.refreshUsage() }
    setTimeout(check, 700)
    this.looking = setInterval(check, 8000)
  }
  async refreshUsage(): Promise<void> {
    if (!this.hub.state.prefs.agentUsage || this.hub.state.agents.fetchingUsage) return
    this.asked = Date.now()
    this.store.setFetching(true)
    await Promise.all(this.hub.state.agents.tools.map(async p => {
      if (p === 'opencode') { const note = openCodeToday(openCodeDatabase()); if (note) this.store.setNote(p, note); return }
      const windows = await fetchUsage(p, this.folder).catch(() => null)
      if (!this.hub.state.prefs.agentProviders.includes(p)) return
      if (windows) this.store.setUsage(p, windows, Date.now())
      // Cursor and Gemini have no limits to ask for.
      if (p === 'claude' || p === 'codex' || p === 'antigravity') this.store.setNote(p, windows ? [] : [p === 'antigravity' && !this.hub.state.agents.running.includes(p) ? 'Open it to see limits' : 'Limits unavailable'])
    }))
    this.store.setFetching(false)
  }
  async open(id: string): Promise<void> {
    const session = this.store.get(id)
    if (!session) return
    const link = chatLink(session)
    // A session in a terminal or an editor goes to that window; one in the tool's app, straight to its chat.
    if (link && (session.provider === 'claude' || await insideApp(session.provider, session.pid))) { await shell.openExternal(link).catch(() => openApp(session.provider)); return }
    if (!(session.pid && await focusProcess(session.pid, session.cwd))) await openApp(session.provider)
  }
  /** Opens the tool's app or, without one, the window of its first session. */
  async openTool(provider: Provider): Promise<void> {
    if (await openApp(provider)) return
    const pid = this.hub.state.agents.sessions.find(s => s.provider === provider && s.pid)?.pid
    if (pid) await focusProcess(pid)
  }
}
