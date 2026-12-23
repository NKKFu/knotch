import { Activity, memo, startTransition, useEffect, useMemo, useRef, useState, type CSSProperties, type WheelEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { useShallow } from 'zustand/react/shallow'
import { BANNER_HEIGHT, BANNER_WIDTH, shapeFor } from '@shared/geometry'
import { extraHeight, stripSelector, wingOf, wingWidth, type AgentStrip } from '@shared/phase'
import { closing, opening } from '@shared/spring'
import { NOTICE_TINT, STATUS_TINT, TINT } from '@shared/tint'
import './style.css'
import { Elapsed, Panel } from './Panel'
import { StatusOrb, Swap, Symbol } from './parts'
import { play } from './sounds'
import { connect, send, useKnotch, useText } from './state'
import { Surface } from './Surface'

function Overlay() {
  const { phase, metrics, prefs, notice, peeking, wing, extra, pending, resizing } = useKnotch(useShallow(({ phase, metrics, agents, prefs, notice, peeking, resizing }) => ({
    phase, metrics, prefs, notice, peeking, resizing, wing: phase === 'expanded' ? 0 : wingOf(agents, prefs.agentCompact),
    extra: extraHeight(agents), pending: agents.pending.length > 0
  })))
  const open = phase === 'expanded', view = open ? 'nothing' : phase === 'notification' && notice ? notice.key : wing ? 'sides' : 'nothing'
  const panel = shapeFor('expanded', metrics, 0, prefs, extra)
  const shape = open ? panel : shapeFor(phase, metrics, wing, prefs, extra)
  const edge = phase === 'notification' && notice ? NOTICE_TINT[notice.kind] + '73' : 'transparent'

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
  return (
      <div className="h-full" style={{ '--speed': Math.max(0.25, prefs.animationSpeed) } as CSSProperties} onWheel={wheel} onClick={open ? undefined : () => send({ type: 'click' })}>
        <Surface shape={shape} panel={panel} springFor={growing => (growing ? opening(prefs) : closing(prefs))} elevated={open || phase === 'notification'} edge={edge} hidden={peeking} instant={resizing}>
          <Swap id={view} className="emerge absolute inset-x-0 top-0 flex justify-center">{view === 'sides' ? <Sides /> : view === 'nothing' ? null : <Banner />}</Swap>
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
  const strip = useKnotch(useMemo(stripSelector, [])), last = useRef(strip)
  const icons = useRef<HTMLDivElement>(null)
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
  const { shown, hidden } = last.current, wing = wingWidth(shown.length + hidden)
  return (
    <div className="flex items-center text-[11.5px] font-semibold" style={{ height: metrics.notch.height }}>
      <div ref={icons} className="flex items-center gap-[5px] pl-[9px]" style={{ width: wing }}>
        {shown.map(s => <StatusOrb key={s.id} status={s.status} provider={s.provider} size={Math.min(22, metrics.notch.height - 4)} />)}
        {hidden > 0 && <span className="text-[11px] text-secondary">+{hidden}</span>}
      </div>
      <div style={{ width: metrics.notch.width }} />
      <div className="flex justify-end pr-2.5 whitespace-nowrap tabular-nums" style={{ width: wing }}><Summary {...last.current} /></div>
    </div>
  )
}
function Summary({ active, waiting, finished, status, since }: AgentStrip) {
  const t = useText()
  if (!status) return null
  if (waiting) return <span style={{ color: TINT.yellow }}>{waiting === 1 ? t('Your turn') : `${waiting} ${t('waiting')}`}</span>
  if (!active && finished <= 1 && status === 'done') return <span style={{ color: TINT.green }}><Symbol name="check" size={11} /></span>
  if (!active && finished <= 1 && status === 'error') return <span style={{ color: TINT.red }}><Symbol name="alert" size={12} /></span>
  // Some finished, others are still going.
  if (finished) return <span className="flex items-center gap-[3px]" style={{ color: TINT.green }}><Symbol name="check" size={9} />{finished} {t("of")} {active + finished}</span>
  return <span style={{ color: STATUS_TINT[status] }}>{active > 1 ? `${active} ${t("active")}` : since ? <Elapsed since={since} /> : null}</span>
}

const NOTICE_SYMBOL = { done: 'check', waiting: 'hand', error: 'alert' } as const
function Banner() {
  const notice = useKnotch(s => s.notice), metrics = useKnotch(s => s.metrics), last = useRef(notice)
  if (notice) last.current = notice
  const n = last.current
  if (!n) return null
  const tint = NOTICE_TINT[n.kind]
  return (
    <div role="status" className="flex items-center gap-[11px] px-4" style={{ width: Math.max(BANNER_WIDTH, metrics.notch.width + 150), height: BANNER_HEIGHT - 6, marginTop: metrics.notch.height }}>
      <span className="grid size-[30px] shrink-0 place-items-center rounded-full" style={{ background: tint + '2e', color: tint }}><Symbol name={NOTICE_SYMBOL[n.kind]} size={14} /></span>
      <span className="min-w-0 flex-1"><strong className="block truncate text-[13px] font-semibold">{n.title}</strong><span className="block truncate text-[11.5px] text-secondary">{n.detail}</span></span>
      <span className="text-tertiary"><Symbol name="next" size={10} /></span>
    </div>
  )
}

window.knotch.onSound(play)
void connect().then(() => createRoot(document.getElementById('root')!).render(<Overlay />))
