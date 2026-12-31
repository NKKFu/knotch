import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowUpRight, Check, Hand, History, Link, RotateCw, Sparkles, X } from 'lucide-react'
import { notchBackground, readableTint, RING_TINT, STATUS_TINT, STATUS_TITLE } from '@shared/tint'
import { PROVIDER_TITLES, type AgentStatus, type Provider, type SymbolName } from '@shared/types'
import { Brand, SOLID } from './brands'
import { useKnotch, useText } from './state'

const LINES: Partial<Record<SymbolName, typeof Check>> = { sparkles: Sparkles, history: History, refresh: RotateCw, close: X, open: ArrowUpRight, check: Check, hand: Hand, link: Link }

/** The system's symbol on macOS, tinted by the text color; a line icon elsewhere. `size` is a font size. */
export function Symbol({ name, size }: { name: SymbolName; size: number }) {
  const art = useKnotch(s => s.art.symbols[name])
  if (art) return <span aria-hidden className="block shrink-0 bg-current" style={{ width: art.width * size, height: art.height * size, mask: `url(${art.image}) center / contain no-repeat` }} />
  const solid = SOLID[name]
  if (solid) return <svg aria-hidden viewBox="0 0 24 24" width={size * 1.2} height={size * 1.2} className="block shrink-0"><path d={solid} fill="currentColor" fillRule="evenodd" strokeLinejoin="round" stroke="currentColor" strokeWidth=".8" /></svg>
  const Line = LINES[name]
  return Line ? <Line aria-hidden size={size * 1.15} strokeWidth={size > 16 ? 1.8 : 2.6} className="shrink-0" fill={name === 'hand' ? 'currentColor' : 'none'} /> : <b aria-hidden style={{ fontSize: size * 1.2, lineHeight: 1 }}>!</b>
}

/** The installed app's own icon; without it, the tool's mark. */
export function ProviderIcon({ provider, size }: { provider: Provider; size: number }) {
  const image = useKnotch(s => s.art.apps[provider])
  if (image) return <img src={image} alt="" draggable={false} className="block shrink-0" style={{ width: size, height: size }} />
  return <Brand provider={provider} size={size} />
}

const MARK: Partial<Record<AgentStatus, string>> = { waiting: 'M.5 .24V.54M.5 .74V.745', done: 'M.28 .5L.44 .66L.73 .33', error: 'M.33 .33L.67 .67M.33 .67L.67 .33' }

/** Outline of an icon, starting at the middle of the right side and going up, like the original. */
function outline(size: number, line: number): string {
  const a = line / 2, b = size - a, r = (size - line) * 0.29, m = size / 2
  return `M${b} ${m}V${a + r}A${r} ${r} 0 0 0 ${b - r} ${a}H${a + r}A${r} ${r} 0 0 0 ${a} ${a + r}V${b - r}A${r} ${r} 0 0 0 ${a + r} ${b}H${b - r}A${r} ${r} 0 0 0 ${b} ${b - r}Z`
}

/**
 * The stroke that travels around a working agent. All its frames are drawn once, side by side, and the strip slides behind
 * a window: the graphics card does everything, for a third of the cost of redrawing the outline.
 */
