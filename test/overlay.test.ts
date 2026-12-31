import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeHub } from './helpers'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { surfaceLayout } from '../src/shared/geometry'
import { panelCursor } from '../src/main/mac'
import { merge, PrefsFile } from '../src/main/prefs'
import { EventEmitter } from 'node:events'

const env = vi.hoisted(() => ({ cursor: { x: 0, y: 500 }, ignoring: true, forwarding: false, bounds: { x: 0, y: 0, width: 0, height: 0 }, placed: [] as { x: number; width: number }[] }))
vi.mock('electron', () => ({
  screen: Object.assign(new EventEmitter(), {
    getDisplayNearestPoint: (p: { x: number }) => p.x < display.bounds.x ? left : display, getCursorScreenPoint: () => env.cursor, getPrimaryDisplay: () => display, getAllDisplays: () => [display, left]
  }),
  BrowserWindow: class {
    constructor(readonly options: { webPreferences: { backgroundThrottling: boolean } }) {}
    webContents = Object.assign(new EventEmitter(), { send: vi.fn() })
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces() {} showInactive() {} hide() {} isDestroyed() { return false }
    setIgnoreMouseEvents(on: boolean, options?: { forward: boolean }) { env.ignoring = on; env.forwarding = !!options?.forward }
    setBounds(b: typeof env.bounds) { env.bounds = b; env.placed.push(b) }
    getBounds() { return env.bounds }
  }
}))
// The notch comes from KNOTCH_NOTCH here; asking macOS each time would only be slow.
vi.mock('node:child_process', () => ({ execFile: (_: string, _args: string[], _options: object, done: (e: null, out: string) => void) => done(null, '[]') }))
vi.mock('../src/main/mac', () => ({ keepInPlace: async () => {}, panelCursor: vi.fn() }))
const display = { id: 1, internal: true, bounds: { x: 100, y: 0, width: 1512, height: 982 }, workArea: { x: 100, y: 33, width: 1512, height: 900 } }
const left = { id: 2, internal: false, bounds: { x: -1180, y: -100, width: 1280, height: 800 }, workArea: { x: -1180, y: -100, width: 1280, height: 800 } }
const CENTER = 100 + 1512 / 2

const mac = process.platform === 'darwin'
const forwardsMoves = mac || process.platform === 'win32'

