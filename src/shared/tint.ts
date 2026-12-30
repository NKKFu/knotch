import type { AgentStatus, Prefs, SoundName } from './types'

export function notchBackground(prefs: Prefs, open: boolean): string {
  return (open && prefs.separateNotchColors ? prefs.openNotchColor : null) ?? prefs.notchColor
}

export const NOTCH_TINTS = { blue: '#5c9cff', purple: '#b37aff', yellow: '#ffc93d', green: '#4adb82', red: '#ff615c', orange: '#ff9e45' } as const
export const TINT = {
  blue: 'var(--color-blue)', purple: 'var(--notch-purple)', yellow: 'var(--color-yellow)', green: 'var(--color-green)', red: 'var(--color-red)', orange: 'var(--notch-orange)'
} as const
export const STATUS_TINT: Record<AgentStatus, string> = { idle: 'var(--color-tertiary)', processing: TINT.purple, working: TINT.blue, background: TINT.yellow, waiting: TINT.yellow, done: TINT.green, error: TINT.red }
export const STATUS_TITLE: Record<AgentStatus, string> = { idle: 'Idle', processing: 'Processing', working: 'Working', background: 'Running in the background', waiting: 'Waiting for you', done: 'Done', error: 'Error' }
export const NOTICE_TINT: Record<SoundName, string> = { done: TINT.green, waiting: TINT.yellow, error: TINT.red }

type RGB = [number, number, number]
const rgb = (hex: string): RGB => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)) as RGB
const hex = (rgb: RGB): string => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('')
const mix = (from: RGB, to: RGB, amount: number): RGB => from.map((v, i) => Math.round(v + (to[i]! - v) * amount)) as RGB
const linear = (v: number) => v <= 10.31475 ? v / (255 * 12.92) : ((v / 255 + 0.055) / 1.055) ** 2.4
const luminance = ([r, g, b]: RGB) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/** Keeps the requested tint when it has enough contrast for small overlay text. */
export function readableTint(tint: string, background: string): string {
  const source = rgb(tint), base = luminance(rgb(background))
  if (ratio(luminance(source), base) >= 4.5) return tint
  const foreground = ratio(0, base) >= ratio(1, base) ? rgb('#000000') : rgb('#ffffff')
  let low = 0, high = 100
  while (high - low > 1) {
    const step = (low + high) >>> 1
    if (ratio(luminance(mix(source, foreground, step / 100)), base) >= 4.5) high = step
    else low = step
  }
  return hex(mix(source, foreground, high / 100))
}

export function notchTextColors(background: string) {
  const base = rgb(background), light = luminance(base), foreground = ratio(0, light) >= ratio(1, light) ? rgb('#000000') : rgb('#ffffff')
  return {
    secondary: readableTint(hex(mix(base, foreground, 0.7)), background),
    tertiary: readableTint(hex(mix(base, foreground, 0.48)), background)
  }
}
