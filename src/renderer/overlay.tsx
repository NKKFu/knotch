import { mainSource } from '@shared/widgets'
import { Activity, memo, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode, type WheelEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { useShallow } from 'zustand/react/shallow'
import { noticeWing, STRIP, surfaceLayout, toVector } from '@shared/geometry'
import { liveWing, MEETING_WING, MUSIC_WING, panelExtra, stripSelector, wingOf, wingWidth, type AgentStrip } from '@shared/phase'
import { closing, evaluate, opening, settling } from '@shared/spring'
import { NOTCH_TINTS, notchBackground, notchTextColors, readableTint, STATUS_TINT, TINT } from '@shared/tint'
import './style.css'
import { Level, NoticeIcon, said, spoken, tintOf } from './notice'
import { Elapsed, Panel } from './Panel'
import type { Notice } from '@shared/types'
import { act, SF, useAccent } from './widgets/Widgets'
import { clock } from '@shared/format'
import type { Metrics, Prefs } from '@shared/types'
import { Cross, StatusOrb, Swap, Symbol, useFlow } from './parts'
import { play } from './sounds'
import { connect, send, useKnotch, useNow, useText } from './state'
import { Surface } from './Surface'

/** The colors that go with a background. The strip and the panel each keep their own while the shape passes from one to the other. */
const themeOf = (background: string, accent: string) => {
  const { secondary, tertiary } = notchTextColors(background)
  return {
    ...Object.fromEntries(Object.entries(NOTCH_TINTS).map(([name, tint]) => [`--notch-${name}`, readableTint(tint, background)])),
    '--notch-background': background, '--notch-secondary': secondary, '--notch-tertiary': tertiary, '--color-accent': readableTint(accent, background)
  } as CSSProperties
}
function useTheme(prefs: Prefs, open: boolean) {
  const background = notchBackground(prefs, open)
  return useMemo(() => themeOf(background, prefs.accentColor), [background, prefs.accentColor])
}

function Overlay() {
  const { phase, metrics, prefs, notice, peeking, wing, agentWing, extra, pending, resizing, floating, locked, moving, docking } = useKnotch(useShallow(({ phase, metrics, agents, prefs, notice, peeking, resizing, floating, locked, moving, docking, editingHome, widgets }) => ({
    phase, metrics, prefs, notice, peeking, resizing, floating, locked, moving, docking, wing: liveWing({ agents, prefs, widgets }), agentWing: wingOf(agents, prefs.agentCompact, prefs.language),
    extra: panelExtra({ metrics, prefs, agents, widgets, editingHome }), pending: agents.pending.length > 0
  })))
  const open = phase === 'expanded', view = open ? 'nothing' : phase === 'notification' && notice && !agentWing ? said(notice) : agentWing && wing ? 'sides' : wing ? 'ambient' : 'nothing'
  // Keep pointer capture on the floating window while previewing the actual resting geometry.
  const ready = !!(moving && docking)
  const { shape, panel, offset, grip, inset, up } = surfaceLayout(ready ? null : floating, phase, metrics, prefs, wing, extra, notice?.style, locked)
  // Closed, the panel waits for the end of a drag. Near a side of the screen it would move, and all it holds with it, at every step.
  const held = useRef({ panel, inset, up })
  if (open || !moving) held.current = { panel, inset, up }
  const stripWidth = shape.width, barDepth = locked && (!floating || ready) ? shape.height : metrics.notch.height + 6
  // Give the attached preview some extra depth to recede into the edge on
  // release. Surface carries the velocity across interrupted transitions.
  if (ready && !open) {
    shape.width += metrics.physical ? 34 : 20
    shape.height = Math.max(shape.height, metrics.notch.height) + (metrics.physical ? 12 : 7)
    shape.top = metrics.physical ? 18 : 10
    shape.bottom = 16
  }
  const background = notchBackground(prefs, open)
  // Held at the edge, it takes on the accent color. Just passing by on a quick drop, that would only flash.
  // Around a physical notch it stays as it is, or the camera's black cutout would show.
  const tinted = ready && !metrics.physical
  const theme = useTheme(prefs, open), stripTheme = useTheme(prefs, false)

  // Proximity affects the guide only. The controller owns drop acceptance.
  const proximity = Math.max(0, 1 - Math.hypot(grip.x / 320, grip.y / 280))
  // The outer anchor translates on each pointer sample. Reuse the complete
  // inner tree until the actual silhouette, panel geometry or content changes.
  const content = useMemo(() => (
    <Surface shape={shape} panel={held.current.panel} springFor={growing => (growing ? opening(prefs) : closing(prefs))} elevated={open} hidden={peeking} instant={resizing} moving={moving}>
      <Swap id={view} className="emerge absolute inset-x-0 top-0 flex justify-center" style={stripTheme}>{view === 'sides' ? <Sides /> : view === 'ambient' ? <Ambient /> : view !== 'nothing' && notice ? <NoticeAlone notice={notice} /> : null}</Swap>
      {(open || !pending) && <PanelLayer open={open} height={held.current.panel.height} inset={held.current.inset} up={held.current.up} />}
    </Surface>
  ), [shape.width, shape.height, shape.top, shape.bottom, shape.dx, shape.dy, shape.floating,
    ...toVector(held.current.panel), held.current.inset, held.current.up,
    prefs, open, peeking, resizing, moving, view, notice, pending])
  const surface = useRef<HTMLDivElement>(null), anchor = useRef<HTMLDivElement>(null)
  const landed = !!docking && !moving && !floating, bounces = useRef(true)
  // Once the panel opens, what is left of that landing stays quiet, even if it closes again.
  if (open) bounces.current = false
  else if (!landed) bounces.current = true
  useGlide(anchor, ready || !floating, !!(moving || docking), landed, grip, prefs)
  useDragMotion(surface, !!moving, grip, prefs)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') send(useKnotch.getState().moving ? { type: 'move', grab: null, cancel: true } : { type: 'collapse' }) }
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
  const files = (e: DragEvent) => !locked && !moving && e.dataTransfer.types.includes('Files') && !prefs.agentsOnly && prefs.tabs.includes('files')
  return (
      <div onDragEnter={e => { if (files(e)) { send({ type: 'expand' }); act({ kind: 'tab', tab: 'files' }) } }} onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); if (files(e)) act({ kind: 'files.add', paths: Array.from(e.dataTransfer.files, f => window.knotch.pathFor(f)) }) }}
        className="notch-theme h-full" data-closed={!open ? '' : undefined} data-dragging={moving ? '' : undefined}
          style={{ ...theme, '--speed': Math.max(0.25, prefs.animationSpeed), '--shell': tinted ? `color-mix(in srgb, var(--color-accent) 23%, ${background})` : background,
          '--shell-timing': `${(open ? opening(prefs) : closing(prefs)).response}s var(--smooth) ${tinted ? '.2s' : '0s'}` } as CSSProperties} onWheel={locked || moving ? undefined : wheel} onClick={open || moving || locked ? undefined : () => send({ type: 'click' })}>
        {moving && floating?.dockTarget && (
          <div aria-hidden="true" className="dock-guide" data-physical={metrics.physical ? '' : undefined}
            data-ready={ready ? '' : undefined} style={{
              '--proximity': proximity,
              '--direction': Math.max(-1, Math.min(1, grip.x / 220)),
              width: metrics.notch.width + (metrics.physical ? 36 : 0),
              height: metrics.notch.height + (metrics.physical ? 10 : 0)
            } as CSSProperties}><i /></div>
        )}
        <div ref={anchor} className="notch-anchor absolute inset-0" data-landed={landed ? bounces.current ? 'strip' : 'panel' : undefined} data-preview={ready ? '' : undefined}
          style={{ translate: `${grip.x}px ${grip.y}px`, '--impact': prefs.motion === 'calm' ? .55 : prefs.motion === 'lively' ? 1.15 : 1 } as CSSProperties}>
          <div ref={surface} className={`notch-frame absolute inset-0${floating ? ' island' : ''}`} data-floating={floating ? '' : undefined} data-moving={moving ? '' : undefined}
            data-near={moving && docking ? '' : undefined}
            style={{ '--origin': `calc(50% + ${grip.x - offset.x}px) ${grip.y - offset.y + metrics.notch.height / 2}px` } as CSSProperties}>
            <div inert={locked}>
              {content}
            </div>
            <Tint />
          </div>
          {/* While it moves, the grip stays in the middle: under the edge of the strip it would hang in the air. */}
          <Handle stripWidth={stripWidth} hovering={phase === 'hover'} floating={!!floating} open={open} locked={!!locked} moving={!!moving} physical={metrics.physical && (locked ? !floating || ready : !floating && !moving)} depth={barDepth} metrics={metrics} />
        </div>
      </div>
  )
}

