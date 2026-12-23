import type { BrowserWindow } from 'electron'

/** Joins every space, stays put in "Show Desktop" and Mission Control, is skipped by ⌘`, and may sit over full-screen apps. */
const BEHAVIOR = 1 | 16 | 64 | 256
let apply: ((window: BrowserWindow) => void) | undefined

/**
 * Electron has no option for a window that stays in place when the desktop is shown, so the property is set on the window itself.
 * `koffi` is a prebuilt library: nothing is compiled. Without it, everything else works the same.
 */
export async function keepInPlace(window: BrowserWindow): Promise<void> {
  if (process.platform !== 'darwin') return
  try {
    if (!apply) {
      const { default: koffi } = await import('koffi')
      const objc = koffi.load('/usr/lib/libobjc.A.dylib')
      const selector = objc.func('void *sel_registerName(const char *)')
      const get = objc.func('objc_msgSend', 'void *', ['void *', 'void *']), set = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'uint64_t'])
      apply = w => { const native: unknown = get(w.getNativeWindowHandle().readBigUInt64LE(), selector('window')); if (native) set(native, selector('setCollectionBehavior:'), BEHAVIOR) }
    }
    if (!window.isDestroyed()) apply(window)
  } catch (error) { console.error('The window will move when the desktop is shown:', (error as Error).message) }
}
