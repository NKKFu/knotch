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
export function settling(s: Spring, offset: number, velocity: number, epsilon = 0.1): number {
  const w = (2 * Math.PI) / s.response
  const amplitude = Math.abs(offset) + Math.abs(velocity) / w
  if (amplitude <= epsilon) return 0
  return Math.min(2.5, ((s.damping >= 0.9999 ? 1.45 : 1) * Math.log(amplitude / epsilon)) / (s.damping * w))
}

/** Spring response in seconds, scaled by the user's motion preference. */
export function opening(prefs: Pick<Prefs, 'motion' | 'animationSpeed'>): Spring {
  const s = Math.max(0.25, prefs.animationSpeed)
  // The values of the native (Swift) app.
  if (prefs.motion === 'calm') return { response: 0.46 / s, damping: 1 }
  if (prefs.motion === 'lively') return { response: 0.44 / s, damping: 0.66 }
  return { response: 0.42 / s, damping: 0.8 }
}
/** No oscillation when closing: the shape has to land exactly on the physical notch. */
export const closing = (prefs: Pick<Prefs, 'animationSpeed'>): Spring => ({ response: 0.36 / Math.max(0.25, prefs.animationSpeed), damping: 1 })
