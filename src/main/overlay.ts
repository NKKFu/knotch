import { join } from 'node:path'
import { BrowserWindow, screen, type Display, type MouseInputEvent, type Rectangle } from 'electron'
import { merge } from './prefs'
import { enteredFromSide, expandedSize, FOOTER, isBehindBand, isInside, leastWidth, SHADOW, surfaceLayout } from '@shared/geometry'
import { homeTabs, type TabId } from '@shared/widgets'
import { HOME_MOST, HOME_ROW, homeBlock, liveWing, panelExtra, phaseOf } from '@shared/phase'
import type { Edge, Prefs, Snapshot } from '@shared/types'
import type { Hub } from './hub'
import { Keyboard } from './keyboard'
import { keepInPlace, panelCursor } from './mac'
import { chooseDisplay, metricsOf, readNotches } from './displays'

const FAR = 32, NEAR = 8, RESTING = 96, STILL = 64
const PREPARE_COOLDOWN = 10000, REOPEN_COOLDOWN = 650
/** A little longer than the page's glide to the edge and `dock-land` together. */
const LANDING = 700

/**
 * The surface over the notch. The window has a fixed size and lets every click through,
 * except while the cursor is over the drawing.
 */
export class Overlay {
  readonly window: BrowserWindow
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private dragPosition?: Prefs['position']
  private grab?: { x: number; y: number; startX: number; startY: number; moved: boolean }
  private dragScreen?: { display: Display; home: Display; height: number }
  private dropped = false
  private expanded = false
  private hovering = false
  private drag: { edge: Edge; x: number; y: number; width: number; height: number; block?: TabId; up: boolean; moved?: boolean } | null = null
  private interactive = false
  private fullscreen = false
  private hidden = false
  private hoverSince = 0
  private outsideSince = 0
  /** Opened from the keyboard, it only closes after the cursor has been over it. */
  private cursorEntered = false
  /** Where the cursor was last seen over the panel, and how tall it was then. */
  private lastInside?: { x: number; y: number; height: number }
  private wasInside = false
  /** Last cursor position outside Knotch: tells which edge it came through. */
  private lastOutside: { dx: number; depth: number } | null = null
  private awaySince = 0
  private timer?: NodeJS.Timeout
  private landing?: NodeJS.Timeout
  private sleeping = false
  private forwarded = false
  /** The page last saw the pointer over the strip. */
  private pointed = false
  private readonly pressed = new Set<MouseInputEvent['button']>()
  private quietTicks = 0
  private lastPoint?: { x: number; y: number }
  private lastSample?: Snapshot
  private prepareAfter = Date.now() + REOPEN_COOLDOWN
  private readonly forwardsMoves = process.platform === 'darwin' || process.platform === 'win32'
  private geometry?: { state: Snapshot; layout: ReturnType<typeof surfaceLayout> }
  private initialNotches = readNotches()
  private cleanup: () => void
  private readonly mac = process.platform === 'darwin'
  private keyboard: Keyboard

  /** The pointer comes closer and may open the panel. */
  onApproach?: () => void
  /** Replaced only by the visual checks, which cannot move the real cursor. */
  cursor = () => screen.getCursorScreenPoint()

  constructor(private hub: Hub, private onVisible: (open: boolean) => void, private save: (prefs: Prefs) => void = () => {}) {
    this.window = new BrowserWindow({
      show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, roundedCorners: false, enableLargerThanScreen: true, acceptFirstMouse: true,
      backgroundColor: '#00000000', title: 'Knotch',
      // A panel takes clicks without taking focus from the app in front. Elsewhere, only refusing focus does that.
      // `keepInPlace` sets the final behavior; the option keeps it out of Mission Control if that ever fails.
      ...(this.mac ? { type: 'panel', hiddenInMissionControl: true } : { focusable: false }),
      // On Windows, locking the screen hides the page. With throttling off, Electron then loses every mouse press after unlocking.
      webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: process.platform === 'win32', autoplayPolicy: 'no-user-gesture-required' }
    })
    this.keyboard = new Keyboard(this.window)
    this.window.setAlwaysOnTop(true, 'screen-saver')
    if (this.mac) this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    else if (process.platform === 'linux') this.window.setVisibleOnAllWorkspaces(true)
    this.ignoreClicks()
    // Native mouse moves can arrive between polling ticks, even while clicks
    // pass through the transparent part of the window. Keep polling as a fallback.
    const motion = (event: { preventDefault(): void }, mouse: MouseInputEvent) => {
      if (mouse.type === 'mouseDown') this.pressed.add(mouse.button)
      else if (mouse.type === 'mouseUp') this.pressed.delete(mouse.button)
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
      if (this.hub.state.floating || !this.expanded || !this.interactive || !this.cursorEntered || this.outsideSince || mouse.type !== 'mouseMove'
          || !isInside(this.layout.shape, mouse.x - this.bounds.width / 2, mouse.y, 0)) this.sample(this.cursor())
      // Most of the window is empty. The page needs the first move outside the strip, which ends any hover, and none after it.
      // While a button is held, as on a slider, it needs them all. What counts is where the event is: the pointer can be further by now.
      const { offset, shape } = this.layout, held = this.pressed.size > 0
      const over = isInside(shape, mouse.x - this.bounds.width / 2 - offset.x, mouse.y - offset.y, 8)
      if (mouse.type === 'mouseMove' && !over && !held && !this.pointed && !this.interactive) event.preventDefault()
      else this.pointed = over || held
    }
    if (this.forwardsMoves) this.window.webContents.on('before-mouse-event', motion)

