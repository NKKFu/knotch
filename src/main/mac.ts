import type { BrowserWindow } from 'electron'

/** Joins every space, stays put in "Show Desktop" and Mission Control, is skipped by ⌘`, and may sit over full-screen apps. */
const BEHAVIOR = 1 | 16 | 64 | 256
let apply: ((window: BrowserWindow) => void) | undefined

/**
 * Electron has no option for a window that stays in place when the desktop is shown, so the property is set on the window itself.
 * Koffi is prebuilt. If unavailable, the overlay keeps its ordinary window behavior.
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

/** A Mac can switch off all screens without locking or suspending. */
export async function watchDisplaySleep(change: (asleep: boolean) => void): Promise<() => void> {
  try {
    const { default: koffi } = await import('koffi')
    const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    const online = cg.func('int CGGetOnlineDisplayList(uint32_t, _Out_ uint32_t *, _Out_ uint32_t *)')
    const asleep = cg.func('int CGDisplayIsAsleep(uint32_t)')
    const displays = new Uint32Array(32), count = new Uint32Array(1)
    let timer: NodeJS.Timeout
    const check = () => {
      const ok = online(displays.length, displays, count) === 0
      const sleeping = ok && !!count[0] && displays.subarray(0, count[0]).every(id => !!asleep(id))
      change(sleeping)
      timer = setTimeout(check, sleeping ? 500 : 5000)
    }
    timer = setTimeout(check, 5000)
    return () => clearTimeout(timer)
  } catch { return () => {} }
}
