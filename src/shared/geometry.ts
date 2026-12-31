import type { Metrics, Notice, Phase, Prefs, Snapshot } from './types'
import { TABS, type TabId } from './widgets'

/** Silhouette parameters, in points. `top` is the radius of the inverted curves that join the edge of the screen. */
export interface Shape { width: number; height: number; top: number; bottom: number; floating?: boolean; detachment?: number; dx?: number; dy?: number }
// Express the attachment spring in points like the other dimensions so the
// same settling tolerance applies to the full corner transformation.
const CORNER_TRAVEL = 32
export const toVector = (s: Shape): number[] => [s.width, s.height, s.top, s.bottom, s.dx ?? 0, s.dy ?? 0, (s.detachment ?? (s.floating ? 1 : 0)) * CORNER_TRAVEL]
export const fromVector = (v: number[]): Shape => ({ width: v[0]!, height: v[1]!, top: v[2]!, bottom: v[3]!, dx: v[4] ?? 0, dy: v[5] ?? 0, detachment: Math.min(1, Math.max(0, (v[6] ?? 0) / CORNER_TRAVEL)) })

export const FOOTER = 12
/** Room on each side of the notch for an indicator. */
export const INDICATOR_WING = 112
/** The other notices say a little more. */
export const NOTICE_WING = 136
/** Room for a notice, or what the agents beside it already use. */
export const noticeWing = (wing: number, style?: Notice['style']) => Math.max(style ? INDICATOR_WING : NOTICE_WING, wing)
/** Height of the strip under the notch, when activity sits there. */
export const STRIP = 26
/** Room around the panel for its shadow. */
export const SHADOW = 60

/** SVG path of the silhouette. `cx` is the horizontal center; y grows downward from the edge of the screen. */
export function shapePath(s: Shape, cx: number): string {
  const h = Math.max(0, s.height), half = Math.max(0, s.width / 2)
  const t = Math.max(0, Math.min(s.top, h / 2))
  // 1.528665 is the extent of a continuous corner: beyond it the sides cannot hold the curve.
  const reach = 1.528665, k = 0.5523
  const r = Math.max(0, Math.min(s.bottom, (h - t) / reach, half / reach))
  const n = (v: number) => Math.round(v * 100) / 100
  const at = (x: number, y: number) => `${n(cx + x)} ${n(y)}`
  // Corner: `u` along the base, `v` along the side, measured from the vertex.
  const p = (side: number, u: number, v: number) => at(side * (half - u * r), h - v * r)
  return [
    `M${at(-half - t, 0)}`,
    `C${at(-half - t + t * k, 0)} ${at(-half, t - t * k)} ${at(-half, t)}`,
    `L${p(-1, 0, reach)}`,
    `C${p(-1, 0, 1.088493)} ${p(-1, 0, 0.868407)} ${p(-1, 0.074911, 0.631494)}`,
    `C${p(-1, 0.16906, 0.372824)} ${p(-1, 0.372824, 0.16906)} ${p(-1, 0.631494, 0.074911)}`,
    `C${p(-1, 0.868407, 0)} ${p(-1, 1.088493, 0)} ${p(-1, reach, 0)}`,
    `L${p(1, reach, 0)}`,
    `C${p(1, 1.088493, 0)} ${p(1, 0.868407, 0)} ${p(1, 0.631494, 0.074911)}`,
    `C${p(1, 0.372824, 0.16906)} ${p(1, 0.16906, 0.372824)} ${p(1, 0.074911, 0.631494)}`,
    `C${p(1, 0, 0.868407)} ${p(1, 0, 1.088493)} ${p(1, 0, reach)}`,
    `L${at(half, t)}`,
    `C${at(half, t - t * k)} ${at(half + t - t * k, 0)} ${at(half + t, 0)}`,
    'Z'
  ].join('')
}

// The same silhouette as pieces that only move and scale, so the graphics card can animate it alone.

const REACH = 1.528665
/** Side of the curve that joins the edge of the screen, as drawn; scaled to the size each moment needs. */
export const FLARE = 16
/** Bottom left corner of `size` points: the same continuous curve as `shapePath`. */
export function cornerPath(size: number): string {
  const p = (u: number, v: number) => `${((u / REACH) * size).toFixed(3)} ${(size - (v / REACH) * size).toFixed(3)}`
  return `M${p(0, REACH)}C${p(0, 1.088493)} ${p(0, 0.868407)} ${p(0.074911, 0.631494)}C${p(0.16906, 0.372824)} ${p(0.372824, 0.16906)} ${p(0.631494, 0.074911)}C${p(0.868407, 0)} ${p(1.088493, 0)} ${p(REACH, 0)}V0Z`
}
/** Left flare: fills the space between the edge of the screen and the side, and goes a little under the body. */
export const flarePath = (size: number) => `M0 0C${size * 0.5523} 0 ${size} ${size * 0.4477} ${size} ${size}H${size + 2}V0Z`