    let pending: NodeJS.Timeout | undefined, stopped = false
    const moved = () => {
      this.dragScreen = undefined
      clearTimeout(pending)
      pending = setTimeout(() => void readNotches().then(() => {
        if (!stopped) { this.place(); void keepInPlace(this.window) }
      }), 250)
    }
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
      if (this.mac) panelCursor()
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
  stop(): void { clearTimeout(this.landing); clearTimeout(this.timer); this.timer = undefined; this.cleanup() }

  /** Keep enough room in the window for every tab, even at a display edge. */
  private place(dockDisplay?: number, landing = false): void {
    this.dragScreen = undefined
    const { prefs } = this.hub.state
    // Keep the saved position when a monitor is temporarily disconnected.
    const position = this.dragPosition ?? prefs.position
    const target = position && screen.getAllDisplays().find(d => d.id === position.display)
    const display = target ?? chooseDisplay(prefs.display), metrics = metricsOf(display)
    if (JSON.stringify(metrics) !== JSON.stringify(this.hub.state.metrics)) this.hub.set({ metrics })
    const size = expandedSize(metrics, prefs), b = display.bounds
    // Always as wide as the display: the system can show the page's next frame before it moves the window. If the left edge
    // ever changed, the strip would jump aside for that frame.
    // Always as tall as Home can get: changing with it, the window would cut the panel while it moves.
    const next = { ...b, height: Math.ceil(Math.max(size.height + 70, !prefs.agentsOnly && prefs.tabs.includes('home') ? b.height * HOME_MOST : 0)) + SHADOW }
    const a = target && position && { x: b.x + Math.round(position.x * b.width), y: b.y + Math.round(position.y * b.height) }
    if (a) {
      clearTimeout(this.landing)
      this.landing = undefined
      next.height = b.height
    } else if (landing || this.landing) {
      // The strip may come from far below: it lands before the window shrinks around it.
      next.height = b.height
      if (landing) this.settle(LANDING / Math.max(0.25, prefs.animationSpeed))
    }
    const floating = a ? { x: a.x - next.x, y: a.y - next.y, width: next.width, height: next.height, dockTarget: display.id === dockDisplay } : null
    if (JSON.stringify(floating) !== JSON.stringify(this.hub.state.floating ?? null)) this.hub.set({ floating })
    // The OS can move or resize the window independently during display changes.
    const actual = this.window.getBounds()
    if (actual.x !== next.x || actual.y !== next.y || actual.width !== next.width || actual.height !== next.height) this.window.setBounds(next)
    // A screen origin change can move the notch under a stationary cursor without a state patch.
    this.lastSample = undefined
    this.bounds = next
    this.refresh()
  }

  private settle(ms: number): void {
    clearTimeout(this.landing)
    this.landing = setTimeout(() => {
      // Held again already: the window must not change under the pointer.
      if (this.grab) return this.settle(ms)
      this.landing = undefined
      this.hub.set({ docking: null })
      this.place()
    }, ms)
  }

