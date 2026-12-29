import type { AgentSession, AgentsState, Snapshot, StatePatch } from './types'
import type { MediaSource, MediaState, WidgetsState } from './widgets'

/** Compare to the last delivery, since several changes can share one IPC message. */
export function sessionChanges(before: AgentSession[], after: AgentSession[]): StatePatch['sessionChanges'] {
  if (after.length < 2 || before.length !== after.length) return
  const changes: NonNullable<StatePatch['sessionChanges']> = []
  for (let i = 0; i < after.length; i++) {
    const row = after[i]!
    if (row === before[i]) continue
    if (row.id !== before[i]!.id || changes.length >= Math.floor(after.length / 2)) return
    changes.push([i, row])
  }
  return changes.length ? changes : undefined
}

/** Stands for a cover or an icon the window already has: they weigh hundreds of kilobytes, and a pause does not change them. */
const SAME = 'same'
const pictures = (media: MediaState, before: MediaState | undefined, pick: (now?: string, old?: string) => string | undefined): MediaState => {
  const known = new Map(before?.sources.map((s): [string, MediaSource] => [s.id, s]))
  return { ...media, sources: media.sources.map(s => ({ ...s, artwork: pick(s.artwork, known.get(s.id)?.artwork), icon: pick(s.icon, known.get(s.id)?.icon) })) }
}
export const lighten = (media: MediaState, before?: MediaState) => pictures(media, before, (now, old) => now && now === old ? SAME : now)
export function applyWidgets(previous: WidgetsState, patch: Partial<WidgetsState>): WidgetsState {
  return { ...previous, ...patch, ...(patch.media && { media: pictures(patch.media, previous.media, (now, old) => now === SAME ? old : now) }) }
}

/** Keep the identity of untouched rows so React can skip them. */
export function applyPatch(previous: AgentsState, { agents, sessionChanges, ...fields }: Omit<StatePatch, 'widgets'>): Partial<Snapshot> {
  if (!agents && !sessionChanges) return fields
  const next = { ...previous, ...agents }
  if (sessionChanges) {
    const sessions = previous.sessions.slice()
    for (const [i, row] of sessionChanges) {
      // The initial snapshot can already include a newer ordering.
      if (sessions[i]?.id === row.id) sessions[i] = row
    }
    next.sessions = sessions
  }
  return { ...fields, agents: next }
}
