import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { NowPlaying, WidgetsState } from '@shared/widgets'

/** Full or partial (`diff`) updates from the stream, accumulated. */
export function applyLine(payload: Record<string, unknown>, line: string): Record<string, unknown> | null {
  let message: { type?: string; diff?: boolean; payload?: Record<string, unknown> }
  try { message = JSON.parse(line) } catch { return null }
  if (message?.type !== 'data' || !message.payload) return null
  const next = message.diff ? { ...payload, ...message.payload } : { ...message.payload }
  for (const key of Object.keys(next)) if (next[key] === null) delete next[key]
  return next
}
export function nowPlaying(p: Record<string, unknown>): NowPlaying | null {
  const text = (k: string) => (typeof p[k] === 'string' ? p[k] as string : ''), num = (k: string, fallback = 0) => (typeof p[k] === 'number' ? p[k] as number : fallback)
  if (!text('title')) return null
  const stamp = Date.parse(text('timestamp'))
  return {
    title: text('title'), artist: text('artist'), album: text('album'), playing: p['playing'] === true,
    duration: num('duration'), elapsed: num('elapsedTime'), rate: num('playbackRate', 1) || 1, at: Number.isFinite(stamp) ? stamp : Date.now(),
    artwork: text('artworkData') ? `data:${text('artworkMimeType') || 'image/jpeg'};base64,${text('artworkData')}` : undefined
  }
}

/**
 * The system's Now Playing through mediaremote-adapter (BSD-3), the route left since macOS 15.4.
 * The helper only writes when something changes.
 */
export class Media {
  private child?: ChildProcess
  private failures = 0
  private retry?: NodeJS.Timeout
  private wanted = false
  private script: string
  private framework: string
  constructor(resources: string, private change: (media: WidgetsState['media']) => void) {
    this.script = join(resources, 'mediaremote-adapter.pl')
    this.framework = join(resources, '../Frameworks/MediaRemoteAdapter.framework')
  }
  start(): void {
    if (this.wanted) return
    this.wanted = true; this.failures = 0
    this.launch()
  }
  private launch(): void {
    if (!existsSync(this.script) || !existsSync(this.framework)) { this.change({ available: false, now: null }); return }
    const child = this.child = spawn('/usr/bin/perl', [this.script, this.framework, 'stream', '--debounce=50'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let buffer = '', payload: Record<string, unknown> = {}
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      let changed = false
      for (const line of lines) { const next = applyLine(payload, line); if (next) { payload = next; changed = true } }
      if (changed) { this.failures = 0; this.change({ available: true, now: nowPlaying(payload) }) }
    })
    child.on('error', () => {})
    child.on('close', () => {
      if (this.child !== child || !this.wanted) return
      if (++this.failures > 6) this.change({ available: false, now: null })
      else this.retry = setTimeout(() => this.launch(), Math.min(30000, 2 ** this.failures * 1000))
    })
  }
  private command(args: string[]): void { execFile('/usr/bin/perl', [this.script, this.framework, ...args], { timeout: 5000 }, () => {}) }
  send(command: 'toggle' | 'next' | 'previous'): void { this.command(['send', String({ toggle: 2, next: 4, previous: 5 }[command])]) }
  seek(seconds: number): void { if (Number.isFinite(seconds) && seconds >= 0) this.command(['seek', String(Math.floor(seconds * 1e6))]) }
  stop(): void { this.wanted = false; clearTimeout(this.retry); this.child?.kill(); this.child = undefined }
}
