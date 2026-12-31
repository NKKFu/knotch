import { join } from 'node:path'
import type { UsageWindow } from '@shared/types'
import { readJSON, writeSecure } from '../files'

const ALMOST = 90, AGAIN = 83, MOVED = 90 * 60_000, WOBBLE = 5 * 60_000
/** `level`: 1 once almost used up, 2 once it is, 0 before that or after a recovery. `seen`: the level of the last reading, told or not, and `at` its time. */
interface Told { level: number; seen?: number; resetsAt?: number; at?: number }
export interface LimitAlert { key: string; window: UsageWindow; out: boolean }

export const limitKey = (id: string, { label, group }: UsageWindow): string => JSON.stringify([id, label, group ?? null])

const isKey = (key: unknown): key is string => { try { return Array.isArray(JSON.parse(String(key))) } catch { return false } }

/** Tells once when a window is almost used up and once when it is, also across restarts. A new window starts over. */
export class LimitAlerts {
  private file: string
  private told: Map<string, Told>
  /** `over`: a notice given before no longer holds. */
  constructor(folder: string, now = Date.now(), private over: (key: string) => void = () => {}) {
    this.file = join(folder, 'limit-alerts.json')
    const saved = readJSON<unknown>(this.file, [])
    this.told = new Map(!Array.isArray(saved) ? [] : saved.filter((row): row is [string, Told] => Array.isArray(row) && isKey(row[0]) &&
      typeof row[1]?.level === 'number' && (row[1].resetsAt === undefined || (typeof row[1].resetsAt === 'number' && row[1].resetsAt > now - WOBBLE))))
  }
  /** `id`: the provider or the extra account the reading belongs to. `quiet`: only notes recoveries and new windows, to tell later. */
  check(id: string, windows: UsageWindow[], now = Date.now(), quiet = false): LimitAlert[] {
    const alerts: LimitAlert[] = []
    let changed = false
    for (const window of windows) {
      const { usedPercent: used, resetsAt, readAt: at = now } = window
      if (resetsAt && resetsAt <= now) continue
      const key = limitKey(id, window)
      const level = used >= 100 ? 2 : used >= ALMOST ? 1 : 0
      let row = this.told.get(key)
      // The logs are read again after a restart. What they said before the last reading that counted is old news.
      if (row?.at && at < row.at) continue
      // The time of a reset wobbles between readings, and slides along with some windows. Once it has passed, a later one is a new window.
      const moved = row?.resetsAt ? (resetsAt ?? Infinity) - row.resetsAt : 0, passed = !!row?.resetsAt && row.resetsAt <= now
      if (row && (used < AGAIN || (resetsAt && moved > MOVED) || (passed && moved > WOBBLE))) {
        if (row.level) { this.over(key); changed = true }
        row.level = 0; row.resetsAt = resetsAt
      }
      if (!row) {
        if (!level) continue
        this.told.set(key, row = { level: 0, resetsAt })
      }
      // A lower reading from the CLI is in no log, so it has to outlive a restart, even if the higher one was never told.
      if (level < (row.seen ?? row.level)) changed = true
      // One still in line for the screen would say more than is true now.
      if (level < row.level) this.over(key)
      row.seen = level; row.at = at
      if (resetsAt && resetsAt - (row.resetsAt ?? 0) > 60_000) { row.resetsAt = resetsAt; changed = true }
      if (quiet || level <= row.level) continue
      row.level = level
      alerts.push({ key, window, out: level === 2 })
      changed = true
    }
    if (changed) this.save()
    return alerts
  }
  /** Takes back the notices of `id`, or all of them, except those in `keep`. */
  withdraw(id?: string, keep?: Set<string>): void {
    for (const key of this.told.keys()) if ((id === undefined || (JSON.parse(key) as unknown[])[0] === id) && !keep?.has(key)) this.over(key)
  }
  /** Another login has limits of its own. */
  forget(id: string): void {
    this.withdraw(id)
    let changed = false
    for (const key of this.told.keys()) if ((JSON.parse(key) as unknown[])[0] === id) changed = this.told.delete(key) || changed
    if (changed) this.save()
  }
  private save(): void {
    // Without the file, the worst case is hearing the same thing again after a restart.
    try { writeSecure(this.file, JSON.stringify([...this.told])) } catch (error) { console.error('Could not save limit notices', error) }
  }
}