const GLIDE = 95
/**
 * The edge draws the strip in and lets it go in a short glide. It adds to the position instead of delaying it:
 * a transition would start over with every move of the pointer and leave the strip behind it.
 */
function useGlide(anchor: React.RefObject<HTMLDivElement | null>, docked: boolean, dragged: boolean, landed: boolean, { x, y }: { x: number; y: number }, prefs: Prefs) {
  const last = useRef({ docked, dragged, x, y }), glide = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const from = last.current
    last.current = { docked, dragged, x, y }
    // Called off, it is back at once: what is left of a glide would carry it past its place.
    if (!dragged && useKnotch.getState().cancelled) {
      for (const run of anchor.current!.getAnimations()) run.cancel()
      glide.current = null
      return
    }
    if (!(dragged || from.dragged) || from.docked === docked || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    glide.current = anchor.current!.animate([{ translate: `${from.x - x}px ${from.y - y}px` }, { translate: '0px 0px' }],
      { duration: GLIDE / Math.max(0.25, prefs.animationSpeed), easing: 'ease-out', composite: 'add' })
  }, [docked, dragged, x, y])
  // Let go on the way there, it lands once it arrives.
  useLayoutEffect(() => {
    const run = glide.current
    if (landed) anchor.current!.style.setProperty('--arrival', `${run ? Number(run.effect!.getComputedTiming().endTime) - Number(run.currentTime ?? 0) : 0}ms`)
  }, [landed])
}

