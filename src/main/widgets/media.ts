import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { MediaSource, MediaState, NowPlaying } from '@shared/widgets'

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
    title: text('title'), artist: text('artist'), album: text('album'), playing: !!p['playing'],
    duration: num('duration'), elapsed: num('elapsedTime'), rate: num('playbackRate', 1) || 1, at: Number.isFinite(stamp) ? stamp : Date.now(),
    artwork: text('artworkData') ? `data:${text('artworkMimeType') || 'image/jpeg'};base64,${text('artworkData')}` : undefined
  }
}

/** Apps with commands of their own, which work whatever macOS elects. */
const SCRIPTED = ['com.spotify.client', 'com.apple.Music']
type Command = 'toggle' | 'next' | 'previous'
const CODES = { toggle: 2, next: 4, previous: 5 }, SEEK = 24

/** One line of the helper: every app with media, in a steady order. A cover comes only when it is new. */
export function readSources(line: string, before: MediaSource[]): MediaSource[] | null {
  let message: { type?: string; list?: Record<string, unknown>[] }
  try { message = JSON.parse(line) } catch { return null }
  if (message?.type !== 'sources' || !Array.isArray(message.list)) return null
  const found = message.list.flatMap((p): MediaSource[] => {
    const track = nowPlaying(p), id = p['id']
    if (!track || typeof id !== 'string') return []
    const old = before.find(s => s.id === id), bundle = String(p['bundleIdentifier'] ?? ''), elected = !!p['elected'], can = Array.isArray(p['can']) ? p['can'] : []
    return [{
      ...track, artwork: p['sameArtwork'] ? old?.artwork : track.artwork, icon: old?.icon, id, bundle, app: String(p['app'] ?? bundle), path: typeof p['path'] === 'string' ? p['path'] : undefined,
      elected, control: elected || SCRIPTED.includes(bundle), skips: can.includes(CODES.next) || can.includes(CODES.previous)
    }]
  })
  const place = (s: MediaSource) => { const i = before.findIndex(b => b.id === s.id); return i < 0 ? before.length : i }
  return found.sort((a, b) => place(a) - place(b))
}
/** The same source playing or paused, from the position it has now. */
export function flip(s: MediaSource, playing: boolean, now = Date.now()): MediaSource {
  if (s.playing === playing) return s
  const elapsed = s.elapsed + (s.playing ? Math.max(0, now - s.at) / 1000 * s.rate : 0)
  return { ...s, playing, elapsed: s.duration ? Math.min(s.duration, elapsed) : elapsed, at: now }
}
/** What plays comes first; between equals, the app that gets the media keys. */
export function mainOf(sources: MediaSource[]): string | undefined {
  const playing = sources.filter(s => s.playing), from = playing.length ? playing : sources
  return (from.find(s => s.elected) ?? from[0])?.id
}
/** What started or paused since the last time. A sound of a few seconds, such as an app's alert, is not media to announce. */
export function compareMedia(before: Map<string, string>, sources: MediaSource[]): { heard: Map<string, string>; news?: { source: MediaSource; playing: boolean } } {
  const heard = new Map<string, string>()
  let news: { source: MediaSource; playing: boolean } | undefined
  for (const source of sources) {
    if (source.duration > 0 && source.duration < 10) continue
    const track = `${source.title}\n${source.artist}`, was = before.get(source.id)
    if (source.playing) { heard.set(source.id, track); if (was !== track) news = { source, playing: true } }
    else if (was !== undefined && !news) news = { source, playing: false }
  }
  return { heard, news }
}
/** AppleScript for one app, which never starts it. */
export function scriptFor(bundle: string, command: Command | number): string | null {
  if (!SCRIPTED.includes(bundle)) return null
  const what = typeof command === 'number' ? `set player position to ${Math.floor(command)}` : { toggle: 'playpause', next: 'next track', previous: 'previous track' }[command]
  return `if application id "${bundle}" is running then tell application id "${bundle}" to ${what}`
}

