import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

const LONGEST = 400_000

/** Reads only what was appended to a JSON lines file since last time. Huge lines are skipped without filling memory. */
export class LineTail {
  private partial: Buffer[] = []
  private size = 0
  /** Dropping the rest of a huge line, or of one that began before the reading point. */
  private skipping = false
  constructor(private path: string, private offset?: number, private limit = 300_000, private backlog = 4_000_000) {}

  readNew(): string[] { return [...this.lines()] }
  /** The same, one at a time: a first reading of megabytes never sits in memory whole. Must be read to the end. */
  *lines(): Generator<string, void> {
    let fd: number
    try { fd = openSync(this.path, 'r') } catch { return }
    try {
      const size = fstatSync(fd).size
      let start = this.offset ?? 0
      if (size < start) { start = 0; this.reset(false) }
      if (size > start + (this.offset === undefined ? this.limit : this.backlog)) { start = size - this.limit; this.reset(true) }
      this.offset = start
      const chunk = Buffer.alloc(Math.min(262_144, Math.max(1, size - start)))
      while (this.offset < size) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, size - this.offset), this.offset)
        if (n <= 0) break
        this.offset += n
        yield* this.split(chunk.subarray(0, n))
      }
    } catch { /* Whatever was read counts; the rest waits for the next reading. */ } finally { closeSync(fd) }
  }
  private reset(skipping: boolean): void { this.partial = []; this.size = 0; this.skipping = skipping }
  private *split(chunk: Buffer): Generator<string, void> {
    let from = 0
    while (from < chunk.length) {
      const found = chunk.indexOf(10, from), end = found < 0 ? chunk.length : found
      if (found >= 0 && !this.skipping && !this.size) {
        if (end > from && end - from <= LONGEST) yield chunk.toString('utf8', from, end)
        from = found + 1
        continue
      }
      if (!this.skipping) {
        if (this.size + end - from > LONGEST) this.reset(true)
        else { this.partial.push(Buffer.from(chunk.subarray(from, end))); this.size += end - from }
      }
      if (found < 0) return
      const line = !this.skipping && this.size ? Buffer.concat(this.partial).toString('utf8') : ''
      this.reset(false)
      if (line) yield line
      from = found + 1
    }
  }
}
