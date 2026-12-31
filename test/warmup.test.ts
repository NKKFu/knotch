import { beforeEach, expect, it, vi } from 'vitest'
import { PROVIDERS, type Snapshot, type StatePatch } from '../src/shared/types'
import { defaults } from '../src/shared/defaults'
import { emptyWidgets } from '../src/shared/widgets'

// Half a second between looks at the panel is 10 ms here.
vi.mock('node:timers/promises', () => ({ setTimeout: (ms: number) => new Promise(resolve => setTimeout(resolve, ms / 50)) }))
const page = { panel: true, image: true, delay: 0, script: () => {} }
const windows: { options: Record<string, unknown>; destroyed: boolean; sent: StatePatch[]; webContents: unknown }[] = []
vi.mock('electron', () => {
  class BrowserWindow {
    destroyed = false; sent: StatePatch[] = []
    webContents = { send: (_: string, patch: StatePatch) => this.sent.push(patch), executeJavaScript: async () => { page.script(); if (page.delay) await new Promise(resolve => setTimeout(resolve, page.delay)); return page.panel }, sendInputEvent: () => {} }
    constructor(public options: Record<string, unknown>) { windows.push(this) }
    setIgnoreMouseEvents = () => {}; showInactive = () => {}; getBounds = () => ({ x: 0, y: 0, width: 800, height: 900 })
    isDestroyed = () => this.destroyed; destroy = () => { this.destroyed = true }
  }
  const image = { toJPEG: () => Buffer.from('jpeg'), toDataURL: () => 'data:image/png;base64,' }
  return { BrowserWindow, nativeImage: { createFromBitmap: () => { if (!page.image) throw new Error('no image'); return image } } }
})
const { WarmUp } = await import('../src/main/warmup')

const state = {
  platform: 'darwin', phase: 'idle', prefs: defaults('darwin'), metrics: { notch: { width: 185, height: 32 }, physical: true }, notice: null,
  agents: { sessions: [{ id: 'claude:1', title: 'Private title', cwd: '/private/project' }], pending: [{ id: 'p', detail: 'private command' }], history: [{ project: 'Private past' }] },
  widgets: { ...emptyWidgets(), clips: [{ id: 1, text: 'private clip', at: 0 }], terminal: { output: 'private output', running: true, recent: [] } }
} as unknown as Snapshot
const now = () => state, bounds = () => ({ x: 0, y: 0, width: 800, height: 900 })
beforeEach(() => { windows.length = 0; Object.assign(page, { panel: true, image: true, delay: 0, script: () => {} }) })

it('goes through the panel unseen, with sample content only, and leaves nothing behind', async () => {
  const warmUp = new WarmUp()
  let own: unknown, stranger: unknown
  expect(await warmUp.run(now, bounds, async window => { own = warmUp.answer(window.webContents); stranger = warmUp.answer({} as never) }, () => false)).toBe(true)
  const [window] = windows
  expect(windows).toHaveLength(1)
  expect(window!.options).toMatchObject({ show: false, focusable: false })
  expect(window!.destroyed).toBe(true)
  expect(own).toMatchObject({ phase: 'live', prefs: state.prefs, agents: { tools: PROVIDERS } })
  expect(stranger).toBeUndefined()
  expect(JSON.stringify([own, window!.sent])).not.toMatch(/private/i)
  const seen = new Set(window!.sent.map(p => p.widgets?.tab).filter(Boolean))
  expect([...seen].sort()).toEqual([...state.prefs.tabs].sort())
  expect(window!.sent.at(-1)).toMatchObject({ phase: 'live', notice: null })
  // Home is customized on Home, and each part leaves the panel closed for the next one.
  const { tab } = window!.sent.reduce<{ tab?: string; phase?: string }>((now, p) => {
    const next = { tab: p.widgets?.tab ?? now.tab, phase: p.phase ?? now.phase }
    if (p.editingHome) expect(next).toEqual({ tab: 'home', phase: 'expanded' })
    return next
  }, {})
  expect(tab).toBe(state.prefs.tabs[0])
  expect(window!.sent.some(p => p.editingHome)).toBe(true)
  // Its page asks once, when it loads.
  expect(warmUp.answer(window!.webContents as never)).toBeUndefined()
})
it('holds while the real panel is open, gives way when it opens and goes on later', async () => {
  let open = true, pages = 0
  const warmUp = new WarmUp(), done = warmUp.run(now, bounds, async () => { if (++pages === 1) { open = true; warmUp.pause(); setTimeout(() => { open = false }, 50) } }, () => open)
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(windows).toHaveLength(0)
  open = false
  expect(await done).toBe(true)
  expect(windows.map(w => [w.destroyed, w.sent.length > 0])).toEqual([[true, false], [true, true]])
})
it('keeps what it has done when the panel opens again and again', async () => {
  let steps = 0, all = 0
  page.script = () => { all++ }
  await new WarmUp().run(now, bounds, async () => {}, () => false)
  const whole = all, warmUp = new WarmUp()
  all = 0; windows.length = 0
  page.script = () => { all++; if (++steps === 25) { steps = 0; warmUp.pause() } }
  expect(await warmUp.run(now, bounds, async () => {}, () => false)).toBe(true)
  expect(windows.length).toBeGreaterThan(3)
  expect(windows.every(w => w.destroyed)).toBe(true)
  expect(all).toBeLessThan(whole * 3)
})
it('waits longer when the panel is in constant use', async () => {
  // Used again right after each page loads, for a while.
  const warmUp = new WarmUp(), stop = Date.now() + 1200
  let timer: NodeJS.Timeout | undefined
  page.script = () => { if (Date.now() < stop && !timer) timer = setTimeout(() => { timer = undefined; warmUp.pause() }, 0) }
  page.delay = 5
  expect(await warmUp.run(now, bounds, async () => {}, () => false)).toBe(true)
  // Always waiting 50 ms, it would load about twenty.
  expect(windows.length).toBeLessThan(12)
})
it('starts over when other tabs are chosen halfway', async () => {
  const warmUp = new WarmUp()
  let prefs = state.prefs, steps = 0
  page.script = () => { if (++steps === 40) { prefs = { ...prefs, agentsOnly: true }; warmUp.pause() } }
  expect(await warmUp.run(() => ({ ...state, prefs }), bounds, async () => {}, () => false)).toBe(true)
  expect(windows).toHaveLength(2)
  expect(windows[1]!.sent.some(p => p.notice)).toBe(true)
  expect(windows[1]!.sent.some(p => p.widgets?.system)).toBe(true)
})
it('starts over the wait when the panel opens and closes between two looks', async () => {
  const warmUp = new WarmUp()
  warmUp.pause()
  const done = warmUp.run(now, bounds, async () => {}, () => false), started = Date.now()
  setTimeout(() => warmUp.pause(), 25)
  while (!windows.length) await new Promise(resolve => setTimeout(resolve, 1))
  expect(Date.now() - started).toBeGreaterThanOrEqual(60)
  expect(await done).toBe(true)
})
it('tries again next time if it fails, and leaves no window', async () => {
  expect(await new WarmUp().run(now, bounds, async () => { throw new Error('no page') }, () => false)).toBe(false)
  page.panel = false
  expect(await new WarmUp().run(now, bounds, async () => {}, () => false)).toBe(false)
  expect(windows.map(w => w.destroyed)).toEqual([true, true])
  page.image = false
  expect(await new WarmUp().run(now, bounds, async () => {}, () => false)).toBe(false)
  expect(windows.every(w => w.destroyed)).toBe(true)
})
