import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { baseName, clock, elapsed, runsOutAt, shortWindow, timeUntil, untilReset, usagePercent, usageTint } from '@shared/format'
import { contentHeight, expandedSize, panelTabs } from '@shared/geometry'
import { homeBlock, isActive, panelExtra } from '@shared/phase'
import { STATUS_TINT, STATUS_TITLE, TINT } from '@shared/tint'
import { PROVIDER_TITLES, type AccountReading, type AgentSession, type Edge, type PermissionRequest, type Provider, type SymbolName, type UsageWindow } from '@shared/types'
import { Cross, IconButton, LINGER, Middle, Pill, ProviderIcon, Segments, Spinner, StatusOrb, Swap, Symbol, useFlow } from './parts'
import { Level, NoticeIcon, said, spoken } from './notice'
import { send, useKnotch, useNow, useText } from './state'
import { homeTabs, TAB_TITLES, type TabId } from '@shared/widgets'
import { Home } from './widgets/Home'
import { act, SF, TAB_SYMBOLS, VIEWS } from './widgets/Widgets'

const project = (s: AgentSession | undefined, p: Provider) => (s?.cwd ? baseName(s.cwd) : PROVIDER_TITLES[p])

/** The whole of a tab, on its own or in Home. */
const viewOf = (tab: Exclude<TabId, 'home'>) => (tab === 'agents' ? <Agents /> : VIEWS[tab]())
const LISTS = [['sessions', 'Sessions'], ['history', 'History']] as const
export const Panel = memo(function Panel() {
  const t = useText()
  const { metrics, prefs, pending, extra, pinned, editing } = useKnotch(useShallow(({ metrics, prefs, agents, pinned, widgets, editingHome }) => ({
    metrics, prefs, pinned, editing: !!editingHome, pending: agents.pending, extra: panelExtra({ metrics, prefs, agents, widgets, editingHome })
  })))
  const selected = useKnotch(s => s.widgets?.tab ?? 'agents')
  const size = expandedSize(metrics, prefs), request = pending[0]
  const side = (size.width - metrics.notch.width) / 2
  // The tabs go around the notch, half on each side. A request for approval always takes the panel.
  const tabs = panelTabs(prefs), half = Math.ceil(tabs.length / 2), tab = request ? 'agents' : selected
  // A tab comes from the side where its icon is.
  const [last, setLast] = useState({ tab, way: 0 })
  if (last.tab !== tab) setLast({ tab, way: Math.sign(tabs.indexOf(tab) - tabs.indexOf(last.tab)) })
  useLayoutEffect(() => () => { setLast(l => ({ ...l, way: 0 })) }, [])
  return (
    <div className="relative flex flex-col" style={{ width: size.width, height: size.height + extra }}>
      <header className="flex shrink-0 items-center pt-[3px]" style={{ height: Math.max(metrics.notch.height, 30) + 3 }}>
        <div role="tablist" className="flex">
          <div className="flex gap-0.5 pl-[14px]" style={{ width: side }}>{tabs.slice(0, half).map(id => <Tab key={id} id={id} on={id === tab} />)}</div>
          <div className="flex gap-0.5 pl-1.5" style={{ marginLeft: metrics.notch.width }}>{tabs.slice(half).map(id => <Tab key={id} id={id} on={id === tab} />)}</div>
        </div>
        <span className="mr-[14px] ml-auto"><IconButton label="Settings" symbol="gear" size={12} onClick={() => send({ type: 'openSettings' })} /></span>
      </header>
      <main className="relative min-h-0 flex-1">
        <Swap id={tab} linger={LINGER} className="fade slide absolute inset-0 flex flex-col gap-2 px-[18px] pt-2" style={{ '--way': last.way } as CSSProperties}>
        {tab === 'home' ? <Home view={viewOf} editing={editing} /> : viewOf(tab)}
        </Swap>
      </main>
      <footer className="mx-[18px] mt-1.5 flex h-7 shrink-0 items-center justify-center border-t border-white/10 text-[11px] font-medium">
        <Indicator />
        <button type="button" role="switch" aria-checked={pinned} onClick={() => send({ type: 'pin', on: !pinned })} title={t(pinned ? 'Click to let the panel collapse on its own again' : 'The panel stays open until you click here again')}
          className={`press group flex h-6 items-center gap-1.5 px-2.5 hover:text-white ${pinned ? 'text-white' : 'text-secondary'}`}>
          {t('Keep open')}<span className={`flex h-3 w-5 items-center rounded-full p-[1.5px] transition-colors duration-150 ${pinned ? 'bg-green' : 'bg-white/45 group-hover:bg-white/55'}`}><span className={`size-[9px] rounded-full transition-transform duration-200 ${pinned ? 'translate-x-2 bg-[contrast-color(var(--color-green))]' : 'bg-[#fff]'}`} /></span>
        </button>
        {tab === 'home' && homeTabs(prefs).length > 0 && <button type="button" aria-pressed={editing} onClick={() => send({ type: 'editHome', on: !editing })}
          className={`press absolute right-[18px] flex h-6 items-center gap-1.5 ${editing ? 'rounded-full bg-accent px-2.5 font-semibold text-[color:contrast-color(var(--color-accent))]' : 'text-secondary hover:text-white'}`}>
          {!editing && <SF name="slider.horizontal.3" size={9} />}{t(editing ? 'Done editing' : 'Customize')}</button>}
      </footer>
      <Grip edge="left" /><Grip edge="right" /><Grip edge="bottom" />
    </div>
  )
})