/** Exit codes of `src/native/media.m`. */
const UNSUPPORTED = 3, NOT_ELECTED = 4
/**
 * What every app has to play, through mediaremote-adapter (BSD-3), the route left since macOS 15.4, and `src/native/media.m`.
 * The helper only writes when something changes. Where macOS does not list the apps, the adapter's own stream gives the elected one.
 */
export class Media {
  private child?: ChildProcess
  private failures = 0
  private retry?: NodeJS.Timeout
  private wanted = false
  private single = false
  private panelAvailable = false
  private probeAfter = 0
  private panelQueue = Promise.resolve()
  private automationDenied = new Set<string>()
  private state: MediaState = { available: true, sources: [] }
  /** What macOS last said, and what a button asked for until macOS agrees. */
  private actual: MediaSource[] = []
  private asked?: { id: string; playing: boolean }
  private patience?: NodeJS.Timeout
  private script: string
  private adapter: string
  private framework: string
  private controls: string
  constructor(resources: string, private change: (media: MediaState) => void) {
    this.script = join(resources, 'knotch-media.pl')
    this.adapter = join(resources, 'mediaremote-adapter.pl')
    this.framework = join(resources, '../Frameworks/MediaRemoteAdapter.framework')
    this.controls = join(resources, 'knotch-media-controls')
  }
  start(): void {
    if (this.wanted) return
    this.wanted = true; this.failures = 0
    this.launch()
  }
  private show(sources: MediaSource[], available = true): void {
    this.actual = sources
    if (sources.length) this.checkPanel()
    sources = sources.map(s => {
      if (s.elected) return s
      const direct = s.control && !this.automationDenied.has(s.bundle)
      return { ...s, control: direct || this.panelAvailable, panelOnly: this.panelAvailable && !direct }
    })
    const asked = this.asked
    if (asked) {
      const source = sources.find(s => s.id === asked.id)
      if (!source?.control || source.playing === asked.playing) this.settle()
    }
    if (this.asked) sources = sources.map(s => s.id === this.asked!.id ? flip(s, this.asked!.playing) : s)
    this.state = { available, sources, main: mainOf(sources) }
    this.change(this.state)
  }
  private checkPanel(): void {
    if (!this.wanted || Date.now() < this.probeAfter) return
    this.probeAfter = Date.now() + 15000
    if (!existsSync(this.controls)) return
    execFile(this.controls, ['available'], { timeout: 2000 }, error => {
      if (!this.wanted || this.panelAvailable === !error) return
      this.panelAvailable = !error
      this.show(this.actual, this.state.available)
    })
  }
  private settle(): void { clearTimeout(this.patience); this.asked = undefined }
  private launch(): void {
    if (!existsSync(this.adapter) || !existsSync(this.framework)) { this.show([], false); return }
    const single = this.single ||= !existsSync(this.script)
    const child = this.child = spawn('/usr/bin/perl', single ? [this.adapter, this.framework, 'stream', '--debounce=50'] : [this.script, this.library, 'stream'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let buffer = '', payload: Record<string, unknown> = {}
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      if (this.child !== child || !this.wanted) return
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      let sources: MediaSource[] | null = null
      for (const line of lines) {
        if (!single) { sources = readSources(line, sources ?? this.actual) ?? sources; continue }
        const next = applyLine(payload, line)
        if (!next) continue
        payload = next
        const track = nowPlaying(payload)
        sources = track ? [{ ...track, id: '0', app: '', bundle: '', elected: true, control: true, skips: true }] : []
      }
      if (sources) { this.failures = 0; this.show(sources) }
    })
    child.on('error', () => {})
    child.on('close', code => {
      if (this.child !== child || !this.wanted) return
      if (code === UNSUPPORTED && !single) { this.single = true; this.launch(); return }
      if (++this.failures > 6) this.show([], false)
      else this.retry = setTimeout(() => this.launch(), Math.min(30000, 2 ** this.failures * 1000))
    })
  }
  private get library(): string { return join(this.framework, 'MediaRemoteAdapter') }
  /** To the app macOS elected, if it still is; otherwise to the app itself, or else it is brought forward. */
  private command(id: string | undefined, code: number, own: Command | number): void {
    const source = this.state.sources.find(s => s.id === (id ?? this.state.main))
    if (!source) return
    if (this.single) {
      execFile('/usr/bin/perl', [this.adapter, this.framework, ...(typeof own === 'number' ? ['seek', String(Math.floor(own * 1e6))] : ['send', String(code)])], { timeout: 5000 }, () => {})
      return
    }
    if (this.panelAvailable && this.state.sources.length > 1 && (own === 'toggle' || own === 'next')) {
      this.sendViaPanel(source, own)
      return
    }
    const direct = () => {
      if (this.panelAvailable && (own === 'toggle' || own === 'next')) {
        this.sendViaPanel(source, own)
        return
      }
      const script = this.automationDenied.has(source.bundle) ? null : scriptFor(source.bundle, own)
      if (!script) this.open(source.id)
      // Refused in System Settings, or no answer: the app is one click away.
      else execFile('/usr/bin/osascript', ['-e', script], { timeout: 60000 }, (error, _stdout, stderr) => {
        if (!error || !this.wanted) return
        // macOS includes the Apple Events error number even in localized messages.
        if (stderr.includes('(-1743)')) {
          this.automationDenied.add(source.bundle)
          this.show(this.actual, this.state.available)
        }
        this.open(source.id)
      })
    }
    if (!source.elected) { direct(); return }
    execFile('/usr/bin/perl', [this.script, this.library, 'send', source.id, String(code), ...(typeof own === 'number' ? [String(own)] : [])], { timeout: 5000 }, error => { if (error?.code === NOT_ELECTED) direct() })
  }
  private sendViaPanel(source: MediaSource, command: 'toggle' | 'next'): void {
    const action = command === 'next' ? command : source.playing ? 'pause' : 'play'
    this.panelQueue = this.panelQueue.then(() => {
      if (!this.wanted || !this.actual.some(s => s.id === source.id && s.title === source.title && s.artist === source.artist)) return
      return new Promise<void>(resolve => {
        const child = execFile(this.controls, [], { timeout: 4000 }, error => {
          if (error && this.wanted) {
            if (this.asked?.id === source.id) this.settle()
            this.probeAfter = 0
            this.show(this.actual, this.state.available)
          }
          resolve()
        })
        child.stdin?.on('error', () => {})
        child.stdin?.end(JSON.stringify({ title: source.title, artist: source.artist, action }) + '\n')
      })
    })
  }
  /** A play or pause shows at once. Without an answer from macOS, what it last said comes back. */
  send(command: Command, id = this.state.main): void {
    const source = this.state.sources.find(s => s.id === id)
    this.command(id, CODES[command], command)
    if (command !== 'toggle' || !source?.control) return
    this.settle()
    this.asked = { id: source.id, playing: !source.playing }
    this.patience = setTimeout(() => { this.asked = undefined; this.show(this.actual) }, 1500)
    this.show(this.actual)
  }
  seek(seconds: number, id?: string): void { if (Number.isFinite(seconds) && seconds >= 0) this.command(id, SEEK, seconds) }
  open(id: string): void {
    const path = this.state.sources.find(s => s.id === id)?.path
    // Ask Launch Services to activate the app explicitly, including after an Automation denial.
    if (path) execFile('/usr/bin/open', ['-a', path], { timeout: 5000 }, () => {})
  }
  stop(): void { this.wanted = false; this.settle(); clearTimeout(this.retry); this.child?.kill(); this.child = undefined; this.actual = []; this.state = { available: true, sources: [] } }
}
