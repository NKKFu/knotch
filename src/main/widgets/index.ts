import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { app, clipboard, dialog, nativeImage, shell, type WebContents } from 'electron'
import { emptyWidgets, homeTabs, TABS, type Clip, type Launcher, type TabId, type WidgetAction, type WidgetsState } from '@shared/widgets'
import { readJSON, writeSecure } from '../files'
import type { Hub } from '../hub'
import { pasteboard, type Pasteboard } from '../pasteboard'
import { appIcon } from '../icons'
import { compareMedia, Media } from './media'
import { Sampler, type NativeSample } from './system'
import { Clocks } from './time'
import type { Notice } from '@shared/types'
import { translate } from '@shared/locale'

const CLIP_LIMIT = 60, CLIP_DAYS = 7, CLIP_LENGTH = 20000, SHELF_LIMIT = 40

/** Opening Home again within this time shows the calendar already read. */
const CALENDAR_FRESH = 30000

/** The same event in two calendars is shown once, with the link that either of them has. */
export function onceEach(events: WidgetsState['calendar']['events']): WidgetsState['calendar']['events'] {
  const found = new Map<string, (typeof events)[number]>()
  for (const e of events) {
    const key = `${e.start} ${e.end} ${e.title}`, same = found.get(key)
    if (!same || (!same.link && e.link)) found.set(key, { ...e, ...same, link: same?.link ?? e.link })
  }
  return [...found.values()]
}

/** The tabs besides agents. Each one only works while its tab is enabled, and readings only while it is on screen. */
export class Widgets {
  private sampler?: Sampler
  private sleeping = false
  private enteringKey = false
  private loaded = new Set<TabId>()
  private media: Media
  private clocks: Clocks
  private open = false
  private sampling?: NodeJS.Timeout
  private watching?: NodeJS.Timeout
  private lastCopy = ''
  /** The Mac's clipboard and the last copy looked at in it. */
  private board?: Pasteboard
  private lastCount = 0
  private readingCopy = false
  private shell?: ChildProcess
  /** What each source was playing when it was last announced; none before the first reading. */
  private heard?: Map<string, string>
  private peek?: NodeJS.Timeout
  /** The start on screen, while its cover may still come. */
  private playing?: { id: string; artwork?: string; until: number }
  private expiry?: NodeJS.Timeout
  private reading?: NodeJS.Timeout
  private meeting?: NodeJS.Timeout
  private announced = new Set<string>()
  private calendarWanted = ''
  /** The reading under way, and which answer is the latest one asked for. */
  private asking?: { reminders: boolean; quiet: boolean }
  private calendarTurn = 0
  private calendarRead = { at: 0, reminders: false, quiet: true }

  constructor(private hub: Hub, private folder: string, private resources: string, ring: (title: string) => void, private collapse: () => void, private post: (notice: Omit<Notice, 'id'>) => void,
    private native: { watch(on: boolean): void; sample(): Promise<NativeSample | undefined> } = { watch: () => {}, sample: async () => undefined }) {
    this.media = new Media(resources, media => { this.set({ media }); void this.sourceIcons(); this.announce() })
    this.clocks = new Clocks(() => this.state.time, time => this.set({ time }), ring)
    this.set({ tab: this.enabled('home') ? 'home' : 'agents' })
    this.update()
  }
  private loadSaved(): void {
    const needed = (tab: TabId) => this.enabled(tab) && !this.loaded.has(tab)
    const files = needed('files'), clips = needed('clipboard'), launchers = needed('shortcuts')
    if (!files && !clips && !launchers) return
    const folder = this.folder
    const saved = <T>(name: string): T[] => { const list = readJSON<unknown>(join(folder, name), []); return Array.isArray(list) ? list as T[] : [] }
    this.set({
      files: !files ? this.state.files : saved<{ path: string }>('shelf.json').filter(f => typeof f?.path === 'string' && existsSync(f.path)).map(f => ({ path: f.path, name: basename(f.path) })),
      clips: !clips ? this.state.clips : saved<Clip>('clipboard.json').filter(c => typeof c?.text === 'string'),
      launchers: !launchers ? this.state.launchers : saved<Launcher>('launchers.json').filter(l => typeof l?.target === 'string' && typeof l.title === 'string')
    })
    for (const tab of ['files', 'clipboard', 'shortcuts'] as const) if (needed(tab)) this.loaded.add(tab)
    if (files || launchers) void this.icons()
    if (clips) {
      this.expireClips()
      this.expiry = setInterval(() => this.expireClips(), 10 * 60000)
    }
  }
  private get state(): WidgetsState { return this.hub.state.widgets ?? emptyWidgets() }
  private set(patch: Partial<WidgetsState>): void { this.hub.set({ widgets: { ...this.state, ...patch } }) }
  private enabled(tab: TabId): boolean { return !this.hub.state.prefs.agentsOnly && this.hub.state.prefs.tabs.includes(tab) }