/** Volume, brightness and the rest, which show beside the notch while the panel is closed. */
function Indicator() {
  const n = useKnotch(s => (s.phase === 'expanded' && s.notice?.style === 'indicator' ? s.notice : null))
  return <Swap id={n ? said(n) : ''} linger={LINGER} className="fade absolute left-[18px] flex h-5 max-w-[36%] items-center text-[11px] font-semibold">
    {n && <span role="status" aria-label={spoken(n)} className="flex min-w-0 items-center gap-1.5">
      <NoticeIcon notice={n} /><span className="shrink-0">{n.title}</span>{n.level !== undefined ? <Level notice={n} /> : <span className="min-w-0 truncate text-secondary">{n.detail}</span>}
    </span>}
  </Swap>
}

const Agents = memo(function Agents() {
  const [history, setHistory] = useState(false), usage = useKnotch(s => s.prefs.agentUsage), fetchingUsage = useKnotch(s => s.agents.fetchingUsage), pending = useKnotch(s => s.agents.pending), request = pending[0]
  useLayoutEffect(() => () => setHistory(false), [])
  return <>
    <div className="flex h-6 shrink-0 items-center justify-between">
      <Segments items={LISTS} value={history ? 'history' : 'sessions'} onChange={v => setHistory(v === 'history')} />
      {usage && <Cross id={fetchingUsage ? 'busy' : 'idle'}>{fetchingUsage ? <span className="grid size-6 place-items-center"><Spinner /></span>
        : <IconButton label="Refresh limits" symbol="refresh" size={10} tint="text-tertiary" onClick={() => send({ type: 'refreshUsage' })} />}</Cross>}
    </div>
    <div className="relative min-h-0 flex-1">
      <Swap id={request?.id ?? (history ? 'history' : 'sessions')} linger={LINGER} className={`fade absolute inset-0 flex flex-col gap-2 ${request ? 'card' : ''}`}>
        {request ? <Permission request={request} more={pending.length - 1} /> : history ? <HistoryList /> : <><Tools /><Sessions /></>}
      </Swap>
    </div>
  </>
})

/** What resizes the panel while held: the side borders change the width, the divider the height. */
const GRIPS = {
  left: 'top-10 bottom-4 left-0 w-2 cursor-ew-resize',
  right: 'top-10 right-0 bottom-4 w-2 cursor-ew-resize',
  // Over the divider above "Keep open", which lights up to show it can be held.
  bottom: 'right-[18px] bottom-6 left-[18px] h-2 cursor-ns-resize after:absolute after:inset-x-0 after:bottom-[3px] after:h-px after:bg-white/40 after:opacity-0 hover:after:opacity-100 active:after:opacity-100'
}
function Grip({ edge }: { edge: Edge }) {
  const t = useText()
  const release = () => send({ type: 'resize', edge: null })
  return (
    <span role="separator" aria-orientation={edge === 'bottom' ? 'horizontal' : 'vertical'} aria-label={t('Drag to resize')} title={t('Drag to resize')} className={`absolute touch-none ${GRIPS[edge]}`}
      onPointerDown={e => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); send({ type: 'resize', edge }) }}
      onPointerUp={release} onLostPointerCapture={release} onPointerMove={e => { if (!e.buttons && e.currentTarget.hasPointerCapture(e.pointerId)) release() }} />
  )
}