/** Only the shell trails the cursor. The grip stays exactly at the grab point. */
function useDragMotion(surface: React.RefObject<HTMLDivElement | null>, moving: boolean,
  grip: { x: number; y: number }, prefs: Prefs) {
  const target = useRef(grip)
  const drop = useRef<Animation | null>(null)
  const resume = useRef<(() => void) | null>(null)
  useLayoutEffect(() => { target.current = grip; resume.current?.() }, [grip.x, grip.y])
  useLayoutEffect(() => {
    const node = surface.current!
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (!moving) return
    drop.current?.cancel()
    let frame = 0, last = performance.now(), previous = target.current
    let x = 0, y = 0
    const strength = prefs.motion === 'calm' ? .45 : prefs.motion === 'lively' ? 1.2 : .85
    const follow = (now: number) => {
      const point = target.current, decay = Math.exp(-Math.max(0, now - last) / 45)
      x = Math.max(-16, Math.min(16, (x + previous.x - point.x) * decay))
      y = Math.max(-9, Math.min(9, (y + previous.y - point.y) * decay))
      // Stop tilting as the shoulders meet the edge, even after a fast flick.
      const weight = strength * Math.min(1, Math.hypot(point.x, point.y) / 80)
      const stretch = weight * (Math.abs(x) - Math.abs(y)) / 240
      node.style.transform = `translate(${x * weight}px, ${y * weight}px) rotate(${x * -.09 * weight}deg) scale(${1 + stretch}, ${1 - stretch})`
      previous = point
      last = now
      // Once the trail is below a hundredth of a point, sleep until
      // the grip moves again. Keep a neutral pose for release after a pause.
      if (Math.abs(x) + Math.abs(y) < .01) {
        x = y = frame = 0
        node.style.transform = 'none'
      } else frame = requestAnimationFrame(follow)
    }
    resume.current = () => {
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(follow)
    }
    resume.current()
    return () => {
      resume.current = null
      cancelAnimationFrame(frame)
      const from = node.style.transform
      node.style.transform = ''
      const { docking, floating, cancelled } = useKnotch.getState()
      if (!from || cancelled) return
      if (docking || !floating) {
        // Straight again by the time it reaches the edge.
        drop.current = node.animate([{ transform: from }, { transform: 'none' }],
          { duration: GLIDE / prefs.animationSpeed, easing: 'ease-out' })
        return
      }
      // Preserve the last drag velocity through release, even after a pause.
      const bounce = (offset: number, stretch: number, lift: number) => ({
        offset, transform: `translate(${-x * lift * strength}px, ${-y * lift * strength}px) scale(${1 + stretch * strength}, ${1 - 2 * stretch * strength})`,
        easing: 'cubic-bezier(.3,0,.25,1)'
      })
      drop.current = node.animate([
        { transform: from, easing: 'ease-out' }, bounce(.23, .055, .38),
        bounce(.51, -.028, -.15), bounce(.76, .01, .04), bounce(1, 0, 0)
      ], { duration: 410 / prefs.animationSpeed })
    }
  }, [moving])
}