const cometImages = new Map<string, string>()
/** Rings that started at different moments still step at the same ones: a single redraw moves them all. */
const align = (node: HTMLElement, beat: number) => {
  for (const run of node.getAnimations()) void run.ready.then(() => { run.startTime = Math.round(Number(run.startTime) / beat) * beat }, () => {})
}
function Comet({ size, line, tint, strip, dash, seconds }: { size: number; line: number; tint: string; strip: boolean; dash: number; seconds: number }) {
  const background = useKnotch(s => notchBackground(s.prefs, !strip)), color = useMemo(() => readableTint(tint, background), [tint, background])
  // Smaller rings travel fewer pixels per lap and need fewer sprite frames. Each one lasts whole refreshes of the screen.
  const beat = Math.max(1, Math.round(60 / size)) * 1000 / 60, frames = Math.round(seconds * 1000 / beat)
  const image = useMemo(() => {
    const key = [size, line, color, dash, frames].join('/')
    const cached = cometImages.get(key)
    if (cached) return cached
    const d = outline(size, line)
    const all = Array.from({ length: frames }, (_, i) => `<use href="#ring" x="${i * size}" stroke-dashoffset="${(-100 * i) / frames}"/>`).join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${frames * size}" height="${size}" fill="none" stroke="${color}" stroke-width="${line}" stroke-linecap="round" stroke-dasharray="${dash} ${100 - dash}"><defs><path id="ring" d="${d}" pathLength="100"/></defs>${all}</svg>`
    const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
    if (cometImages.size >= 24) cometImages.delete(cometImages.keys().next().value!)
    cometImages.set(key, url)
    return url
  }, [size, line, color, dash, frames])
  // Expanded rings loop in CSS. Let the collapsed compositor sleep between laps, which all rings start together:
  // taking turns, a few of them would keep it awake the whole time.
  const [lap, setLap] = useState(0)
  const timer = useRef<number | undefined>(undefined)
  useLayoutEffect(() => () => window.clearTimeout(timer.current), [])
  const repeat = () => {
    window.clearTimeout(timer.current)
    const left = 8000 - Date.now() % 8000
    // Right before the mark it would turn twice in a row: it waits for the next one.
    timer.current = window.setTimeout(() => setLap(n => n + 1), left < 2000 ? left + 8000 : left)
  }
  return <span className="absolute inset-0 overflow-hidden"><span key={lap} className="comet block h-full" onAnimationStart={e => align(e.currentTarget, beat)} onAnimationEnd={repeat} style={{
    width: frames * size, backgroundImage: image, animationDuration: frames * beat + 'ms', animationTimingFunction: `steps(${frames})`
  }} /></span>
}

