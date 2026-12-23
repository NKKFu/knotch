import type { AgentSession, AgentsState, Phase } from './types'

/** The single precedence rule between states. */
export function phaseOf(i: { expanded: boolean; hovering: boolean; hasNotice: boolean; hasLive: boolean }): Phase {
  if (i.expanded) return 'expanded'
  if (i.hasNotice) return 'notification'
  if (i.hovering) return 'hover'
  return i.hasLive ? 'live' : 'idle'
}

export const isActive = (s: AgentSession) => s.status !== 'idle' && s.status !== 'done' && s.status !== 'error'
export const MAX_ICONS = 8

/** Sessions beside the notch. Whoever needs you never hides behind "+N"; the on-screen order is fixed so icons do not jump. */
export function agentStrip({ sessions, unseen }: AgentsState): { shown: AgentSession[]; hidden: number } {
  const news: AgentSession[] = [], active: AgentSession[] = []
  const finished = unseen.length ? new Set(unseen) : undefined
  let count = 0
  for (const s of sessions) {
    const working = isActive(s)
    if (!working && !finished?.has(s.id)) continue
    count++
    const group = s.status === 'waiting' || !working ? news : active
    if (group.length < MAX_ICONS) group.push(s)
  }
  const shown = news.concat(active).slice(0, MAX_ICONS).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { shown, hidden: count - shown.length }
}
export function wingWidth(count: number): number {
  if (!count) return 0
  return Math.max(62, Math.min(count, MAX_ICONS) * 27 + 13 + (count > MAX_ICONS ? 26 : 0))
}
/** Room each side needs; zero when no session has anything to show, or the sides are turned off. */
export function wingOf(agents: AgentsState, on = true): number {
  if (!on) return 0
  let count = 0
  for (const session of agents.sessions) {
    if ((isActive(session) || agents.unseen.includes(session.id)) && ++count > MAX_ICONS) break
  }
  return wingWidth(count)
}
/** Tool cards do not take space from sessions: the panel grows to fit up to three. */
export function extraHeight(agents: AgentsState): number {
  if (agents.pending.length || !agents.tools.length) return 0
  return agents.sessions.length < 2 ? 0 : agents.sessions.length === 2 ? 22 : 70
}
