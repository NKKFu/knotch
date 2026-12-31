import type { AgentStatus, Prefs, SoundName } from './types'

export function notchBackground(prefs: Prefs, open: boolean): string {
  return (open && prefs.separateNotchColors ? prefs.openNotchColor : null) ?? prefs.notchColor
}

export const NOTCH_TINTS = { blue: '#5c9cff', purple: '#b37aff', yellow: '#ffc93d', green: '#4adb82', red: '#ff615c', orange: '#ff9e45' } as const
export const TINT = {
  blue: 'var(--color-blue)', purple: 'var(--notch-purple)', yellow: 'var(--color-yellow)', green: 'var(--color-green)', red: 'var(--color-red)', orange: 'var(--notch-orange)'
} as const
export const STATUS_TINT: Record<AgentStatus, string> = { idle: 'var(--color-tertiary)', processing: TINT.purple, working: TINT.blue, background: TINT.yellow, waiting: TINT.yellow, done: TINT.green, error: TINT.red }
/** The states with a ring that turns. It is an image, which knows none of the page's variables. */
export const RING_TINT: Partial<Record<AgentStatus, string>> = { processing: NOTCH_TINTS.purple, working: NOTCH_TINTS.blue, background: NOTCH_TINTS.yellow }
export const STATUS_TITLE: Record<AgentStatus, string> = { idle: 'Idle', processing: 'Processing', working: 'Working', background: 'Running in the background', waiting: 'Waiting for you', done: 'Done', error: 'Error' }
export const NOTICE_TINT: Record<SoundName, string> = { done: TINT.green, waiting: TINT.yellow, error: TINT.red }

type RGB = [number, number, number]
const rgb = (hex: string): RGB => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)) as RGB
const hex = (rgb: RGB): string => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('')
const mix = (from: RGB, to: RGB, amount: number): RGB => from.map((v, i) => Math.round(v + (to[i]! - v) * amount)) as RGB
const linear = (v: number) => v <= 10.31475 ? v / (255 * 12.92) : ((v / 255 + 0.055) / 1.055) ** 2.4
const luminance = ([r, g, b]: RGB) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

const foregroundOf = (base: RGB): RGB => ratio(0, luminance(base)) >= ratio(1, luminance(base)) ? [0, 0, 0] : [255, 255, 255]
/** Keeps the requested tint when it has enough contrast for small overlay text, on the panel, on its cards and on a button inside one. */
export function readableTint(tint: string, background: string): string {
  const source = rgb(tint), base = rgb(background), foreground = foregroundOf(base), surfaces = [base, mix(base, foreground, 0.18)].map(luminance)
  const contrast = (color: RGB) => Math.min(...surfaces.map(surface => ratio(luminance(color), surface)))
  // On a middle gray not even black or white has that much.
  const wanted = Math.min(4.5, contrast(foreground))
  if (contrast(source) >= wanted) return tint
  let low = 0, high = 100
  while (high - low > 1) {
    const step = (low + high) >>> 1
    if (contrast(mix(source, foreground, step / 100)) >= wanted) high = step
    else low = step
  }
  return hex(mix(source, foreground, high / 100))
}

export function notchTextColors(background: string) {
  const base = rgb(background), foreground = foregroundOf(base)
  return {
    secondary: readableTint(hex(mix(base, foreground, 0.76)), background),
    tertiary: readableTint(hex(mix(base, foreground, 0.54)), background)
  }
}
