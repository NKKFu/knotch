import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Notice, Prefs } from '@shared/types'
import { INDICATORS } from '@shared/types'
import type { NativeSample } from './widgets/system'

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

/** Volume, power, camera and the rest, reported by a native helper that only runs while one of them is on, or the System tab is on screen. */
export class SystemEvents {
  private child?: ChildProcess
  private sent = ''
  private failures = 0
  private stopped = false
  private watching = false
  private answer?: { id: number; from: ChildProcess; give: (sample?: NativeSample) => void }
  private asked = 0
  constructor(private helper: string, private read: () => Prefs, private line: (line: string) => void) {}
  update(): void {
    if (this.stopped || process.platform !== 'darwin' || !existsSync(this.helper)) return
    const { indicators, replaceSystemHUD: replace, lowBattery, inFullscreen, agentsOnly } = this.read()
    const replaceSystemHUD = !agentsOnly && replace
    const fullscreen = inFullscreen === 'hide'
    const wanted = agentsOnly ? [] : indicators.filter(i => INDICATORS.includes(i))
    if (!wanted.length && !replaceSystemHUD && !fullscreen && !this.watching) { this.kill(); return }
    const config = JSON.stringify({ indicators: wanted, replaceHUD: replaceSystemHUD, lowBattery, fullscreen })
    if (!this.child) this.launch()
    else if (config === this.sent) return
    this.sent = config
    this.child?.stdin?.write(config + '\n')
  }
  /** Keeps the helper running while the System tab is on screen. */
  watch(on: boolean): void { this.watching = on; this.update() }
  /** One reading of the system; nothing if the helper is missing or does not answer. */
  sample(): Promise<NativeSample | undefined> {
    this.answer?.give()
    const { child } = this
    if (!child?.stdin?.writable) return Promise.resolve(undefined)
    return new Promise(resolve => {
      const id = ++this.asked, timer = setTimeout(() => this.answer?.give(), 3000)
      this.answer = { id, from: child, give: found => { clearTimeout(timer); this.answer = undefined; resolve(found) } }
      // With the configuration too: a helper from before this request reads only that, and goes on as it was.
      child.stdin!.write(JSON.stringify({ ...JSON.parse(this.sent) as object, sample: id }) + '\n')
    })
  }
  private launch(): void {
    const child = this.child = spawn(this.helper, [], { stdio: ['pipe', 'pipe', 'ignore'] }), started = Date.now()
    let buffer = ''
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const l of lines) {
        if (!l.startsWith('{') || !l.includes('"type":"sample"')) { this.line(l); continue }
        try {
          const found = JSON.parse(l) as NativeSample & { id: number }, { answer } = this
          if (answer?.id === found.id && answer.from === child) answer.give(found)
        } catch { /* The wait above ends it. */ }
      }
    })
    child.on('error', () => {})
    child.stdin!.on('error', () => {})
    child.on('close', () => {
      if (this.child !== child) return
      this.child = undefined
      this.answer?.give()
      // It gives up on a helper that keeps failing, not on one that stops once in a while.
      if (Date.now() - started > 600000) this.failures = 0
      if (++this.failures <= 5) setTimeout(() => this.update(), this.failures * 2000)
    })
  }
  private kill(): void { const child = this.child; this.child = undefined; this.answer?.give(); child?.kill() }
  stop(): void { this.stopped = true; this.kill() }
}