  setEnteringKey(on: boolean): void {
    this.enteringKey = on
    this.updateClipboard()
  }
  setSleeping(on: boolean): void {
    this.sleeping = on
    // An answer from before the pause describes another moment.
    if (on) { this.calendarTurn++; this.asking = undefined }
    this.update()
  }
  update(): void {
    if (!this.sleeping) this.loadSaved()
    if (!this.sleeping && this.enabled('calendar')) {
      if (!this.reading) {
        this.reading = setInterval(() => this.readCalendar(true), 10 * 60000)
      }
    } else {
      clearInterval(this.reading)
      this.reading = undefined
      clearTimeout(this.meeting)
    }
    if (!this.sleeping && this.enabled('music') && process.platform === 'darwin') this.media.start()
    else {
      clearTimeout(this.peek)
      this.media.stop()
      this.heard = undefined
      if (this.state.media.sources.length) this.set({ media: emptyWidgets().media })
    }
    this.updateClipboard()
    if (!this.enabled('terminal')) this.stopShell()
    this.clocks.setEnabled(this.enabled('time'))
    const { reminders, meetingNotice } = this.hub.state.prefs, wanted = !this.sleeping && this.enabled('calendar') ? `${reminders} ${meetingNotice}` : ''
    if (wanted !== this.calendarWanted) {
      this.calendarWanted = wanted
      // Drops at once what was turned off. The reading never asks for a permission: only the tab does.
      this.plan()
      // Open in its own tab, the refresh below reads it.
      if (wanted && !(this.state.tab === 'calendar' && this.showing('calendar'))) this.readCalendar(true)
    }
    if (this.state.tab !== 'agents' && !this.enabled(this.state.tab)) this.set({ tab: 'agents' })
    this.refresh()
  }
  setOpen(open: boolean): void { this.open = open; this.refresh() }

  /** On screen, in its own tab or in Home. */
  private showing(tab: TabId): boolean {
    return !this.sleeping && this.enabled(tab) && this.open && (this.state.tab === tab || this.state.tab === 'home' && homeTabs(this.hub.state.prefs).includes(tab))
  }
  private refresh(): void {
    if (this.showing('system') && !this.sampling) {
      const sampler = this.sampler ??= new Sampler(() => this.native.sample())
      sampler.reset()
      this.native.watch(true)
      const read = async () => {
        const timer = this.sampling
        const system = await sampler.sample()
        if (timer && timer === this.sampling) { this.set({ system }); this.sampling = setTimeout(read, 2000) }
      }
      this.sampling = setTimeout(read, 0)
    } else if (this.sampling && !this.showing('system')) { clearTimeout(this.sampling); this.sampling = undefined; this.native.watch(false) }
    // Only the tab itself may ask for the permission.
    if (this.showing('calendar')) this.readCalendar(this.state.tab !== 'calendar', false)
  }

