/** The Mac's clipboard as the system describes it: a number that changes with every copy, and whether a password manager marked it. */
export interface Pasteboard { count(): number; concealed(): boolean }

let opened: Promise<Pasteboard | null> | undefined

/** Koffi is prebuilt. Without it nothing can tell a password apart, so the history keeps nothing. */
export function pasteboard(): Promise<Pasteboard | null> {
  return opened ??= open().catch(error => { console.error('The clipboard history is paused:', (error as Error).message); return null })
}

async function open(): Promise<Pasteboard> {
  const { default: koffi } = await import('koffi')
  koffi.load('/System/Library/Frameworks/AppKit.framework/AppKit')
  const objc = koffi.load('/usr/lib/libobjc.A.dylib')
  const selector = objc.func('void *sel_registerName(const char *)'), named = objc.func('void *objc_getClass(const char *)')
  const get = objc.func('objc_msgSend', 'void *', ['void *', 'void *']), number = objc.func('objc_msgSend', 'int64_t', ['void *', 'void *'])
  const text = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'const char *']), has = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *'])
  const push = objc.func('void *objc_autoreleasePoolPush()'), pop = objc.func('void objc_autoreleasePoolPop(void *)')
  const pooled = <T>(run: () => T): T => { const pool: unknown = push(); try { return run() } finally { pop(pool) } }
  // The shared clipboard and these strings last as long as the app.
  const board: unknown = get(named('NSPasteboard'), selector('generalPasteboard'))
  const marks: unknown[] = ['org.nspasteboard.ConcealedType', 'org.nspasteboard.TransientType'].map(type => get(text(named('NSString'), selector('stringWithUTF8String:'), type), selector('retain')))
  if (!board) throw new Error('No clipboard')
  const changeCount = selector('changeCount'), types = selector('types'), contains = selector('containsObject:')
  return {
    count: () => Number(number(board, changeCount)),
    // An empty or unreadable clipboard has nothing worth keeping either.
    concealed: () => pooled(() => { const list: unknown = get(board, types); return !list || marks.some(mark => has(list, contains, mark)) })
  }
}
