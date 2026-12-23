import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs'
import { createServer, connect, type Server, type Socket } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface HookMessage { v: number; provider?: string; time?: number; reply?: boolean; ppid?: number; payload?: Record<string, unknown>; ctl?: string[] }
/** Can be answered only once; an empty answer means "no decision". */
export interface Reply { send(text: string): void; onHangup(listener: () => void): void }

/** Keep in sync with hook.cjs. macOS has room for 103 bytes plus the terminator. */
export function socketPath(home: string): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\knotch-desktop-${createHash('sha256').update(homedir().toLowerCase()).digest('hex').slice(0, 16)}`
  const path = join(home, 'hook.sock')
  if (Buffer.byteLength(path) <= 103) return path
  return join('/tmp', 'knotch-channel-' + createHash('sha256').update(home).digest('hex').slice(0, 24), 'hook.sock')
}

/** Local channel for the hooks: a Unix socket only the user can reach, or a named pipe on Windows. There is no network port. */
export class HookServer {
  private server?: Server
  constructor(private home: string, private onMessage: (m: HookMessage, reply: Reply) => void) {}

  async start(): Promise<void> {
    const path = socketPath(this.home)
    mkdirSync(this.home, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') {
      chmodSync(this.home, 0o700)
      const directory = dirname(path)
      if (directory !== this.home) {
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        const stat = lstatSync(directory)
        if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o077)) throw new Error('The local channel directory is not private.')
      }
      if (await answers(path)) throw new Error('Another copy of Knotch is using the channel.')
      rmSync(path, { force: true })
    }
    // Not half-open: when the agent dies, its end closes and the request has to go away.
    this.server = createServer(socket => this.accept(socket))
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject).listen(path, resolve) })
    if (process.platform !== 'win32') chmodSync(path, 0o600)
  }
  stop(): void { this.server?.close() }

  private accept(socket: Socket): void {
    let data = '', done = false, answered = false
    let hangup: (() => void) | undefined
    socket.setEncoding('utf8')
    socket.setTimeout(5000, () => { if (!done) socket.destroy() })
    socket.on('error', () => {})
    socket.on('close', () => { if (!answered) { answered = true; hangup?.() } })
    socket.on('data', (chunk: string) => {
      if (done) return
      data += chunk
      if (data.length > 8_000_000) { socket.destroy(); return }
      const end = data.indexOf('\n')
      if (end < 0) return
      done = true
      socket.setTimeout(0)
      let message: HookMessage
      try { message = JSON.parse(data.slice(0, end)) as HookMessage } catch { socket.end(); return }
      if (!message || typeof message !== 'object') { socket.end(); return }
      this.onMessage(message, { send: text => { if (!answered) { answered = true; socket.end(text) } }, onHangup: l => { hangup = l } })
    })
  }
}
const answers = (path: string) => new Promise<boolean>(resolve => {
  const probe = connect(path)
  probe.once('connect', () => { probe.destroy(); resolve(true) }).once('error', () => resolve(false))
})
