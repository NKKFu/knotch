import { existsSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

export type Row = Record<string, unknown>
/** Read-only query to another tool's SQLite database. `null` when it cannot be read. */
export function rows(path: string, sql: string, ...values: (string | number)[]): Row[] | null {
  if (!existsSync(path)) return null
  const url = pathToFileURL(path)
  // Without the -wal file nobody is writing, and only then is immutable mode safe.
  url.search = existsSync(path + '-wal') ? '?mode=ro' : '?mode=ro&immutable=1'
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(url, { readOnly: true, timeout: 200 })
    return db.prepare(sql).all(...values) as Row[]
  } catch { return null } finally { db?.close() }
}
/** Changes whenever one of the files does. */
export function fileStat(path: string) {
  try { return statSync(path, { throwIfNoEntry: false }) } catch { return undefined }
}
export const stampOf = (...paths: string[]) => paths.map(p => { const s = fileStat(p); return s ? `${s.size}:${s.mtimeMs}` : '' }).join('|')
