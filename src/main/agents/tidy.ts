import { getHeapStatistics, setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

const WORTH = 2 * 1024 * 1024
const size = () => { const heap = getHeapStatistics(); return heap.total_heap_size + heap.external_memory }
let kept = 0, collect: ((how: { type: 'major'; flavor: 'last-resort' }) => void) | undefined

/**
 * Gives back what the last reading left behind: with nothing else to do, V8 would keep it for hours. It takes some 15 ms, so
 * it only runs when it is worth it and only belongs in the thread of the log readers. `HeapProfiler.collectGarbage` of
 * `node:inspector` looks like the better way, but it freezes the main process of Electron for good.
 */
export function tidy(): void {
  if (size() - kept < WORTH) return
  if (!collect) { setFlagsFromString('--expose-gc'); collect = runInNewContext('gc') as typeof collect }
  collect!({ type: 'major', flavor: 'last-resort' }) // A regular one keeps most of the emptied pages.
  kept = size()
}
