import type { AgentSession, AgentsState, Snapshot, StatePatch } from './types'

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
