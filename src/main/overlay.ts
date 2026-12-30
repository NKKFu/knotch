import { join } from 'node:path'
import { BrowserWindow, screen, type MouseInputEvent, type Rectangle } from 'electron'
import { merge } from './prefs'
import { enteredFromSide, expandedSize, FOOTER, isBehindBand, isInside, SHADOW, shapeFor, type Shape } from '@shared/geometry'
import { homeTabs, type TabId } from '@shared/widgets'
import { HOME_MOST, homeBlock, liveWing, MAX_ICONS, panelExtra, phaseOf, wingWidth } from '@shared/phase'
import type { Edge, Snapshot } from '@shared/types'
import type { Hub } from './hub'
import { Keyboard } from './keyboard'
import { keepInPlace } from './mac'
import { chooseDisplay, metricsOf, readNotches } from './displays'

const FAR = 32, NEAR = 8, RESTING = 96, STILL = 64
const PREPARE_COOLDOWN = 10000

/**
 * The surface over the notch. The window has a fixed size and lets every click through,
 * except while the cursor is over the drawing.
 */
export class Overlay {
  readonly window: BrowserWindow
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private expanded = false
  private hovering = false
  private drag: { edge: Edge; x: number; y: number; width: number; height: number; block?: TabId; moved?: boolean } | null = null
  private interactive = false
  private fullscreen = false
  private hidden = false
  private hoverSince = 0
  private outsideSince = 0
  /** Opened from the keyboard, it only closes after the cursor has been over it. */
  private cursorEntered = false
  private wasInside = false
  /** Last cursor position outside Knotch: tells which edge it came through. */
  private lastOutside: { dx: number; depth: number } | null = null
  private awaySince = 0
  private timer?: NodeJS.Timeout
  private sleeping = false
  private forwarded = false
  private quietTicks = 0
  private lastPoint?: { x: number; y: number }
  private lastSample?: Snapshot
  private lastWarmup = Date.now()
  private readonly forwardsMoves = process.platform === 'darwin' || process.platform === 'win32'
  private geometry?: { state: Snapshot; shape: Shape }
  private initialNotches = readNotches()
  private cleanup: () => void
  private readonly mac = process.platform === 'darwin'
  private keyboard: Keyboard

  /** Replaced only by the visual checks, which cannot move the real cursor. */
  cursor = () => screen.getCursorScreenPoint()

  constructor(private hub: Hub, private onVisible: (open: boolean) => void) {
    this.window = new BrowserWindow({
      show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, roundedCorners: false, enableLargerThanScreen: true, acceptFirstMouse: true,
      backgroundColor: '#00000000', title: 'Knotch',
      // A panel takes clicks without taking focus from the app in front. Elsewhere, only refusing focus does that.
      // `keepInPlace` sets the final behavior; the option keeps it out of Mission Control if that ever fails.
      ...(this.mac ? { type: 'panel', hiddenInMissionControl: true } : { focusable: false }),
      webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
    })
    this.keyboard = new Keyboard(this.window)
    this.window.setAlwaysOnTop(true, 'screen-saver')
    if (this.mac) this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    else if (process.platform === 'linux') this.window.setVisibleOnAllWorkspaces(true)
    this.ignoreClicks()
    // Native mouse moves can arrive between polling ticks, even while clicks
    // pass through the transparent part of the window. Keep polling as a fallback.
    const motion = (_event: unknown, mouse: MouseInputEvent) => {
      if (!this.timer || this.hub.state.peeking) return
      if (mouse.type !== 'mouseMove' && mouse.type !== 'mouseEnter' && mouse.type !== 'mouseLeave') return
      if (!this.interactive && mouse.type === 'mouseMove') this.forwarded = true
      if (this.quietTicks >= 8) {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.tick(), NEAR)
      }
      this.quietTicks = 0
      // Handle exits even if the polling timer is delayed after a long pause.
      // Moving within an already active panel needs no additional OS cursor query.
      if (this.expanded && this.interactive && this.cursorEntered && !this.outsideSince && mouse.type === 'mouseMove'
          && isInside(this.shape, mouse.x - this.bounds.width / 2, mouse.y, 0)) return
      this.sample(this.cursor())
    }
    if (this.forwardsMoves) this.window.webContents.on('before-mouse-event', motion)

