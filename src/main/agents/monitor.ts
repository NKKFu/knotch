import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Provider } from '@shared/types'
import type { AgentEvent } from './reducer'

/** Conversations that run elsewhere: followed, left as they are during sleep, or taken out of the list. */
export type Remote = 'on' | 'paused' | 'off'
export type MonitorCommand = { type: 'watch'; providers: Provider[]; remote: Remote; queryFolder: string; since: number } | { type: 'usage' }
export type MonitorMessage = { type: 'events'; events: AgentEvent[] } | { type: 'usage'; note: string[] | null } | { type: 'problem'; message: string }

/** One background thread shares the file watchers and read-only SQLite queries. */
export class Monitor {
  private worker?: Worker
  private providers: Provider[] = []
  private usage?: (note: string[] | null) => void
  private retry?: NodeJS.Timeout
  private attempts = 0

  constructor(private queryFolder: string, private receive: (events: AgentEvent[]) => void, private problem: (message: string) => void) {}

  private remote: Remote = 'on'
  update(providers: Provider[], remote: Remote = 'on'): void {
    this.remote = remote
    this.providers = providers.filter(p => p !== 'cursor' && p !== 'gemini')
    if (!this.providers.length && !this.usage) { this.stop(); return }
    this.send({ type: 'watch', remote, providers: this.providers, queryFolder: this.queryFolder, since: Date.now() })
  }

  private send(command: MonitorCommand): void {
    try {
      if (!this.worker) {
        // What it reads dies young: a small nursery keeps the garbage of a first reading from staying in the process.
        const worker = this.worker = new Worker(join(__dirname, 'monitor-worker.js'), { resourceLimits: { maxYoungGenerationSizeMb: 2 } })
        worker.on('message', (message: MonitorMessage) => {
          if (this.worker !== worker) return
          if (message.type === 'events') {
            this.attempts = 0
            const wanted = message.events.filter(e => this.providers.includes(e.provider))
            if (wanted.length) this.receive(wanted)
          } else if (message.type === 'usage') {
            this.usage?.(message.note)
            if (!this.providers.length) this.stop()
          } else this.problem(message.message)
        })
        worker.on('error', error => console.error('Log reader stopped:', error))
        worker.on('exit', () => { if (this.worker === worker) this.failed() })
      }
      this.worker.postMessage(command)
    } catch { this.failed() }
  }

  private failed(): void {
    this.worker = undefined
    this.usage?.(null)
    if (this.providers.length && ++this.attempts <= 2) {
      this.retry = setTimeout(() => this.update(this.providers, this.remote), 2000 * this.attempts)
    } else this.problem('Could not read the local agent logs. Hooks are still available.')
  }

  openCodeUsage(): Promise<string[] | null> {
    return new Promise(resolve => {
      const timeout = setTimeout(() => this.usage?.(null), 10000)
      this.usage = note => { clearTimeout(timeout); this.usage = undefined; resolve(note) }
      this.send({ type: 'usage' })
    })
  }

  stop(): void {
    clearTimeout(this.retry)
    this.usage?.(null)
    const worker = this.worker
    this.worker = undefined
    if (worker) void worker.terminate()
  }
}