export type Pieces = Record<'position' | 'body' | 'base' | 'leftCorner' | 'rightCorner' | 'leftUpper' | 'rightUpper' | 'leftFlare' | 'rightFlare' | 'shadow' | 'clipLeft' | 'holdLeft' | 'clipRight' | 'holdRight', string>

/** Parts of the way to the edge in which the shoulders grow and, before them, the top corners fold. */
export const JOIN = 0.06, FOLD = 0.2
/** The lengths every piece is linear in: half the width, the height, the flare, the corner and its overlap. */
export function lengthsOf(s: Shape): [half: number, h: number, t: number, reach: number, lap: number, upper: number, start: number] {
  const h = Math.max(0, s.height), half = Math.max(0, s.width / 2), t = Math.max(0, Math.min(s.top, h / 2))
  // Fold the top corners flat before growing the shoulders into the screen edge. Both happen in the last stretch:
  // flat corners look like a box cut off in midair until the shape gets there.
  const detached = s.detachment ?? (s.floating ? 1 : 0)
  const flare = t * Math.max(0, 1 - detached / JOIN), round = Math.min(1, Math.max(0, (detached - JOIN) / FOLD))
  const reach = Math.min(Math.max(0, s.bottom) * REACH, (h - flare) / (1 + round), half)
  const lap = Math.min(2, reach / 8)
  return [half, h, flare, reach, lap, reach * round, (reach - lap) * round]
}

/** CSS transform of each piece, measured from the center of the screen's top edge. `open` is the open panel, whose shadow is drawn at its own size: stretched, it would grow with the panel. */
export function piecesOf(s: Shape, open: { width: number; height: number } = { width: 402, height: 201 }): Pieces {
  const [half, h, t, reach, lap, upper, start] = lengthsOf(s)
  const n = (v: number) => Math.round(v * 1000) / 1000
  const put = (x: number, y: number, sx: number, sy: number) => `translate(${n(x)}px, ${n(y)}px) scale(${n(sx * 10) / 10}, ${n(sy * 10) / 10})`
  return {
    position: `translate(${n(s.dx ?? 0)}px, ${n(s.dy ?? 0)}px)`,
    body: put(-half, start, half / 50, (h - reach + lap - start) / 100),
    base: put(-half + reach - lap, 0, Math.max(0, half - reach + lap) / 50, h / 100),
    leftCorner: put(-half, h - reach, reach / 64, reach / 64),
    rightCorner: put(half, h - reach, -reach / 64, reach / 64),
    leftUpper: put(-half, upper, reach / 64, -upper / 64),
    rightUpper: put(half, upper, -reach / 64, -upper / 64),
    leftFlare: put(-half - t, 0, t / FLARE, t / FLARE),
    rightFlare: put(half + t, 0, -t / FLARE, t / FLARE),
    shadow: put(-half + 1, 0, Math.max(0, s.width - 2) / (open.width - 2), Math.max(0, h - 1) / (open.height - 1)),
    // The window is wider than any shape: moving its frame in by the difference cuts at the side and at the base.
    clipLeft: `translate(calc(50vw - ${n(half)}px), calc(${n(h)}px - 100vh))`, holdLeft: `translate(calc(${n(half)}px - 50vw), calc(100vh - ${n(h)}px))`,
    clipRight: `translate(calc(${n(half)}px - 50vw), 0px)`, holdRight: `translate(calc(50vw - ${n(half)}px), 0px)`
  }
}

/** The tabs of the panel, which go around the notch: the first half on the left. */
export const panelTabs = (prefs: Prefs): TabId[] => TABS.filter(id => id === 'agents' || (!prefs.agentsOnly && prefs.tabs.includes(id)))
/** The least width with room for every tab, and for the settings button after the last one. */
export function leastWidth(m: Metrics, prefs: Prefs): number {
  const tabs = panelTabs(prefs).length
  return m.notch.width + 2 * Math.max(130, 22 + 32 * Math.ceil(tabs / 2), 54 + 32 * Math.floor(tabs / 2))
}
export const expandedSize = (m: Metrics, prefs: Prefs) => ({
  width: Math.max(prefs.expandedWidth, leastWidth(m, prefs)),
  height: Math.max(prefs.expandedHeight, m.notch.height + 150) + FOOTER
})

/** Room for the content of a tab: the panel without the tabs above, "Keep open" below and the space between them. */
export const contentHeight = (m: Metrics, prefs: Prefs) => expandedSize(m, prefs).height - Math.max(m.notch.height, 30) - 3 - 34 - 8
/** Between two tabs in Home: a line and the space around it. */
export const HOME_GAP = 17

