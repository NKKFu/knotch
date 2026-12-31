import type { AgentSession, AgentStatus, Provider, UsageWindow } from '@shared/types'
import { isActive } from '@shared/phase'

export type EventKind =
  | { type: 'sessionStarted' | 'turnStarted' | 'thinking' | 'background' | 'toolFinished' | 'turnFinished' | 'interrupted' }
  | { type: 'sessionEnded'; /** It may go on, but can no longer be seen: found again, it comes back. */ lost?: boolean }
  | { type: 'toolStarted'; name: string; summary?: string }
  | { type: 'waiting'; reason?: string }
  | { type: 'failed'; message: string }
  | { type: 'usage'; windows: UsageWindow[]; partial?: boolean; /** Only the windows without a group; the others are kept. */ main?: boolean; provisional?: boolean; startedAt?: number }
  | { type: 'context'; percent: number }
  | { type: 'info'; title?: string; model?: string }

/** The `host` of a conversation that runs in the cloud. */
export const CLOUD_HOST = 'cloud'
/** The vocabulary shared by all tools. */
export interface AgentEvent { provider: Provider; sessionID: string; kind: EventKind; time: number; origin: 'hook' | 'passive'; cwd?: string; pid?: number; host?: string; externalID?: string; turn?: string; /** Nothing new: only brings back a row that is gone. */ again?: boolean }

/** Applies an event to a session. Late events never revert a newer state. */
export function reduce(e: AgentEvent, old: AgentSession): AgentSession {
  const metadata = e.kind.type === 'info' || e.kind.type === 'context'
  if (!metadata && e.time < old.lastEventAt) return old
  const s = { ...old }
  if (e.cwd && (!s.cwd || e.kind.type === 'sessionStarted')) s.cwd = e.cwd
  if (e.host) s.host = e.host
  // What runs in the cloud belongs to whichever process shows it now.
  if (e.pid && (!s.pid || e.origin === 'hook' || (e.host === CLOUD_HOST && !s.lastHookAt))) s.pid = e.pid
  if (metadata) {
    if (e.kind.type === 'info') { s.title = e.kind.title || s.title; s.model = e.kind.model || s.model }
    else if (e.kind.type === 'context') s.contextPercent = e.kind.percent
    return s.title === old.title && s.model === old.model && s.contextPercent === old.contextPercent &&
      s.host === old.host && s.pid === old.pid && s.cwd === old.cwd ? old : s
  }
  if (e.kind.type === 'usage') return s
  // With hooks active, logs stop deciding the state, except for what no hook tells: a background task that ended
  // without another reply, a Codex command that outlives the reply, and Antigravity waiting for an answer.
  const boundary = e.provider === 'codex' && (e.kind.type === 'turnFinished' || e.kind.type === 'interrupted' || e.kind.type === 'failed')
  if (boundary && e.turn && s.turnID && s.turnID !== e.turn) return old
  const codexTask = e.provider === 'codex' && e.kind.type === 'background'
  const codexBoundary = e.provider === 'codex' && (boundary || e.kind.type === 'turnStarted')
  const untold = codexBoundary || (s.status === 'background' && e.kind.type === 'turnFinished') || codexTask || (e.provider === 'antigravity' && (e.kind.type === 'waiting' || s.status === 'waiting'))
  if (e.origin === 'passive' && s.lastHookAt && e.kind.type !== 'sessionEnded' && !untold) {
    return s.host === old.host && s.pid === old.pid && s.cwd === old.cwd ? old : s
  }
  if (e.provider === 'codex' && e.kind.type === 'turnStarted') s.turnID = e.turn
  if (e.provider === 'codex' && e.kind.type === 'toolFinished' && !isActive(s) && s.turnEndedAt) return old
  s.lastEventAt = e.time
  if (e.origin === 'hook') s.lastHookAt = e.time
  // Codex's hook says the reply is over, not that the log already told of a command that goes on.
  if (e.provider === 'codex' && e.origin === 'hook' && e.kind.type === 'turnFinished' && s.status === 'background') return s

  // Work after a background task is a reply of its own.
  const begin = () => { if (!isActive(s) || (s.status === 'background' && e.kind.type !== 'background')) { s.turnStartedAt = e.time; s.turnEndedAt = undefined } }
  const end = (status: AgentStatus) => { if (isActive(s)) s.turnEndedAt = e.time; s.status = status; s.activity = undefined }
  switch (e.kind.type) {
    case 'sessionStarted': if (!isActive(s)) { s.status = 'idle'; s.activity = undefined } break
    case 'turnStarted': s.turnStartedAt = e.time; s.turnEndedAt = undefined; s.status = 'processing'; s.activity = undefined; break
    case 'thinking': begin(); s.status = 'processing'; s.activity = undefined; break
    case 'background': begin(); s.status = 'background'; s.activity = undefined; break
    case 'toolStarted': {
      begin()
      s.status = 'working'
      const { name, summary } = e.kind
      s.activity = name && summary ? name + ' · ' + summary : name || summary || ''
      break
    }
    case 'toolFinished': begin(); s.status = 'processing'; s.activity = undefined; break
    case 'waiting': begin(); s.status = 'waiting'; s.activity = e.kind.reason; break
    // A late end of turn does not erase an error already shown.
    case 'turnFinished': if (s.status !== 'error' || !s.turnEndedAt) end('done'); break
    case 'failed': begin(); end('error'); s.activity = e.kind.message; break
    case 'interrupted':
    case 'sessionEnded': end('idle')
  }
  return s
}

const RANK: Record<AgentStatus, number> = { waiting: 0, error: 1, working: 2, processing: 2, background: 3, done: 4, idle: 5 }
/** Whoever needs you first, then whoever is working, then the most recent. */
function compareSessions(a: AgentSession, b: AgentSession): number {
  return RANK[a.status] - RANK[b.status] || (isActive(a) ? 0 : b.lastEventAt - a.lastEventAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** Most events change activity within an existing row, without affecting its position. */
export function ordered(all: ReadonlyMap<string, AgentSession>, previous: AgentSession[]): AgentSession[] {
  if (all.size === previous.length) {
    const rows = previous.slice()
    let moved = false
    for (let i = 0; i < rows.length; i++) {
      const old = rows[i]!, next = all.get(old.id)
      if (!next) return [...all.values()].sort(compareSessions)
      if (next === old) continue
      rows[i] = next
      if (compareSessions(old, next)) moved = true
    }
    return moved ? rows.sort(compareSessions) : rows
  }
  return [...all.values()].sort(compareSessions)
}
