import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cornerPath, FLARE, flarePath, fromVector, piecesOf, shapePath, toVector, type Pieces, type Shape } from '@shared/geometry'
import { evaluate, settling, type Spring } from '@shared/spring'

interface Morph { from: number[]; velocity: number[]; to: number[]; spring: Spring; duration: number }

function sample(m: Morph, t: number): { values: number[]; speeds: number[] } {
  if (t >= m.duration) return { values: m.to, speeds: [0, 0, 0, 0] }
  const pairs = m.to.map((to, i) => evaluate(m.spring, m.from[i]! - to, m.velocity[i]!, t))
  return { values: pairs.map(([offset], i) => m.to[i]! + offset), speeds: pairs.map(([, v]) => v) }
}

const FRAME = 1 / 60, SHADOW_FADE = 250

// Repeated opens and closes share keyframes. Mid-flight reversals still use
// the exact sampled velocity and never displace the common transitions.
const transitions = new Map<string, Record<keyof Pieces, Keyframe[]>>()
function keyframes(m: Morph) {
  const key = m.velocity.every(v => !v) ? JSON.stringify([m.from, m.to, m.spring]) : ''
  const cached = key && transitions.get(key)
  if (cached) return cached
  const count = Math.ceil(m.duration / FRAME)
  const tracks = {} as Record<keyof Pieces, Keyframe[]>
  for (let i = 0; i <= count; i++) {
    const frame = piecesOf(fromVector(sample(m, i / count * m.duration).values))
    for (const name of Object.keys(frame) as (keyof Pieces)[]) (tracks[name] ??= []).push({ transform: frame[name] })
  }
  if (key) {
    if (transitions.size >= 12) transitions.delete(transitions.keys().next().value!)
    transitions.set(key, tracks)
  }
  return tracks
}

/**
 * The black silhouette, built from pieces that only move and scale. Every frame of a movement is computed in advance and handed
 * to the graphics card, so nothing this process or the computer is busy with can make it stutter.
 * Interrupting a movement keeps its position and velocity.
 */
export function Surface({ shape, springFor, elevated, edge, hidden, children }: {
  shape: Shape; springFor: (growing: boolean) => Spring; elevated: boolean; edge: string; hidden: boolean; children: ReactNode
}) {
  const nodes = useRef<Partial<Record<keyof Pieces, HTMLElement | null>>>({}), outline = useRef<SVGSVGElement>(null), line = useRef<SVGPathElement>(null)
  const morph = useRef<Morph | null>(null), current = useRef(shape), runs = useRef<Animation[]>([])
  const at = (name: keyof Pieces) => (node: HTMLElement | null) => { nodes.current[name] = node }
  const { width, height, top, bottom } = shape

  useLayoutEffect(() => {
    const target = { width, height, top, bottom }, to = toVector(target), lead = runs.current[0]
    const { values, speeds } = morph.current && lead ? sample(morph.current, Number(lead.currentTime ?? 0) / 1000) : { values: toVector(current.current), speeds: [0, 0, 0, 0] }
    const spring = springFor(width >= values[0]! && height >= values[1]!)
    const duration = Math.max(...to.map((v, i) => settling(spring, values[i]! - v, speeds[i]!)))
    for (const run of runs.current) { run.onfinish = null; run.cancel() }
    runs.current = []
    morph.current = null
    current.current = target

    const all = Object.entries(nodes.current) as [keyof Pieces, HTMLElement][], rest = piecesOf(target)
    const clips = all.filter(([name]) => name.startsWith('clip') || name.startsWith('hold'))
    const settle = () => {
      morph.current = null
      runs.current = []
      // At rest the content already fits: without clips it needs no layers of its own.
      for (const [, node] of clips) { node.style.transform = 'none'; node.style.overflow = 'visible' }
      line.current!.setAttribute('d', shapePath(target, 0))
      outline.current!.style.opacity = '1'
    }
    for (const [name, node] of all) node.style.transform = rest[name]
    if (duration < 0.02 || matchMedia('(prefers-reduced-motion: reduce)').matches) { settle(); return }

    const m: Morph = { from: values, velocity: speeds, to, spring, duration }
    const tracks = keyframes(m)
    for (const [name, node] of clips) if (name.startsWith('clip')) node.style.overflow = 'hidden'
    outline.current!.style.opacity = '0'
    runs.current = all.map(([name, node]) => node.animate(tracks[name], { duration: duration * 1000 }))
    morph.current = m
    runs.current[0]!.onfinish = settle
  }, [width, height, top, bottom])

  return (
    <div className="absolute inset-0 transition-opacity" style={{ opacity: hidden ? 0 : 1, transitionDuration: hidden ? '100ms' : '220ms' }}>
      <div className="pointer-events-none absolute inset-0" style={{ opacity: elevated ? 1 : 0, transition: `opacity ${SHADOW_FADE}ms ease-out` }}><i ref={at('shadow')} className="piece rounded-b-[30px]" style={{ width: 400, height: 200, boxShadow: '0 6px 28px rgb(0 0 0 / .5)' }} /></div>
      <div className="pointer-events-none absolute inset-0">
        <i ref={at('body')} className="piece size-[100px] bg-black" /><i ref={at('base')} className="piece size-[100px] bg-black" />
        {(['left', 'right'] as const).map(side => <i key={side} ref={at(`${side}Corner`)} className="piece size-16"><svg width="64" height="64" className="block"><path d={cornerPath(64)} /></svg></i>)}
        {(['left', 'right'] as const).map(side => <i key={side} ref={at(`${side}Flare`)} className="piece" style={{ width: FLARE, height: FLARE }}><svg width={FLARE} height={FLARE} className="block overflow-visible"><path d={flarePath(FLARE)} /></svg></i>)}
      </div>
      {/* Two rectangles that slide with the edges, each undone inside, cut the content without redrawing it. */}
      <div ref={at('clipLeft')} className="absolute inset-0"><div ref={at('holdLeft')} className="absolute inset-0">
        <div ref={at('clipRight')} className="absolute inset-0"><div ref={at('holdRight')} className="absolute inset-0">{children}</div></div>
      </div></div>
      {/* One point up: the top stroke stays off screen and only the visible outline appears. */}
      <svg ref={outline} className="pointer-events-none absolute -top-px left-1/2 size-px overflow-visible transition-opacity duration-200"><path ref={line} fill="none" strokeWidth="1" style={{ stroke: edge, transition: 'stroke .45s' }} /></svg>
    </div>
  )
}