/** Turns state into the silhouette of each phase. `wing` is the width of the activity on each side. */
export function shapeFor(phase: Phase, m: Metrics, wing: number, prefs: Prefs, extraHeight = 0, style?: Notice['style']): Shape {
  const { width: w, height: h } = m.notch
  switch (phase) {
    case 'idle':
      // Without a physical notch, the hidden strip still keeps the edge sensitive to the cursor.
      if (!m.physical && prefs.hideWhenIdle) return { width: w, height: 0, top: 0, bottom: 0 }
      return { width: w, height: h, top: m.physical ? 0 : 5, bottom: 9 }
    case 'hover': if (prefs.activityBelow) return { width: w + 26, height: h + (wing ? STRIP : 0) + 4, top: 6, bottom: 14 }
      return { width: w + 2 * wing + 16, height: h + 5, top: 7, bottom: 13 }
    case 'live': if (prefs.activityBelow) return { width: w + 20, height: h + STRIP, top: 6, bottom: 13 }
      return { width: w + 2 * wing, height: h, top: 6, bottom: 12 }
    case 'notification': return shapeFor('live', m, noticeWing(wing, style), prefs)
    case 'expanded': {
      const size = expandedSize(m, prefs)
      return { width: size.width, height: size.height + extraHeight, top: prefs.topRadius, bottom: prefs.cornerRadius }
    }
  }
}

/** `dx` from the center of the screen, `depth` from its top edge. */
export const isInside = (s: Shape, dx: number, depth: number, margin: number) =>
  Math.abs(dx) <= s.width / 2 + margin && depth <= Math.max(s.height, 2) + margin && depth >= -1

/** `dx` and `depth` are the last position outside: beyond an end and at the menu bar's height. Anyone lower came from below. */
export const enteredFromSide = (m: Metrics, s: Shape, dx: number, depth: number) => depth <= m.notch.height + 1 && Math.abs(dx) > s.width / 2
export const isBehindBand = (m: Metrics, depth: number) => depth <= m.notch.height + 14

/** Physical notch from the measures macOS reports, or a small pill on any other screen. */
export function metricsFrom(notch: { width: number; height: number } | null, menuBar: number): Metrics {
  if (notch && notch.height > 0 && notch.width > 0) return { notch, physical: true }
  return { notch: { width: 176, height: Math.min(Math.max(24, menuBar), 32) }, physical: false }
}

/** Keep the grip at the resting strip, independently of the expanding panel. */
export function surfaceLayout(anchor: Snapshot['floating'], phase: Phase, metrics: Metrics, prefs: Prefs,
  wing: number, extra: number, style?: Notice['style'], locked = false) {
  const panel = shapeFor('expanded', metrics, 0, prefs, extra)
  const open = phase === 'expanded'
  const shape = open ? panel : shapeFor(phase, metrics, wing, prefs, extra, style)
  const zero = { x: 0, y: 0 }
  const h = metrics.notch.height, strip = shapeFor(wing ? 'live' : 'idle', metrics, wing, prefs)
  // How far down it reaches away from the edge, without the room for the bar.
  const depth = (phase === 'notification' ? shape : strip).height || h
  if ((anchor || locked) && !shape.height) { shape.height = h; shape.bottom = 10 }
  if (!anchor && metrics.physical && locked && !open) {
    // Leave the status content centered and reserve room beyond it for the lock.
    shape.width += 52
    // The bar goes below the content.
    shape.height = shape.height > h + 6 ? shape.height + 6 : h + 6
  }
  if (!anchor) return { shape, panel, offset: zero, grip: zero, up: false, inset: 0, depth }
  const center = (width: number) => {
    const room = Math.max(0, (anchor.width - width) / 2)
    return Math.max(-room, Math.min(room, anchor.x - anchor.width / 2))
  }
  const grip = { x: center(strip.width), y: Math.min(anchor.y, anchor.height - (strip.height || h)) }
  const x = center(panel.width)
  // Near a side the grip would cover tabs. Give it its own row there.
  const side = Math.abs(x - grip.x) > 1 ? h : 0
  const below = anchor.height - grip.y, above = grip.y + h
  const up = panel.height + side > below && above > below
  const inset = up ? h : side
  panel.height = Math.min(panel.height + inset, up ? above : below)
  const offset = open ? { x, y: up ? above - panel.height : grip.y }
    : { x: center(shape.width), y: Math.min(grip.y, anchor.height - shape.height) }
  panel.floating = shape.floating = true
  panel.dx = x - grip.x
  panel.dy = up ? h - panel.height : 0
  shape.dx = offset.x - grip.x
  shape.dy = offset.y - grip.y
  if (!open) shape.bottom = shape.height / 2
  return { shape, panel, offset, grip, up, inset, depth }
}
