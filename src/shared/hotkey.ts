/** The preferences that hold a shortcut. */
export const HOTKEYS = ['hotkey', 'hotkeyWaiting', 'hotkeyAgents', 'hotkeyPlayPause', 'hotkeyClipboard', 'hotkeyFiles'] as const

const NAMED: Record<string, string> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Space: 'Space', Enter: 'Return', Tab: 'Tab' }

/**
 * The keys pressed, as Electron writes them; null while they do not make a shortcut.
 * It takes the keys from every app: a letter alone, or with Shift, could no longer be typed. F1 to F24 can go alone.
 */
export function acceleratorOf(e: { code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, mac: boolean): string | null {
  const special = /^F\d+$/.test(e.code), key = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1] ?? (special ? e.code : NAMED[e.code])
  if (!key || (!special && !e.metaKey && !e.ctrlKey && !e.altKey)) return null
  return [e.metaKey && (mac ? 'Command' : 'Super'), e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+')
}
