import { execFile } from 'node:child_process'
import { screen, type Display } from 'electron'
import { metricsFrom } from '@shared/geometry'
import type { DisplayInfo, Metrics } from '@shared/types'

/** macOS reports the exact notch to its own scripting tool, so no compiled helper is needed. */
const SCRIPT = `ObjC.import('AppKit');
const out = [], all = $.NSScreen.screens;
for (let i = 0; i < all.count; i++) {
  const s = all.objectAtIndex(i), l = s.auxiliaryTopLeftArea, r = s.auxiliaryTopRightArea;
  out.push({ id: String(ObjC.unwrap(s.deviceDescription.objectForKey('NSScreenNumber'))), height: s.safeAreaInsets.top,
    width: r.origin.x - (l.origin.x + l.size.width) });
}
JSON.stringify(out)`

type Notch = { width: number; height: number }
let notches = new Map<string, Notch>()

export function readNotches(): Promise<void> {
  if (process.platform !== 'darwin' || simulated()) return Promise.resolve()
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], { timeout: 5000 }, (error, stdout) => {
      if (!error) {
        try {
          const list = JSON.parse(stdout) as (Notch & { id: string })[]
          notches = new Map(list.filter(n => n.height > 0 && n.width > 0).map(n => [n.id, { width: n.width, height: n.height }]))
        } catch { /* Keeps the last known measures. */ }
      }
      resolve()
    })
  })
}

/** `KNOTCH_NOTCH=185x32` simulates a physical notch on any screen, for development. */
function simulated(): Notch | null {
  const match = /^(\d+)x(\d+)$/.exec(process.env['KNOTCH_NOTCH'] ?? '')
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

export function metricsOf(display: Display): Metrics {
  let notch = simulated() ?? notches.get(String(display.id)) ?? null
  const bar = display.workArea.y - display.bounds.y
  // Fallback if macOS did not answer: only screens with a notch have a menu bar this tall.
  if (!notch && process.platform === 'darwin' && display.internal && bar >= 32) notch = { width: Math.round(display.bounds.width * 0.123), height: bar - 1 }
  return { ...metricsFrom(notch, bar), screen: display.bounds.height }
}

export function chooseDisplay(preference: string): Display {
  const all = screen.getAllDisplays()
  if (preference === 'builtIn') {
    const builtIn = all.find(d => notches.has(String(d.id))) ?? all.find(d => d.internal)
    if (builtIn) return builtIn
  }
  return all.find(d => String(d.id) === preference) ?? screen.getPrimaryDisplay()
}

export function listDisplays(): DisplayInfo[] {
  return screen.getAllDisplays().map((d, i) => ({ id: String(d.id), label: `${d.label || `Display ${i + 1}`} (${d.bounds.width} × ${d.bounds.height})` }))
}
