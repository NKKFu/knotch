import { join } from 'node:path'
import { BrowserWindow, screen, type Rectangle } from 'electron'
import { enteredFromSide, expandedSize, isBehindBand, isInside, SHADOW, shapeFor, type Shape } from '@shared/geometry'
import { extraHeight, phaseOf, wingOf } from '@shared/phase'
import type { Snapshot } from '@shared/types'
import type { Hub } from './hub'
import { keepInPlace } from './mac'
import { chooseDisplay, metricsOf, readNotches } from './displays'

const FAR = 32, NEAR = 12

/**
 * The surface over the notch. The window has a fixed size and lets every click through,
 * except while the cursor is over the drawing.
 */
export class Overlay {
  readonly window: BrowserWindow
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private expanded = false
  private hovering = false
  private interactive = false
  private hoverSince = 0
  private outsideSince = 0
  /** Opened from the keyboard, it only closes after the cursor has been over it. */
  private cursorEntered = false
  private wasInside = false
  /** Last cursor position outside Knotch: tells which edge it came through. */
  private lastOutside: { dx: number; depth: number } | null = null
  private awaySince = 0
  private timer?: NodeJS.Timeout
  private readonly mac = process.platform === 'darwin'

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
    this.window.setAlwaysOnTop(true, 'screen-saver')
    if (this.mac) this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    else if (process.platform === 'linux') this.window.setVisibleOnAllWorkspaces(true)
    this.window.setIgnoreMouseEvents(true)

    let pending: NodeJS.Timeout | undefined
    const moved = () => { clearTimeout(pending); pending = setTimeout(() => void readNotches().then(() => { this.place(); void keepInPlace(this.window) }), 250) }
    screen.on('display-added', moved)
    screen.on('display-removed', moved)
    screen.on('display-metrics-changed', moved)
    hub.onPatch(patch => {
      if (patch.prefs) this.place()
      if (patch.notice !== undefined || patch.prefs || patch.agents) this.refresh()
    })
  }

  async show(): Promise<void> {
    await readNotches()
    this.place()
    this.window.showInactive()
    this.place()
    await keepInPlace(this.window)
    this.tick()
  }
  stop(): void { clearTimeout(this.timer) }

  /** Centers the window on the notch, flush with the very top of the screen. */
  private place(): void {
    const { prefs } = this.hub.state
    const display = chooseDisplay(prefs.display), metrics = metricsOf(display)
    if (JSON.stringify(metrics) !== JSON.stringify(this.hub.state.metrics)) this.hub.set({ metrics })
    const size = expandedSize(metrics, prefs)
    const width = Math.min(display.bounds.width, Math.ceil(size.width) + 2 * SHADOW)
    const next = { x: Math.round(display.bounds.x + (display.bounds.width - width) / 2), y: display.bounds.y, width, height: Math.ceil(size.height) + 70 + SHADOW }
    if (JSON.stringify(next) !== JSON.stringify(this.bounds) || this.window.getBounds().y !== next.y) this.window.setBounds(next)
    this.bounds = next
    this.refresh()
  }

  // MARK: State

  private get shape(): Shape {
    const { phase, metrics, agents, prefs } = this.hub.state
    return shapeFor(phase, metrics, wingOf(agents, prefs.agentCompact), prefs, extraHeight(agents))
  }
  private refresh(): void {
    const { phase: old, notice, agents, prefs } = this.hub.state
    const phase = phaseOf({ expanded: this.expanded, hovering: this.hovering, hasNotice: notice !== null, hasLive: wingOf(agents, prefs.agentCompact) > 0 })
    if (phase === old) return
    this.hub.set({ phase })
    if ((phase === 'expanded') !== (old === 'expanded')) this.onVisible(phase === 'expanded')
  }
  expand(): void {
    if (!this.expanded) { this.expanded = true; this.cursorEntered = false; this.outsideSince = 0 }
    this.endPeek()
    this.refresh()
  }
  collapse(): void {
    if (this.hub.state.pinned) return
    this.expanded = false; this.hovering = false; this.hoverSince = 0
    this.refresh()
  }
  toggle(): void { if (this.expanded) { this.pin(false); this.collapse() } else this.expand() }
  describe(): string { const { phase, peeking } = this.hub.state; return peeking ? 'stepped aside' : phase }
  /** Kept open by the panel's switch, until it is clicked again. */
  pin(on: boolean): void { this.hub.set({ pinned: on && this.expanded }) }

  // MARK: Cursor

  private tick(): void {
    const near = this.follow(Date.now())
    this.timer = setTimeout(() => this.tick(), near ? NEAR : FAR)
  }

  /** Decides from the cursor alone; works the same on the three systems. Returns whether the cursor is close. */
  private follow(now: number): boolean {
    const s = this.hub.state, p = this.cursor()
    const dx = p.x - (this.bounds.x + this.bounds.width / 2), depth = p.y - this.bounds.y
    const open = this.expanded
    const near = open || (depth >= -1 && depth < 160 && Math.abs(dx) < 620)

    if (s.peeking) {
      if (depth >= -1 && isBehindBand(s.metrics, depth) && Math.abs(dx) < 2000) this.awaySince = 0
      else if (!this.awaySince) this.awaySince = now
      else if (now - this.awaySince >= 900) this.endPeek()
      return true
    }

    const inside = isInside(this.shape, dx, depth, open ? 0 : 4)
    this.setInteractive(inside)
    if (!inside) this.lastOutside = { dx, depth }

    if (open) {
      if (isInside(this.shape, dx, depth, 8)) { this.cursorEntered = true; this.outsideSince = 0 }
      else if (this.cursorEntered && !s.pinned) {
        if (!this.outsideSince) this.outsideSince = now
        else if (now - this.outsideSince >= s.prefs.collapseDelay * 1000) this.collapse()
      } else this.outsideSince = 0
    } else if (inside) {
      const arrived = !this.wasInside
      if (arrived && this.shouldPeek(s)) { this.beginPeek(); this.wasInside = false; return true }
      if (s.notice) this.hoverSince = 0 // A notice waits for a click.
      else {
        if (!this.hoverSince) this.hoverSince = now
        if (!this.hovering) { this.hovering = true; this.refresh() }
        if (s.prefs.trigger === 'hover' && now - this.hoverSince >= s.prefs.hoverDelay * 1000) this.expand()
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

  private setInteractive(on: boolean): void {
    if (on === this.interactive) return
    this.interactive = on
    this.window.setIgnoreMouseEvents(!on)
  }
}
