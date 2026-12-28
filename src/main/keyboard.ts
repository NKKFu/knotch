import type { BrowserWindow } from 'electron'

/** The window that has the keyboard, by its number in the system, and a way to hand it to another. */
interface System { holder(): number; give(window: number): void }
let system: Promise<System | null> | undefined

const load = () => system ??= open().catch((error: Error) => { console.error('Typing in the panel is unavailable:', error.message); return null })
async function open(): Promise<System | null> {
  const { default: koffi } = await import('koffi')
  if (process.platform === 'win32') {
    const user = koffi.load('user32.dll'), front = user.func('__stdcall', 'GetForegroundWindow', 'intptr_t', []), raise = user.func('__stdcall', 'SetForegroundWindow', 'int', ['intptr_t'])
    return { holder: () => Number(front()), give: window => { raise(window) } }
  }
  // Not libX11: there, a window that has just closed would be an error that ends the app.
  const xcb = koffi.load('libxcb.so.1'), cookie = koffi.struct({ sequence: 'unsigned int' })
  const reply = koffi.struct({ type: 'uint8_t', revertTo: 'uint8_t', sequence: 'uint16_t', length: 'uint32_t', focus: 'uint32_t' })
  const connect = xcb.func('xcb_connect', 'void *', ['str', 'void *']), broken = xcb.func('xcb_connection_has_error', 'int', ['void *']), disconnect = xcb.func('xcb_disconnect', 'void', ['void *'])
  const ask = xcb.func('xcb_get_input_focus', cookie, ['void *']), answer = xcb.func('xcb_get_input_focus_reply', 'void *', ['void *', cookie, 'void *'])
  const set = xcb.func('xcb_set_input_focus', cookie, ['void *', 'uint8_t', 'uint32_t', 'uint32_t'])
  const focus = (connection: unknown): number => {
    const found: unknown = answer(connection, ask(connection), null)
    if (!found) return 0
    try { return (koffi.decode(found, reply) as { focus: number }).focus } finally { koffi.free(found) }
  }
  const using = <T,>(action: (connection: unknown) => T, otherwise: T): T => {
    const connection: unknown = connect(null, null)
    try { return broken(connection) ? otherwise : action(connection) } finally { disconnect(connection) }
  }
  return {
    holder: () => using(focus, 0),
    // Reading it back waits for the server to be done. If the window closes, the keyboard goes back to the desktop (1).
    give: window => using(connection => { set(connection, 1, window, 0); focus(connection) }, undefined)
  }
}

/**
 * Outside macOS the panel never takes the keyboard from the app in front, not even when clicked.
 * A text field borrows it, and gives it back to that app afterwards.
 */
export class Keyboard {
  private wanted = false
  /** Who had it before. */
  private owner?: number
  constructor(private window: BrowserWindow, private system: () => Promise<System | null> = load) {}

  private get own(): number { const handle = this.window.getNativeWindowHandle(); return handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE() }

  async borrow(on: boolean): Promise<void> {
    if (process.platform === 'darwin' || (!on && !this.wanted)) return
    this.wanted = on
    const system = await this.system()
    if (!system || this.wanted !== on || this.window.isDestroyed()) return
    const holder = system.holder(), { own } = this
    if (on) {
      if (holder === own) return
      this.owner = holder
      this.window.setFocusable(true)
      // On Windows, a window that can have the keyboard gets a button in the taskbar.
      this.window.setSkipTaskbar(true)
      this.window.focus()
      system.give(own)
    } else if (this.owner !== undefined) {
      const { owner } = this
      this.owner = undefined
      this.window.setFocusable(false)
      // Another app may have been clicked meanwhile. Windows would still move on to the next window in line.
      if (holder === own) system.give(owner)
      else if (process.platform === 'win32') system.give(holder)
    }
  }
}
