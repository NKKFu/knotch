import type { Notice } from '@shared/types'

/** One notice at a time; the rest wait in line, except for levels such as the volume. */
export class NoticeCenter {
  current: Notice | null = null
  private queue: Notice[] = []
  private timer?: NodeJS.Timeout
  private nextID = 1
  constructor(private publish: (notice: Notice | null) => void) {}

  post(input: Omit<Notice, 'id'>): void {
    const notice = { ...input, id: this.nextID++ }
    if (!this.current || this.current.key === notice.key) return this.present(notice)
    // A level answers a key that was just pressed: it takes the place of another one, and any other notice comes back after it.
    if (notice.level !== undefined) {
      if (this.current.level === undefined) this.queue.unshift(this.current)
      this.queue = this.queue.filter(n => n.key !== notice.key)
      return this.present(notice)
    }
    const waiting = this.queue.findIndex(n => n.key === notice.key)
    if (waiting >= 0) this.queue[waiting] = notice
    else this.queue = [...this.queue, notice].slice(-6)
  }
  dismiss(key?: string): void {
    if (key) {
      this.queue = this.queue.filter(n => n.key !== key)
      if (this.current?.key !== key) return
    }
    clearTimeout(this.timer)
    const next = this.queue.shift()
    if (next) this.present(next)
    else { this.current = null; this.publish(null) }
  }
  private present(notice: Notice): void {
    this.current = notice
    this.publish(notice)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.dismiss(), notice.duration * 1000)
  }
}
