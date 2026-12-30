import type { BrowserWindow } from 'electron'

/** Joins every space, stays put in "Show Desktop" and Mission Control, is skipped by ⌘`, and may sit over full-screen apps. */
const BEHAVIOR = 1 | 16 | 64 | 256
type Hand = 'pointingHandCursor' | 'openHandCursor' | 'closedHandCursor'
let updateHand: ((hand?: Hand) => void) | undefined

// AppKit can leave Chromium's CSS cursor pending until a non-key panel is clicked.
export function panelCursor(hand?: Hand): void { updateHand?.(hand) }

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
      const setBool = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'bool'])
      apply = w => {
        const native: unknown = get(w.getNativeWindowHandle().readBigUInt64LE(), selector('window'))
        if (!native) return
        set(native, selector('setCollectionBehavior:'), BEHAVIOR)
        setBool(native, selector('setAcceptsMouseMovedEvents:'), true)
      }
      const cursorClass = objc.func('void *objc_getClass(const char *)')('NSCursor')
      const send = objc.func('objc_msgSend', 'void', ['void *', 'void *'])
      const current = selector('currentCursor'), install = selector('set')
      const cursors = {
        pointingHandCursor: get(cursorClass, selector('pointingHandCursor')),
        openHandCursor: get(cursorClass, selector('openHandCursor')),
        closedHandCursor: get(cursorClass, selector('closedHandCursor'))
      }
      // NSCursor.set alone updates the process-local cursor but WindowServer
      // ignores it for inactive apps. Scope this optional, private connection
      // property to the time the pointer is over a Knotch hand target.
      let backgroundCursor: ((on: boolean) => void) | undefined
      try {
        const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
        const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        const connection = cg.func('int CGSMainConnectionID()')()
        const property = cg.func('int CGSSetConnectionProperty(int, int, void *, void *)')
        const yes = koffi.decode(cf.symbol('kCFBooleanTrue', 'void *'), 'void *')
        const no = koffi.decode(cf.symbol('kCFBooleanFalse', 'void *'), 'void *')
        const createString = cf.func('void *CFStringCreateWithCString(void *, const char *, uint32_t)')
        const key = createString(null, 'SetsCursorInBackground', 0x08000100) // UTF-8, retained for the app lifetime
        if (connection && key && yes && no) backgroundCursor = on => { property(connection, connection, key, on ? yes : no) }
      } catch { /* Older or restricted systems retain the ordinary AppKit cursor. */ }
      let owned: unknown
      updateHand = hand => {
        if (!hand && !owned) return
        const active: unknown = get(cursorClass, current)
        if (hand) {
          const next: unknown = cursors[hand]
          if (next && !owned) backgroundCursor?.(true)
          if (next && (next !== owned || active !== next)) send(next, install)
          owned = next
        } else {
          // Leave text, resize and other cursors selected by the renderer alone.
          if (active === owned) send(get(cursorClass, selector('arrowCursor')), install)
          backgroundCursor?.(false)
          owned = undefined
        }
      }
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