function Tab({ id, on }: { id: TabId; on: boolean }) {
  const t = useText()
  return <button type="button" role="tab" aria-selected={on} aria-label={t(TAB_TITLES[id])} title={t(TAB_TITLES[id])} onClick={() => act({ kind: 'tab', tab: id })}
    className={`press grid h-6 w-[30px] shrink-0 place-items-center rounded-full ${on ? 'bg-fill-strong' : 'text-tertiary hover:text-white'}`}><SF name={TAB_SYMBOLS[id]} size={13} /></button>
}

function Empty({ symbol, title, children }: { symbol: SymbolName; title: string; children: string }) {
  const t = useText()
  return <div className="fade flex min-h-0 flex-1 items-center justify-center gap-3 px-2">
    <span className="shrink-0 text-tertiary"><Symbol name={symbol} size={22} /></span>
    <div className="min-w-0"><strong className="block text-[13px] font-semibold">{t(title)}</strong><span className="block text-[11.5px] text-secondary">{t(children)}</span></div>
    {symbol === 'sparkles' && <Pill onClick={() => send({ type: 'openSettings', pane: 'agents' })}><span className="flex items-center gap-[5px]"><Symbol name="link" size={10} />{t("Connect agents")}</span></Pill>}
  </div>
}

// MARK: Plan limits

