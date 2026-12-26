import { mainSource } from '@shared/widgets'
import { Activity, memo, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode, type WheelEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { useShallow } from 'zustand/react/shallow'
import { noticeWing, shapeFor, STRIP } from '@shared/geometry'
import { liveWing, MEETING_WING, MUSIC_WING, panelExtra, stripSelector, wingOf, wingWidth, type AgentStrip } from '@shared/phase'
import { closing, evaluate, opening, settling } from '@shared/spring'
import { NOTICE_TINT, STATUS_TINT, TINT } from '@shared/tint'
import './style.css'
import { Elapsed, Panel } from './Panel'
import type { Notice } from '@shared/types'
import { act, SF, useAccent } from './widgets/Widgets'
import { clock } from '@shared/format'
import type { Metrics } from '@shared/types'
import { Cross, ProviderIcon, StatusOrb, Swap, Symbol, useFlow } from './parts'
import { play } from './sounds'
import { connect, send, useKnotch, useNow, useText } from './state'
import { Surface } from './Surface'

function Overlay() {
  const { phase, metrics, prefs, notice, peeking, wing, agentWing, extra, pending, resizing } = useKnotch(useShallow(({ phase, metrics, agents, prefs, notice, peeking, resizing, editingHome, widgets }) => ({
    phase, metrics, prefs, notice, peeking, resizing, wing: phase === 'expanded' ? 0 : liveWing({ agents, prefs, widgets }), agentWing: wingOf(agents, prefs.agentCompact),
    extra: panelExtra({ metrics, prefs, agents, widgets, editingHome }), pending: agents.pending.length > 0
  })))
  const open = phase === 'expanded', view = open ? 'nothing' : phase === 'notification' && notice && !agentWing ? said(notice) : agentWing && wing ? 'sides' : wing ? 'ambient' : 'nothing'
  const panel = shapeFor('expanded', metrics, 0, prefs, extra)
  const shape = open ? panel : shapeFor(phase, metrics, wing, prefs, extra, notice?.style)

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') send({ type: 'collapse' }) }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // Swipe down opens, swipe up closes; one trigger per gesture, and never while scrolling a list.
  const swipe = useRef({ total: 0, last: 0, fired: false })
  const wheel = (e: WheelEvent) => {
    const s = swipe.current, now = performance.now()
    if (now - s.last > 250) { s.total = 0; s.fired = false }
    s.last = now
    if (s.fired || (e.target as Element).closest('.scroll')) return
    s.total += e.deltaY
    if (Math.abs(s.total) > 34) { s.fired = true; if (s.total < 0 !== open) send({ type: open ? 'collapse' : 'expand' }) }
  }
  // Files dragged over the notch open the shelf.
  const files = (e: DragEvent) => e.dataTransfer.types.includes('Files') && prefs.tabs.includes('files')
  return (
      <div onDragEnter={e => { if (files(e)) { send({ type: 'expand' }); act({ kind: 'tab', tab: 'files' }) } }} onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); if (files(e)) act({ kind: 'files.add', paths: Array.from(e.dataTransfer.files, f => window.knotch.pathFor(f)) }) }}
        className="h-full" style={{ '--speed': Math.max(0.25, prefs.animationSpeed), '--color-accent': prefs.accentColor } as CSSProperties} onWheel={wheel} onClick={open ? undefined : () => send({ type: 'click' })}>
        <Surface shape={shape} panel={panel} springFor={growing => (growing ? opening(prefs) : closing(prefs))} elevated={open} hidden={peeking} instant={resizing}>
          <Swap id={view} className="emerge absolute inset-x-0 top-0 flex justify-center">{view === 'sides' ? <Sides /> : view === 'ambient' ? <Ambient /> : view !== 'nothing' && notice ? <NoticeAlone notice={notice} /> : null}</Swap>
          {(open || !pending) && <PanelLayer open={open} />}
        </Surface>
      </div>
  )
}

// Restore subscriptions and layout on approach. The panel remains invisible and inert
// until a real open. A missed approach goes back to sleep without an idle heartbeat.
const PanelLayer = memo(function PanelLayer({ open }: { open: boolean }) {
  const [preparing, setPreparing] = useState(false)
  useEffect(() => {
    if (open) return
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = window.knotch.onPrepare(() => {
      // Wake the compositor first. A fast pointer may have already opened
      // the panel by that frame, in which case skip speculative work entirely.
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const { agents, phase, peeking, notice } = useKnotch.getState()
        if (agents.pending.length || peeking || notice || phase === 'expanded') return
        clearTimeout(timer)
        startTransition(() => setPreparing(true))
        timer = setTimeout(() => setPreparing(false), 450)
      })
    })
    return () => { stop(); cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [open])
  if (open && preparing) setPreparing(false)
  const active = open || preparing
  return (
    <Activity mode={active ? 'visible' : 'hidden'}>
      <div hidden={!active} inert={!open} aria-hidden={!open} className="panel-layer absolute inset-x-0 top-0 flex justify-center"><Panel /></div>
    </Activity>
  )
})

