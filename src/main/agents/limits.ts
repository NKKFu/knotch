import { join } from 'node:path'
import type { UsageWindow } from '@shared/types'
import { readJSON, writeSecure } from '../files'

const ALMOST = 90, AGAIN = 83, MOVED = 90 * 60_000
/** `level`: 1 once almost used up, 2 once it is. */
interface Told { level: number; resetsAt?: number }
export interface LimitAlert { key: string; window: UsageWindow; out: boolean }

/** Tells once when a window is almost used up and once when it is, also across restarts. A new window starts over. */
export class LimitAlerts {
  private file: string
  private told: Map<string, Told>
  constructor(folder: string, now = Date.now()) {
    this.file = join(folder, 'limit-alerts.json')
    const saved = readJSON<unknown>(this.file, [])
    this.told = new Map(!Array.isArray(saved) ? [] : saved.filter((row): row is [string, Told] => Array.isArray(row) && typeof row[0] === 'string' &&
      typeof row[1]?.level === 'number' && (row[1].resetsAt === undefined || (typeof row[1].resetsAt === 'number' && row[1].resetsAt > now))))
  }
  /** `id`: the provider or the extra account the reading belongs to. */
  check(id: string, windows: UsageWindow[], now = Date.now()): LimitAlert[] {
    const alerts: LimitAlert[] = []
    let changed = false
    for (const window of windows) {
      const { label, group, usedPercent: used, resetsAt } = window
      if (resetsAt && resetsAt <= now) continue
      const key = JSON.stringify([id, label, group ?? null])
      let last = this.told.get(key)
      // The time of a reset wobbles between readings, and slides along with some windows.
      if (last && (used < AGAIN || (resetsAt && last.resetsAt && resetsAt - last.resetsAt > MOVED))) { this.told.delete(key); last = undefined; changed = true }
      const level = used >= 100 ? 2 : used >= ALMOST ? 1 : 0
      if (level > (last?.level ?? 0)) {
        this.told.set(key, { level, resetsAt })
        alerts.push({ key, window, out: level === 2 })
        changed = true
      } else if (last && resetsAt && resetsAt > (last.resetsAt ?? 0)) last.resetsAt = resetsAt
    }
    if (changed) this.save()
    return alerts
  }
  /** Another login has limits of its own. */
  forget(id: string): void {
    let changed = false
    for (const key of this.told.keys()) if ((JSON.parse(key) as unknown[])[0] === id) changed = this.told.delete(key) || changed
    if (changed) this.save()
  }
  private save(): void {
    // Without the file, the worst case is hearing the same thing again after a restart.
    try { writeSecure(this.file, JSON.stringify([...this.told])) } catch (error) { console.error('Could not save limit notices', error) }
  }
}