  /** `quiet` never asks for a permission. Without `renew`, a recent answer or one on its way is enough. */
  private readCalendar(quiet = false, renew = true): void {
    const { reminders } = this.hub.state.prefs, { asking } = this
    if (!renew) {
      if (asking && asking.reminders === reminders && (quiet || !asking.quiet)) return
      const { calendarRead: read } = this
      if ((quiet || !read.quiet) && this.state.calendar.status === 'ready' && read.reminders === reminders && Date.now() - read.at < CALENDAR_FRESH) return
    }
    const helper = join(this.resources, 'knotch-calendar')
    const empty = (status: 'denied' | 'unavailable') => this.set({ calendar: { status, events: [], reminders: [] } })
    if (!existsSync(helper)) { empty('unavailable'); return }
    const args = [...(reminders ? ['reminders'] : []), ...(quiet ? ['quiet'] : [])], turn = ++this.calendarTurn
    this.asking = { reminders, quiet }
    // The first call waits for the person to answer the system's permission prompt.
    execFile(helper, args, { timeout: 120000, maxBuffer: 1 << 20 }, (error, out) => {
      const enabled = !this.sleeping && this.enabled('calendar')
      if (turn !== this.calendarTurn) {
        // Someone may have just answered the permission prompt: what was read meanwhile did not know.
        if (!quiet && enabled) this.readCalendar(true)
        return
      }
      this.asking = undefined
      if (!enabled) return
      try {
        const answer = JSON.parse(out) as WidgetsState['calendar']
        this.set({ calendar: { status: answer.status, events: onceEach(answer.events ?? []), reminders: answer.reminders ?? [], upcoming: this.state.calendar.upcoming } })
        this.calendarRead = { at: Date.now(), reminders, quiet }
        this.plan()
      } catch { empty(error ? 'unavailable' : 'denied') }
    })
  }
  /** One alarm for whatever comes next: a meeting is announced five minutes before, and leaves two minutes after its start. */
  private plan(): void {
    clearTimeout(this.meeting)
    const { meetingNotice, language } = this.hub.state.prefs, now = Date.now(), lead = 5 * 60000, stay = 2 * 60000
    const meetings = !this.sleeping && meetingNotice && this.enabled('calendar') ? this.state.calendar.events.filter(e => !e.allDay && e.start + stay > now) : []
    const due = meetings.filter(e => e.start - lead <= now), next = due[0]
    const upcoming = next && { title: next.title, start: next.start, link: next.link }
    if (JSON.stringify(upcoming) !== JSON.stringify(this.state.calendar.upcoming)) this.set({ calendar: { ...this.state.calendar, upcoming } })
    for (const e of due) {
      const key = `meeting ${e.start} ${e.title}`
      if (e.start <= now || this.announced.has(key)) continue
      this.announced.add(key)
      const time = new Intl.DateTimeFormat(language, { timeStyle: 'short' }).format(e.start)
      this.post({ key, kind: 'waiting', title: e.title, short: `${time} · ${e.title}`, symbol: e.link ? 'video.fill' : 'calendar', tab: 'calendar', link: e.link, duration: 8,
        detail: `${translate(language, 'Starts at')} ${time}` })
    }
    if (meetings.length) this.meeting = setTimeout(() => this.plan(), Math.max(1000, Math.min(...meetings.map(e => (e.start - lead <= now ? e.start + stay : e.start - lead))) - now))
  }

  /** Icons of the apps with media, read once for each. */
  private appIcons = new Map<string, Promise<string | undefined>>()
  private async sourceIcons(): Promise<void> {
    await Promise.all(this.state.media.sources.filter(s => s.path && !s.icon).map(async ({ path }) => {
      if (!this.appIcons.has(path!)) this.appIcons.set(path!, this.icon(path!))
      const icon = await this.appIcons.get(path!), { media } = this.state
      if (icon && media.sources.some(s => s.path === path && !s.icon)) this.set({ media: { ...media, sources: media.sources.map(s => s.path === path ? { ...s, icon } : s) } })
    }))
  }
  /** What starts is announced at once, and its cover joins when it comes. A pause waits a moment, as some players report one between tracks. */
  private announce(): void {
    const { sources } = this.state.media
    clearTimeout(this.peek)
    if (!this.heard) { this.heard = compareMedia(new Map(), sources).heard; return }
    const { news } = compareMedia(this.heard, sources), last = this.playing
    if (news?.playing) this.tell()
    else if (news) this.peek = setTimeout(() => this.tell(), 100)
    else if (last && Date.now() < last.until && sources.some(s => s.id === last.id && s.playing && s.artwork && s.artwork !== last.artwork)) this.tell(last.id)
  }
  private tell(again?: string): void {
    const { heard, news } = compareMedia(this.heard!, this.state.media.sources)
    this.heard = heard
    const source = again ? this.state.media.sources.find(s => s.id === again) : news?.source
    this.playing = undefined
    if (!source || !this.hub.state.prefs.musicTrackPeek || this.open) return
    const base = { key: 'music', kind: 'done', style: 'track', title: source.title, tab: 'music' } as const
    if (source.playing) this.playing = { id: source.id, artwork: source.artwork, until: Date.now() + 2000 }
    this.post(source.playing ? { ...base, detail: source.artist || source.album || source.app, image: source.artwork, symbol: 'music.note', duration: 2.6 }
      : { ...base, detail: translate(this.hub.state.prefs.language, 'Paused'), symbol: 'pause.fill', duration: 1.8 })
  }

