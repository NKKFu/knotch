import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { cornerPath, FLARE, flarePath, fromVector, lengthsOf, piecesOf, toVector, type Pieces, type Shape } from '@shared/geometry'
import { evaluate, knots, settling, type Spring } from '@shared/spring'

interface Morph { from: number[]; velocity: number[]; to: number[]; spring: Spring; duration: number; open: Shape }

function sample(m: Morph, t: number): { values: number[]; speeds: number[] } {
  if (t >= m.duration) return { values: m.to, speeds: Array<number>(m.to.length).fill(0) }
  const pairs = m.to.map((to, i) => evaluate(m.spring, m.from[i]! - to, m.velocity[i]!, t))
  return { values: pairs.map(([offset], i) => m.to[i]! + offset), speeds: pairs.map(([, v]) => v) }
}

// Frames are chosen for the curve, not the display: closer to it than one per 120 Hz refresh, with fewer of them.
const STEP = 1 / 480, TOLERANCE = 0.2, SHADOW_FADE = 145
type Part = [keyof Pieces, HTMLElement]
const durationOf = (spring: Spring, from: number[], to: number[], speeds: number[]) =>
  Math.max(...to.map((v, i) => settling(spring, from[i]! - v, speeds[i]!)))
const transitionKey = (from: number[], to: number[], spring: Spring, open: Shape) => JSON.stringify([from, to, spring, open.width, open.height, open.floating])

// Repeated opens and closes share keyframes. Mid-flight reversals still use
// the exact sampled velocity and never displace the common transitions.
const transitions = new Map<string, Record<keyof Pieces, Keyframe[]>>()
function keyframes(m: Morph) {
  const key = m.velocity.every(v => !v) ? transitionKey(m.from, m.to, m.spring, m.open) : ''
  const cached = key && transitions.get(key)
  if (cached) return cached
  const at = (progress: number) => fromVector(sample(m, progress * m.duration).values)
  const tracks = {} as Record<keyof Pieces, Keyframe[]>
  const lengths = (progress: number) => {
    const shape = at(progress)
    return [...lengthsOf(shape), shape.dx ?? 0, shape.dy ?? 0]
  }
  for (const offset of knots(lengths, Math.ceil(m.duration / STEP), TOLERANCE)) {
    const frame = piecesOf(at(offset), m.open)
    for (const name of Object.keys(frame) as (keyof Pieces)[]) (tracks[name] ??= []).push({ offset, transform: frame[name] })
  }
  if (key) {
    if (transitions.size >= 12) transitions.delete(transitions.keys().next().value!)
    transitions.set(key, tracks)
  }
  return tracks
}

function buildRuns(parts: Part[], m: Morph) {
  const tracks = keyframes(m)
  // Docked, nothing moves sideways: an animation that stays in place would still give everything inside another layer.
  // Nor does what has no height all along.
  const moves = parts.filter(([name]) => tracks[name].some(k => k.transform !== tracks[name][0]!.transform) && !tracks[name].every(k => String(k.transform).endsWith(', 0)')))
  return (moves.length ? moves : parts.slice(0, 1)).map(([name, node]) => new Animation(new KeyframeEffect(node, tracks[name], { duration: m.duration * 1000 })))
}