// Keep capture across the switch from panel to strip, including a release outside the window.
const Handle = memo(function Handle({ stripWidth, hovering, floating, open, locked, moving, physical, depth, metrics }: {
  stripWidth: number; hovering: boolean; floating: boolean; open: boolean; locked: boolean; moving: boolean; physical: boolean; depth: number; metrics: Metrics
}) {
  const t = useText()
  const press = useRef<number | null>(null)
  const finish = (id: number, cancel = false) => {
    if (press.current !== id) return
    press.current = null
    send({ type: 'move', grab: null, cancel })
  }
  // Resizing the native window can release capture mid-drag on macOS.
  // While dragging the window spans the display, so it can still receive
  // the release and restore capture on the next pressed move.
  const handle = useRef<HTMLButtonElement>(null)
  const previousLock = useRef(locked)
  useLayoutEffect(() => {
    const changed = previousLock.current !== locked
    previousLock.current = locked
    if (!changed || (!floating && !locked) || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const node = handle.current!
    const { animationSpeed, motion } = useKnotch.getState().prefs
    const duration = 360 / animationSpeed, kick = motion === 'calm' ? .5 : 1
    // Seat the shackle at impact. The side bars recoil away from the lock.
    const snap = node.querySelector('svg')!.animate([
      { transform: 'none' },
      { transform: `translateY(${(locked ? -2 : 1) * kick}px) scale(1.16)`, offset: .2 },
      { transform: locked ? 'translateY(2px) scale(1.25,.74)' : 'translateY(-2px) scale(.96,1.27)', offset: .34 },
      { transform: 'scale(1.12)', offset: .55 },
      { transform: 'none' }
    ], { duration })
    const bars = Array.from(node.querySelectorAll('i'), (bar, i) => bar.animate([
      { transform: 'none' },
      { transform: `translateX(${(i ? -4 : 4) * kick}px)`, offset: .3 },
      { transform: `translateX(${(i ? 6 : -6) * kick}px) scaleX(.65)`, offset: .46 },
      { transform: 'none' }
    ], { duration }))
    return () => { snap.cancel(); bars.forEach(bar => bar.cancel()) }
  }, [locked, floating])
  useEffect(() => {
    const interrupt = () => { if (press.current !== null) finish(press.current, true) }
    const release = (e: PointerEvent) => finish(e.pointerId)
    const cancel = (e: PointerEvent) => finish(e.pointerId, true)
    const recapture = (e: PointerEvent) => {
      const button = handle.current
      if (button && e.buttons & 1 && press.current === e.pointerId && !button.hasPointerCapture(e.pointerId))
        button.setPointerCapture(e.pointerId)
    }
    window.addEventListener('blur', interrupt)
    window.addEventListener('pointerdown', interrupt, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('pointermove', recapture, true)
    return () => {
      window.removeEventListener('blur', interrupt)
      window.removeEventListener('pointerdown', interrupt, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('pointermove', recapture, true)
    }
  }, [])
  // What marks it as locked follows its edges, which take longer to grow than to shrink.
  const last = useRef({ stripWidth, depth, growing: false })
  if (last.current.stripWidth !== stripWidth || last.current.depth !== depth) last.current = { stripWidth, depth, growing: stripWidth > last.current.stripWidth || depth > last.current.depth }
  const label = t(!open && !locked ? 'Drag to move' : locked ? 'Drag to move or click to unlock' : 'Drag to move or click to lock')
  return <button ref={handle} type="button" className="notch-handle" title={label} aria-label={label} aria-pressed={locked}
    data-resting={!floating && !hovering && !open && !moving && !locked ? '' : undefined}
    data-icon={locked || (floating && (open || hovering)) ? '' : undefined} data-physical={physical ? '' : undefined} data-growing={last.current.growing ? '' : undefined}
    style={{ width: metrics.notch.width, height: physical ? depth : metrics.notch.height }}
    onPointerDown={e => {
      if (e.button || press.current !== null) return
      // Electron can restore button focus when the overlay window moves.
      e.preventDefault()
      e.currentTarget.blur()
      const rect = e.currentTarget.getBoundingClientRect()
      e.currentTarget.setPointerCapture(e.pointerId)
      press.current = e.pointerId
      send({ type: 'move', grab: { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top } })
    }}
    onClick={e => { e.stopPropagation(); if (!e.detail) send({ type: open || locked ? 'lock' : 'click' }) }}>
    {floating && !open && <b aria-hidden="true" className="absolute inset-y-0 left-1/2 -translate-x-1/2" style={{ width: stripWidth }} />}
    <span aria-hidden="true">
      <i /><i />
    </span>
    {(floating || locked) && <span aria-hidden="true" style={physical ? { top: metrics.notch.height / 2 } : undefined}>
      <svg key={physical ? 'edge' : 'pill'} style={locked && physical ? { translate: `${stripWidth / 2 - 15}px 0` } : undefined} width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path className="shackle" d="M6 9V6a4 4 0 0 1 8 0v3" />
        <rect x="4" y="9" width="12" height="9" rx="2.5" />
        <path d="M10 12.5v1.8" />
      </svg>
    </span>}
  </button>
})

/** Reads the cover's color when the track changes, so the panel opens with it ready. */
function Tint() {
  useAccent(useKnotch(s => s.prefs.artworkTint && s.prefs.tabs.includes('music') ? mainSource(s.widgets?.media)?.artwork : undefined))
  return null
}

// Restore subscriptions and layout on approach. The panel remains invisible and inert
// until a real open. A missed approach goes back to sleep without an idle heartbeat.
const PanelLayer = memo(function PanelLayer({ open, height, inset, up }: { open: boolean; height: number; inset: number; up: boolean }) {
  const theme = useTheme(useKnotch(s => s.prefs), true)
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
        if (useKnotch.getState().locked || agents.pending.length || peeking || notice || phase === 'expanded') return
        clearTimeout(timer)
        startTransition(() => setPreparing(true))
        timer = setTimeout(() => setPreparing(false), 450)
      })
    })
    return () => { stop(); cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [open])
  if (open && preparing) setPreparing(false)
  // Closing, the content fades while the shape folds around it. Gone at once, it would leave a large empty box to shrink.
  const [was, setWas] = useState(open), [leaving, setLeaving] = useState(false)
  if (open !== was) { setWas(open); setLeaving(!open && !matchMedia('(prefers-reduced-motion: reduce)').matches) }
  // Until it has faded, it stays where it was.
  const place = useRef({ height, inset, up })
  if (open || (open === was && !leaving)) place.current = { height, inset, up }
  // Until the panel is there, its content does not fade in on its own.
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = layer.current
    if (!open || !node) return
    const timer = setTimeout(() => { node.dataset['settled'] = '' }, 250 / Math.max(0.25, useKnotch.getState().prefs.animationSpeed))
    return () => { clearTimeout(timer); delete node.dataset['settled'] }
  }, [open])
  useEffect(() => {
    if (!leaving) return
    let current = true
    void Promise.allSettled(layer.current!.getAnimations().map(fade => fade.finished)).then(() => { if (current) setLeaving(false) })
    return () => { current = false }
  }, [leaving])
  const active = open || preparing || leaving
  return (
    <Activity mode={active ? 'visible' : 'hidden'}>
      <div ref={layer} hidden={!active} inert={!open} aria-hidden={!open} data-leaving={leaving ? '' : undefined} data-up={place.current.up ? '' : undefined} className="panel-layer absolute inset-x-0 top-0 flex justify-center"
        style={{ ...theme, '--panel-height': `${place.current.height}px`, '--panel-inset': `${place.current.inset}px` } as CSSProperties}><Panel /></div>
    </Activity>
  )
})

