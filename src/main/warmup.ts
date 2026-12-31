import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { BrowserWindow, nativeImage, type NativeImage, type Rectangle, type WebContents } from 'electron'
import { emptyWidgets, type TabId } from '@shared/widgets'
import { PROVIDERS, type AgentSession, type AgentStatus, type Provider, type Snapshot, type StatePatch } from '@shared/types'

/** Covers arrive as JPEG and icons as PNG, and each kind is drawn its own way. */
const PATTERN = Buffer.from(Array.from({ length: 251 }, (_, i) => [i, i, i, 255]).flat())
const picture = (size: number): NativeImage => nativeImage.createFromBitmap(Buffer.alloc(size * size * 4, PATTERN), { width: size, height: size })

function sample(state: Snapshot): Snapshot {
  const now = Date.now(), cover = `data:image/jpeg;base64,${picture(640).toJPEG(80).toString('base64')}`, icon = picture(64).toDataURL()
  const session = (status: AgentStatus, provider: Provider, i: number): AgentSession => ({
    id: `${provider}:${i}`, provider, sessionID: String(i), status, title: 'Sample ' + i, model: 'model', cwd: '/sample/project', activity: 'npm test',
    turnStartedAt: now - 60000, turnEndedAt: status === 'done' || status === 'error' ? now : undefined, lastEventAt: now, contextPercent: 40
  })
  const windows = [{ label: '5h', usedPercent: 40, resetsAt: now + 3600000, readAt: now }, { label: 'Weekly', usedPercent: 92, resetsAt: now + 9e7, readAt: now }]
  const track = { title: 'Track', artist: 'Artist', album: 'Album', playing: true, duration: 200, elapsed: 20, at: now, rate: 1, elected: true, control: true, skips: true }
  const today = (hours: number) => now + hours * 3600000
  return {
    ...state, prefs: { ...state.prefs, animationSpeed: 1 }, phase: 'live', pinned: false, locked: false, floating: null, moving: false, docking: null, peeking: false, resizing: false, editingHome: false, notice: null,
    agents: {
      sessions: [session('working', 'claude', 1), session('waiting', 'codex', 2), session('processing', 'antigravity', 3), session('done', 'claude', 4), session('error', 'codex', 5)],
      pending: [], history: [], usage: { claude: windows, codex: windows }, staleUsage: {}, notes: {}, tools: PROVIDERS, running: ['claude'],
      problem: null, unseen: ['claude:4'], fetchingUsage: false
    },
    widgets: {
      ...emptyWidgets(), tab: (state.prefs.agentsOnly ? 'agents' : state.prefs.tabs[0]) as TabId,
      media: { available: true, main: 'a', sources: [{ ...track, id: 'a', app: 'Music', bundle: 'a', artwork: cover, icon }, { ...track, id: 'b', app: 'Browser', bundle: 'b', artwork: icon, icon }] },
      system: { cpu: 0.3, gpu: 0.2, memoryUsed: 8e9, memoryTotal: 16e9, download: 1e5, upload: 1e4, diskFree: 1e11, diskTotal: 5e11, battery: { level: 0.8, charging: true, plugged: true } },
      files: [{ path: '/sample.png', name: 'sample.png', icon, thumb: icon }], clips: [{ id: 1, text: 'Sample', at: now }],
      launchers: [{ kind: 'url', title: 'Sample', target: 'https://example.com', icon }],
      time: { timer: { since: now, left: 60000, total: 90000 }, stopwatch: { since: now, elapsed: 0 }, pomodoro: { since: now, left: 60000, total: 90000, rest: false, rounds: 1 } },
      calendar: { status: 'ready', events: [{ title: 'Sample', start: today(1), end: today(2), allDay: false, color: '#c43' }], reminders: [{ id: '1', title: 'Sample' }] },
      terminal: { output: 'Sample', running: false, recent: ['ls'] }
    }
  }
}

const STEP_LIMIT = 20000, PAUSED = new Error('Paused')

/**
 * How a cover is drawn also depends on chance: whether it is halfway through a fade or a move, and whether the memory it gets
 * is exactly its size. Drawn one after the other here, smaller ones reuse the memory of larger ones.
 */