  private run(command: string): void {
    if (this.shell || !command.trim() || !this.enabled('terminal')) return
    const recent = [...this.state.terminal.recent.filter(c => c !== command), command].slice(-20)
    const windows = process.platform === 'win32'
    const child = this.shell = spawn(windows ? 'cmd.exe' : process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh', windows ? ['/c', command] : ['-lc', command],
      { cwd: homedir(), stdio: ['ignore', 'pipe', 'pipe'], detached: !windows })
    let output = '', waiting: NodeJS.Timeout | undefined
    const write = (patch: Partial<WidgetsState['terminal']>) => this.set({ terminal: { ...this.state.terminal, output, recent, ...patch } })
    const read = (chunk: string) => {
      output += chunk.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
      if (output.length > 40000) output = output.slice(-30000)
      // A chatty command does not flood the window.
      waiting ??= setTimeout(() => { waiting = undefined; write({}) }, 100)
    }
    child.stdout!.setEncoding('utf8').on('data', read)
    child.stderr!.setEncoding('utf8').on('data', read)
    const end = (code: number) => { if (this.shell !== child) return; this.shell = undefined; clearTimeout(waiting); write({ running: false, code }) }
    child.on('error', e => { output += e.message; end(1) })
    child.on('close', code => end(code ?? 1))
    write({ running: true, code: undefined })
  }
  /** Ends the command and whatever it started. */
  private stopShell(): void {
    const pid = this.shell?.pid
    if (!pid) return
    // Windows ends only the program asked for: what it started would go on, and the tab would never be free again.
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/t', '/f'], () => {})
    else try { process.kill(-pid) } catch { /* Already gone. */ }
  }

  /** A key may have been copied before the connection form opened. */
  forgetKey(key: string): void {
    const file = join(this.folder, 'clipboard.json')
    const clips = readJSON<Clip[]>(file, [])
    if (!Array.isArray(clips)) return
    const keep = (clip: Clip) => typeof clip?.text !== 'string' || clip.text.trim() !== key
    const filtered = clips.filter(keep)
    if (filtered.length !== clips.length) writeSecure(file, JSON.stringify(filtered))
    if (this.state.clips.some(c => !keep(c))) this.set({ clips: this.state.clips.filter(keep) })
  }
  private updateClipboard(): void {
    if (this.sleeping || this.enteringKey || !this.enabled('clipboard')) {
      clearInterval(this.watching)
      this.watching = undefined
    } else if (!this.watching) {
      // Never record text copied while history was suspended, including API keys.
      const timer = this.watching = setInterval(() => void this.watchClipboard(), 700)
      void clipboard.readText().then(text => { if (timer === this.watching) this.lastCopy = text })
      this.lastCount = this.board?.count() ?? 0
      if (process.platform === 'darwin' && !this.board) void pasteboard().then(board => {
        if (!board) return
        // Counted before it is used, so what is there now is never taken for a new copy.
        this.lastCount = board.count()
        this.board = board
      })
    }
  }
  private async watchClipboard(): Promise<void> {
    const timer = this.watching, { board } = this
    if (this.readingCopy || (process.platform === 'darwin' && !board)) return
    const count = board?.count() ?? 0
    if (board && count === this.lastCount) return
    // Password managers mark what must not be kept.
    if (board?.concealed()) { if (board.count() === count) this.lastCount = count; return }
    this.readingCopy = true
    const text = await clipboard.readText().catch(() => '').finally(() => { this.readingCopy = false })
    if (!timer || timer !== this.watching) return
    // Something else was copied meanwhile, and the mark above may not be about this text: the next look reads both again.
    if (board && board.count() !== count) return
    this.lastCount = count
    // The mark can also be added after the text, which does not count as another copy.
    if (board?.concealed()) return
    if (!text || text === this.lastCopy) return
    this.lastCopy = text
    if (!text.trim() || text.length > CLIP_LENGTH) return
    this.saveClips([{ id: Date.now(), text, at: Date.now(), favorite: this.state.clips.some(c => c.text === text && c.favorite) }, ...this.state.clips.filter(c => c.text !== text)].filter((c, n) => c.favorite || n < CLIP_LIMIT))
  }
  /** Also while the app stays open, and with the history turned off. */
  private expireClips(): void {
    const limit = Date.now() - CLIP_DAYS * 864e5, clips = this.state.clips.filter(c => c.favorite || c.at > limit)
    if (clips.length !== this.state.clips.length) this.saveClips(clips)
  }
  private save(name: string, list: unknown[]): void {
    // With a full disk, the list still works until the app closes.
    try { writeSecure(join(this.folder, name), JSON.stringify(list)) } catch (error) { console.error(error) }
  }
  private saveClips(clips: Clip[]): void { this.set({ clips }); this.save('clipboard.json', clips) }
  private saveFiles(files: WidgetsState['files']): void { this.set({ files }); this.save('shelf.json', files.map(f => ({ path: f.path }))) }
  private saveLaunchers(launchers: Launcher[]): void { this.set({ launchers }); this.save('launchers.json', launchers.map(({ icon: _, ...l }) => l)) }