/** Only the transforms move. Interruptions preserve position and velocity. */
export function Surface({ shape, panel, springFor, elevated, hidden, instant, moving, children }: {
  shape: Shape; panel: Shape; springFor: (growing: boolean) => Spring; elevated: boolean; hidden: boolean; instant?: boolean; moving?: boolean; children: ReactNode
}) {
  const nodes = useRef<Partial<Record<keyof Pieces, HTMLElement | null>>>({})
  const morph = useRef<Morph | null>(null), current = useRef(shape), runs = useRef<Animation[]>([])
  const at = (name: keyof Pieces) => (node: HTMLElement | null) => { nodes.current[name] = node }
  const { width, height, top, bottom, dx = 0, dy = 0, floating } = shape
  const prepared = useRef<{ key: string; runs: Animation[] } | null>(null)
  const { response, damping } = springFor(true)

  // Let Chromium parse the next opening's transforms once, before an interaction.
  // These animations have no start time and consume no frames until play().
  useEffect(() => {
    if (moving || elevated || hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const task = requestIdleCallback(() => {
      const from = toVector({ width, height, top, bottom, dx, dy, floating }), to = toVector(panel), spring = { response, damping }
      const velocity = Array<number>(to.length).fill(0), key = transitionKey(from, to, spring, panel)
      if (prepared.current?.key === key) return
      const duration = durationOf(spring, from, to, velocity)
      const runs = buildRuns(Object.entries(nodes.current) as Part[], { from, to, spring, velocity, duration, open: panel })
      prepared.current = { key, runs }
    })
    return () => cancelIdleCallback(task)
  }, [moving, elevated, hidden, width, height, top, bottom, panel.width, panel.height, panel.top, panel.bottom, dx, dy, floating, panel.dx, panel.dy, response, damping])

  useLayoutEffect(() => {
    const target = { width, height, top, bottom, dx, dy, floating }, to = toVector(target), lead = runs.current[0]
    const { values, speeds } = morph.current && lead ? sample(morph.current, Number(lead.currentTime ?? 0) / 1000) : { values: toVector(current.current), speeds: Array<number>(to.length).fill(0) }
    const spring = springFor(height > values[1]! || (height === values[1] && width >= values[0]!))
    const duration = durationOf(spring, values, to, speeds)
    for (const run of runs.current) { run.onfinish = null; run.cancel() }
    runs.current = []
    morph.current = null
    current.current = target

    const all = Object.entries(nodes.current) as Part[], rest = piecesOf(target, panel)
    const clips = all.filter(([name]) => name.startsWith('clip') || name.startsWith('hold'))
    const settle = () => {
      morph.current = null
      runs.current = []
      // At rest the content already fits: without clips it needs no layers of its own.
      for (const [, node] of clips) { node.style.transform = 'none'; node.style.overflow = 'visible' }
    }
    for (const [name, node] of all) node.style.transform = rest[name]
    if (instant || duration < 0.02 || matchMedia('(prefers-reduced-motion: reduce)').matches) { settle(); return }

    const m: Morph = { from: values, velocity: speeds, to, spring, duration, open: panel }
    const cached = prepared.current
    if (cached && speeds.every(v => !v) && cached.key === transitionKey(values, to, spring, panel)) {
      runs.current = cached.runs
      prepared.current = null
    } else runs.current = buildRuns(all, m)
    for (const [name, node] of clips) if (name.startsWith('clip')) node.style.overflow = 'hidden'
    morph.current = m
    runs.current[0]!.onfinish = settle
    for (const run of runs.current) run.play()
  }, [width, height, top, bottom, dx, dy, floating])

  return (
    <div ref={at('position')} className="absolute inset-0 transition-opacity" style={{ opacity: hidden ? 0 : 1, transitionDuration: hidden ? '100ms' : '220ms' }}>
      <div className="pointer-events-none absolute inset-0" style={{ opacity: elevated && !floating ? 1 : 0, transition: `opacity ${SHADOW_FADE}ms ease-out` }}><i ref={at('shadow')} className="piece" style={{ width: panel.width - 2, height: panel.height - 1, borderRadius: floating ? panel.bottom : `0 0 ${panel.bottom}px ${panel.bottom}px`, boxShadow: '0 6px 28px rgb(0 0 0 / .5)' }} /></div>
      <div className="notch-shell pointer-events-none absolute inset-0 origin-top fill-(--shell)">
        <i ref={at('body')} className="piece size-[100px] bg-(--shell)" /><i ref={at('base')} className="piece notch-base size-[100px] bg-(--shell)" />
        {(['left', 'right'] as const).map(side => <i key={side} ref={at(`${side}Corner`)} className="piece size-16"><svg width="64" height="64" className="block"><path d={cornerPath(64)} /></svg></i>)}
        {(['left', 'right'] as const).map(side => <i key={side} ref={at(`${side}Upper`)} className="piece size-16"><svg width="64" height="64" className="block"><path d={cornerPath(64)} /></svg></i>)}
        {(['left', 'right'] as const).map(side => <i key={side} ref={at(`${side}Flare`)} className="piece notch-flare"><svg width={FLARE} height={FLARE} className="block overflow-visible"><path d={flarePath(FLARE)} /></svg></i>)}
      </div>
      {/* Two rectangles that slide with the edges, each undone inside, cut the content without redrawing it. */}
      <div ref={at('clipLeft')} className="absolute inset-0"><div ref={at('holdLeft')} className="absolute inset-0">
        <div ref={at('clipRight')} className="absolute inset-0"><div ref={at('holdRight')} className="absolute inset-0">{children}</div></div>
      </div></div>
    </div>
  )
}