const NO_LIMITS: UsageWindow[] = [], NO_NOTES: string[] = []
let resetDate: Intl.DateTimeFormat | undefined
function formatReset(at: number): string {
  resetDate ??= new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' })
  return resetDate.format(at)
}
// Home and Agents overlap briefly during tab transitions. Keep the subscription
// until the last visible card row leaves, including when Home scrolls it away.
const visibleRows = new Set<Element>()
const Tools = memo(function Tools() {
  const row = useRef<HTMLDivElement>(null)
  const enabled = useKnotch(s => s.prefs.agentUsage)
  const tools = useKnotch(s => s.agents.tools)
  const accounts = useKnotch(s => s.prefs.agentUsage ? s.agents.accounts : undefined)
  const present = !!(tools.length || accounts?.length)
  useEffect(() => {
    const node = row.current
    if (!enabled || !present || !node) return
    const show = (on: boolean) => {
      const before = visibleRows.size > 0
      if (on) visibleRows.add(node)
      else visibleRows.delete(node)
      if (before !== !!visibleRows.size) send({ type: 'limitsVisible', on: !before })
    }
    let active = true
    const observer = new IntersectionObserver(entries => {
      if (active) show(!!entries.at(-1)?.isIntersecting)
    })
    observer.observe(node)
    return () => { active = false; observer.disconnect(); show(false) }
  }, [enabled, present])
  if (!present) return null
  const providers = tools.filter(p => p !== 'cursor' || !accounts?.some(a => a.provider === p))
  // Up to four fit side by side, even if one has the longer line of a month; with more, the row scrolls anyway.
  const many = providers.length + (accounts?.length ?? 0) > 4
  return <div className="edges shrink-0"><div ref={row} className="scroll flex gap-1.5 overflow-x-auto" onWheel={e => {
    const node = e.currentTarget
    if (!e.deltaX && node.scrollWidth > node.clientWidth) node.scrollLeft += e.deltaY
  }}>
    {providers.map(p => <ToolCard key={p} provider={p} many={many} />)}
    {accounts?.map(a => <ToolCard key={a.id} provider={a.provider} account={a} many={many} />)}
  </div></div>
})
export const ToolCard = memo(function ToolCard({ provider, account, many }: { provider: Provider; account?: AccountReading; many: boolean }) {
  const t = useText()
  const { windows, note, remaining, yellow, red, running, stale: failed } = useKnotch(useShallow(({ prefs, agents }) => ({
    windows: account ? account.windows : prefs.agentUsage ? agents.usage[provider] ?? NO_LIMITS : NO_LIMITS,
    note: account ? account.notes ?? NO_NOTES : prefs.agentUsage ? agents.notes[provider] ?? NO_NOTES : NO_NOTES,
    remaining: prefs.agentUsageRemaining, yellow: prefs.agentUsageYellow, red: prefs.agentUsageRed,
    stale: account ? account.failed && (account.checkedAt ?? true) : prefs.agentUsage ? agents.staleUsage[provider] : undefined,
    running: agents.running.includes(provider) || agents.sessions.some(s => s.provider === provider)
  })))
  const name = account?.label ?? PROVIDER_TITLES[provider]
  const now = useNow(30000), valid = windows.filter(w => !w.resetsAt || w.resetsAt > now)
  // With nothing left on screen there is no old reading to mark.
  const stale = account || valid.length ? failed : undefined
  const readAt = account?.checkedAt ?? (typeof stale === 'number' ? stale : undefined)
  // Credits and saved resets go with the limits they came with.
  const notes = windows.length && !failed ? note : failed ? ['Limits unavailable'] : account ? ['Reading limits'] : note
  // One line per window; when there are model families, the most used one counts.
  const lines = [...new Set(valid.map(w => w.label))].slice(0, 2).map(label => valid.filter(w => w.label === label).reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)))
  const ends = (w: UsageWindow) => timeUntil(runsOutAt(w, w.readAt ?? readAt ?? now), now)
  const help = valid.map(w => `${[w.group, t(w.label)].filter(Boolean).join(' · ')}: ${usagePercent(w, true)}% ${t("left")}, ${usagePercent(w, false)}% ${t("used")}${w.resetsAt ? `, ${t("resets")} ${formatReset(w.resetsAt)}` : ''}${ends(w) && `, ${t('at this pace, runs out in')} ${ends(w)}`}`).join('\n')
  return (
    <button type="button" title={[`${PROVIDER_TITLES[provider]} · ${name}`, stale && t('Limits unavailable'), readAt && `${t('Last reading')}: ${formatReset(readAt)}`, help, !stale && notes.map(t).join('\n'), t("Click to open")].filter(Boolean).join('\n')} onClick={() => send({ type: 'openTool', provider })} className={`press group flex h-[58px] ${many || lines.some(w => w.label === 'Monthly') ? 'min-w-[168px]' : 'min-w-[140px]'} flex-col justify-start flex-1 rounded-xl bg-fill px-[9px] text-left hover:bg-fill-strong py-[7px] text-[11px] font-medium text-secondary tabular-nums`}>
      <div className="mb-[3px] flex items-center gap-[5px]">
        <span className={running ? '' : 'opacity-45'}><ProviderIcon provider={provider} size={15} /></span><span className={`min-w-0 flex-1 truncate text-[11px] font-semibold ${running ? 'text-white' : ''}`}>{stale && '⚠ '}{name}</span>
        <span className="relative grid size-2.5 shrink-0 place-items-center">{running && <span className="yield size-[5px] rounded-full bg-green" />}<span className="reveal absolute"><Symbol name="open" size={8} /></span></span>
      </div>
      {lines.map(w => {
        const percent = usagePercent(w, remaining), tint = usageTint(w, yellow, red)
        return (
          <div key={w.label} className="flex items-center gap-[5px] leading-[13px]">
            <span className="shrink-0">{w.label === 'Weekly' ? '7 d' : w.label === 'Monthly' ? t('Month') : t(shortWindow(w.label))}</span>
            {/* With nothing left there is no fill to color, so the track itself turns a dim red. */}
            <span className="h-[5px] flex-1 overflow-hidden rounded-full bg-white/18" style={{ background: !percent && tint === 'red' ? `color-mix(in srgb, ${TINT.red} 45%, transparent)` : undefined }}><span className="block h-full rounded-full transition-[width,background-color] duration-500" style={{ width: `${percent}%`, background: TINT[tint] }} /></span>
            <span className="min-w-[42px] shrink-0 text-right whitespace-nowrap">{untilReset(w, now)}</span><span className="w-[30px] text-right text-white">{percent}%</span>
          </div>
        )
      })}
      {!lines.length && (notes.length ? notes : [running ? 'Open' : 'Closed']).map(text => <span key={text} className="block truncate leading-[13px]">{t(text)}</span>)}
    </button>
  )
})

// MARK: Sessions

