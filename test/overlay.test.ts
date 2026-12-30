import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeHub } from './helpers'
import { EventEmitter } from 'node:events'

const env = vi.hoisted(() => ({ cursor: { x: 0, y: 500 }, ignoring: true, forwarding: false, bounds: { x: 0, y: 0, width: 0, height: 0 } }))
vi.mock('electron', () => ({
  screen: {
    on() {}, getCursorScreenPoint: () => env.cursor, getPrimaryDisplay: () => display, getAllDisplays: () => [display]
  },
  BrowserWindow: class {
    webContents = Object.assign(new EventEmitter(), { send: vi.fn() })
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} showInactive() {} isDestroyed() { return false }
    setIgnoreMouseEvents(on: boolean, options?: { forward: boolean }) { env.ignoring = on; env.forwarding = !!options?.forward }
    setBounds(b: typeof env.bounds) { env.bounds = b }
    getBounds() { return env.bounds }
  }
}))
// The notch comes from KNOTCH_NOTCH here; asking macOS each time would only be slow.
vi.mock('node:child_process', () => ({ execFile: (_: string, _args: string[], _options: object, done: (e: null, out: string) => void) => done(null, '[]') }))
vi.mock('../src/main/mac', () => ({ keepInPlace: async () => {} }))
const display = { id: 1, internal: true, bounds: { x: 100, y: 0, width: 1512, height: 982 }, workArea: { x: 100, y: 33, width: 1512, height: 900 } }
const CENTER = 100 + 1512 / 2

const mac = process.platform === 'darwin'
const forwardsMoves = mac || process.platform === 'win32'

describe.each(mac ? ['185x32', ''] : [''])('the cursor (notch %j)', notch => {
  let hub: ReturnType<typeof fakeHub>, overlay: import('../src/main/overlay').Overlay
  const move = (dx: number, y: number, ms = 50) => { env.cursor = { x: CENTER + dx, y }; vi.advanceTimersByTime(ms) }
  const motion = (dx: number, y: number) => {
    env.cursor = { x: CENTER + dx, y }
    overlay.window.webContents.emit('before-mouse-event', {}, { type: 'mouseMove', x: env.bounds.width / 2 + dx, y })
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
    vi.advanceTimersByTime(6000)
    move(0, 160)
    expect(hint).toHaveBeenCalledTimes(1)
    move(0, 600)
    vi.advanceTimersByTime(6000)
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