  private async icon(path: string): Promise<string | undefined> {
    if (process.platform === 'darwin' && path.endsWith('.app')) { const icon = await appIcon(path); if (icon) return icon }
    try { return (await app.getFileIcon(path, { size: 'normal' })).toDataURL() } catch { return undefined }
  }
  private async thumbnail(path: string): Promise<string | undefined> {
    try { return (await nativeImage.createThumbnailFromPath(path, { width: 132, height: 132 })).toDataURL() } catch { return undefined }
  }
  private async icons(): Promise<void> {
    const files = new Map(await Promise.all(this.state.files.map(async f => [f.path, { icon: f.icon ?? await this.icon(f.path), thumb: f.thumb ?? await this.thumbnail(f.path) }] as const)))
    const launchers = new Map(await Promise.all(this.state.launchers.map(async l => [l.target, l.icon ?? (l.kind === 'app' || l.kind === 'folder' ? await this.icon(l.target) : undefined)] as const)))
    // The lists may have changed meanwhile: only the pictures are added to them.
    this.set({ files: this.state.files.map(f => ({ ...f, ...files.get(f.path) })), launchers: this.state.launchers.map(l => ({ ...l, icon: l.icon ?? launchers.get(l.target) })) })
  }

  /** Lets a file of the shelf be dragged out to another app. Only files that are on the shelf. */
  drag(sender: WebContents, path: string): void {
    const file = this.state.files.find(f => f.path === path)
    if (!file || !existsSync(path)) return
    const icon = file.icon ? nativeImage.createFromDataURL(file.icon) : nativeImage.createFromPath(join(app.getAppPath(), 'resources/icon.png')).resize({ width: 32 })
    sender.startDrag({ file: path, icon })
  }

