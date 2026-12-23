import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { cornerPath, FLARE, flarePath, fromVector, piecesOf, shapePath, toVector, type Pieces, type Shape } from '@shared/geometry'
import { evaluate, settling, type Spring } from '@shared/spring'

interface Morph { from: number[]; velocity: number[]; to: number[]; spring: Spring; duration: number }

function sample(m: Morph, t: number): { values: number[]; speeds: number[] } {
  if (t >= m.duration) return { values: m.to, speeds: [0, 0, 0, 0] }
  const pairs = m.to.map((to, i) => evaluate(m.spring, m.from[i]! - to, m.velocity[i]!, t))
  return { values: pairs.map(([offset], i) => m.to[i]! + offset), speeds: pairs.map(([, v]) => v) }
}

const FRAME = 1 / 120, SHADOW_FADE = 250
type Part = [keyof Pieces, HTMLElement]
const durationOf = (spring: Spring, from: number[], to: number[], speeds: number[]) =>
  Math.max(...to.map((v, i) => settling(spring, from[i]! - v, speeds[i]!)))
const transitionKey = (from: number[], to: number[], spring: Spring) => JSON.stringify([from, to, spring])

// Repeated opens and closes share keyframes. Mid-flight reversals still use
// the exact sampled velocity and never displace the common transitions.
const transitions = new Map<string, Record<keyof Pieces, Keyframe[]>>()
function keyframes(m: Morph) {
  const key = m.velocity.every(v => !v) ? transitionKey(m.from, m.to, m.spring) : ''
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

function buildRuns(parts: Part[], m: Morph) {
  const tracks = keyframes(m)
  return parts.map(([name, node]) => new Animation(new KeyframeEffect(node, tracks[name], { duration: m.duration * 1000 })))
}

/** Only the transforms move. Interruptions preserve position and velocity. */
export function Surface({ shape, panel, springFor, elevated, edge, hidden, instant, children }: {
  shape: Shape; panel: Shape; springFor: (growing: boolean) => Spring; elevated: boolean; edge: string; hidden: boolean; instant?: boolean; children: ReactNode
}) {
  const nodes = useRef<Partial<Record<keyof Pieces, HTMLElement | null>>>({}), outline = useRef<SVGSVGElement>(null), line = useRef<SVGPathElement>(null)
  const morph = useRef<Morph | null>(null), current = useRef(shape), runs = useRef<Animation[]>([])
  const at = (name: keyof Pieces) => (node: HTMLElement | null) => { nodes.current[name] = node }
  const { width, height, top, bottom } = shape
  const prepared = useRef<{ key: string; runs: Animation[] } | null>(null)
  const { response, damping } = springFor(true)

  // Let Chromium parse the next opening's transforms once, before an interaction.
  // These animations have no start time and consume no frames until play().
  useEffect(() => {
    if (elevated || hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const task = requestIdleCallback(() => {
      const from = [width, height, top, bottom], to = toVector(panel), spring = { response, damping }
      const velocity = [0, 0, 0, 0], key = transitionKey(from, to, spring)
      if (prepared.current?.key === key) return
      const duration = durationOf(spring, from, to, velocity)
      const runs = buildRuns(Object.entries(nodes.current) as Part[], { from, to, spring, velocity, duration })
      prepared.current = { key, runs }
    })
    return () => cancelIdleCallback(task)
  }, [elevated, hidden, width, height, top, bottom, panel.width, panel.height, panel.top, panel.bottom, response, damping])

  useLayoutEffect(() => {
    const target = { width, height, top, bottom }, to = toVector(target), lead = runs.current[0]
    const { values, speeds } = morph.current && lead ? sample(morph.current, Number(lead.currentTime ?? 0) / 1000) : { values: toVector(current.current), speeds: [0, 0, 0, 0] }
    const spring = springFor(height > values[1]! || (height === values[1] && width >= values[0]!))
    const duration = durationOf(spring, values, to, speeds)
    for (const run of runs.current) { run.onfinish = null; run.cancel() }
    runs.current = []
    morph.current = null
    current.current = target

    const all = Object.entries(nodes.current) as Part[], rest = piecesOf(target)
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
    if (instant || duration < 0.02 || matchMedia('(prefers-reduced-motion: reduce)').matches) { settle(); return }

    const m: Morph = { from: values, velocity: speeds, to, spring, duration }
    const cached = prepared.current
    if (cached && speeds.every(v => !v) && cached.key === transitionKey(values, to, spring)) {
      runs.current = cached.runs
      prepared.current = null
    } else runs.current = buildRuns(all, m)
    for (const [name, node] of clips) if (name.startsWith('clip')) node.style.overflow = 'hidden'
    outline.current!.style.opacity = '0'
    morph.current = m
    runs.current[0]!.onfinish = settle
    for (const run of runs.current) run.play()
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
