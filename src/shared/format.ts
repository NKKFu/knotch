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
export function untilReset(w: UsageWindow, now: number): string {
  if (!w.resetsAt || w.resetsAt <= now) return ''
  const minutes = Math.ceil((w.resetsAt - now) / 60000)
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d${Math.floor((minutes % 1440) / 60)}h`
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${two(minutes % 60)}m` : `${minutes}m`
}
/** Rounds usage so that left + used always add up to 100. */
export function usagePercent(w: UsageWindow, remaining: boolean): number {
  const used = Math.round(Math.min(100, Math.max(0, w.usedPercent)))
  return remaining ? 100 - used : used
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
