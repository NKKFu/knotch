import type { AgentSession, AgentsState, Metrics, Phase, Prefs } from './types'
import { contentHeight, expandedSize, HOME_GAP } from './geometry'
import { homeLimit, homeRest, homeTabs, mainSource, type TabId, type WidgetsState } from './widgets'

/** The single precedence rule between states. */
export function phaseOf(i: { expanded: boolean; hovering: boolean; hasNotice: boolean; hasLive: boolean }): Phase {
  if (i.expanded) return 'expanded'
  if (i.hasNotice) return 'notification'
  if (i.hovering) return 'hover'
  return i.hasLive ? 'live' : 'idle'
}

export const isActive = (s: AgentSession) => s.status !== 'idle' && s.status !== 'done' && s.status !== 'error'
export const MAX_ICONS = 8

export interface AgentStrip {
  shown: Pick<AgentSession, 'id' | 'provider' | 'status'>[]
  hidden: number
  active: number
  waiting: number
  finished: number
  status?: AgentSession['status']
  since?: number
}

/** Count and select in one pass. Waiting sessions have priority over other active sessions. */
export function agentStrip({ sessions, unseen }: AgentsState): AgentStrip {
  const news: AgentSession[] = [], active: AgentSession[] = []
  const pending = unseen.length ? new Set(unseen) : undefined
  let count = 0, waiting = 0, finished = 0, lead: AgentSession | undefined
  for (const s of sessions) {
    const working = isActive(s)
    if (working) {
      lead ??= s
      count++
      if (s.status === 'waiting') waiting++
    } else if (pending?.has(s.id)) finished++
    else continue
    const group = s.status === 'waiting' || !working ? news : active
    if (group.length < MAX_ICONS) group.push(s)
  }
  const shown = news.concat(active).slice(0, MAX_ICONS).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { shown, hidden: count + finished - shown.length, active: count, waiting, finished,
    status: (lead ?? shown[0])?.status, since: count === 1 && !waiting && !finished ? lead?.turnStartedAt : undefined }
}

/** Command text, context and event times do not change the collapsed view. */
export function stripSelector() {
  let previous: AgentStrip | undefined
  return ({ agents }: { agents: AgentsState }): AgentStrip => {
    const next = agentStrip(agents), last = previous
    if (last && last.active === next.active && last.waiting === next.waiting && last.finished === next.finished &&
        last.status === next.status && last.since === next.since && last.shown.length === next.shown.length &&
        last.shown.every((s, i) => {
          const row = next.shown[i]!
          return row.id === s.id && row.status === s.status && row.provider === s.provider
        })) return last
    return previous = next
  }
}
/** Room for "2 waiting" and the like, which takes more letters in Portuguese. */
export function wingWidth(count: number, waiting = 0, language: Prefs['language'] = 'en'): number {
  if (!count) return 0
  return Math.max(waiting > 1 && language === 'pt-BR' ? 92 : 62, Math.min(count, MAX_ICONS) * 27 + 13 + (count > MAX_ICONS ? 26 : 0))
}
/** Room each side needs; zero when no session has anything to show, or the sides are turned off. */
export function wingOf(agents: AgentsState, on = true, language?: Prefs['language']): number {
  if (!on) return 0
  let count = 0, waiting = 0
  const pending = agents.unseen.length > MAX_ICONS ? new Set(agents.unseen) : undefined
  for (const session of agents.sessions) {
    if (session.status === 'waiting') waiting++
    if ((isActive(session) || (pending ? pending.has(session.id) : agents.unseen.includes(session.id))) && ++count > MAX_ICONS) break
  }
  return wingWidth(count, waiting, language)
}
export const MUSIC_WING = 40, MEETING_WING = 62
/** Agents come first; without them, a meeting about to start, then the music playing. */
export function liveWing({ agents, prefs, widgets }: { agents: AgentsState; prefs: Prefs; widgets?: WidgetsState }): number {
  const wing = wingOf(agents, prefs.agentCompact, prefs.language)
  if (wing || prefs.agentsOnly) return wing
  if (widgets?.calendar.upcoming && prefs.tabs.includes('calendar')) return MEETING_WING
  return prefs.musicCompact && prefs.tabs.includes('music') && mainSource(widgets?.media)?.playing ? MUSIC_WING : 0
}
/** Tool cards do not take space from sessions: the panel grows to fit up to three. */
export function extraHeight(agents: AgentsState): number {
  if (agents.pending.length || !agents.tools.length) return 0
  return agents.sessions.length < 2 ? 0 : agents.sessions.length === 2 ? 22 : 70
}
/** The height of a tab in Home that has nothing to show for now. */
export const HOME_ROW = 52
const quiet = (tab: TabId, { media, calendar }: WidgetsState): boolean =>
  tab === 'music' ? media.available && !media.sources.length : tab === 'calendar' && (calendar.status !== 'ready' || !calendar.events.length && !calendar.reminders.length)
/** The height of one tab in Home: the one chosen for it, or what it has on its own. With `widgets`, a tab among others takes one row while it is empty. */
export function homeBlock(tab: TabId, metrics: Metrics, prefs: Prefs, agents?: AgentsState, widgets?: WidgetsState): number {
  const chosen = prefs.homeHeights[tab]
  if (chosen !== undefined) return homeLimit(tab, chosen)
  if (widgets && quiet(tab, widgets) && homeTabs(prefs).length > 1) return HOME_ROW
  return contentHeight(metrics, prefs) + (tab === 'agents' ? agents ? extraHeight(agents) : 70 : 0)
}
/** How much of the screen Home can take. */
export const HOME_MOST = 0.8
/** The row of tools to add, shown while customizing Home: a second one when they may not fit. */
export const homeTray = (prefs: Prefs): number => { const n = homeRest(prefs).length; return n ? n > 5 ? 74 : 42 : 0 }
/** Home holds whole tabs, one under the other: `wanted` is the height for all of them, `extra` what the panel changes for that, up to most of the screen. */
export function homeHeight(metrics: Metrics, prefs: Prefs, agents?: AgentsState, widgets?: WidgetsState, editing = false): { wanted: number; extra: number } {
  const tabs = homeTabs(prefs), one = contentHeight(metrics, prefs), base = expandedSize(metrics, prefs).height
  const wanted = tabs.length ? tabs.reduce((sum, tab) => sum + homeBlock(tab, metrics, prefs, agents, editing ? undefined : widgets), (tabs.length - 1) * HOME_GAP + (editing ? homeTray(prefs) : 0)) : one
  return { wanted, extra: Math.min(wanted - one, Math.max(0, (metrics.screen ?? 800) * HOME_MOST - base)) }
}
/** What the panel grows over the size chosen for it. */
export function panelExtra({ metrics, prefs, agents, widgets, editingHome }: { metrics: Metrics; prefs: Prefs; agents: AgentsState; widgets?: WidgetsState; editingHome?: boolean }): number {
  if (agents.pending.length) return 0
  return widgets?.tab === 'home' ? homeHeight(metrics, prefs, agents, widgets, editingHome).extra : extraHeight(agents)
}
