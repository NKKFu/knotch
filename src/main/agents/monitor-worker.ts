import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import { afterRest } from '@shared/rest'
import type { Provider } from '@shared/types'
import { AntigravityWatcher } from './antigravity'
import { AntigravityCloud, AntigravityTasks, cloudEnded, type CloudChats } from './antigravity-cloud'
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
const remote = new Map<Provider, Watcher>()
/** What each cloud conversation was doing before a pause. One that finished meanwhile is only told apart from an old one by this. */
let cloudChats: CloudChats = new Map()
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
    case 'codex': watcher = new CodexWatcher(join(codexHome(), 'sessions'), sink, since); break
    case 'antigravity': {
      const local = new AntigravityWatcher(geminiHome(), sink)
      const tasks = new AntigravityTasks(geminiHome(), work => local.setWork(work))
      watcher = { start: () => { tasks.start(); return local.start() }, stop: () => { local.stop(); tasks.stop() } }
      break
    }
    case 'opencode': watcher = new OpenCodeWatcher(openCodeDatabase(), sink); break
    default: return
  }
  watchers.set(provider, watcher)
  Promise.resolve(watcher.start()).catch(() => post({ type: 'problem', message: `Could not start the ${provider} log reader.` }))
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
  // Keep local tails and session ownership intact when only remote discovery changes.
  for (const [provider, watcher] of remote) if (command.remote !== 'on' || !command.providers.includes(provider)) {
    remote.delete(provider)
    watcher.stop()
  }
  if (command.remote === 'off' || !command.providers.includes('antigravity')) {
    for (const id of cloudChats.keys()) enqueue(cloudEnded(id, true))
    cloudChats = new Map()
  }
  if (command.remote === 'on') for (const provider of command.providers) {
    if (remote.has(provider)) continue
    let watcher: Watcher
    const sink = (event: AgentEvent) => { if (remote.get(provider) === watcher) enqueue(event) }
    if (provider === 'codex' && process.platform === 'darwin') {
      watcher = new CodexRemoteWatcher(codexDesktopLogs(), join(codexHome(), 'sqlite/codex.db'), sink, join(codexHome(), '.codex-global-state.sqlite'))
    } else if (provider === 'antigravity') watcher = new AntigravityCloud(geminiHome(), sink, undefined, cloudChats)
    else continue
    remote.set(provider, watcher)
    watcher.start()
  }
  for (const provider of command.providers) if (!watchers.has(provider)) {
    try { watch(provider, command.queryFolder, command.since) }
    catch { post({ type: 'problem', message: `Could not start the ${provider} log reader.` }) }
  }
})