const SWATCHES = `(async (cover, radius) => {
  const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  const box = (parent, css) => { const node = document.createElement('div'); node.style.cssText = css; parent.append(node); return node }
  for (const size of [170, 138]) for (const scale of [1, .97]) for (const inside of ['none', 'translate(9.4px, 5.3px) scale(.91)']) {
    const all = box(document.body, 'position:absolute;inset:0;overflow:hidden;will-change:transform;border-radius:' + radius * 2 + 'px')
    const outer = box(all, 'position:absolute;left:20px;top:20px;will-change:opacity,transform;opacity:.5;transform:translate(.4px,.3px) scale(' + scale + ')')
    const frame = box(outer, 'position:relative;overflow:hidden;width:' + size + 'px;height:' + size + 'px;border-radius:' + radius + 'px')
    const inner = box(frame, 'position:absolute;inset:0;will-change:opacity,transform;opacity:.5;transform:' + inside)
    const image = new Image()
    image.style.cssText = 'display:block;width:100%;height:100%;object-fit:cover'
    image.src = cover
    inner.append(image)
    await image.decode()
    await frames()
    for (const change of [() => { outer.style.opacity = 1 }, () => { inner.style.opacity = 1 }, () => { inner.style.willChange = 'auto' }, () => { outer.style.willChange = 'auto' }]) { change(); await frames() }
    all.remove()
  }
})`

/**
 * macOS compiles every kind of drawing the first time an app uses it, which takes 100 to 300 ms each and freezes the panel meanwhile.
 * It keeps the results until the app or the system is updated. Going through the panel once with sample content, in a window that is
 * never shown, leaves the first real openings without those stops.
 */
export class WarmUp {
  private window?: BrowserWindow
  private shown?: Snapshot
  private interrupt?: () => void
  private pauses = 0
  /** What this window's page may ask for: its sample state and nothing else. */
  answer = (sender: WebContents): Snapshot | undefined => this.window && !this.window.isDestroyed() && sender === this.window.webContents ? this.shown : undefined
  /** The real panel is about to be used or the computer sleeps: this gives way at once and goes on later. */
  pause(): void { this.pauses++; this.interrupt?.() }