// Keep four extra rows on each side of the largest possible viewport.
function useRowWindow(count: number, step: number, visible: number) {
  const [row, setRow] = useState(0)
  const start = Math.max(0, Math.min(row, count - visible))
  // A shorter or empty list must not leave a stale scroll offset when it grows again.
  if (row !== start) setRow(start)
  const first = Math.max(0, start - 4), end = Math.min(count, start + visible + 4)
  const scroll = (box: HTMLElement) => {
    const row = Math.max(0, Math.min(Math.floor(box.scrollTop / step), count - visible)), focused = document.activeElement?.closest('[aria-posinset]')
    const at = focused && box.contains(focused) ? Number(focused.getAttribute('aria-posinset')) - 1 : row
    // The row in focus is about to leave the page: the list takes over, or the keyboard would stop scrolling.
    if (at < row - 4 || at >= row + visible + 4) box.focus({ preventScroll: true })
    setRow(row)
  }
  return { first, end, scroll }
}
const SESSION_STEP = 48
const Sessions = memo(function Sessions() {
  const sessions = useKnotch(s => s.agents.sessions), showActivity = useKnotch(s => s.prefs.agentShowCommands)
  const visible = useKnotch(({ metrics, prefs, widgets }) => Math.min(12, Math.ceil((widgets?.tab === 'home' ? homeBlock('agents', metrics, prefs) : contentHeight(metrics, prefs)) / SESSION_STEP) + 1))
  const { first, end, scroll } = useRowWindow(sessions.length, SESSION_STEP, visible)
  const list = useFlow<HTMLDivElement>(sessions.map(s => s.id), 0.96, `${first} ${end}`)
  if (!sessions.length) return <Empty symbol="sparkles" title="No agents running">Connect hooks to approve requests here.</Empty>
  return (
    <div className="scroll min-h-0 flex-1 [overflow-anchor:none]" tabIndex={-1} onScroll={e => scroll(e.currentTarget)}>
      <div ref={list} role="list" className="relative flex flex-col gap-[4px]" style={{ paddingTop: first * SESSION_STEP, paddingBottom: (sessions.length - end) * SESSION_STEP }}>
        {sessions.slice(first, end).map((s, i) => <Row key={s.id} session={s} showActivity={showActivity} index={first + i} total={sessions.length} />)}
      </div>
    </div>
  )
})
const Row = memo(function Row({ session: s, showActivity, index, total }: { session: AgentSession; showActivity: boolean; index: number; total: number }) {
  const t = useText()
  const urgent = s.status === 'waiting' || s.status === 'error'
  const subtitle = s.activity && (showActivity || urgent) ? t(s.activity) : isActive(s) ? t(STATUS_TITLE[s.status]) : (s.cwd?.replace(/^(\/Users|\/home|[A-Z]:\\Users)[\\/][^\\/]+/, '~') ?? PROVIDER_TITLES[s.provider])
  return (
    <div role="listitem" aria-posinset={index + 1} aria-setsize={total} data-flow={s.id} data-wide="" className="group relative shrink-0">
      <button type="button" title={`${PROVIDER_TITLES[s.provider]}\n${t("Click to open the window")}`} onClick={() => send({ type: 'openSession', id: s.id })}
        className="press long flex h-[44px] w-full items-center gap-[11px] rounded-xl bg-white/6 px-2.5 text-left group-hover:bg-white/12">
        <StatusOrb status={s.status} provider={s.provider} size={30} />
        <span className="min-w-0 flex-1">
          <span className="flex gap-1.5"><span className="truncate text-[13px] font-semibold">{s.title ?? project(s, s.provider)}</span>{s.title && <span className="shrink-0 text-secondary">{project(s, s.provider)}</span>}</span>
          <span className="mt-px block text-[11.5px] text-secondary" style={urgent ? { color: STATUS_TINT[s.status] } : undefined}><Middle>{subtitle}</Middle></span>
        </span>
        <span className="relative shrink-0"><span className="yield block text-right text-[11.5px] font-semibold tabular-nums" style={{ color: STATUS_TINT[s.status] }}>
          {isActive(s) && s.turnStartedAt ? <Elapsed since={s.turnStartedAt} /> : t(STATUS_TITLE[s.status])}
          {s.contextPercent !== undefined && <span className="block text-[11px] font-normal text-tertiary">{t("context")} {Math.round(s.contextPercent)}%</span>}
        </span><span className="reveal absolute inset-y-0 right-0 grid place-items-center text-secondary"><Symbol name="open" size={11} /></span></span>
      </button>
      {!isActive(s) && <span className="absolute top-[10px] right-[30px]"><span className="reveal block"><IconButton label="Remove from the list" symbol="close" size={9} onClick={() => send({ type: 'removeSession', id: s.id })} /></span></span>}
    </div>
  )
})
export function Elapsed({ since }: { since: number }) { return <>{clock((useNow() - since) / 1000)}</> }