function Sides() {
  const metrics = useKnotch(s => s.metrics)
  const strip = useKnotch(useMemo(stripSelector, [])), last = useRef(strip), below = useKnotch(s => s.prefs.activityBelow)
  const notice = useKnotch(s => s.phase === 'notification' ? s.notice : null)
  // No need to keep a compositor layer moving for a session that has been
  // silent for a while. Keep the colored status ring and all waiting alerts.
  useEffect(() => {
    const group = icons.current!
    const quietAfter = 30000
    let lastChange = performance.now(), timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      const remaining = lastChange + quietAfter - performance.now()
      if (remaining > 0) { timer = setTimeout(settle, remaining); return }
      timer = undefined
      group.classList.add('quiet')
    }
    timer = setTimeout(settle, quietAfter)
    const stop = useKnotch.subscribe((state, old) => {
      if (state.agents.sessions === old.agents.sessions && state.phase !== 'hover') return
      lastChange = performance.now()
      if (timer !== undefined) return
      group.classList.remove('quiet')
      timer = setTimeout(settle, quietAfter)
    })
    return () => { stop(); clearTimeout(timer) }
  }, [])
  // While the sides fold back, they keep showing what they had.
  if (strip.shown.length) last.current = strip
  const { shown, hidden } = last.current, trailing = useRef<HTMLDivElement>(null)
  const icons = useFlow<HTMLDivElement>([...shown.map(s => s.id), ...(hidden ? ['+'] : [])], 0.5), own = wingWidth(shown.length + hidden), wing = notice ? noticeWing(own, notice.style) : own
  // Both sides ride their edges as they widen or narrow, instead of jumping to where those will be.
  const placed = useRef(wing)
  useLayoutEffect(() => {
    const offset = wing - placed.current
    placed.current = wing
    if (!offset || below || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const { prefs } = useKnotch.getState(), spring = offset > 0 ? opening(prefs) : closing(prefs)
    const duration = settling(spring, offset, 0), count = Math.ceil(duration * 60)
    const offsets = Array.from({ length: count + 1 }, (_, i) => evaluate(spring, offset, 0, i / count * duration)[0])
    const runs = ([[icons, 1], [trailing, -1]] as const).map(([side, way]) => side.current?.animate(offsets.map(x => ({ transform: `translateX(${x * way}px)` })), duration * 1000))
    return () => { for (const run of runs) run?.cancel() }
  }, [wing, below])
  return (
    <Activity_ wing={wing} metrics={metrics} below={below} trailing={<div ref={trailing} className="min-w-0"><Cross id={notice ? said(notice) : summaryKey(last.current)} className="flex justify-end">{notice ? <NoticeBeside notice={notice} /> : <Summary {...last.current} />}</Cross></div>}>
      <div ref={icons} className="relative flex items-center gap-[5px]">
        {shown.map(s => <span key={s.id} data-flow={s.id} className="block shrink-0"><StatusOrb status={s.status} provider={s.provider} size={Math.min(22, (below ? STRIP : metrics.notch.height) - 4)} /></span>)}
        {hidden > 0 && <span data-flow="+" className="text-[11px] text-secondary">+{hidden}</span>}
      </div>
    </Activity_>
  )
}
/** Beside the notch, or in a strip under it. */
function Activity_({ wing, metrics, below, trailing, children }: { wing: number; metrics: Metrics; below: boolean; trailing: ReactNode; children: ReactNode }) {
  if (below) return (
    <div className="flex items-center justify-between gap-1.5 px-[9px] text-[11.5px] font-semibold" style={{ width: metrics.notch.width + 20, height: STRIP - 3, marginTop: metrics.notch.height - 1 }}>
      {children}<div className="flex min-w-0 justify-end whitespace-nowrap tabular-nums">{trailing}</div>
    </div>
  )
  return (
    <div className="flex items-center text-[11.5px] font-semibold" style={{ height: metrics.notch.height }}>
      <div className="pl-[9px]" style={{ width: wing }}>{children}</div>
      <div style={{ width: metrics.notch.width }} />
      <div className="flex justify-end pr-2.5 whitespace-nowrap tabular-nums" style={{ width: wing }}>{trailing}</div>
    </div>
  )
}
/** Without agents to show: the meeting about to start, or the music playing. */
function Ambient() {
  const metrics = useKnotch(s => s.metrics), prefs = useKnotch(s => s.prefs), meeting = useKnotch(s => s.widgets?.calendar.upcoming), track = useKnotch(s => mainSource(s.widgets?.media))
  const cover = useAccent(track?.artwork), accent = prefs.artworkTint ? cover : prefs.accentColor, now = useNow(1000)
  const soon = !!meeting && prefs.tabs.includes('calendar')
  const content = () => {
    if (soon) {
      const left = Math.ceil((meeting.start - now) / 1000)
      return <Activity_ wing={MEETING_WING} metrics={metrics} below={prefs.activityBelow} trailing={<span className="text-blue">{left > 0 ? clock(left) : 'now'}</span>}><span className="text-blue"><SF name="video.fill" size={12} /></span></Activity_>
    }
    return <Activity_ wing={MUSIC_WING} metrics={metrics} below={prefs.activityBelow} trailing={<span style={{ color: accent, transition: 'color .4s' }}><SF name="waveform" size={13} /></span>}>
      <Cross id={track?.artwork ? track.title : ''}>{track?.artwork ? <img src={track.artwork} alt="" draggable={false} className="size-[21px] rounded-md object-cover" /> : <SF name="music.note" size={13} />}</Cross>
    </Activity_>
  }
  return <Cross id={soon ? 'meeting' : 'music'} className="flex justify-center">{content()}</Cross>
}
/** Changes when the summary says something else, not when its clock moves. */
const summaryKey = ({ active, waiting, finished, status }: AgentStrip) =>
  !status ? '' : waiting ? `waiting ${waiting}` : finished || !active ? `${finished} of ${active + finished} ${active ? '' : status}` : active > 1 ? `${active} active` : 'one'