describe.each(mac ? ['185x32', ''] : [''])('the cursor (notch %j)', notch => {
  let hub: ReturnType<typeof fakeHub>, overlay: import('../src/main/overlay').Overlay
  const move = (dx: number, y: number, ms = 50) => { env.cursor = { x: CENTER + dx, y }; vi.advanceTimersByTime(ms) }
  /** Returns whether the page gets it too. */
  const motion = (dx: number, y: number, type = 'mouseMove', button = 'left', now = { dx, y }) => {
    let seen = true
    env.cursor = { x: CENTER + now.dx, y: now.y }
    overlay.window.webContents.emit('before-mouse-event', { preventDefault() { seen = false } }, { type, button, x: env.bounds.width / 2 + dx, y })
    return seen
  }
  const working = () => {
    hub.set({ agents: { ...hub.state.agents, sessions: [{ id: 'a', provider: 'claude', sessionID: 'a', status: 'working', lastEventAt: 1 }] } })
    ;(overlay as unknown as { refresh(): void }).refresh()
  }
  beforeEach(async () => {
    vi.stubEnv('KNOTCH_NOTCH', notch)
    display.workArea.y = mac ? (notch ? 33 : 30) : 0
    vi.useFakeTimers()
    env.cursor = { x: 0, y: 500 }
    const { Overlay } = await import('../src/main/overlay')
    hub = fakeHub(process.platform)
    overlay = new Overlay(hub, () => {})
    await overlay.show()
  })
  afterEach(() => { overlay.stop(); vi.useRealTimers(); vi.unstubAllEnvs() })

  it('keeps the overlay above normal windows and passes through clicks outside the strip', () => {
    expect(overlay.window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    move(0, 5, 500)
    expect(env.ignoring).toBe(false)
    expect(hub.state.phase).toBe('expanded')
    move(0, 800, 500)
    expect(env.ignoring).toBe(true)
  })

  it.skipIf(!mac)('requests and releases the native hand on each hover without opening', () => {
    hub.set({ prefs: { ...hub.state.prefs, trigger: 'click' } })
    vi.mocked(panelCursor).mockClear()
    for (let pass = 0; pass < 2; pass++) {
      move(0, 5)
      expect(hub.state.phase).toBe('hover')
      expect(panelCursor).toHaveBeenLastCalledWith('pointingHandCursor')
      move(0, 800)
      expect(panelCursor).toHaveBeenLastCalledWith()
    }
  })

  // Unthrottled, a Windows page that was hidden by the lock screen no longer receives mouse presses.
  it('lets Windows throttle the hidden page so clicks survive the lock screen', () => {
    const { options } = overlay.window as unknown as { options: { webPreferences: { backgroundThrottling: boolean } } }
    expect(options.webPreferences.backgroundThrottling).toBe(process.platform === 'win32')
  })

  it('restores the native window after horizontal displacement on wake', () => {
    const original = { ...env.bounds }
    overlay.setSleeping(true)
    env.bounds = { ...original, x: original.x + 400 }
    overlay.setSleeping(false)
    expect(env.bounds).toEqual(original)
    move(0, 5)
    expect(env.ignoring).toBe(false)
  })

  it('rechecks a stationary pointer when the display origin changes', async () => {
    const { screen } = await import('electron')
    const original = display.bounds
    try {
      hub.set({ prefs: { ...hub.state.prefs, peekBehind: false } })
      move(400, 5, 500)
      expect(env.ignoring).toBe(true)
      display.bounds = { ...original, x: original.x + 400 }
      screen.emit('display-metrics-changed')
      await vi.advanceTimersByTimeAsync(400)
      expect(env.ignoring).toBe(false)
    } finally { display.bounds = original }
  })

  it('ends an interrupted resize on sleep so the next click reaches the handle', () => {
    move(0, 5)
    overlay.resize('bottom')
    overlay.setSleeping(true)
    overlay.setSleeping(false)
    move(0, 800, 500)
    expect(hub.state.resizing).toBe(false)
    expect(env.ignoring).toBe(true)
    move(0, 5)
    overlay.move({ x: 0, y: 5 })
    overlay.move(null)
    expect(hub.state.locked).toBe(true)
  })

  it('locks the panel closed until a second click without changing Keep open', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(2, 4)
    overlay.move(null)
    overlay.move({ x: 2, y: 4 })
    move(90, 80)
    overlay.move(null)
    overlay.toggle()
    move(0, 920, 2000)
    expect(hub.state).toMatchObject({ phase: 'idle', locked: true, pinned: false })
    expect(env.ignoring).toBe(true)
    expect(hub.state.floating).toBeTruthy()
    move(90, 80)
    expect(env.ignoring).toBe(false)
    expect(hub.state.phase).toBe('idle')
    overlay.move({ x: 2, y: 4 })
    overlay.move(null)
    expect(hub.state.phase).toBe('expanded')
    move(0, 920, 2000)
    expect(hub.state.phase).not.toBe('expanded')
  })

  it('resumes after resting mid-drag and accepts another grab immediately after release', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(60, 240, 1500)
    move(110, 380)
    overlay.move(null)
    expect(hub.state.prefs.position?.y).toBeCloseTo(378 / display.bounds.height)
    move(110, 380, 1000)
    expect(hub.state.phase).toBe('idle')
    overlay.move({ x: 0, y: 2 })
    move(-130, 580)
    expect(hub.state.moving).toBe(true)
    overlay.move(null)
    expect(hub.state.prefs.position?.y).toBeCloseTo(578 / display.bounds.height)
    overlay.move({ x: 0, y: 2 })
    expect(overlay.move(null)).toBe('click')
    expect(hub.state.locked).toBeFalsy()
  })

  it.each([[0, 5], [-84, 4], [84, 0]])('honors a dock preview at %i,%i through release jitter', (x, y) => {
    move(0, 14)
    overlay.move({ x: 0, y: 14 })
    move(0, 300)
    move(x, y + 14)
    expect(hub.state.docking).toEqual({ x, y })
    // An extra sample on pointer-up, before the next polling tick.
    env.cursor = { x: CENTER + x + Math.sign(x) * 9, y: y + 14 + 4 }
    overlay.move(null)
    expect(hub.state.floating).toBeNull()
    expect(hub.state.prefs.position).toBeNull()
  })

  it.each([2, 14, 20])('requires the grip center above the menu edge even when grabbed at y=%i', grab => {
    move(0, grab)
    overlay.move({ x: 0, y: grab })
    move(0, 300)
    const height = hub.state.metrics.notch.height
    const edge = (mac ? display.workArea.y : height) - height / 2
    move(0, grab + 28)
    expect(hub.state.docking).toBeNull()
    move(0, grab + edge - 1)
    expect(hub.state.docking).toBeTruthy()
    move(0, grab + edge)
    expect(hub.state.docking).toBeNull()
    overlay.move(null)
    expect(hub.state.prefs.position?.y).toBeCloseTo(edge / display.bounds.height)
  })

  it('can dock while locked and stays closed until the next click', () => {
    move(0, 2)
    overlay.lock()
    overlay.move({ x: 0, y: 2 })
    move(200, 500)
    expect(hub.state).toMatchObject({ locked: true, moving: true, phase: 'idle' })
    overlay.move(null)
    expect(hub.state.prefs.position).toBeTruthy()
    overlay.move({ x: 0, y: 2 })
    move(0, 2)
    overlay.move(null)
    expect(hub.state).toMatchObject({ locked: true, moving: false, phase: 'idle', docking: { x: 0, y: 0 }, floating: null })
    expect(hub.state.prefs.position).toBeNull()
    move(0, 500)
    move(0, 2, 500)
    expect(hub.state.phase).toBe('idle')
    overlay.move({ x: 0, y: 2 })
    overlay.move(null)
    expect(hub.state).toMatchObject({ locked: false, phase: 'expanded' })
  })

  it('folds while captured, opens inward at a corner and merges back at the top', () => {
    move(0, 2)
    overlay.pin(true)
    overlay.move({ x: 0, y: 10 })
    move(750, 975)
    expect(env.ignoring).toBe(false)
    expect(hub.state.moving).toBe(true)
    overlay.move(null)
    vi.advanceTimersByTime(1000)
    expect(hub.state.phase).toBe('idle')
    expect(hub.state.floating).toBeTruthy()
    move(0, 500, 200)
    expect(env.ignoring).toBe(true)
    move(740, 970, 300)
    expect(hub.state.phase).toBe('expanded')
    move(500, 860)
    expect(env.ignoring).toBe(false)
    overlay.move({ x: 0, y: 12 })
    move(-25, 22)
    overlay.move(null)
    expect(hub.state.docking).toEqual({ x: -25, y: 10 })
    expect(hub.state.prefs.position).toBeNull()
    expect(hub.state.floating).toBeNull()
    expect(env.bounds.y).toBe(0)
    expect(env.bounds.x + env.bounds.width / 2).toBe(CENTER)
    move(0, 500)
    move(0, 2, 200)
    expect(hub.state.phase).toBe('expanded')
  })

  it('keeps the grip stationary through hover and expansion at both bottom corners', () => {
    const { metrics, prefs } = hub.state
    for (const x of [0, 416, 832]) {
      const anchor = { x, y: 900, width: 832, height: 982 }
      const layout = (phase: 'live' | 'hover' | 'expanded') => surfaceLayout(anchor, phase, metrics, prefs, 64, 0)
      const rest = layout('live'), hover = layout('hover'), open = layout('expanded')
      expect(open.up).toBe(true)
      expect(open.grip).toEqual(rest.grip)
      expect(hover.grip).toEqual(rest.grip)
      expect(open.offset.y + open.panel.height).toBe(rest.grip.y + metrics.notch.height)
      expect(Math.abs(open.offset.x) + open.panel.width / 2).toBeLessThanOrEqual(anchor.width / 2)
      expect(surfaceLayout({ ...anchor, y: 50 }, 'expanded', metrics, prefs, 64, 0).up).toBe(false)
    }
  })

  it('keeps room for the bar of a locked strip below its content', () => {
    const { metrics, prefs } = hub.state, height = (activityBelow: boolean, locked: boolean) =>
      surfaceLayout(null, 'live', { ...metrics, physical: true }, { ...prefs, activityBelow }, 64, 0, undefined, locked).shape.height
    for (const below of [false, true]) expect(height(below, true)).toBe(height(below, false) + 6)
  })

  it('follows the pointer from the bar below the activity', () => {
    hub.set({ prefs: { ...hub.state.prefs, activityBelow: true } })
    working()
    overlay.expand()
    overlay.lock()
    const { metrics, prefs } = hub.state, { depth } = surfaceLayout(null, 'live', metrics, prefs, 64, 0, undefined, true)
    expect(depth).toBeGreaterThan(metrics.notch.height)
    move(0, depth - 1)
    overlay.move({ x: 0, y: depth - 1 })
    move(0, depth + 200)
    expect(hub.state.floating!.y).toBe(201)
    overlay.move(null, true)
    // As deep with nothing but a notice.
    const notice = surfaceLayout(null, 'notification', metrics, prefs, 0, 0, undefined, true)
    expect(notice.depth).toBe(notice.shape.height - (metrics.physical ? 6 : 0))
  })

  it('has nothing to bring back when it is at the edge already', () => {
    const rest = { ...env.bounds }
    overlay.resetPosition()
    expect(env.bounds).toEqual(rest)
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(0, 300)
    move(0, 4)
    overlay.move(null)
    vi.advanceTimersByTime(300)
    const { docking } = hub.state
    overlay.resetPosition()
    expect(hub.state.docking).toBe(docking)
    vi.advanceTimersByTime(400)
    expect(env.bounds).toEqual(rest)
  })

  it('returns to the previous position when a drag is cancelled', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(200, 500)
    overlay.move(null)
    const { floating, prefs } = hub.state
    move(0, 100)
    move(200, 502, 200)
    overlay.move({ x: 0, y: 4 })
    move(-300, 400)
    expect(hub.state.moving).toBe(true)
    overlay.move(null, true)
    expect(hub.state.floating).toEqual(floating)
    expect(hub.state.prefs.position).toEqual(prefs.position)
    // The page must not take that for a release.
    expect(hub.state.cancelled).toBe(true)
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(0, 200)
    expect(hub.state.cancelled).toBe(false)
    overlay.move(null)
    expect(hub.state.cancelled).toBe(false)
  })

  it('crosses displays without docking on the other display or hiding the idle grip', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(0, 220)
    expect(hub.state.floating?.dockTarget).toBe(true)
    move(-540 - CENTER, -96)
    expect(hub.state.floating?.dockTarget).toBe(false)
    overlay.move(null)
    expect(hub.state.floating).toBeTruthy()
    expect(hub.state.docking).toBeNull()
    expect(env.bounds.x + env.bounds.width / 2).toBe(-540)
    move(-540 - CENTER, 260, 150)
    move(-540 - CENTER, -82, 150)
    expect(hub.state.phase).toBe('expanded')
  })

  it('lands in the window it was dragged in, which shrinks afterwards without moving its center', async () => {
    const { screen } = await import('electron')
    const rest = { ...env.bounds }, center = () => env.bounds.x + env.bounds.width / 2
    const drop = () => {
      move(0, 2)
      overlay.move({ x: 0, y: 2 })
      move(300, 700)
      expect(env.bounds).toEqual(display.bounds)
      move(0, 4)
      overlay.move(null)
      expect(hub.state).toMatchObject({ moving: false, floating: null })
      expect(env.bounds).toEqual(display.bounds)
    }
    drop()
    vi.advanceTimersByTime(700)
    expect(env.bounds).toEqual(rest)
    expect(center()).toBe(CENTER)
    expect(hub.state.docking).toBeNull()
    // Neither a change of the displays nor a setting cuts the landing short.
    drop()
    screen.emit('display-metrics-changed')
    await vi.advanceTimersByTimeAsync(300)
    expect(env.bounds).toEqual(display.bounds)
    hub.set({ prefs: { ...hub.state.prefs, expandedHeight: hub.state.prefs.expandedHeight + 1 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(env.bounds).toEqual(display.bounds)
    await vi.advanceTimersByTimeAsync(300)
    expect(env.bounds.width).toBe(rest.width)
    // Only pressed, it waits for the release.
    drop()
    overlay.move({ x: 0, y: 2 })
    vi.advanceTimersByTime(1500)
    expect(env.bounds).toEqual(display.bounds)
    overlay.move(null, true)
    vi.advanceTimersByTime(700)
    expect(env.bounds.width).toBe(rest.width)
    // Grabbed again before that, it keeps the whole display.
    drop()
    overlay.move({ x: 0, y: 2 })
    move(200, 400)
    vi.advanceTimersByTime(1500)
    expect(hub.state.moving).toBe(true)
    expect(env.bounds).toEqual(display.bounds)
    overlay.move(null)
  })

  it('never moves the left edge of the window, not even for the frames between two places', async () => {
    env.placed.length = 0
    for (const x of [-750, -300, 0, 41, 750]) {
      move(0, 2)
      overlay.move({ x: 0, y: 2 })
      move(x, 500)
      overlay.move(null)
      // Held again where it floats, called off, dropped at the edge and brought back.
      move(x, 501, 400)
      overlay.move({ x: 0, y: 1 })
      move(x / 2, 300)
      overlay.move(null, true)
      move(x, 501, 400)
      overlay.move({ x: 0, y: 1 })
      move(0, 4)
      overlay.move(null)
      vi.advanceTimersByTime(700)
      hub.set({ prefs: { ...hub.state.prefs, position: { display: display.id, x: .3, y: .5 }, expandedWidth: hub.state.prefs.expandedWidth + 10 } })
      expect(hub.state.floating).toBeTruthy()
      overlay.resetPosition()
      vi.advanceTimersByTime(700)
    }
    // Its height changes when the strip leaves the edge and once it has landed again, not where it is let go.
    expect(env.placed.length).toBe(20)
    for (const { x, width } of env.placed) expect({ x, width }).toEqual({ x: display.bounds.x, width: display.bounds.width })
  })

  it.runIf(forwardsMoves)('spares the page the moves over the empty part of the window', () => {
    motion(-600, 300)
    expect(motion(-601, 301)).toBe(false)
    expect(motion(0, 2)).toBe(true)
    expect(motion(1, 3)).toBe(true)
    // The first one outside ends any hover, also if the timer saw the pointer leave before that.
    move(-600, 300)
    expect(env.ignoring).toBe(true)
    expect(motion(-601, 301)).toBe(true)
    expect(motion(-602, 302)).toBe(false)
    // A slider follows the pointer beyond the panel until the button is let go.
    motion(0, 2)
    motion(0, 2, 'mouseDown')
    for (const x of [-600, -601, -602]) expect(motion(x, 300)).toBe(true)
    motion(-602, 300, 'mouseUp')
    expect(motion(-603, 300)).toBe(true)
    expect(motion(-604, 300)).toBe(false)
    // Another button changes nothing about the one still held.
    motion(0, 2, 'mouseDown')
    motion(0, 2, 'mouseDown', 'right')
    motion(0, 2, 'mouseUp', 'right')
    for (const x of [-600, -601, -602]) expect(motion(x, 300)).toBe(true)
    // Let go while the computer slept, it is not held forever.
    overlay.setSleeping(true)
    overlay.setSleeping(false)
    motion(-603, 300)
    expect(motion(-604, 300)).toBe(false)
  })

  it.runIf(forwardsMoves)('tells the page that the pointer left, also when an older move arrives late', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(200, 500)
    overlay.move(null)
    motion(200, 500)
    // Over the strip when it was sent, while the pointer is already away.
    expect(motion(201, 501, 'mouseMove', 'left', { dx: -600, y: 300 })).toBe(true)
    expect(motion(-600, 300)).toBe(true)
    expect(motion(-601, 300)).toBe(false)
  })

  it('sees the pointer enter an open panel that floats off center as soon as anywhere else', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(530, 100)
    overlay.move(null)
    if (forwardsMoves) motion(530, 500)
    overlay.expand()
    overlay.pin(true)
    const { offset } = surfaceLayout(hub.state.floating, 'expanded', hub.state.metrics, hub.state.prefs, 0, 0)
    move(offset.x, offset.y - 2, 5000)
    expect(env.ignoring).toBe(true)
    move(offset.x, offset.y + 14, 25)
    expect(env.ignoring).toBe(false)
  })

  it('takes no clicks beside the strip when it comes back from a full screen', () => {
    hub.set({ prefs: { ...hub.state.prefs, inFullscreen: 'hide', trigger: 'click' } })
    move(0, 2)
    expect(env.ignoring).toBe(false)
    overlay.setFullscreen(true)
    expect(env.ignoring).toBe(true)
    move(-600, 300, 500)
    overlay.setFullscreen(false)
    vi.advanceTimersByTime(500)
    expect(env.ignoring).toBe(true)
    // Still over it, it is ready again without another move.
    move(0, 2)
    overlay.setFullscreen(true)
    vi.advanceTimersByTime(500)
    overlay.setFullscreen(false)
    vi.advanceTimersByTime(100)
    expect(env.ignoring).toBe(false)
  })

  it('shares its center with the display wherever the strip floats, with room for the panel', () => {
    for (const x of [-750, -300, 0, 41, 750]) {
      move(0, 2)
      overlay.move({ x: 0, y: 2 })
      move(x, 500)
      overlay.move(null)
      const { floating, metrics, prefs } = hub.state, { bounds } = env
      expect(bounds.x + bounds.width / 2).toBe(CENTER)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.x + floating!.x).toBe(Math.max(display.bounds.x, CENTER + x))
      const { offset, panel } = surfaceLayout(floating, 'expanded', metrics, prefs, 0, 0)
      expect(Math.abs(offset.x) + panel.width / 2).toBeLessThanOrEqual(bounds.width / 2)
      overlay.resetPosition()
      vi.advanceTimersByTime(700)
    }
  })

  it('sends nothing while the pointer moves with the strip attached to the edge', () => {
    move(0, 2)
    overlay.move({ x: 0, y: 2 })
    move(0, 300)
    move(10, 6)
    const { state } = hub
    expect(state.docking).toBeTruthy()
    for (const x of [12, 20, -30]) move(x, 4)
    expect(hub.state).toBe(state)
    // Away again, it is under the pointer at once.
    move(40, 200)
    expect(hub.state.docking).toBeNull()
    expect(env.bounds.x + hub.state.floating!.x).toBe(CENTER + 40)
    overlay.move(null)
  })

  it('restores a drop from disk, adapts to a moved display and remembers a tray reset', async () => {
    const { Overlay } = await import('../src/main/overlay')
    const folder = mkdtempSync(join(tmpdir(), 'knotch-position-'))
    const file = new PrefsFile(folder), original = left.bounds
    const restart = async () => {
      overlay.stop()
      file.flush()
      hub = fakeHub(process.platform)
      hub.set({ prefs: file.load(process.platform) })
      overlay = new Overlay(hub, () => {}, prefs => file.schedule(prefs))
      await overlay.show()
    }
    try {
      await restart()
      move(0, 2)
      overlay.move({ x: 0, y: 2 })
      move(-540 - CENTER, 302)
      overlay.move(null)
      const position = { display: left.id, x: .5, y: .5 }
      expect(hub.state.prefs.position).toEqual(position)
      left.bounds = { x: -900, y: 50, width: 1000, height: 700 }
      await restart()
      expect(hub.state.prefs.position).toEqual(position)
      expect(env.bounds.x + hub.state.floating!.x).toBe(-400)
      expect(env.bounds.y + hub.state.floating!.y).toBe(400)
      overlay.resetPosition()
      expect(hub.state.docking).toEqual({ x: 0, y: 0 })
      expect(hub.state.floating).toBeNull()
      await restart()
      expect(hub.state.prefs.position).toBeNull()
      expect(env.bounds.x + env.bounds.width / 2).toBe(CENTER)
      expect(env.bounds.y).toBe(display.bounds.y)
    } finally {
      left.bounds = original
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('rejects malformed saved positions', () => {
    for (const position of [{ display: 1, x: -1, y: 0 }, { display: 1, x: .5 }, { display: '1', x: 0, y: 0 }])
      expect(merge(hub.state.prefs, { position }).position).toBeNull()
  })

  it('ignores cancelled clicks and keeps a pinned panel pinned through locking', () => {
    move(0, 2)
    overlay.pin(true)
    overlay.move({ x: 0, y: 2 })
    overlay.move(null, true)
    expect(hub.state.locked).toBeFalsy()
    overlay.lock()
    overlay.toggle()
    overlay.lock()
    move(100, 900, 500)
    expect(hub.state).toMatchObject({ pinned: true, locked: false, phase: 'expanded' })
  })

  it('stops customizing Home once the panel closes', () => {
    overlay.expand()
    overlay.editHome(true)
    expect(hub.state.editingHome).toBe(true)
    overlay.collapse()
    expect(hub.state.editingHome).toBe(false)
    overlay.editHome(true)
    expect(hub.state.editingHome).toBe(false)
  })
  it('stays open while customizing Home, and until the cursor is back over it', () => {
    overlay.expand()
    move(0, 2)
    move(0, 100)
    overlay.editHome(true)
    move(0, 900)
    vi.advanceTimersByTime(5000)
    expect(hub.state.phase).toBe('expanded')
    overlay.editHome(false)
    vi.advanceTimersByTime(5000)
    expect(hub.state.phase).toBe('expanded')
    move(0, 100)
    move(0, 900)
    vi.advanceTimersByTime(5000)
    expect(hub.state.phase).not.toBe('expanded')
  })
  it('drags one tab in Home at a time, and a click on its line changes nothing', async () => {
    const { emptyWidgets } = await import('../src/shared/widgets')
    hub.set({ widgets: { ...emptyWidgets(), tab: 'home' }, prefs: { ...hub.state.prefs, home: ['system', 'shortcuts'] } })
    move(0, 2)
    expect(hub.state.phase).toBe('expanded')
    move(0, 200)
    overlay.resize('bottom', 'system')
    move(0, 200)
    overlay.resize(null)
    expect(hub.state.prefs.homeHeights).toEqual({})
    const { expandedHeight } = hub.state.prefs
    overlay.resize('bottom', 'system')
    move(0, 240)
    const system = hub.state.prefs.homeHeights.system!
    move(0, 270)
    expect(hub.state.prefs.homeHeights).toEqual({ system: system + 30 })
    // Back near the height of its own, there is nothing to keep.
    move(0, 204)
    expect(hub.state.prefs.homeHeights).toEqual({})
    move(0, 270)
    overlay.resize(null)
    // The border of the panel belongs to the last one.
    overlay.resize('bottom')
    move(0, 250)
    expect(Object.keys(hub.state.prefs.homeHeights)).toEqual(['system', 'shortcuts'])
    expect(hub.state.prefs.expandedHeight).toBe(expandedHeight)
    overlay.resize(null)
    overlay.resize('bottom', 'files')
    expect(hub.state.resizing).toBe(false)
  })
  it('stays open when a tab in Home becomes empty under a resting cursor, and has no height to drag then', async () => {
    const { emptyWidgets } = await import('../src/shared/widgets')
    const home = (events: object[]) => hub.set({ widgets: { ...emptyWidgets(), tab: 'home', calendar: { status: 'ready', events, reminders: [] } } as never })
    hub.set({ prefs: { ...hub.state.prefs, home: ['system', 'calendar'], tabs: ['home', 'system', 'calendar'] } })
    home([{ title: 'A', start: 1, end: 2, allDay: false, color: '' }])
    move(0, 2)
    move(0, 400, 200)
    expect(hub.state.phase).toBe('expanded')
    home([])
    move(0, 400, 3000)
    expect(hub.state.phase).toBe('expanded')
    expect(env.ignoring).toBe(true)
    move(0, 200, 200)
    overlay.resize('bottom', 'calendar')
    move(0, 190)
    overlay.resize(null)
    overlay.resize('bottom')
    move(0, 230)
    overlay.resize(null)
    expect(Object.keys(hub.state.prefs.homeHeights)).toEqual(['system'])
    move(0, 200, 200); move(0, 900, 1000)
    expect(hub.state.phase).not.toBe('expanded')
  })
  it('resizes from the borders, one direction each, within limits and without closing', () => {
    move(0, 2)
    const { expandedWidth, expandedHeight } = hub.state.prefs
    move(300, 100)
    overlay.resize('right')
    move(340, 160)
    expect(hub.state.prefs).toMatchObject({ expandedWidth: expandedWidth + 80, expandedHeight })
    overlay.resize(null)
    overlay.resize('left')
    move(360, 160)
    expect(hub.state.prefs.expandedWidth).toBe(expandedWidth + 40)
    overlay.resize(null)
    overlay.resize('bottom')
    move(500, 220)
    expect(hub.state.prefs).toMatchObject({ expandedWidth: expandedWidth + 40, expandedHeight: expandedHeight + 60 })
    move(2000, 900)
    expect(hub.state.phase).toBe('expanded')
    expect(hub.state.prefs.expandedHeight).toBe(480)
    overlay.resize(null)
    move(2000, 901)
    expect(hub.state.phase).toBe('expanded')
    move(0, 100)
    move(0, 900)
    expect(hub.state.phase).toBe('idle')
  })
  it('knows whether there is a notch', () => expect(hub.state.metrics.physical).toBe(notch !== ''))
  it('rests at half the rate without native moves, and still catches a dash to the notch', () => {
    const cursor = vi.spyOn(overlay, 'cursor')
    move(0, 950, 10000)
    cursor.mockClear()
    vi.advanceTimersByTime(1000)
    expect(cursor.mock.calls.length).toBeGreaterThanOrEqual(15)
    expect(cursor.mock.calls.length).toBeLessThanOrEqual(17)
    move(0, 500, 65)
    cursor.mockClear()
    for (let i = 0; i < 10; i++) move(0, 500 - 10 * i, 10)
    expect(cursor.mock.calls.length).toBeGreaterThanOrEqual(5)
    move(0, 950, 10000)
    move(0, 4, 65)
    expect(hub.state.phase).toBe('expanded')
  })
  it('prepares a return after closing but backs off after a missed approach', () => {
    const approach = overlay.onApproach = vi.fn()
    const hint = overlay.window.webContents.send
    move(0, 2, 150)
    move(0, 650, 1000)
    move(0, 165, 150)
    expect(hint).toHaveBeenCalledExactlyOnceWith('prepare')
    expect(approach).toHaveBeenCalledOnce()
    move(0, 650, 6000)
    move(0, 165, 150)
    expect(hint).toHaveBeenCalledTimes(1)
  })

  it('prepares the upward-opening pill from above at its floating position', () => {
    overlay.move({ x: 0, y: 2 })
    move(430, 900, 150)
    overlay.move(null)
    move(430, 500, 11000)
    const hint = overlay.window.webContents.send
    expect(hint).not.toHaveBeenCalled()
    move(430, 740, 150)
    expect(hint).toHaveBeenCalledExactlyOnceWith('prepare')
    expect(hub.state.phase).toBe('idle')
  })

  it('moves within the capture window without querying its native bounds again', () => {
    overlay.move({ x: 0, y: 2 })
    move(60, 240, 150)
    const read = vi.spyOn(overlay.window, 'getBounds')
    move(100, 350)
    move(120, 420)
    expect(read).not.toHaveBeenCalled()
    expect(hub.state.floating).toMatchObject({ x: display.bounds.width / 2 + 120, y: 418 })
    overlay.move(null)
    read.mockRestore()
  })

  it('skips speculative work for menu traffic, recent openings and private requests', () => {
    const hint = overlay.window.webContents.send
    move(0, 200)
    expect(hint).not.toHaveBeenCalled()
    move(0, 650)
    vi.advanceTimersByTime(11000)
    move(480, 200)
    move(450, 20)
    expect(hint).not.toHaveBeenCalled()
    move(0, 600)
    move(0, 330)
    expect(hint).toHaveBeenCalledExactlyOnceWith('prepare')
    expect(env.ignoring).toBe(true)
    expect(hub.state.phase).toBe('idle')
    move(0, 3)
    move(0, 600)
    move(0, 160)
    expect(hint).toHaveBeenCalledTimes(1)
    move(0, 600)
    vi.advanceTimersByTime(11000)
    hub.set({ agents: { ...hub.state.agents, pending: [{
      id: 'r', sessionID: 's', provider: 'codex', detail: 'private', tool: 'test', receivedAt: Date.now(), deadline: Date.now() + 90000
    }] } })
    move(0, 130)
    expect(hint).toHaveBeenCalledTimes(1)
    move(0, 3)
    expect(hub.state.phase).toBe('expanded')
  })
  it('sits centered on the display, at the very top', () => {
    expect(env.bounds.y).toBe(0)
    expect(env.bounds.x + env.bounds.width / 2).toBe(CENTER)
  })
  it('opens on hover after the delay and closes after leaving', () => {
    hub.set({ prefs: { ...hub.state.prefs, hoverDelay: 0.14, collapseDelay: 0.4 } })
    move(0, 300, 200); move(0, 2, 100)
    expect(hub.state.phase).toBe('hover')
    move(0, 2, 200)
    expect(hub.state.phase).toBe('expanded')
    move(0, 700, 300)
    expect(hub.state.phase).toBe('expanded')
    move(0, 700, 300)
    expect(hub.state.phase).toBe('idle')
  })
  it('closes on the first exit even when the pointer only stayed for one hover tick', () => {
    hub.set({ prefs: { ...hub.state.prefs, trigger: 'hover', hoverDelay: 0, collapseDelay: 0 } })
    move(0, 2, 32)
    expect(hub.state.phase).toBe('expanded')
    move(0, 700, 8)
    expect(hub.state.phase).toBe('idle')
  })
  it('takes the mouse only over the drawing', () => {
    overlay.expand()
    move(0, 100, 120); expect(env.ignoring).toBe(false)
    move(360, 100); expect(env.ignoring).toBe(true) // In the shadow: the click belongs to the app behind.
  })
  it('stays open while pinned, or until a keyboard opening has been visited', () => {
    overlay.expand(); move(0, 700, 3000)
    expect(hub.state.phase).toBe('expanded')
    move(0, 100); overlay.pin(true); move(0, 700, 3000)
    expect(hub.state.phase).toBe('expanded')
    overlay.pin(false); move(0, 700, 1000)
    expect(hub.state.phase).toBe('idle')
  })
  it('looks for the cursor less often while a pinned panel is left alone', () => {
    const cursor = vi.spyOn(overlay, 'cursor')
    const looks = () => { cursor.mockClear(); vi.advanceTimersByTime(3000); return cursor.mock.calls.length }
    overlay.expand(); overlay.pin(true)
    move(0, 950, 3000)
    expect(looks()).toBeLessThan(60)
    move(0, 100, 500)
    expect(env.ignoring).toBe(false)
    expect(looks()).toBeGreaterThan(100)
  })
  it('opens when reached from below, even beside the center', () => {
    working()
    move(150, 200, 200); move(150, 20, 400)
    expect(hub.state).toMatchObject({ peeking: false, phase: 'expanded' })
  })

  it.each(['music.note', 'pause.fill'])('opens on hover while a track notice (%s) is still visible', symbol => {
    working()
    const notice = { id: 1, key: 'music', kind: 'done', style: 'track', title: 'Track', detail: '', duration: 1.8, tab: 'music', symbol } as const
    hub.set({ notice, phase: 'notification', prefs: { ...hub.state.prefs, hoverDelay: 0.14 } })
    // Use the visible end of the notice, outside the ordinary agent strip.
    move(185, 200, 200)
    move(185, 20, 100)
    expect(hub.state.phase).toBe('notification')
    move(185, 20, 150)
    expect(hub.state).toMatchObject({ notice, phase: 'expanded' })
  })

  it('waits for a click when hover opening is disabled', () => {
    hub.set({ prefs: { ...hub.state.prefs, trigger: 'click', hoverDelay: 0 } })
    move(0, 2, 500)
    expect(hub.state.phase).toBe('hover')
    expect(env.ignoring).toBe(false)
    move(0, 700)
    expect(hub.state.phase).toBe('idle')
    expect(env.ignoring).toBe(true)
  })

  if (!mac) it('opens from the side without stepping aside for a macOS menu bar', () => {
    hub.set({ prefs: { ...hub.state.prefs, peekBehind: true } })
    working()
    move(400, 10, 200)
    move(100, 10, 400)
    expect(hub.state).toMatchObject({ peeking: false, phase: 'expanded' })
  })

  if (process.platform === 'linux') it('uses polling without native mouse forwarding', () => {
    expect(env.forwarding).toBe(false)
    motion(0, 2)
    expect(hub.state.phase).toBe('idle')
    vi.advanceTimersByTime(65)
    expect(hub.state.phase).toBe('expanded')
    move(0, 700)
    expect(hub.state.phase).toBe('idle')
    expect(env.forwarding).toBe(false)
  })

  if (forwardsMoves) describe('forwarded mouse events', () => {
    it('opens on the native mouse event after a long pause without waiting for a timer', () => {
      vi.advanceTimersByTime(60000)
      expect(env.forwarding).toBe(true)
      motion(0, 190)
      motion(0, 130)
      motion(0, 70)
      expect(env.ignoring).toBe(true)
      expect(overlay.window.webContents.send).toHaveBeenCalledExactlyOnceWith('prepare')
      motion(0, 2)
      expect(hub.state.phase).toBe('expanded')
      expect(env.ignoring).toBe(false)
      move(0, 600)
      expect(hub.state.phase).toBe('idle')
      expect(env.forwarding).toBe(true)
      overlay.stop()
      motion(0, 2)
      expect(hub.state.phase).toBe('idle')
    })
    it('reduces polling fully only after forwarded moves and restores timing on approach', () => {
      const cursor = vi.spyOn(overlay, 'cursor')
      vi.advanceTimersByTime(5000)
      expect(cursor.mock.calls.length).toBeGreaterThan(100)
      motion(0, 200)
      motion(0, 650)
      vi.advanceTimersByTime(5000)
      cursor.mockClear()
      vi.advanceTimersByTime(1000)
      expect(cursor.mock.calls.length).toBeLessThanOrEqual(11)
      hub.set({ prefs: { ...hub.state.prefs, hoverDelay: 0.05 } })
      motion(0, 2)
      expect(hub.state.phase).toBe('hover')
      vi.advanceTimersByTime(60)
      expect(hub.state.phase).toBe('expanded')
      expect(env.ignoring).toBe(false)
    })
    it('looks half as often while the cursor moves far away, once native moves arrive, and at the usual rate near the window', () => {
      const cursor = vi.spyOn(overlay, 'cursor')
      const looks = (y: number) => { cursor.mockClear(); for (let i = 0; i < 100; i++) move(i % 7, y, 10); return cursor.mock.calls.length }
      expect(looks(950)).toBeGreaterThan(55)
      motion(0, 200)
      motion(0, 650)
      expect(looks(950)).toBeLessThan(35)
      expect(looks(200)).toBeGreaterThan(55)
      move(0, 950, 100)
      move(0, 4, 33) // From far away to the notch without a single native move.
      expect(hub.state.phase).toBe('expanded')
    })
    it('still detects an entry when native forwarding stops during a long rest', () => {
      motion(0, 650)
      vi.advanceTimersByTime(600000)
      expect(overlay.window.webContents.send).not.toHaveBeenCalled()
      // No native event for this move. The fallback must resume normal timing.
      move(0, 2, 100)
      expect(hub.state.phase).toBe('expanded')
      expect(env.ignoring).toBe(false)
      move(0, 650, 16)
      expect(hub.state.phase).toBe('idle')
      expect(env.ignoring).toBe(true)
    })
    it('keeps the chosen delay and click trigger when cursor events are forwarded', () => {
      hub.set({ prefs: { ...hub.state.prefs, hoverDelay: 0.1 } })
      motion(0, 2)
      vi.advanceTimersByTime(95)
      expect(hub.state.phase).toBe('hover')
      vi.advanceTimersByTime(25)
      expect(hub.state.phase).toBe('expanded')
      move(0, 600)
      hub.set({ prefs: { ...hub.state.prefs, trigger: 'click', hoverDelay: 0 } })
      motion(0, 2)
      vi.advanceTimersByTime(500)
      expect(hub.state.phase).toBe('hover')
    })
    it('handles immediate native exits and cancels a delayed collapse on re-entry between polls', () => {
      motion(0, 4)
      expect(hub.state.phase).toBe('expanded')
      env.cursor = { x: CENTER, y: 650 }
      overlay.window.webContents.emit('before-mouse-event', {}, { type: 'mouseLeave', x: 0, y: 0 })
      expect(hub.state.phase).toBe('idle')
      hub.set({ prefs: { ...hub.state.prefs, collapseDelay: 0.1 } })
      motion(0, 4)
      motion(0, 650)
      vi.advanceTimersByTime(80)
      motion(0, 30)
      vi.advanceTimersByTime(60)
      expect(hub.state.phase).toBe('expanded')
      motion(0, 650)
      vi.advanceTimersByTime(125)
      expect(hub.state.phase).toBe('idle')
    })
  })

  if (mac) describe('macOS menu bar', () => {
    it('continues to step aside on native movement from the menu bar', () => {
      working()
      motion(390, 10)
      motion(100, 10)
      expect(hub.state.peeking).toBe(true)
      expect(env.ignoring).toBe(true)
      move(0, 600, 1050)
      expect(hub.state.peeking).toBe(false)
    })
    it('steps aside when reached along the menu bar, and comes back', () => {
      working()
      move(400, 10, 200); move(150, 10, 400)
      expect(hub.state).toMatchObject({ peeking: true, phase: 'live' })
      expect(env.ignoring).toBe(true)
      move(150, 400, 1100)
      expect(hub.state.peeking).toBe(false)
    })
    it.each([-1, 1])('steps aside from either end, at any speed', side => {
      working()
      for (const step of [6, 40, 160]) {
        move(side * 500, 700, 1500)
        expect(hub.state.peeking).toBe(false)
        for (let x = 500; x > -60; x -= step) move(side * x, 12, 16)
        expect(hub.state).toMatchObject({ peeking: true, phase: 'live' })
        move(-side * 60, 12, 3000) // Still among the menus.
        expect(hub.state.peeking).toBe(true)
      }
    })
    it('does not step aside when that is turned off', () => {
      hub.set({ prefs: { ...hub.state.prefs, peekBehind: false } })
      working()
      move(400, 10, 200); move(150, 10, 400)
      expect(hub.state).toMatchObject({ peeking: false, phase: 'expanded' })
    })
    if (!notch) it('hidden, does not open for someone passing along the top edge', () => {
      move(400, 2, 200); move(20, 2, 400)
      expect(hub.state).toMatchObject({ peeking: true, phase: 'idle' })
      move(20, 400, 1100); move(20, 2, 100)
      expect(hub.state.phase).toBe('expanded')
    })
  })
})