  lock(): void {
    if (this.drag || this.grab) return
    if (this.hub.state.locked) {
      this.hub.set({ locked: false })
      // The right lock on a busy strip can be outside the expanded panel.
      this.expand()
      const { offset, shape } = this.layout, p = this.cursor()
      this.cursorEntered = isInside(shape, p.x - this.bounds.x - this.bounds.width / 2 - offset.x, p.y - this.bounds.y - offset.y, 8)
    } else if (this.expanded) {
      this.hub.set({ locked: true })
      this.fold()
    }
  }

  /** Pointer capture lives on the persistent handle. Track in screen coordinates as the window moves. */
  move(grab: { x: number; y: number } | null, cancel = false): void | 'click' {
    if (grab) {
      if (this.drag || this.grab || !Number.isFinite(grab.x) || !Number.isFinite(grab.y)) return
      const origin = this.layout.grip
      this.grab = {
        x: grab.x, y: Math.min(grab.y, this.layout.depth - 1), moved: false,
        startX: this.bounds.x + this.bounds.width / 2 + origin.x + grab.x,
        startY: this.bounds.y + origin.y + grab.y
      }
      this.setInteractive(true)
      return
    }
    if (!this.grab) return
    if (!cancel) this.moveTo(this.cursor())
    const { moved } = this.grab
    this.grab = undefined
    this.lastSample = undefined
    if (!moved && !cancel) {
      if (!this.expanded && !this.hub.state.locked) return 'click'
      this.lock()
    }
    if (!this.hub.state.moving) return
    this.dropped = true
    if (cancel) {
      this.dragPosition = undefined
      this.hub.set({ moving: false, docking: null, cancelled: true })
      this.place()
    } else {
      this.hub.set({ moving: false })
      this.savePosition(this.hub.state.docking ? null : this.dragPosition ?? null)
    }
    this.visibility()
  }

  resetPosition(): void {
    this.grab = undefined
    this.dropped = false
    const away = !!this.hub.state.floating
    this.hub.set(away ? { moving: false, docking: { x: 0, y: 0 } } : { moving: false })
    this.savePosition(null, away)
  }

  private savePosition(position: Prefs['position'], landing = !position): void {
    this.dragPosition = undefined
    const prefs = { ...this.hub.state.prefs, position }
    this.hub.set({ prefs })
    this.save(prefs)
    this.place(undefined, landing)
    this.lastSample = undefined
  }

  private moveTo(p: { x: number; y: number }): void {
    const grab = this.grab!
    if (!grab.moved) {
      if (Math.hypot(p.x - grab.startX, p.y - grab.startY) < 5) return
      grab.moved = true
      this.hub.set({ moving: true, docking: null, cancelled: false })
      if (!this.hub.state.locked) {
        this.pin(false)
        this.collapse()
      }
    }
    // The capture window already spans the display. Only reconfigure it on
    // entry, screen changes or a new placement, never per pixel of travel.
    const cached = this.dragScreen, area = cached?.display.bounds
    const within = area && p.x >= area.x && p.x < area.x + area.width && p.y >= area.y && p.y < area.y + area.height
    const display = within ? cached.display : screen.getDisplayNearestPoint(p), b = display.bounds
    const x = Math.round(p.x - grab.x), y = Math.round(p.y - grab.y)
    const home = cached?.home ?? chooseDisplay(this.hub.state.prefs.display)
    const dx = x - home.bounds.x - home.bounds.width / 2, dy = Math.max(0, y - home.bounds.y)
    // Require the grip center to enter the menu bar, regardless of where
    // the strip was grabbed. Keep release tolerance horizontal only.
    const height = cached?.height ?? metricsOf(home).notch.height
    const bar = this.mac ? home.workArea.y - home.bounds.y : 0
    const aboveEdge = dy + height / 2 < (bar || height)
    const margin = this.hub.state.docking ? 10 : 0
    const docking = home.id === display.id && Math.abs(dx) <= 84 + margin && aboveEdge
      ? { x: dx, y: dy } : null
    // Attached to the edge, it stays there wherever the pointer goes meanwhile.
    const attached = !!docking && !!this.hub.state.docking
    if (!docking !== !this.hub.state.docking) this.hub.set({ docking })
    const localX = Math.max(0, Math.min(b.width, x - b.x)), localY = Math.max(0, Math.min(b.height, y - b.y))
    this.dragPosition = { display: display.id, x: localX / b.width, y: localY / b.height }
    const floating = this.hub.state.floating
    if (within && floating) {
      if (!attached && (floating.x !== localX || floating.y !== localY)) this.hub.set({ floating: { ...floating, x: localX, y: localY } })
    } else {
      this.place(home.id)
      this.dragScreen = { display, home, height }
    }
  }

