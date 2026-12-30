import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import { Keyboard } from '../src/main/keyboard'

const PANEL = 7, EDITOR = 40, BROWSER = 41, platform = process.platform
afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }) })

function desktop(os: string) {
  Object.defineProperty(process, 'platform', { value: os })
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(BigInt(PANEL))
  const state = { holder: EDITOR, given: [] as number[], focusable: false, taskbar: false, gone: false }
  const window = {
    getNativeWindowHandle: () => handle, isDestroyed: () => state.gone, focus() {}, setSkipTaskbar(skip: boolean) { state.taskbar = !skip },
    // As Electron does on Windows: a button in the taskbar comes along, and refusing the keyboard moves on to any other window.
    setFocusable(on: boolean) { state.focusable = on; if (os === 'win32') { state.taskbar = on; if (!on) state.holder = 99 } }
  }
  const system = { holder: () => state.holder, give: (to: number) => { state.holder = to; state.given.push(to) } }
  return { state, keyboard: new Keyboard(window as unknown as BrowserWindow, async () => system) }
}

describe.each(['linux', 'win32'])('typing in the panel on %s', os => {
  it('borrows the keyboard and gives it back to the app that had it', async () => {
    const { state, keyboard } = desktop(os)
    await keyboard.borrow(true)
    expect(state).toMatchObject({ holder: PANEL, focusable: true, taskbar: false })
    await keyboard.borrow(true)
    await keyboard.borrow(false)
    expect(state).toMatchObject({ holder: EDITOR, focusable: false, taskbar: false })
  })
  it('leaves it with another app that was clicked meanwhile', async () => {
    const { state, keyboard } = desktop(os)
    await keyboard.borrow(true)
    state.holder = BROWSER
    await keyboard.borrow(false)
    expect(state).toMatchObject({ holder: BROWSER, focusable: false })
    // The next time, it goes back to that one.
    await keyboard.borrow(true)
    await keyboard.borrow(false)
    expect(state.holder).toBe(BROWSER)
  })
  it('goes by the last request, and does nothing without one or without a window', async () => {
    const { state, keyboard } = desktop(os)
    await keyboard.borrow(false)
    await Promise.all([keyboard.borrow(true), keyboard.borrow(false)])
    expect(state).toMatchObject({ holder: EDITOR, given: [] })
    await Promise.all([keyboard.borrow(true), keyboard.borrow(false), keyboard.borrow(true)])
    expect(state.holder).toBe(PANEL)
    state.gone = true
    await keyboard.borrow(false)
    expect(state.given).toEqual([PANEL])
  })
})
it('leaves macOS alone, where the panel takes the keyboard by itself', async () => {
  const { state, keyboard } = desktop('darwin')
  await keyboard.borrow(true)
  expect(state).toMatchObject({ holder: EDITOR, given: [] })
})
it('is asked for by every text field of the panel', () => {
  const code = readFileSync(join(import.meta.dirname, '../src/renderer/widgets/Widgets.tsx'), 'utf8')
  expect([...code.matchAll(/<input (?!type="range")(\S+)/g)].map(m => m[1])).toEqual(['{...props}'])
})