/** The tool's icon with an outline that shows its state. The badge repeats it, so state never depends on color alone. */
export const StatusOrb = memo(function StatusOrb({ status, provider, size, strip = false }: { status: AgentStatus; provider: Provider; size: number; strip?: boolean }) {
  const t = useText()
  const line = Math.max(1.5, size * 0.07), inset = line + Math.max(1, size * 0.05), color = STATUS_TINT[status]
  const moving = RING_TINT[status], badge = Math.max(9, size * 0.42), mark = MARK[status]
  return (
    <span role="img" aria-label={`${PROVIDER_TITLES[provider]}: ${t(STATUS_TITLE[status])}`} className="relative block shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className={`absolute inset-0 ${status === 'waiting' ? 'ring-pulse' : ''}`}>
        <path d={outline(size, line)} fill="none" strokeWidth={line} style={{ stroke: status === 'idle' ? 'transparent' : color, strokeOpacity: moving ? 0.28 : 1, transition: 'stroke .35s, stroke-opacity .35s' }} />
      </svg>
      <span className="absolute transition-opacity duration-350" style={{ inset, opacity: status === 'idle' ? 0.6 : 1 }}><ProviderIcon provider={provider} size={size - 2 * inset} /></span>
      <Swap id={moving ? status : ''} linger={LINGER} className="fade absolute inset-0">{moving && <Comet size={size} line={line} tint={moving} strip={strip} dash={status === 'processing' ? 50 : 30} seconds={status === 'working' ? 1.3 : 2.2} />}</Swap>
      <Swap id={mark ? status : ''} linger={LINGER} className="fade pop absolute" style={{ width: badge, height: badge, right: -1.5, bottom: -1.5 }}>{mark && (
        <svg viewBox="0 0 1 1" className="block size-full overflow-visible">
          <circle cx=".5" cy=".5" r=".5" fill={color} stroke="var(--notch-background)" strokeWidth={1.5 / badge} />
          <path d={mark} fill="none" stroke={`contrast-color(${color})`} strokeWidth=".15" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}</Swap>
    </span>
  )
})

/** How long what leaves with `.fade` stays. */
export const LINGER = 160
/** Shows `children` and, when `id` changes, lets the previous content leave with its own animation. */
export function Swap({ id, className, style, linger = 80, children }: { id: string; className: string; style?: CSSProperties; linger?: number; children: ReactNode }) {
  const [now, setNow] = useState(id), [gone, setGone] = useState<{ id: string; node: ReactNode } | null>(null), shown = useRef<ReactNode>(children)
  if (id !== now) { setGone({ id: now, node: shown.current }); setNow(id) }
  useLayoutEffect(() => { shown.current = children })
  useLayoutEffect(() => {
    if (!gone) return
    const timer = setTimeout(() => setGone(null), linger)
    return () => clearTimeout(timer)
  }, [gone])
  const filled = (node: ReactNode) => node !== null && node !== undefined && node !== false
  return <>{gone && gone.id !== id && filled(gone.node) && <div key={gone.id} inert aria-hidden className={`${className} leaving pointer-events-none`} style={style}>{gone.node}</div>}{filled(children) && <div key={id} className={className} style={style}>{children}</div>}</>
}
/** The same in the flow of a line: both take the same place while they cross. */
export function Cross({ id, className = '', children }: { id: string; className?: string; children: ReactNode }) {
  return <div className="grid min-w-0"><Swap id={id} linger={LINGER} className={`fade min-w-0 [grid-area:1/1] ${className}`}>{children}</Swap></div>
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
interface Spot { node: HTMLElement; left: number; top: number }
/**
 * Items marked with `data-flow` slide to their new place, and the ones that come and go fade. `order` is the whole list,
 * `rendered` the part on screen: scrolling moves nothing. The box must be positioned.
 */
export function useFlow<T extends HTMLElement>(order: string[], from: number, rendered = '') {
  const box = useRef<T>(null), before = useRef<{ all: Set<string>; at: Map<string, Spot> } | null>(null), key = order.join('\n')
  // Hidden and shown again, it starts over: nothing moves on the way in.
  useLayoutEffect(() => () => { before.current = null }, [])
  useLayoutEffect(() => {
    const host = box.current, old = before.current
    if (!host) { before.current = null; return }
    const at = new Map<string, Spot>()
    const measure = () => {
      for (const node of host.children) if (node instanceof HTMLElement && node.dataset['flow'] && !node.inert) at.set(node.dataset['flow'], { node, left: node.offsetLeft, top: node.offsetTop })
      before.current = { all: new Set(order), at }
    }
    // Nothing to compare with yet. Asked now, in the middle of the change that opens the panel, the browser would lay it all out twice.
    if (!old) { const frame = requestAnimationFrame(measure); return () => cancelAnimationFrame(frame) }
    measure()
    // Under a drag, everything follows the cursor at once.
    if (still() || useKnotch.getState().resizing) return
    const timing = { duration: 320 / Math.max(0.25, useKnotch.getState().prefs.animationSpeed), easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    const hidden = { opacity: 0, scale: String(from) }
    for (const [id, { node, left, top }] of at) {
      const was = old.at.get(id)
      if (!was) { if (!old.all.has(id)) node.animate([hidden, {}], timing); continue }
      const x = was.left - left, y = was.top - top
      // The one being dragged is already where the cursor is.
      if (node.dataset['held'] !== undefined) continue
      // Added to a move still under way, which goes on from where it is.
      if (x || y) node.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], { ...timing, composite: 'add' })
    }
    const all = new Set(order)
    for (const [id, { node, left, top }] of old.at) {
      if (all.has(id)) continue
      const ghost = node.cloneNode(true) as HTMLElement
      ghost.inert = true
      ghost.setAttribute('aria-hidden', 'true')
      Object.assign(ghost.style, { position: 'absolute', left: left + 'px', top: top + 'px', margin: '0', pointerEvents: 'none' })
      // As wide as it was: a row takes its width from the list.
      if (node.dataset['wide'] !== undefined) ghost.style.right = left + 'px'
      host.append(ghost)
      ghost.animate([{}, hidden], { duration: LINGER, easing: 'ease-out', fill: 'forwards' })
      // Not when the animation ends: a window at rest draws no frames, and it would wait for the next one.
      setTimeout(() => ghost.remove(), LINGER)
    }
  }, [key, rendered])
  return box
}

/** A choice between a few names. */
export function Segments<T extends string>({ items, value, onChange }: { items: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void }) {
  const t = useText(), box = useRef<HTMLDivElement>(null), thumb = useRef<HTMLSpanElement>(null), language = useKnotch(s => s.prefs.language)
  useLayoutEffect(() => {
    // Still before anything is drawn, but not in the middle of the change that opens the panel.
    const frame = requestAnimationFrame(() => {
      const on = box.current?.querySelector<HTMLElement>('[aria-selected=true]')
      if (on) Object.assign(thumb.current!.style, { left: on.offsetLeft + 'px', width: on.offsetWidth + 'px' })
    })
    return () => cancelAnimationFrame(frame)
  }, [value, language])
  return (
    <div ref={box} role="tablist" className="relative flex shrink-0 gap-0.5">
      <span ref={thumb} aria-hidden className="thumb absolute inset-y-0 rounded-full bg-fill-strong" />
      {items.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={id === value} onClick={() => onChange(id)}
        className={`tint relative h-6 rounded-full px-[9px] text-[11.5px] font-semibold ${id === value ? '' : 'text-tertiary hover:text-secondary'}`}>{t(label)}</button>)}
    </div>
  )
}

