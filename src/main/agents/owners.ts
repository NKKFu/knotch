import { execFile } from 'node:child_process'

const lsof = (args: string[]) => new Promise<string>(resolve => execFile('lsof', args, { timeout: 4000 }, (_, out) => resolve(String(out))))

/** Which process keeps each file open, for several files in one search. Windows has no command for it. */
export async function ownersOf(paths: string[], among: number[] = []): Promise<Map<string, number>> {
  const found = new Map<string, number>()
  if (process.platform === 'win32' || !paths.length) return found
  // Limited to known processes, it is several times cheaper.
  const out = await lsof([...(among.length ? ['-a', '-p', among.join(',')] : []), '-Fpn', '--', ...paths])
  let pid = 0
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    else if (line[0] === 'n' && pid && pid !== process.pid && !found.has(line.slice(1))) found.set(line.slice(1), pid)
  }
  return found
}
