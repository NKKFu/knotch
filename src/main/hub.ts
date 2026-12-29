import type { AgentsState, Snapshot, StatePatch } from '@shared/types'
import type { MediaState } from '@shared/widgets'
import { lighten, sessionChanges } from '@shared/updates'

type Listener = (patch: StatePatch) => void

export function settingsPatch(patch: StatePatch): StatePatch {
  const result: StatePatch = {}
  if (patch.agents?.pending) result.pendingCount = patch.agents.pending.length
  if (patch.update) result.update = patch.update
  if (patch.prefs) result.prefs = patch.prefs
  if (patch.metrics) result.metrics = patch.metrics
  if (patch.art) result.art = patch.art
  if (patch.agents?.problem !== undefined) result.agents = { problem: patch.agents.problem }
  if (patch.agents?.history) result.historyCount = patch.agents.history.length
  return result
}

/** Source of truth. Changes made in the same moment reach the windows as a single patch. */
export class Hub {
  private pending: StatePatch | null = null
  private listeners = new Set<Listener>()
  private delivered: AgentsState['sessions']
  private media?: MediaState
  constructor(public state: Snapshot) { this.delivered = state.agents.sessions; this.media = state.widgets?.media }

  set(patch: Partial<Snapshot>): void {
    const previous = this.state.agents, shown = this.state.widgets
    this.state = { ...this.state, ...patch }
    const { agents, widgets, ...fields } = patch
    const queued = this.pending !== null
    this.pending = Object.assign(this.pending ?? {}, fields)
    if (agents) {
      for (const key of Object.keys(agents) as (keyof AgentsState)[]) {
        if (agents[key] !== previous[key]) Object.assign(this.pending.agents ??= {}, { [key]: agents[key] })
      }
    }
    // Only what changed travels: artwork and icons are large.
    if (widgets) {
      for (const key of Object.keys(widgets) as (keyof typeof widgets)[]) {
        if (widgets[key] !== shown?.[key]) Object.assign(this.pending.widgets ??= {}, { [key]: widgets[key] })
      }
    }
    if (!queued && !Object.keys(this.pending).length) { this.pending = null; return }
    // Interactive changes should reach the renderer before another trip through
    // the event loop. Keep bulk log updates batched as usual.
    if (patch.phase || patch.peeking !== undefined) queueMicrotask(this.flush)
    else if (!queued) setImmediate(this.flush)
  }
  private flush = (): void => {
    const ready = this.pending
    if (!ready) return
    this.pending = null
    if (ready.agents?.sessions) {
      const changes = sessionChanges(this.delivered, ready.agents.sessions)
      this.delivered = ready.agents.sessions
      if (changes) {
        ready.sessionChanges = changes
        delete ready.agents.sessions
        if (!Object.keys(ready.agents).length) delete ready.agents
      }
    }
    if (ready.widgets?.media) {
      const media = ready.widgets.media
      ready.widgets.media = lighten(media, this.media)
      this.media = media
    }
    for (const listener of this.listeners) listener(ready)
  }
  onPatch(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
}
