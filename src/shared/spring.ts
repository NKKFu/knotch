import type { Prefs } from './types'

export interface Spring { response: number; damping: number }

/** Damped spring solved analytically: exact position and velocity at any instant, so interrupting it never jumps. */
export function evaluate(s: Spring, x0: number, v0: number, t: number): [offset: number, velocity: number] {
  if (t <= 0) return [x0, v0]
  const w = (2 * Math.PI) / s.response
  if (s.damping >= 0.9999) {
    const b = v0 + w * x0, e = Math.exp(-w * t)
    return [(x0 + b * t) * e, (b - w * (x0 + b * t)) * e]
  }
  const wd = w * Math.sqrt(1 - s.damping * s.damping), decay = s.damping * w
  const b = (v0 + decay * x0) / wd
  const e = Math.exp(-decay * t), c = Math.cos(wd * t), n = Math.sin(wd * t)
  const x = e * (x0 * c + b * n)
  return [x, -decay * x + e * wd * (b * c - x0 * n)]
}

/** Time until the movement drops below `epsilon` points. */
export function settling(s: Spring, offset: number, velocity: number, epsilon = 0.25): number {
  const w = (2 * Math.PI) / s.response
  const amplitude = Math.abs(offset) + Math.abs(velocity) / w
  if (amplitude <= epsilon) return 0
  return Math.min(2.5, ((s.damping >= 0.9999 ? 1.45 : 1) * Math.log(amplitude / epsilon)) / (s.damping * w))
}

/** The fewest moments, from 0 to 1, that straight lines can join without leaving the curve by more than `tolerance`. Dense where it bends, sparse where it settles. */
export function knots(at: (progress: number) => number[], steps: number, tolerance: number): number[] {
  const all = Array.from({ length: steps + 1 }, (_, i) => at(i / steps)), out = [0]
  const straight = (a: number, b: number) => {
    const from = all[a]!, to = all[b]!
    for (let i = a + 1; i < b; i++) for (let k = 0; k < from.length; k++)
      if (Math.abs(from[k]! + (to[k]! - from[k]!) * (i - a) / (b - a) - all[i]![k]!) > tolerance) return false
    return true
  }
  for (let a = 0, b = 1; a < steps; b = a + 1) {
    while (b < steps && straight(a, b + 1)) b++
    out.push((a = b) / steps)
  }
  return out
}

/** Spring response in seconds, scaled by the user's motion preference. */
export function opening(prefs: Pick<Prefs, 'motion' | 'animationSpeed'>): Spring {
  const s = Math.max(0.25, prefs.animationSpeed)
  if (prefs.motion === 'calm') return { response: 0.3 / s, damping: 1 }
  if (prefs.motion === 'lively') return { response: 0.3 / s, damping: 0.66 }
  return { response: 0.3 / s, damping: 0.76 }
}
/** No oscillation when closing: the shape has to land exactly on the physical notch. Without one it takes longer to get there, so it starts faster than the opening. */
export const closing = (prefs: Pick<Prefs, 'animationSpeed'>): Spring => ({ response: 0.24 / Math.max(0.25, prefs.animationSpeed), damping: 1 })
