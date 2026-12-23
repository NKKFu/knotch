import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, ChevronRight, Hand, History, Link, RotateCw, Sparkles, X } from 'lucide-react'
import { STATUS_TINT, STATUS_TITLE } from '@shared/tint'
import { PROVIDER_TITLES, type AgentStatus, type Provider, type SymbolName } from '@shared/types'
import { Brand, SOLID } from './brands'
import { useKnotch } from './state'

const LINES: Partial<Record<SymbolName, typeof Check>> = { sparkles: Sparkles, history: History, refresh: RotateCw, close: X, open: ArrowUpRight, check: Check, hand: Hand, next: ChevronRight, link: Link }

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
function Comet({ size, line, color, dash, seconds }: { size: number; line: number; color: string; dash: number; seconds: number }) {
  const strip = useRef<HTMLSpanElement>(null), frames = Math.round(seconds * 30)
  const image = useMemo(() => {
    const key = [size, line, color, dash, frames].join('/')
    const cached = cometImages.get(key)
    if (cached) return cached
    const d = outline(size, line)
    const all = Array.from({ length: frames }, (_, i) => `<path transform="translate(${i * size})" d="${d}" pathLength="100" stroke-dashoffset="${(-100 * i) / frames}"/>`).join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${frames * size}" height="${size}" fill="none" stroke="${color}" stroke-width="${line}" stroke-linecap="round" stroke-dasharray="${dash} ${100 - dash}">${all}</svg>`
    const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
    if (cometImages.size >= 24) cometImages.delete(cometImages.keys().next().value!)
    cometImages.set(key, url)
    return url
  }, [size, line, color, dash, frames])
  useLayoutEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const run = strip.current!.animate([{ transform: 'none' }, { transform: `translateX(${-frames * size}px)` }], { duration: seconds * 1000, iterations: Infinity, easing: `steps(${frames})` })
    return () => run.cancel()
  }, [size, frames, seconds])
  return <span className="absolute inset-0 overflow-hidden"><span ref={strip} className="block h-full will-change-transform" style={{ width: frames * size, backgroundImage: image }} /></span>
}

/** The tool's icon with an outline that shows its state. The badge repeats it, so state never depends on color alone. */
export const StatusOrb = memo(function StatusOrb({ status, provider, size }: { status: AgentStatus; provider: Provider; size: number }) {
  const line = Math.max(1.5, size * 0.07), inset = line + Math.max(1, size * 0.05), color = STATUS_TINT[status]
  const moving = status === 'working' || status === 'processing' || status === 'background', badge = Math.max(9, size * 0.42), mark = MARK[status]
  return (
    <span role="img" aria-label={`${PROVIDER_TITLES[provider]}: ${STATUS_TITLE[status]}`} className="relative block shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className={`absolute inset-0 ${status === 'waiting' ? 'ring-pulse' : ''}`}>
        <path d={outline(size, line)} fill="none" strokeWidth={line} style={{ stroke: status === 'idle' ? 'transparent' : color, strokeOpacity: moving ? 0.28 : 1, transition: 'stroke .35s, stroke-opacity .35s' }} />
      </svg>
      <span className="absolute transition-opacity duration-350" style={{ inset, opacity: status === 'idle' ? 0.6 : 1 }}><ProviderIcon provider={provider} size={size - 2 * inset} /></span>
      {moving && <Comet size={size} line={line} color={color} dash={status === 'processing' ? 50 : 30} seconds={status === 'working' ? 1.3 : 2.2} />}
      {mark && (
        <svg viewBox="0 0 1 1" className="fade absolute overflow-visible" style={{ width: badge, height: badge, right: -1.5, bottom: -1.5 }}>
          <circle cx=".5" cy=".5" r=".5" fill={color} stroke="black" strokeWidth={1.5 / badge} />
          <path d={mark} fill="none" stroke="black" strokeWidth=".15" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  )
})

/** Shows `children` and, when `id` changes, lets the previous content leave with its own animation. */
export function Swap({ id, className, children }: { id: string; className: string; children: ReactNode }) {
  const [now, setNow] = useState(id), [gone, setGone] = useState<{ id: string; node: ReactNode } | null>(null), shown = useRef<ReactNode>(children)
  if (id !== now) { setGone({ id: now, node: shown.current }); setNow(id) }
  useLayoutEffect(() => { shown.current = children })
  useLayoutEffect(() => {
    if (!gone) return
    const timer = setTimeout(() => setGone(null), 80)
    return () => clearTimeout(timer)
  }, [gone])
  return <>{gone && gone.id !== id && <div key={gone.id} inert aria-hidden className={`${className} leaving pointer-events-none`}>{gone.node}</div>}<div key={id} className={className}>{children}</div></>
}

/** One line that loses its middle, not its end, when it does not fit. */
export function Middle({ children: text }: { children: string }) {
  const cut = Math.max(0, text.length - 28)
  return <span className="flex min-w-0"><span className="truncate whitespace-pre">{text.slice(0, cut)}</span><span className={`whitespace-pre ${cut ? 'shrink-0' : 'truncate'}`}>{text.slice(cut)}</span></span>
}
export function Spinner() {
  return <svg role="status" aria-label="Reading limits" viewBox="-8 -8 16 16" className="spokes size-3 text-white">{Array.from({ length: 8 }, (_, i) => <path key={i} d="M0-3.6V-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" transform={`rotate(${i * 45})`} opacity={0.15 + i * 0.09} />)}</svg>
}

export function IconButton({ label, onClick, symbol, size, tint = 'text-secondary' }: { label: string; onClick: () => void; symbol: SymbolName; size: number; tint?: string }) {
  return <button type="button" aria-label={label} title={label} onClick={e => { e.stopPropagation(); onClick() }} className={`press grid shrink-0 place-items-center rounded-full hover:bg-fill-strong ${tint}`} style={{ width: size * 2.1, height: size * 2.1 }}><Symbol name={symbol} size={size} /></button>
}
const PILL = { plain: 'bg-white/10 hover:bg-white/18', deny: 'bg-white/10 text-red hover:bg-white/18', allow: 'bg-green/90 text-black hover:bg-green' }
export function Pill({ onClick, children, kind = 'plain', disabled }: { onClick: () => void; children: ReactNode; kind?: keyof typeof PILL; disabled?: boolean }) {
  return <button type="button" disabled={disabled} onClick={onClick} className={`press h-[25px] shrink-0 rounded-full px-[11px] text-[11.5px] font-semibold whitespace-nowrap disabled:opacity-40 ${PILL[kind]}`}>{children}</button>
}
export function Switch({ on, onChange, label, small }: { on: boolean; onChange: (on: boolean) => void; label: string; small?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`relative shrink-0 rounded-full transition-colors ${small ? 'h-3 w-5' : 'h-[22px] w-[38px]'} ${on ? 'bg-green' : 'bg-white/20'}`}>
      <span className={`absolute top-[1.5px] aspect-square rounded-full bg-white transition-all ${small ? 'h-[9px]' : 'h-[19px]'}`} style={{ left: on ? (small ? 9.5 : 17.5) : 1.5 }} />
    </button>
  )
}