function Sides() {
  const metrics = useKnotch(s => s.metrics), language = useKnotch(s => s.prefs.language)
  const strip = useKnotch(useMemo(stripSelector, [])), last = useRef(strip), below = useKnotch(s => s.prefs.activityBelow)
  const notice = useKnotch(s => s.phase === 'notification' ? s.notice : null)
  // While the sides fold back, they keep showing what they had.
  if (strip.shown.length) last.current = strip
  // Under the notch, the account in a notice needs the room of the agents after the first ones.
  const total = last.current.shown.length + last.current.hidden, shown = below && notice?.account && total > 3 ? last.current.shown.slice(0, 2) : last.current.shown
  const hidden = total - shown.length, trailing = useRef<HTMLDivElement>(null)
  const icons = useFlow<HTMLDivElement>([...shown.map(s => s.id), ...(hidden ? ['+'] : [])], 0.5), own = wingWidth(shown.length + hidden, last.current.waiting, language), wing = notice ? noticeWing(own, notice.style) : own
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
        {shown.map(s => <span key={s.id} data-flow={s.id} className="block shrink-0"><StatusOrb strip status={s.status} provider={s.provider} size={Math.min(22, (below ? STRIP : metrics.notch.height) - 4)} /></span>)}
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
  const cover = useAccent(prefs.artworkTint ? track?.artwork : undefined), accent = prefs.artworkTint ? readableTint(cover, prefs.notchColor) : 'var(--color-accent)'
  const soon = !!meeting && prefs.tabs.includes('calendar')
  const content = () => {
    if (soon) return <Activity_ wing={MEETING_WING} metrics={metrics} below={prefs.activityBelow} trailing={<Until start={meeting.start} />}><span className="text-blue"><SF name="video.fill" size={12} /></span></Activity_>
    return <Activity_ wing={MUSIC_WING} metrics={metrics} below={prefs.activityBelow} trailing={<span style={{ color: accent, transition: 'color .4s' }}><SF name="waveform" size={13} /></span>}>
      <Cross id={track?.artwork ? track.title : ''}>{track?.artwork ? <img src={track.artwork} alt="" draggable={false} className="size-[21px] rounded-md object-cover" /> : <SF name="music.note" size={13} />}</Cross>
    </Activity_>
  }
  return <Cross id={soon ? 'meeting' : 'music'} className="flex justify-center">{content()}</Cross>
}
function Until({ start }: { start: number }) {
  const t = useText()
  const left = Math.ceil((start - useNow()) / 1000)
  return <span className="text-blue">{left > 0 ? clock(left) : t('now')}</span>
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

/** A long name gives way, never the usage. */
function NoticeAccount({ notice: n }: { notice: Notice }) {
  return <><span className="min-w-0 truncate">{n.account!.name}</span><span className="shrink-0" style={{ color: tintOf(n) }}>{n.account!.used}</span></>
}
/** Icon and a few words, across from the agents. */
function NoticeBeside({ notice: n }: { notice: Notice }) {
  const text = n.style === 'indicator' ? n.detail || n.title : n.short ?? n.title
  return (
    <span role="status" aria-label={spoken(n)} className="flex min-w-0 items-center gap-1.5">
      <NoticeIcon notice={n} />
      {n.level !== undefined ? <Level notice={n} /> : n.account ? <NoticeAccount notice={n} /> : <span className="min-w-0 truncate" style={{ color: n.provider && tintOf(n) }}>{text}</span>}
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
        <NoticeIcon notice={n} />{n.account ? <NoticeAccount notice={n} />
          : <span className="min-w-0 truncate" style={{ color: n.provider && tintOf(n) }}>{(n.provider || below) && n.short ? n.short : n.title}</span>}
      </span>
    </Activity_>
  )
}

window.knotch.onSound(play)
void connect().then(() => createRoot(document.getElementById('root')!).render(<Overlay />))
