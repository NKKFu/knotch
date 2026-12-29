import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import { afterRest } from '@shared/rest'
import type { Provider } from '@shared/types'
import { AntigravityWatcher } from './antigravity'
import { AntigravityCloud, AntigravityTasks } from './antigravity-cloud'
import { ClaudeWatcher } from './claude'
import { claudeDesktopRoots } from './claude-desktop'
import { CodexWatcher } from './codex'
import { codexDesktopLogs, CodexRemoteWatcher } from './codex-remote'
import { claudeHome, codexHome, geminiHome, openCodeDatabase } from './hooks'
import type { MonitorCommand, MonitorMessage } from './monitor'
import { OpenCodeWatcher, openCodeToday } from './opencode'
import type { AgentEvent } from './reducer'
import { tidy } from './tidy'

const port = parentPort!
const post = (message: MonitorMessage) => port.postMessage(message)
type Watcher = { start(): void | Promise<void>; stop(): void }
const watchers = new Map<Provider, Watcher>()
const pending: AgentEvent[] = []
let scheduled = false
// The first reading goes through megabytes of old logs.
const moved = afterRest(tidy)

// A single read can contain thousands of old events. Send one batch per turn
// instead of making the UI process sort and publish for each log line.
function enqueue(event: AgentEvent): void {
  pending.push(event)
  if (scheduled) return
  scheduled = true
  setImmediate(() => {
    scheduled = false
    post({ type: 'events', events: pending.splice(0) })
    moved()
  })
}

function watch(provider: Provider, queryFolder: string, since: number): void {
  let watcher: Watcher
  const sink = (event: AgentEvent) => { if (watchers.get(provider) === watcher) enqueue(event) }
  switch (provider) {
    case 'claude': watcher = new ClaudeWatcher(claudeHome(), cwd => cwd === queryFolder, sink, claudeDesktopRoots()); break
    case 'codex': {
      const local = new CodexWatcher(join(codexHome(), 'sessions'), sink, since)
      // Conversations on another computer or in Codex Cloud, as seen by the Mac app.
      const remote = process.platform === 'darwin' ? new CodexRemoteWatcher(codexDesktopLogs(), join(codexHome(), 'sqlite/codex.db'), sink, join(codexHome(), '.codex-global-state.sqlite')) : undefined
      watcher = { start: () => { remote?.start(); return local.start() }, stop: () => { local.stop(); remote?.stop() } }
      break
    }
    case 'antigravity': {
      const local = new AntigravityWatcher(geminiHome(), sink), cloud = new AntigravityCloud(geminiHome(), sink)
      const tasks = new AntigravityTasks(geminiHome(), work => local.setWork(work))
      watcher = { start: () => { cloud.start(); tasks.start(); return local.start() }, stop: () => { local.stop(); cloud.stop(); tasks.stop() } }
      break
    }
    case 'opencode': watcher = new OpenCodeWatcher(openCodeDatabase(), sink); break
    default: return
  }
  watchers.set(provider, watcher)
  Promise.resolve(watcher.start()).catch(() => post({ type: 'problem', message: 'Could not start the ' + provider + ' log reader.' }))
}

port.on('message', (command: MonitorCommand) => {
  if (command.type === 'usage') {
    let note: string[] | null = null
    try { note = openCodeToday(openCodeDatabase()) } catch { /* Database unavailable. */ }
    post({ type: 'usage', note })
    return
  }
  for (const [provider, watcher] of watchers) if (!command.providers.includes(provider)) {
    watchers.delete(provider)
    watcher.stop()
  }
  for (const provider of command.providers) if (!watchers.has(provider)) {
    try { watch(provider, command.queryFolder, command.since) }
    catch { post({ type: 'problem', message: 'Could not start the ' + provider + ' log reader.' }) }
  }
})
