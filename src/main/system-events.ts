import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Notice, Prefs } from '@shared/types'
import { INDICATORS } from '@shared/types'

export function parseNotice(line: string, translate: (label: string) => string): Omit<Notice, 'id'> | null {
  let e: Record<string, unknown>
  try { e = JSON.parse(line) } catch { return null }
  if (e?.['type'] !== 'notice' || typeof e['key'] !== 'string' || typeof e['title'] !== 'string') return null
  const text = (k: string) => (typeof e[k] === 'string' ? e[k] as string : '')
  return {
    key: `system-${e['key']}`, kind: 'done', style: 'indicator', symbol: text('symbol'), tint: text('tint'), title: translate(e['title']), detail: translate(text('detail')),
    level: typeof e['level'] === 'number' ? e['level'] : undefined, duration: typeof e['duration'] === 'number' ? e['duration'] : 2.2
  }
}

/** Volume, power, camera and the rest, reported by a native helper that only runs while one of them is on. */
export class SystemEvents {
  private child?: ChildProcess
  private sent = ''
  private failures = 0
  private stopped = false
  constructor(private helper: string, private read: () => Prefs, private line: (line: string) => void) {}
  update(): void {
    if (this.stopped || process.platform !== 'darwin' || !existsSync(this.helper)) return
    const { indicators, replaceSystemHUD: replace, lowBattery, inFullscreen, agentsOnly } = this.read()
    const replaceSystemHUD = !agentsOnly && replace
    const fullscreen = inFullscreen === 'hide'
    const wanted = agentsOnly ? [] : indicators.filter(i => INDICATORS.includes(i))
    if (!wanted.length && !replaceSystemHUD && !fullscreen) { this.kill(); return }
    const config = JSON.stringify({ indicators: wanted, replaceHUD: replaceSystemHUD, lowBattery, fullscreen })
    if (!this.child) this.launch()
    else if (config === this.sent) return
    this.sent = config
    this.child?.stdin?.write(config + '\n')
  }
  private launch(): void {
    const child = this.child = spawn(this.helper, [], { stdio: ['pipe', 'pipe', 'ignore'] }), started = Date.now()
    let buffer = ''
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const l of lines) this.line(l)
    })
    child.on('error', () => {})
    child.stdin!.on('error', () => {})
    child.on('close', () => {
      if (this.child !== child) return
      this.child = undefined
      // It gives up on a helper that keeps failing, not on one that stops once in a while.
      if (Date.now() - started > 600000) this.failures = 0
      if (++this.failures <= 5) setTimeout(() => this.update(), this.failures * 2000)
    })
  }
  private kill(): void { const child = this.child; this.child = undefined; child?.kill() }
  stop(): void { this.stopped = true; this.kill() }
}