/** One line that loses its middle, not its end, when it does not fit. */
export function Middle({ children: text }: { children: string }) {
  const cut = Math.max(0, text.length - 28)
  return <span className="flex min-w-0"><span className="truncate whitespace-pre">{text.slice(0, cut)}</span><span className={`whitespace-pre ${cut ? 'shrink-0' : 'truncate'}`}>{text.slice(cut)}</span></span>
}
export function Spinner() {
  const t = useText()
  return <svg role="status" aria-label={t('Reading limits')} viewBox="-8 -8 16 16" className="spokes size-3 text-white">{Array.from({ length: 8 }, (_, i) => <path key={i} d="M0-3.6V-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" transform={`rotate(${i * 45})`} opacity={0.15 + i * 0.09} />)}</svg>
}

/** A round button with only an icon, never too small to hit. `size` is the one of the icon. */
export function RoundButton({ label, onClick, size, tint = '', filled, disabled, children }: { label: string; onClick: () => void; size: number; tint?: string; filled?: boolean; disabled?: boolean; children: ReactNode }) {
  const t = useText(), side = Math.max(24, size * 2.1)
  return <button type="button" aria-label={t(label)} title={t(label)} disabled={disabled} onClick={e => { e.stopPropagation(); onClick() }} style={{ width: side, height: side }}
    className={`press grid shrink-0 place-items-center rounded-full hover:bg-fill-strong disabled:opacity-30 ${filled ? 'bg-white/9' : ''} ${tint}`}>{children}</button>
}
export function IconButton({ symbol, tint = 'text-secondary', ...rest }: { label: string; onClick: () => void; symbol: SymbolName; size: number; tint?: string }) {
  return <RoundButton tint={tint} {...rest}><Symbol name={symbol} size={rest.size} /></RoundButton>
}
const PILL = { plain: 'bg-white/10 hover:bg-white/18', deny: 'bg-white/10 text-red hover:bg-red hover:text-[color:contrast-color(var(--color-red))]', allow: 'bg-green text-[color:contrast-color(var(--color-green))] hover:opacity-90' }
/** `look` takes the place of the colors of `kind`; `label` names what shows only an icon. */
export function Pill({ onClick, children, kind = 'plain', look = PILL[kind], disabled, label }: { onClick: () => void; children: ReactNode; kind?: keyof typeof PILL; look?: string; disabled?: boolean; label?: string }) {
  const t = useText()
  return <button type="button" disabled={disabled} aria-label={label && t(label)} title={label && t(label)} onClick={onClick} className={`press flex h-[25px] shrink-0 items-center gap-[5px] rounded-full px-[11px] text-[11.5px] font-semibold whitespace-nowrap disabled:opacity-40 ${look}`}>{typeof children === 'string' ? t(children) : children}</button>
}
export function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors duration-200 ${on ? 'bg-(--switch-on)' : 'bg-(--switch-off)'}`}>
      <span className="absolute top-[1.5px] size-[19px] rounded-full bg-[#fff] shadow-sm transition-all duration-200" style={{ left: on ? 17.5 : 1.5 }} />
    </button>
  )
}
/** What cannot be undone takes a second click, which must come within a few seconds and not right after the first. */
export function useConfirm(act: () => void): { asking: boolean; ready: boolean; press: () => void; cancel: () => void } {
  const [asking, setAsking] = useState(false), [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    if (!asking) return
    const timers = [setTimeout(() => setReady(true), 350), setTimeout(() => setAsking(false), 4000)]
    // Also when the panel closes: a question asked before is not open when it comes back.
    return () => { timers.forEach(clearTimeout); setReady(false); setAsking(false) }
  }, [asking])
  return { asking, ready, cancel: () => setAsking(false), press: () => { if (!asking) setAsking(true); else if (ready) { setAsking(false); act() } } }
}