  // MARK: State

  private get layout() {
    const state = this.hub.state
    if (this.geometry?.state === state) return this.geometry.layout
    const { floating, phase, metrics, prefs, notice } = state
    const layout = surfaceLayout(floating, phase, metrics, prefs, liveWing(state), panelExtra(state), notice?.style, state.locked)
    this.geometry = { state, layout }
    return layout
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
  private get away(): boolean { return !this.grab && this.fullscreen && this.hub.state.prefs.inFullscreen === 'hide' && !this.expanded }
  private visibility(): void {
    if (this.away === this.hidden) return
    this.hidden = this.away
    if (this.hidden) {
      if (this.mac) panelCursor()
      // Nothing follows the pointer meanwhile. Shown again, the window must not take clicks that are no longer over the strip.
      this.setInteractive(false)
      this.window.hide()
    } else {
      this.lastSample = undefined
      this.window.showInactive()
    }
  }
  expand(): void {
    if (this.grab || this.hub.state.locked) return
    this.dropped = false
    if (!this.expanded) { this.expanded = true; this.cursorEntered = false; this.outsideSince = 0 }
    this.endPeek()
    this.refresh()
  }
  /** Customizing shows every tab in Home at its full height. */
  private get homeWidgets() { return this.hub.state.editingHome ? undefined : this.hub.state.widgets }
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
      // In Home, the border of the panel is the one of its last tab. An empty one, in a single row, has no height to choose.
      const home = this.hub.state.widgets?.tab === 'home' && !agents.pending.length ? homeTabs(prefs) : []
      const heightOf = (tab: TabId) => homeBlock(tab, metrics, prefs, agents, this.homeWidgets)
      const target = edge === 'bottom' ? home.findLast(t => (!block || t === block) && heightOf(t) > HOME_ROW) : undefined
      if (!target && (block || (edge === 'bottom' && home.length))) return
      this.drag = { edge, up: this.layout.up && !block, x: at.x, y: at.y, width: size.width, height: target ? heightOf(target) : size.height - FOOTER, block: target }
      this.hub.set({ resizing: true })
    }
  }
  private dragTo(p: { x: number; y: number }): void {
    const d = this.drag!, old = this.hub.state.prefs
    // A click on a border chooses nothing.
    if (!d.moved && p.x === d.x && p.y === d.y) return
    d.moved = true
    const dy = (p.y - d.y) * (d.up ? -1 : 1)
    if (d.block) {
      const { [d.block]: _, ...rest } = old.homeHeights, height = d.height + dy
      // Close to the height it has on its own, it goes back to that one.
      const { metrics, agents } = this.hub.state, own = homeBlock(d.block, metrics, { ...old, homeHeights: rest }, agents, this.homeWidgets)
      const prefs = merge(old, { homeHeights: Math.abs(height - own) <= 6 ? rest : { ...rest, [d.block]: height } })
      if (prefs.homeHeights[d.block] !== old.homeHeights[d.block]) this.hub.set({ prefs })
      return
    }
    // Centered under the notch: both sides move by the same amount, so the dragged one stays under the cursor.
    const prefs = merge(old, d.edge === 'bottom' ? { expandedHeight: Math.round(d.height + dy) }
      : { expandedWidth: Math.max(leastWidth(this.hub.state.metrics, old), Math.round(d.width + (d.edge === 'left' ? -2 : 2) * (p.x - d.x))) })
    if (prefs.expandedWidth !== old.expandedWidth || prefs.expandedHeight !== old.expandedHeight) this.hub.set({ prefs })
  }
  collapse(): void {
    if (this.hub.state.pinned || this.hub.state.locked) return
    this.fold()
  }
  private fold(): void {
    this.resize(null)
    if (this.expanded) this.prepareAfter = Date.now() + REOPEN_COOLDOWN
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
  pin(on: boolean): void { if (!this.hub.state.locked) this.hub.set({ pinned: on && this.expanded }) }

  // MARK: Cursor

  setSleeping(on: boolean): void {
    if (on === this.sleeping) return
    if (on && this.grab) this.move(null, true)
    if (on && this.drag) this.resize(null)
    if (on && this.mac) panelCursor()
    this.sleeping = on
    this.pressed.clear()
    clearTimeout(this.timer)
    this.timer = undefined
    if (!on) {
      this.place()
      this.tick()
    }
  }

  private tick(): void {
    if (this.sleeping || this.window.isDestroyed()) return
    const point = this.cursor(), moved = this.lastPoint?.x !== point.x || this.lastPoint.y !== point.y
    let near = this.sample(point)
    const timing = this.outsideSince || (this.hovering && !this.expanded && this.hub.state.prefs.trigger === 'hover')
    // Back off fully only after this window has actually received pass-through moves. Without them,
    // a cursor that rests this far away is still seen moving well before it could arrive.
    // The room that Home may need below the panel is as far as anywhere else.
    const { width, height } = expandedSize(this.hub.state.metrics, this.hub.state.prefs)
    const far = point.y - this.bounds.y > height + 70 + SHADOW || Math.abs(point.x - this.bounds.x - this.bounds.width / 2 - this.layout.offset.x) > width / 2 + SHADOW
    // Kept open, the panel has nothing to decide while the cursor is elsewhere.
    if (far && this.hub.state.pinned && !this.interactive && !this.grab && !this.drag) near = false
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
    const now = Date.now()
    // A missed approach backs off for ten seconds. After a real open, allow
    // the next approach as soon as the closing animation has settled.
    if (!this.grab && !this.expanded && !state.locked && !state.peeking && !state.notice && !state.agents.pending.length &&
        previous && now >= this.prepareAfter && !stationary) {
      const { offset, shape, up } = this.layout
      const y = point.y - this.bounds.y - offset.y
      const distance = up ? -y : y - state.metrics.notch.height
      const approaching = up ? previous.y < point.y : previous.y > point.y
      if (approaching && distance > 4 && distance < 385 &&
          Math.abs(point.x - this.bounds.x - this.bounds.width / 2 - offset.x) < shape.width / 2 + 100) {
        this.prepareAfter = now + PREPARE_COOLDOWN
        this.window.webContents.send('prepare')
        this.onApproach?.()
      }
    }
    this.lastPoint = point
    const near = this.follow(now, point)
    this.lastSample = this.grab?.moved ? this.hub.state : state
    if (this.mac) this.updateCursor(point)
    return near
  }

  private updateCursor(point: { x: number; y: number }): void {
    if (!this.interactive || this.hidden || this.hub.state.peeking) return panelCursor()
    if (this.grab) return panelCursor('closedHandCursor')
    const { grip, offset, shape } = this.layout
    const x = point.x - this.bounds.x - this.bounds.width / 2, y = point.y - this.bounds.y
    if (!this.expanded) {
      return panelCursor(isInside(shape, x - offset.x, y - offset.y, 0) ? 'pointingHandCursor' : undefined)
    }
    const { metrics, floating } = this.hub.state
    const height = metrics.notch.height + (!floating && metrics.physical ? 6 : 0)
    const overGrip = Math.abs(x - grip.x) <= metrics.notch.width / 2 && y >= grip.y && y < grip.y + height
    panelCursor(overGrip ? 'openHandCursor' : undefined)
  }

  /** Decides from the cursor alone; works the same on the three systems. Returns whether the cursor is close. */
  private follow(now: number, p: { x: number; y: number }): boolean {
    const s = this.hub.state
    if (this.grab) { this.moveTo(p); return true }
    const { offset } = this.layout
    const dx = p.x - (this.bounds.x + this.bounds.width / 2 + offset.x), depth = p.y - this.bounds.y - offset.y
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
    const inside = isInside(this.layout.shape, dx, depth, open ? 0 : s.prefs.hoverMargin)
    this.setInteractive(inside)
    if (s.locked) return inside
    if (this.dropped) {
      if (inside) return true
      this.dropped = false
    }
    if (!inside) this.lastOutside = { dx, depth }

    if (open) {
      if (isInside(this.layout.shape, dx, depth, 8)) { this.cursorEntered = true; this.outsideSince = 0; this.lastInside = { ...p, height: this.layout.shape.height } }
      // It was the panel that left: a tab in Home became empty under a resting cursor.
      else if (this.lastInside && this.lastInside.height > this.layout.shape.height && Math.hypot(p.x - this.lastInside.x, p.y - this.lastInside.y) < 16) this.outsideSince = 0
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
    return !s.floating && this.mac && s.prefs.peekBehind && covers && this.lastOutside !== null && enteredFromSide(s.metrics, this.layout.shape, this.lastOutside.dx, this.lastOutside.depth)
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
