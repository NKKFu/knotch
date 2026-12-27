import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Atomic write, readable only by the user. */
export function writeSecure(path: string, text: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const staged = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(staged, text, { mode })
    renameSync(staged, path)
  } catch (error) { rmSync(staged, { force: true }); throw error }
}
export function readJSON<T>(path: string, fallback: T): T {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T } catch { return fallback }
}