  handle(a: WidgetAction): void {
    if (this.hub.state.prefs.agentsOnly && !(a.kind === 'tab' && a.tab === 'agents')) return
    const { files, clips, launchers } = this.state
    const shelved = 'path' in a ? files.find(f => f.path === a.path) : undefined
    const chosen = 'paths' in a ? files.filter(f => a.paths.includes(f.path)).map(f => f.path) : []
    switch (a.kind) {
      case 'files.quicklook': if (chosen.length && process.platform === 'darwin') { this.collapse(); execFile('/usr/bin/qlmanage', ['-p', ...chosen], () => {}) } break
      case 'files.airdrop': if (chosen.length) { this.collapse(); execFile(join(this.resources, 'knotch-events'), ['airdrop', ...chosen], () => {}) } break
      case 'files.copy': if (chosen.length) void clipboard.writeText(chosen.join('\n')); break
      case 'files.discard': this.saveFiles(files.filter(f => !chosen.includes(f.path))); break
      case 'clips.favorite': this.saveClips(clips.map(c => c.id === a.id ? { ...c, favorite: !c.favorite } : c)); break
      case 'tab': if (TABS.includes(a.tab) && (a.tab === 'agents' || this.enabled(a.tab))) { this.set({ tab: a.tab }); this.refresh() } break
      case 'media': if (['toggle', 'next', 'previous'].includes(a.command)) this.media.send(a.command, a.id); break
      case 'media.seek': this.media.seek(a.seconds, a.id); break
      case 'media.open': this.collapse(); this.media.open(a.id); break
      case 'files.add': {
        const added = a.paths.filter(p => typeof p === 'string' && isAbsolute(p) && existsSync(p) && !files.some(f => f.path === p)).map(path => ({ path, name: basename(path) }))
        this.saveFiles([...added, ...files].slice(0, SHELF_LIMIT))
        void this.icons()
        break
      }
      case 'files.open': if (shelved) { this.collapse(); void shell.openPath(shelved.path) } break
      case 'files.reveal': if (shelved) { this.collapse(); shell.showItemInFolder(shelved.path) } break
      case 'files.remove': this.saveFiles(files.filter(f => f !== shelved)); break
      case 'files.clear': this.saveFiles([]); break
      case 'clips.copy': { const clip = clips.find(c => c.id === a.id); if (clip) { this.lastCopy = clip.text; void clipboard.writeText(clip.text); this.collapse() } break }
      case 'clips.remove': this.saveClips(clips.filter(c => c.id !== a.id)); break
      case 'clips.clear': this.saveClips(clips.filter(c => c.favorite)); break
      case 'launch': { const l = launchers[a.index]; if (l) { this.collapse(); this.launch(l) } break }
      case 'launcher.remove': this.saveLaunchers(launchers.filter((_, i) => i !== a.index)); break
      case 'launcher.add': void this.addLauncher(a.type); break
      case 'calendar.refresh': this.readCalendar(); break
      case 'terminal.run': if (typeof a.command === 'string') this.run(a.command); break
      case 'terminal.stop': this.stopShell(); break
      case 'reminder.complete': if (this.state.calendar.reminders.some(r => r.id === a.id)) execFile(join(this.resources, 'knotch-calendar'), ['complete', a.id], error => {
        if (error) this.post({ key: 'reminder', kind: 'error', title: translate(this.hub.state.prefs.language, 'Reminder failed'), detail: '', duration: 4 })
        this.readCalendar(true)
      }); break
      case 'calendar.join': { const link = this.state.calendar.events[a.index]?.link; if (link?.startsWith('https://')) { this.collapse(); void shell.openExternal(link) } break }
      default: this.clocks.run(a.kind, 'minutes' in a ? a.minutes : 0)
    }
  }

  private launch(l: Launcher): void {
    if (l.kind === 'url') { if (/^https?:\/\//i.test(l.target)) void shell.openExternal(l.target) }
    else if (l.kind === 'shortcut') execFile('/usr/bin/shortcuts', ['run', l.target], () => {})
    else void shell.openPath(l.target)
  }
  /** What gets launched is always picked in a system dialog, never sent by the page. */
  private async addLauncher(kind: Launcher['kind']): Promise<void> {
    this.collapse()
    const text = (label: string) => translate(this.hub.state.prefs.language, label)
    const add = async (title: string, target: string) => {
      if (this.state.launchers.some(l => l.target === target)) return
      this.saveLaunchers([...this.state.launchers, { kind, title, target }])
      await this.icons()
    }
    if (kind === 'url') {
      const link = (await clipboard.readText()).trim()
      if (/^https?:\/\/\S+$/i.test(link) && URL.canParse(link)) await add(new URL(link).hostname.replace(/^www\./, ''), link)
      else await dialog.showMessageBox({ message: text('Copy a link first, then add it.') })
      return
    }
    app.focus({ steal: true })
    if (kind === 'shortcut') {
      const names = await new Promise<string[]>(done => execFile('/usr/bin/shortcuts', ['list'], (e, out) => done(e ? [] : out.split('\n').filter(Boolean).slice(0, 12))))
      if (!names.length) { await dialog.showMessageBox({ message: text('No Apple Shortcuts found.') }); return }
      const { response } = await dialog.showMessageBox({ message: text('Choose a shortcut'), buttons: [...names, text('Cancel')], cancelId: names.length })
      if (names[response]) await add(names[response], names[response])
      return
    }
    const result = await dialog.showOpenDialog(kind === 'app'
      ? { defaultPath: '/Applications', properties: ['openFile'], filters: [{ name: 'Apps', extensions: ['app', 'exe', 'desktop', 'AppImage'] }] }
      : { properties: ['openDirectory'] })
    const path = result.filePaths[0]
    if (path && statSync(path, { throwIfNoEntry: false })) await add(basename(path, extname(path) === '.app' ? '.app' : ''), path)
  }

  stop(): void { clearInterval(this.expiry); this.stopShell(); clearTimeout(this.peek); clearTimeout(this.meeting); clearInterval(this.reading); this.media.stop(); this.clocks.stop(); clearTimeout(this.sampling); this.sampling = undefined; clearInterval(this.watching); this.watching = undefined }
}