const ROW_HEIGHT = 27
let shortTime: Intl.DateTimeFormat | undefined, shortDate: Intl.DateTimeFormat | undefined
const HistoryList = memo(function HistoryList() {
  const t = useText()
  const entries = useKnotch(s => s.agents.history)
  const { first, end: endIndex, scroll } = useRowWindow(entries.length, ROW_HEIGHT, 24)
  if (!entries.length) return <Empty symbol="history" title="No history yet">Finished tasks are kept on this computer only.</Empty>
  const today = new Date().toDateString()
  const time = shortTime ??= new Intl.DateTimeFormat([], { timeStyle: 'short' })
  const date = shortDate ??= new Intl.DateTimeFormat([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  return (
    <ul className="scroll min-h-0 flex-1 text-[11.5px] tabular-nums [overflow-anchor:none]" onScroll={e => scroll(e.currentTarget)}>
      <li aria-hidden style={{ height: first * ROW_HEIGHT }} />
      {entries.slice(first, endIndex).map((e, i) => {
        const end = new Date(e.endedAt)
        return (
          <li key={e.id} aria-posinset={first + i + 1} aria-setsize={entries.length} className="flex items-center gap-[9px] px-2.5" style={{ height: ROW_HEIGHT }}>
            <ProviderIcon provider={e.provider} size={16} /><span role="img" aria-label={t(STATUS_TITLE[e.outcome])} className="size-1.5 rounded-full" style={{ background: STATUS_TINT[e.outcome] }} />
            <span className="max-w-[38%] truncate text-[12.5px] font-semibold">{e.project}</span><span className="min-w-0 flex-1 truncate text-secondary">{e.message ? t(e.message) : PROVIDER_TITLES[e.provider]}</span>
            <span className="text-secondary">{elapsed((e.endedAt - e.startedAt) / 1000)}</span>
            <span className="text-tertiary">{(end.toDateString() === today ? time : date).format(end)}</span>
          </li>
        )
      })}
      <li aria-hidden style={{ height: (entries.length - endIndex) * ROW_HEIGHT }} />
    </ul>
  )
})

// MARK: Approvals

/** Shows the whole command; nothing is approved without a click. */
function Permission({ request: r, more }: { request: PermissionRequest; more: number }) {
  const t = useText()
  const session = useKnotch(s => s.agents.sessions.find(x => x.id === `${r.provider}:${r.sessionID}`)), now = useNow()
  // A click meant for whatever was here a moment ago must not approve anything.
  const [ready, setReady] = useState(false)
  useEffect(() => { const t = setTimeout(() => setReady(true), 500); return () => clearTimeout(t) }, [])
  const decide = (decision: 'allow' | 'deny' | 'defer') => send({ type: 'decide', id: r.id, decision })
  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <StatusOrb status="waiting" provider={r.provider} size={24} />
        <span className="max-w-[60%] truncate text-[12.5px] font-semibold" title={`${r.tool} ${t("in")} ${project(session, r.provider)}`}>{r.tool} {t("in")} {project(session, r.provider)}</span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-secondary">{r.reason}</span>
        {more > 0 && <span className="text-[11px] font-medium text-yellow">+{more} {t("queued")}</span>}
        <span title={`${t("After that, the question goes back to")} ${PROVIDER_TITLES[r.provider]}`} className="text-[11px] text-tertiary tabular-nums">{clock(Math.ceil((r.deadline - now) / 1000))}</span>
      </div>
      <pre tabIndex={0} aria-label={t('Full request')} className="scroll min-h-0 flex-1 rounded-[9px] bg-fill p-[9px] font-mono text-[11.5px] break-words whitespace-pre-wrap select-text">{r.detail}</pre>
      <div className="flex shrink-0 gap-2">
        <Pill onClick={() => decide('defer')}>{t('Answer in')} {PROVIDER_TITLES[r.provider]}</Pill><span className="flex-1" />
        <Pill kind="deny" disabled={!ready} onClick={() => decide('deny')}>Deny</Pill><Pill kind="allow" disabled={!ready} onClick={() => decide('allow')}>Allow once</Pill>
      </div>
    </>
  )
}