  /** True once everything was drawn. */
  async run(state: () => Snapshot, bounds: () => Rectangle, load: (window: BrowserWindow) => Promise<void>, busy: () => boolean): Promise<boolean> {
    // The parts are short and each counts once done: opening the panel often delays the rest, but does not start it over.
    for (let finished = 0, total = 1, before = -1, again = 0, layout = ''; finished < total;) {
      // Stopped twice in the same part, the panel is in constant use: that part would only be drawn over and over.
      again = finished === before ? again + 1 : 0
      before = finished
      if (busy() || this.pauses) await this.quiet(busy, again > 1 ? 12 : 5)
      const paused = new Promise<'paused'>(resolve => { this.interrupt = () => resolve('paused') })
      let window: BrowserWindow | undefined, timer: NodeJS.Timeout | undefined
      /** Anything that takes this long is not coming back. */
      const step = async (work: Promise<unknown>) => {
        clearTimeout(timer)
        const result = await Promise.race([paused, work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer')), STEP_LIMIT) })])
        if (result === 'paused') throw PAUSED
        return result
      }
      try {
        this.shown = sample(state())
        // Other tabs, other parts.
        const { agentsOnly, tabs } = this.shown.prefs, current = [agentsOnly, ...tabs].join()
        if (current !== layout) { finished = 0; layout = current }
        // Not shown and not throttled, it draws all the same.
        window = this.window = new BrowserWindow({
          ...bounds(), show: false, frame: false, transparent: true, hasShadow: false, focusable: false, skipTaskbar: true, roundedCorners: false,
          enableLargerThanScreen: true, backgroundColor: '#00000000', title: 'Knotch', type: 'panel',
          webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false }
        })
        await step(load(window))
        const parts = this.parts(window, this.shown, step)
        for (total = parts.length; finished < total; finished++) await parts[finished]!()
      } catch (error) {
        if (error !== PAUSED) return false
      } finally {
        clearTimeout(timer)
        if (window && !window.isDestroyed()) window.destroy()
        this.window = this.shown = this.interrupt = undefined
      }
    }
    return true
  }

  /** Until the panel has been closed for long enough to finish closing, even at the slowest speed. */
  private async quiet(busy: () => boolean, enough: number): Promise<void> {
    for (let checks = 0, seen = this.pauses; checks < enough; checks++) {
      await wait(500)
      if (busy() || seen !== this.pauses) { checks = -1; seen = this.pauses }
    }
    this.pauses = 0
  }

  /** Each one starts and ends with the panel closed. */
  private parts(window: BrowserWindow, { prefs, agents, widgets }: Snapshot, step: (work: Promise<unknown>) => Promise<unknown>): (() => Promise<unknown>)[] {
    const { width, height } = window.getBounds()
    const page = (script: string) => step(window.webContents.executeJavaScript(script))
    const show = (patch: StatePatch, ms: number) => {
      window.webContents.send('patch', patch)
      // Two frames after the pause: one held up by a compilation holds up the next step too.
      return page(`new Promise(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => done(0))), ${ms}))`)
    }
    const close = (ms: number) => show({ phase: 'live' }, ms)
    const open = async (ms: number) => {
      await show({ phase: 'expanded' }, ms)
      if (ms >= 400 && !await page("!!document.querySelector('.panel-layer:not([inert]) header')")) throw new Error('No panel')
    }
    const tabs = prefs.agentsOnly ? [] : prefs.tabs as TabId[], turns = [...tabs.slice(1), ...tabs.slice(0, 1)]
    const tour = (content: StatePatch) => [
      async () => { await show(content, 200); await open(500); await close(450) },
      ...Array.from({ length: Math.ceil(turns.length / 3) }, (_, i) => async () => {
        await show(content, 50); await open(400)
        for (const tab of turns.slice(i * 3, i * 3 + 3)) await show({ widgets: { tab } }, 420)
        await close(300)
      }),
      async () => {
        await show(content, 50); await open(400)
        for (let y = 40; y < Math.min(height, 520); y += 60) {
          window.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(width / 2) - 100, y })
          await show({}, 30)
        }
        await close(150)
        for (const ms of [60, 120, 240]) { await open(ms); await close(ms) }
        await close(400)
      },
      async () => {
        await show({ ...content, phase: 'notification', notice: { id: 1, key: 'sample', kind: 'done', title: 'Sample', detail: 'Sample', duration: 4, provider: 'claude' } }, 350)
        await show({ phase: 'live', notice: null }, 350)
      }
    ]
    const swatches = (radius: number) => () => page(`${SWATCHES}(${JSON.stringify(widgets!.media.sources[0]!.artwork)}, ${radius})`)
    const floating = { x: Math.round(width / 2), y: 60, width, height }, now = Date.now()
    const { media, ...nothing } = { ...emptyWidgets(), tab: widgets!.tab }
    return [
      ...tour({ agents: { sessions: agents.sessions, tools: agents.tools }, widgets: widgets! }),
      // What only appears later or now and then: the charts from the second reading on, customizing Home, an approval,
      // the notch away from the edge and dragging it back there.
      ...tabs.includes('system') ? [async () => {
        await show({ widgets: { tab: 'system' } }, 50); await open(400)
        // All of them go up and down: a level line is drawn in a simpler way.
        for (const n of [0.5, 0.3, 0.4]) await show({ widgets: { system: { ...widgets!.system!, cpu: n, gpu: n, memoryUsed: n * 16e9, download: n * 1e6, upload: n * 1e5 } } }, 250)
        await show({ phase: 'live', widgets: { tab: widgets!.tab } }, 300)
      }] : [],
      ...tabs.includes('home') ? [async () => { await show({ widgets: { tab: 'home' } }, 50); await open(400); await show({ editingHome: true }, 400); await show({ editingHome: false }, 300); await close(450) }] : [],
      async () => {
        await show({ agents: { pending: [{ id: 'p', provider: 'claude', sessionID: '1', tool: 'Sample', detail: 'Sample', receivedAt: now, deadline: now + 90000 }] } }, 50)
        await open(700); await close(450); await show({ agents: { pending: [] } }, 50)
      },
      async () => { await show({ floating }, 400); await open(500); await close(450); await show({ floating: null }, 500) },
      async () => {
        // Pulled out of the open panel, it closes along the way.
        await open(400)
        for (const [x, y, docking] of [[200, 160, null], [90, 90, null], [20, 20, { x: 20, y: 20 }]] as const) {
          await show({ phase: 'live', moving: true, floating: { ...floating, x: floating.x + x, y, dockTarget: true }, docking }, 250)
        }
        await show({ moving: false, floating: null, docking: { x: 0, y: 0 } }, 600)
        await show({ docking: null }, 50)
      },
      swatches(16), swatches(0),
      // The first tour skips the frames its own compilations hold up. This one has less on screen, as for most people.
      ...tour({ agents: { sessions: agents.sessions.filter(s => s.status === 'done'), tools: agents.tools.slice(0, 3) }, widgets: nothing })
    ]
  }
}
