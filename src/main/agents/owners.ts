import { execFile } from 'node:child_process'

/** It also ends with an error when some file has no owner. Only one that was cut short or never ran says nothing. */
const lsof = (args: string[]) => new Promise<string | null>(resolve => execFile('lsof', args, { timeout: 4000 }, (error, out) => resolve(error && (error.killed || typeof error.code === 'string') ? null : String(out))))

/** Which process keeps each file open, for several files in one search; null when the search failed. Windows has no command for it. */
export async function searchOwners(paths: string[], among: number[] = []): Promise<Map<string, number> | null> {
  const found = new Map<string, number>()
  if (process.platform === 'win32' || !paths.length) return found
  // Limited to known processes, it is several times cheaper.
  const out = await lsof([...(among.length ? ['-a', '-p', among.join(',')] : []), '-Fpn', '--', ...paths])
  if (out === null) return null
  let pid = 0
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    else if (line[0] === 'n' && pid && pid !== process.pid && !found.has(line.slice(1))) found.set(line.slice(1), pid)
  }
  return found
}
export const ownersOf = async (paths: string[]): Promise<Map<string, number>> => await searchOwners(paths) ?? new Map()