function Summary({ active, waiting, finished, status, since }: AgentStrip) {
  const t = useText()
  if (!status) return null
  if (waiting) return <span style={{ color: TINT.yellow }}>{waiting === 1 ? t('Your turn') : `${waiting} ${t('waiting')}`}</span>
  if (!active && finished <= 1 && status === 'done') return <span style={{ color: TINT.green }}><Symbol name="check" size={11} /></span>
  if (!active && finished <= 1 && status === 'error') return <span style={{ color: TINT.red }}><Symbol name="alert" size={12} /></span>
  // Some finished, others are still going.
  if (finished) return <span className="flex items-center gap-[3px]" style={{ color: TINT.green }}><Symbol name="check" size={9} />{finished} {t("of")} {active + finished}</span>
  return <span className="tint" style={{ color: STATUS_TINT[status] }}>{active > 1 ? `${active} ${t("active")}` : since ? <Elapsed since={since} /> : null}</span>
}

const NOTICE_SYMBOL = { done: 'check', waiting: 'hand', error: 'alert' } as const
const INDICATOR_TINT: Record<string, string> = { white: '#ffffff', green: '#4adb82', yellow: '#ffc93d', blue: '#5c9cff', orange: '#ff9e45', red: '#ff615c' }
const tintOf = (n: Notice) => n.style === 'track' ? '#ffffff' : n.style ? INDICATOR_TINT[n.tint ?? ''] ?? '#ffffff' : NOTICE_TINT[n.kind]

/** The size of an agent's icon in the same line. */
function NoticeIcon({ notice: n }: { notice: Notice }) {
  if (n.image) return <img src={n.image} alt="" draggable={false} className="size-[18px] shrink-0 rounded-[5px] object-cover" />
  if (n.provider) return <ProviderIcon provider={n.provider} size={18} />
  return <span className="shrink-0" style={{ color: tintOf(n) }}>{n.symbol ? <SF name={n.symbol} size={13} /> : <Symbol name={NOTICE_SYMBOL[n.kind]} size={12} />}</span>
}
function Level({ notice: n }: { notice: Notice }) {
  return <span className="h-[5px] w-16 shrink-0 overflow-hidden rounded-full bg-white/18"><span className="block h-full rounded-full transition-all duration-150" style={{ width: `${Math.min(1, n.level ?? 0) * 100}%`, background: tintOf(n) }} /></span>
}
/** A level moves within the same notice; other words take the place of the old ones. */
const said = (n: Notice) => n.level === undefined ? [n.key, n.title, n.short, n.detail].join('/') : n.key
const spoken = (n: Notice) => [n.title, n.detail].filter(Boolean).join(', ')

/** Icon and a few words, across from the agents. */
function NoticeBeside({ notice: n }: { notice: Notice }) {
  const text = n.style === 'indicator' ? n.detail || n.title : n.short ?? n.title
  return (
    <span role="status" aria-label={spoken(n)} className="flex min-w-0 items-center gap-1.5">
      <NoticeIcon notice={n} />
      {n.level !== undefined ? <Level notice={n} /> : <span className="min-w-0 truncate" style={{ color: n.provider && tintOf(n) }}>{text}</span>}
    </span>
  )
}
/** Without agents to show, the detail takes the other side; in the strip under the notch only what is short fits. */
function NoticeAlone({ notice: n }: { notice: Notice }) {
  const metrics = useKnotch(s => s.metrics), below = useKnotch(s => s.prefs.activityBelow)
  const detail = n.level !== undefined ? <Level notice={n} />
    : below && n.style !== 'indicator' ? null : <span className="min-w-0 truncate font-medium text-secondary">{n.detail}</span>
  return (
    <Activity_ wing={noticeWing(0, n.style)} metrics={metrics} below={below} trailing={detail}>
      <span role="status" aria-label={spoken(n)} className="flex min-w-0 items-center gap-1.5 pr-1">
        <NoticeIcon notice={n} /><span className="min-w-0 truncate" style={{ color: n.provider && tintOf(n) }}>{(n.provider || below) && n.short ? n.short : n.title}</span>
      </span>
    </Activity_>
  )
}

window.knotch.onSound(play)
void connect().then(() => createRoot(document.getElementById('root')!).render(<Overlay />))