    let pending: NodeJS.Timeout | undefined, stopped = false
    const moved = () => { clearTimeout(pending); pending = setTimeout(() => void readNotches().then(() => {
      if (!stopped) { this.place(); void keepInPlace(this.window) }
    }), 250) }
    screen.on('display-added', moved)
    screen.on('display-removed', moved)
    screen.on('display-metrics-changed', moved)
    let prefs = hub.state.prefs
    const unsubscribe = hub.onPatch(patch => {
      const old = prefs
      if (patch.prefs) prefs = patch.prefs
      if (old.agentsOnly !== prefs.agentsOnly || old.display !== prefs.display || old.expandedWidth !== prefs.expandedWidth || old.expandedHeight !== prefs.expandedHeight || String(old.tabs) !== String(prefs.tabs)) this.place()
      else if (patch.notice !== undefined || patch.widgets || old !== prefs || patch.agents?.sessions || patch.sessionChanges || patch.agents?.unseen) this.refresh()
    })
    this.cleanup = () => {
      stopped = true
      clearTimeout(pending)
      if (this.forwardsMoves && !this.window.isDestroyed()) this.window.webContents.removeListener('before-mouse-event', motion)
      unsubscribe()
      screen.removeListener?.('display-added', moved)
      screen.removeListener?.('display-removed', moved)
      screen.removeListener?.('display-metrics-changed', moved)
    }
  }

  async show(): Promise<void> {
    // The OS query runs while the renderer loads. Never hold up opening on a slow scripting service.
    let shown = false
    void this.initialNotches.then(() => { if (shown && !this.window.isDestroyed()) this.place() })
    this.place()
    this.window.showInactive()
    this.place()
    shown = true
    await keepInPlace(this.window)
    this.tick()
  }
  stop(): void { clearTimeout(this.timer); this.timer = undefined; this.cleanup() }

  /** Centers the window on the notch, flush with the very top of the screen. */
  private place(): void {
    const { prefs } = this.hub.state
    const display = chooseDisplay(prefs.display), metrics = metricsOf(display)
    if (JSON.stringify(metrics) !== JSON.stringify(this.hub.state.metrics)) this.hub.set({ metrics })
    const size = expandedSize(metrics, prefs)
    const widestStrip = metrics.notch.width + 2 * wingWidth(MAX_ICONS + 1) + 16
    const wanted = Math.ceil(Math.max(size.width, widestStrip)) + 2 * SHADOW
    // Matching parity keeps the center pixel aligned on both odd and even screens.
    const width = Math.min(display.bounds.width, wanted + ((wanted ^ display.bounds.width) & 1))
    // Always as tall as Home can get: changing with it, the window would cut the panel while it moves.
    const next = { x: Math.round(display.bounds.x + (display.bounds.width - width) / 2), y: display.bounds.y, width, height: Math.ceil(Math.max(size.height + 70, !prefs.agentsOnly && prefs.tabs.includes('home') ? display.bounds.height * HOME_MOST : 0)) + SHADOW }
    if (JSON.stringify(next) !== JSON.stringify(this.bounds) || this.window.getBounds().y !== next.y) this.window.setBounds(next)
    this.bounds = next
    this.refresh()
  }

  // MARK: State

  private get shape(): Shape {
    const state = this.hub.state
    if (this.geometry?.state === state) return this.geometry.shape
    const { phase, metrics, prefs } = state
    const shape = shapeFor(phase, metrics, liveWing(state), prefs, panelExtra(state), this.hub.state.notice?.style)
    this.geometry = { state, shape }
    return shape
  }
  private refresh(): void {
    const { phase: old, notice } = this.hub.state
    const phase = phaseOf({ expanded: this.expanded, hovering: this.hovering, hasNotice: notice !== null, hasLive: liveWing(this.hub.state) > 0 })
    if (phase === old) return this.visibility()
    this.hub.set({ phase })
    if ((phase === 'expanded') !== (old === 'expanded')) this.onVisible(phase === 'expanded')
    this.visibility()
  }
  /** Some app took a screen over. */
  setFullscreen(on: boolean): void { this.fullscreen = on; this.visibility() }
  private get away(): boolean { return this.fullscreen && this.hub.state.prefs.inFullscreen === 'hide' && !this.expanded }
  private visibility(): void {
    if (this.away === this.hidden) return
    this.hidden = this.away
    if (this.hidden) this.window.hide()
    else this.window.showInactive()
  }
  expand(): void {
    if (!this.expanded) { this.expanded = true; this.cursorEntered = false; this.outsideSince = 0 }
    this.endPeek()
    this.refresh()
  }
  /** Starts or ends a drag of a border. The cursor is followed from here, as the window resizes under it. */
  resize(edge: Edge | null, block?: TabId): void {
    if (!edge) {
      if (!this.drag) return
      this.drag = null
      // The pointer may end outside the new size: stay open until it has been over the panel again.
      this.cursorEntered = false; this.outsideSince = 0; this.lastSample = undefined
      this.hub.set({ resizing: false })
    } else if (this.expanded) {
      const { metrics, prefs, agents } = this.hub.state, size = expandedSize(metrics, prefs), at = this.cursor()
      // In Home, the border of the panel is the one of its last tab.
      const home = this.hub.state.widgets?.tab === 'home' && !agents.pending.length ? homeTabs(prefs) : []
      const target = edge === 'bottom' ? block ? home.find(t => t === block) : home.at(-1) : undefined
      if (block && !target) return
      this.drag = { edge, x: at.x, y: at.y, width: size.width, height: target ? homeBlock(target, metrics, prefs, agents) : size.height - FOOTER, block: target }
      this.hub.set({ resizing: true })
    }
  }
  private dragTo(p: { x: number; y: number }): void {
    const d = this.drag!, old = this.hub.state.prefs
    // A click on a border chooses nothing.
    if (!d.moved && p.x === d.x && p.y === d.y) return
    d.moved = true
    if (d.block) {
      const { [d.block]: _, ...rest } = old.homeHeights, height = d.height + p.y - d.y
      // Close to the height it has on its own, it goes back to that one.
      const { metrics, agents } = this.hub.state, own = homeBlock(d.block, metrics, { ...old, homeHeights: rest }, agents)
      const prefs = merge(old, { homeHeights: Math.abs(height - own) <= 6 ? rest : { ...rest, [d.block]: height } })
      if (prefs.homeHeights[d.block] !== old.homeHeights[d.block]) this.hub.set({ prefs })
      return
    }
    // Centered under the notch: both sides move by the same amount, so the dragged one stays under the cursor.
    const prefs = merge(old, d.edge === 'bottom' ? { expandedHeight: Math.round(d.height + p.y - d.y) }
      : { expandedWidth: Math.round(d.width + (d.edge === 'left' ? -2 : 2) * (p.x - d.x)) })
    if (prefs.expandedWidth !== old.expandedWidth || prefs.expandedHeight !== old.expandedHeight) this.hub.set({ prefs })
  }
  collapse(): void {
    if (this.hub.state.pinned) return
    this.resize(null)
    if (this.expanded) this.lastWarmup = Date.now()
    this.expanded = false; this.hovering = false; this.hoverSince = 0; this.outsideSince = 0
    this.editHome(false)
    this.type(false)
    this.refresh()
  }
  /** While on, the panel stays open: it changes size under the cursor, which may end up outside. */
  editHome(on: boolean): void {
    if (!!this.hub.state.editingHome === on) return
    this.cursorEntered = false; this.outsideSince = 0
    this.hub.set({ editingHome: on && this.expanded })
  }
  toggle(): void { if (this.expanded) { this.pin(false); this.collapse() } else this.expand() }
  describe(): string { const { phase, peeking } = this.hub.state; return peeking ? 'stepped aside' : phase }
  /** A text field of the panel is in use. */
  type(on: boolean): void { void this.keyboard.borrow(on && this.expanded) }
  /** Kept open by the panel's switch, until it is clicked again. */
  pin(on: boolean): void { this.hub.set({ pinned: on && this.expanded }) }

  // MARK: Cursor

  setSleeping(on: boolean): void {
    if (on === this.sleeping) return
    this.sleeping = on
    clearTimeout(this.timer)
    this.timer = undefined
    if (!on) this.tick()
  }

  private tick(): void {
    if (this.sleeping || this.window.isDestroyed()) return
    const point = this.cursor(), moved = this.lastPoint?.x !== point.x || this.lastPoint.y !== point.y
    const near = this.sample(point)
    const timing = this.outsideSince || (this.hovering && !this.expanded && this.hub.state.prefs.trigger === 'hover')
    // Back off fully only after this window has actually received pass-through moves. Without them,
    // a cursor that rests this far away is still seen moving well before it could arrive.
    // The room that Home may need below the panel is as far as anywhere else.
    const far = point.y - this.bounds.y > expandedSize(this.hub.state.metrics, this.hub.state.prefs).height + 70 + SHADOW || Math.abs(point.x - this.bounds.x - this.bounds.width / 2) > this.bounds.width / 2
    const distant = !near && !timing && far && !this.hub.state.peeking, away = this.forwarded && distant
    if (distant && !moved) this.quietTicks++
    else this.quietTicks = 0
    // Away from the window, the native moves tell of an approach before the next look would.
    const interval = timing || (near && moved) ? NEAR : (moved && !away) || near ? 16
      : away && this.quietTicks >= 8 ? RESTING : this.quietTicks < 64 ? FAR : STILL
    this.timer = setTimeout(() => this.tick(), interval)
  }

  private sample(point: { x: number; y: number }): boolean {
    const previous = this.lastPoint, state = this.hub.state
    const stationary = previous?.x === point.x && previous.y === point.y
    if (stationary && this.lastSample === state && !this.outsideSince && !state.peeking &&
        !(this.hovering && !this.expanded && state.prefs.trigger === 'hover')) return this.expanded || this.interactive
    const y = point.y - this.bounds.y
    const now = Date.now()
    // Only prepare for a fresh approach from below. Stay asleep for ordinary menu
    // bar traffic, recent reopens and anything awaiting an explicit decision.
    if (!this.expanded && !state.peeking && !state.notice && !state.agents.pending.length &&
        previous && previous.y > point.y && now - this.lastWarmup > PREPARE_COOLDOWN &&
        y > state.metrics.notch.height + 4 && y < 420 &&
        Math.abs(point.x - this.bounds.x - this.bounds.width / 2) < this.shape.width / 2 + 100) {
      this.lastWarmup = now
      this.window.webContents.send('prepare')
    }
    this.lastPoint = point
    this.lastSample = state
    return this.follow(now, point)
  }

  /** Decides from the cursor alone; works the same on the three systems. Returns whether the cursor is close. */
  private follow(now: number, p: { x: number; y: number }): boolean {
    const s = this.hub.state
    const dx = p.x - (this.bounds.x + this.bounds.width / 2), depth = p.y - this.bounds.y
    const open = this.expanded
    const near = open || (depth >= -1 && depth < 160 && Math.abs(dx) < 620)
    if (this.drag) { this.dragTo(p); return true }

    if (s.peeking) {
      if (depth >= -1 && isBehindBand(s.metrics, depth) && Math.abs(dx) < 2000) this.awaySince = 0
      else if (!this.awaySince) this.awaySince = now
      else if (now - this.awaySince >= 900) this.endPeek()
      return true
    }

    if (this.away) return false
    const inside = isInside(this.shape, dx, depth, open ? 0 : s.prefs.hoverMargin)
    this.setInteractive(inside)
    if (!inside) this.lastOutside = { dx, depth }

    if (open) {
      if (isInside(this.shape, dx, depth, 8)) { this.cursorEntered = true; this.outsideSince = 0 }
      else if (this.cursorEntered && !s.pinned && !s.editingHome) {
        if (!this.outsideSince) this.outsideSince = now
        if (now - this.outsideSince >= s.prefs.collapseDelay * 1000) { this.outsideSince = 0; this.collapse() }
      } else this.outsideSince = 0
    } else if (inside) {
      const arrived = !this.wasInside
      if (arrived && this.shouldPeek(s)) { this.beginPeek(); this.wasInside = false; return true }
      if (s.notice && s.notice.style !== 'track') this.hoverSince = 0 // Music banners also allow hover opening.
      else {
        if (!this.hoverSince) this.hoverSince = now
        if (s.prefs.trigger === 'hover' && now - this.hoverSince >= s.prefs.hoverDelay * 1000) { this.expand(); this.cursorEntered = true }
        else if (!this.hovering) { this.hovering = true; this.refresh() }
      }
    } else if (this.hovering || this.hoverSince) { this.hovering = false; this.hoverSince = 0; this.refresh() }
    this.wasInside = inside
    return near
  }

  /** Coming in through an end, along the menu bar, means the target is behind Knotch. */
  private shouldPeek(s: Snapshot): boolean {
    // An idle physical notch covers nothing. On other screens Knotch lies over the menu bar, or would open while passing by.
    const covers = s.phase === 'live' || (s.phase === 'idle' && !s.metrics.physical)
    return this.mac && s.prefs.peekBehind && covers && this.lastOutside !== null && enteredFromSide(s.metrics, this.shape, this.lastOutside.dx, this.lastOutside.depth)
  }
  private beginPeek(): void {
    this.awaySince = 0; this.hovering = false; this.hoverSince = 0
    this.setInteractive(false)
    this.hub.set({ peeking: true })
    this.refresh()
  }
  private endPeek(): void { if (this.hub.state.peeking) this.hub.set({ peeking: false }) }

  private ignoreClicks(): void {
    this.window.setIgnoreMouseEvents(true, this.forwardsMoves ? { forward: true } : undefined)
  }
  private setInteractive(on: boolean): void {
    if (on === this.interactive) return
    this.interactive = on
    if (on) this.window.setIgnoreMouseEvents(false)
    else this.ignoreClicks()
  }
}
