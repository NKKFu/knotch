import type { UsageWindow } from './types'

const two = (n: number) => String(n).padStart(2, '0')
/** 1:05, 1:02:03 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}
/** 48s, 3m 05s, 1h 12m */
export function elapsed(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`
  return `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`
}
/** Time until a limit resets: "5d3h", "2h14m", "48m". */
export const untilReset = (w: UsageWindow, now: number): string => timeUntil(w.resetsAt, now)
export function timeUntil(at: number | undefined, now: number): string {
  if (!at || at <= now) return ''
  const minutes = Math.ceil((at - now) / 60000)
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d${Math.floor((minutes % 1440) / 60)}h`
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${two(minutes % 60)}m` : `${minutes}m`
}
const formats = new Map<string, Intl.DateTimeFormat>()
/** Making a formatter costs far more than using one. */
export function dateFormat(language: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  // One without a zone keeps the computer's from when it was made, and people travel.
  const key = `${language} ${JSON.stringify(options)} ${options.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone}`
  let format = formats.get(key)
  if (!format) formats.set(key, format = new Intl.DateTimeFormat(language, options))
  return format
}
/** Minutes between the clocks of a zone and UTC at a given moment, daylight saving included. */
export function zoneOffset(at: number, timeZone: string): number {
  const parts = dateFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at)
  const [y, mo, d, h, m] = (['year', 'month', 'day', 'hour', 'minute'] as const).map(type => Number(parts.find(p => p.type === type)?.value))
  return Math.round((Date.UTC(y!, mo! - 1, d, h, m) - Math.floor(at / 60000) * 60000) / 60000)
}
/** Rounds usage so that left + used always add up to 100. */
export function usagePercent(w: UsageWindow, remaining: boolean): number {
  const used = Math.round(Math.min(100, Math.max(0, w.usedPercent)))
  return remaining ? 100 - used : used
}
/** The color of a limit's bar, from what is left of it as shown on screen. */
export function usageTint(w: UsageWindow, yellow: number, red: number): 'red' | 'yellow' | 'green' {
  const left = usagePercent(w, true)
  return left <= red ? 'red' : left < yellow ? 'yellow' : 'green'
}
/** How long a window lasts, from its label. A month has no fixed length. */
export function windowLength(label: string): number | undefined {
  if (label === 'Weekly') return 7 * 86400000
  const [, n, unit] = /^(\d+) (hour|day)s?$/.exec(label) ?? []
  return n ? Number(n) * (unit === 'day' ? 86400000 : 3600000) : undefined
}
/** When the limit runs out at the average pace so far, if that is before it resets. `readAt`: when the usage was read. */
export function runsOutAt(w: UsageWindow, readAt: number): number | undefined {
  const length = windowLength(w.label)
  if (!length || !w.resetsAt || !(w.usedPercent > 0 && usagePercent(w, false) < 100)) return undefined
  const elapsed = length - (w.resetsAt - readAt)
  // The first minutes say little about the rest of the window.
  if (elapsed < length / 15 || elapsed >= length) return undefined
  const at = readAt + elapsed * (100 - w.usedPercent) / w.usedPercent
  return at < w.resetsAt ? at : undefined
}
/** Codex can report a window a minute short: 299 for five hours, 10079 for a week. */
export function windowLabel(minutes: number): string {
  const hours = Math.max(1, Math.round(minutes / 60)), days = Math.round(hours / 24)
  if (days === 7) return 'Weekly'
  const [n, unit] = hours >= 24 ? [days, 'day'] : [hours, 'hour']
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}
/** The same in the width of a card: "7 d", "5 h". */
export const shortWindow = (label: string) => (label === 'Weekly' ? '7 d' : label.replace(/ (hour|day)s?$/, (_, unit: string) => ` ${unit[0]}`))

export const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
