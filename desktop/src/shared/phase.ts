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
  const all = sessions.filter(s => isActive(s) || unseen.includes(s.id))
  const news = all.filter(s => s.status === 'waiting' || !isActive(s))
  const relevant = [...news, ...all.filter(s => s.status !== 'waiting' && isActive(s))]
  const shown = relevant.slice(0, MAX_ICONS).sort((a, b) => (a.id < b.id ? -1 : 1))
  return { shown, hidden: relevant.length - shown.length }
}
/** Room each side needs; zero when no session has anything to show, or the sides are turned off. */
export function wingOf(agents: AgentsState, on = true): number {
  if (!on) return 0
  const { shown, hidden } = agentStrip(agents)
  return shown.length ? Math.max(62, shown.length * 22 + (shown.length - 1) * 5 + (hidden > 0 ? 26 : 0) + 18) : 0
}
/** Tool cards do not take space from sessions: the panel grows to fit up to three. */
export function extraHeight(agents: AgentsState): number {
  if (agents.pending.length || !agents.tools.length) return 0
  return agents.sessions.length < 2 ? 0 : agents.sessions.length === 2 ? 22 : 70
}
