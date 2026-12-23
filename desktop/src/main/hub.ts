import type { Snapshot } from '@shared/types'

type Listener = (patch: Partial<Snapshot>) => void

/** Source of truth. Changes made in the same moment reach the windows as a single patch. */
export class Hub {
  private pending: Partial<Snapshot> | null = null
  private listeners = new Set<Listener>()
  constructor(public state: Snapshot) {}

  set(patch: Partial<Snapshot>): void {
    this.state = { ...this.state, ...patch }
    if (this.pending) { Object.assign(this.pending, patch); return }
    this.pending = { ...patch }
    setImmediate(() => {
      const ready = this.pending!
      this.pending = null
      for (const listener of this.listeners) listener(ready)
    })
  }
  onPatch(listener: Listener): void { this.listeners.add(listener) }
}
