import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { NoticeCenter } from '../src/main/notices'
import { defaults } from '../src/shared/defaults'
import { merge, PrefsFile } from '../src/main/prefs'
import { emptyAgents } from '../src/main/agents/store'
import { clock, elapsed, untilReset, usagePercent } from '../src/shared/format'
import { enteredFromSide, FOLD, fromVector, isInside, JOIN, lengthsOf, metricsFrom, piecesOf, shapeFor, shapePath, toVector } from '../src/shared/geometry'
import { agentStrip, phaseOf, stripSelector, wingOf } from '../src/shared/phase'
import { afterRest, REST } from '../src/shared/rest'
import { closing, evaluate, knots, opening, settling } from '../src/shared/spring'
import { notchBackground, notchTextColors, readableTint } from '../src/shared/tint'
import type { AgentSession } from '../src/shared/types'

const notch = metricsFrom({ width: 185, height: 32 }, 33), pill = metricsFrom(null, 0), prefs = defaults('darwin')
const session = (id: string, status: AgentSession['status']): AgentSession => ({ id, provider: 'claude', sessionID: id, status, lastEventAt: 1 })

describe('geometry', () => {
  it('matches the physical notch exactly while idle', () => expect(shapeFor('idle', notch, 0, prefs)).toMatchObject({ width: 185, height: 32, top: 0 }))
  it('is a pill, or nothing, on screens without a notch', () => {
    expect(shapeFor('idle', pill, 0, { ...prefs, hideWhenIdle: false })).toMatchObject({ width: 176, height: 24 })
    expect(shapeFor('idle', pill, 0, { ...prefs, hideWhenIdle: true }).height).toBe(0)
  })
  it('keeps the edge sensitive when the pill is hidden', () => {
    const hidden = shapeFor('idle', pill, 0, prefs)
    expect(isInside(hidden, 0, 0, 4)).toBe(true)
    expect(isInside(hidden, 0, 20, 4)).toBe(false)
  })
  it('draws the same segments at any size, without invalid numbers', () => {
    const count = (d: string) => d.replace(/[^A-Z]/g, '')
    const paths = [shapeFor('idle', pill, 0, prefs), shapeFor('live', notch, 72, prefs), shapeFor('expanded', notch, 0, prefs)].map(s => shapePath(s, 400))
    expect(new Set(paths.map(count)).size).toBe(1)
    expect(paths.join()).not.toMatch(/NaN|Infinity/)
  })
  it('tells an end from below', () => {
    const live = shapeFor('live', notch, 62, prefs)
    expect([[200, 20], [-200, 20], [200, 60], [0, 60]].map(([dx, depth]) => enteredFromSide(notch, live, dx!, depth!))).toEqual([true, true, false, false])
  })
})

describe('spring', () => {
  it('starts where it was and settles on the target without overshooting when closing', () => {
    const s = closing(prefs), end = settling(s, 400, 0)
    expect(evaluate(s, 400, 30, 0)).toEqual([400, 30])
    expect(Math.abs(evaluate(s, 400, 0, end)[0])).toBeLessThan(0.2)
    for (let t = 0; t < end; t += 0.01) expect(evaluate(s, 400, 0, t)[0]).toBeGreaterThanOrEqual(0)
  })
  it('reports a velocity consistent with its position', () => {
    const s = { response: 0.42, damping: 0.8 }, [a] = evaluate(s, 100, -50, 0.1), [b] = evaluate(s, 100, -50, 0.1001), [, v] = evaluate(s, 100, -50, 0.1)
    expect((b - a) / 0.0001).toBeCloseTo(v, -1)
  })
})

describe('phase and sides', () => {
  it('has one order of precedence', () => {
    const all = { expanded: true, hasNotice: true, hovering: true, hasLive: true }
    expect(phaseOf(all)).toBe('expanded')
    expect(phaseOf({ ...all, expanded: false })).toBe('notification')
    expect(phaseOf({ ...all, expanded: false, hasNotice: false })).toBe('hover')
    expect(phaseOf({ expanded: false, hasNotice: false, hovering: false, hasLive: true })).toBe('live')
  })
  it('never hides whoever is waiting behind +N', () => {
    const sessions = [...Array.from({ length: 9 }, (_, i) => session(`a${i}`, 'working')), session('z', 'waiting')]
    const { shown, hidden } = agentStrip({ ...emptyAgents(), sessions })
    expect(shown.map(s => s.id)).toContain('z')
    expect(hidden).toBe(2)
  })
  it('gives the longer Portuguese words room when several sessions wait', () => {
    const agents = { ...emptyAgents(), sessions: [session('a', 'waiting'), session('b', 'waiting')] }
    expect([wingOf(agents), wingOf(agents, true, 'pt-BR'), wingOf({ ...agents, sessions: agents.sessions.slice(1) }, true, 'pt-BR')]).toEqual([67, 92, 62])
  })
  it('takes no room when every session is idle', () => expect(wingOf({ ...emptyAgents(), sessions: [session('a', 'idle')] })).toBe(0))
  it('reuses an unchanged strip and updates the clock, priority, and unread counts', () => {
    const select = stripSelector(), a = { ...session('a', 'working'), turnStartedAt: 10 }
    const agents = { ...emptyAgents(), sessions: [a] }
    const first = select({ agents })
    expect(first.since).toBe(10)
    expect(select({ agents: { ...agents, sessions: [{ ...a, activity: 'Changed', lastEventAt: 12 }] } })).toBe(first)
    expect(select({ agents: { ...agents, sessions: [{ ...a, turnStartedAt: 20 }] } }).since).toBe(20)
    expect(select({ agents: { ...agents, sessions: [session('b', 'waiting'), a, session('c', 'done')], unseen: ['c'] } }))
      .toMatchObject({ active: 2, waiting: 1, finished: 1, status: 'waiting', since: undefined })
  })
})

describe('format', () => {
  it('writes times', () => { expect(clock(3723)).toBe('1:02:03'); expect(elapsed(185)).toBe('3m 05s'); expect(untilReset({ label: '', usedPercent: 0, resetsAt: 134 * 60000 }, 0)).toBe('2h14m') })
  it('adds up to 100', () => { const w = { label: '', usedPercent: 33.5 }; expect(usagePercent(w, true) + usagePercent(w, false)).toBe(100) })
})

describe('preferences', () => {
  it('drops the first format\'s default delays, but keeps what was chosen', () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), file = new PrefsFile(folder)
    writeFileSync(join(folder, 'preferences.json'), JSON.stringify({ hoverDelay: 0.14, collapseDelay: 1, expandedHeight: 304 }))
    expect(file.load('darwin')).toMatchObject({ hoverDelay: prefs.hoverDelay, collapseDelay: 1, expandedHeight: 304, notchColor: '#000000' })
    writeFileSync(join(folder, 'preferences.json'), JSON.stringify({ format: 2, agentProviders: ['codex'] }))
    expect(file.load('darwin').agentProviders).toEqual(['codex', 'antigravity', 'opencode', 'cursor', 'gemini'])
    file.save({ ...prefs, agentProviders: ['codex'] })
    expect(file.load('darwin').agentProviders).toEqual(['codex'])
    writeFileSync(join(folder, 'preferences.json'), JSON.stringify({ format: 3, hoverDelay: 0.04, collapseDelay: 0.3 }))
    expect(file.load('darwin')).toMatchObject({ hoverDelay: 0, collapseDelay: 0.3 })
    file.save({ ...prefs, hoverDelay: 0.14, notchColor: '#193549' })
    expect(file.load('darwin')).toMatchObject({ hoverDelay: 0.14, notchColor: '#193549', openNotchColor: null })
    writeFileSync(join(folder, 'preferences.json'), JSON.stringify({ format: 5, notchColor: '#193549', openNotchColor: '#ffffff' }))
    const separate = file.load('darwin')
    expect(separate).toMatchObject({ notchColor: '#193549', openNotchColor: '#ffffff', separateNotchColors: true })
    expect(merge(separate, { openNotchColor: 'white' }).openNotchColor).toBe('#ffffff')
    expect(merge(separate, { openNotchColor: null }).openNotchColor).toBeNull()
    file.save(merge(separate, { separateNotchColors: false }))
    const shared = file.load('darwin')
    expect(shared).toMatchObject({ openNotchColor: '#ffffff', separateNotchColors: false })
    expect(notchBackground(shared, true)).toBe('#193549')
    expect(notchBackground(merge(shared, { separateNotchColors: true }), true)).toBe('#ffffff')
  })
  it('ignores damaged values and unknown keys', () => {
    const p = merge(prefs, { hoverDelay: 'x', expandedWidth: 99999, agentProviders: ['claude', 'nope'], sounds: false, extra: 1, animationSpeed: NaN, notchColor: '#19354980' })
    expect(p).toMatchObject({ hoverDelay: prefs.hoverDelay, expandedWidth: 1000, agentProviders: ['claude'], sounds: false, animationSpeed: 1, notchColor: '#000000' })
    expect(p).not.toHaveProperty('extra')
  })
})

it('keeps readable tints and adjusts low-contrast text on light and dark notch backgrounds', () => {
  expect(readableTint('#5c9cff', '#000000')).toBe('#5c9cff')
  // Also over a button inside a card, a sixth of the way to the color of the text.
  const channel = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
  const light = (hex: string) => [1, 3, 5].reduce((sum, at, i) => sum + channel(Number.parseInt(hex.slice(at, at + 2), 16)) * [0.2126, 0.7152, 0.0722][i]!, 0)
  const ratio = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)
  for (const [background, card] of [['#000000', '#2e2e2e'], ['#ffffff', '#d1d1d1'], ['#193549', '#405768'], ['#f2f2f7', '#c9c9cd']] as const) {
    const { secondary, tertiary } = notchTextColors(background)
    for (const color of [secondary, tertiary, readableTint(background, background), readableTint('#ff615c', background)])
      for (const surface of [background, card]) expect(ratio(color, surface), `${color} on ${surface}`).toBeGreaterThanOrEqual(4.45)
  }
  // On a middle gray it gets as close as it can.
  expect([readableTint('#ffffff', '#777777'), readableTint('#777777', '#777777')]).toEqual(['#ffffff', '#000000'])
})

it('notices wait in line, and the same key updates in place', () => {
  vi.useFakeTimers()
  const seen: (string | undefined)[] = [], center = new NoticeCenter(n => seen.push(n?.title))
  const post = (key: string, title: string) => center.post({ key, title, detail: '', kind: 'done', duration: 1 })
  post('a', 'one'); post('b', 'two'); post('a', 'one again')
  vi.advanceTimersByTime(2100)
  expect(seen).toEqual(['one', 'one again', 'two', undefined])
  vi.useRealTimers()
})

it('shows a level at once, and brings back what it interrupted', () => {
  vi.useFakeTimers()
  const seen: (string | undefined)[] = [], center = new NoticeCenter(n => seen.push(n?.title))
  const post = (key: string, level?: number) => center.post({ key, title: key, detail: '', kind: 'done', duration: 1, level })
  post('agent'); post('volume', 0.5); post('brightness', 0.5); post('volume', 0.6)
  expect(seen).toEqual(['agent', 'volume', 'brightness', 'volume'])
  vi.advanceTimersByTime(2100)
  expect(seen.slice(4)).toEqual(['agent', undefined])
  vi.useRealTimers()
})

describe('the pieces of the silhouette', () => {
  const read = (t: string) => { const [x, y, sx, sy] = [...t.matchAll(/-?[\d.]+/g)].map(Number) as [number, number, number, number]; return { x, y, sx, sy } }
  it('cover the same outline as the path', () => {
    for (const s of [shapeFor('live', notch, 72, prefs), shapeFor('expanded', pill, 0, prefs), shapeFor('notification', notch, 0, prefs)]) {
      const p = piecesOf(s), body = read(p.body), base = read(p.base), left = read(p.leftCorner), right = read(p.rightCorner)
      expect(body.x).toBeCloseTo(-s.width / 2); expect(body.x + body.sx * 100).toBeCloseTo(s.width / 2, 1)
      expect(base.sy * 100).toBeCloseTo(s.height, 1)
      expect(left.y + left.sy * 64).toBeCloseTo(s.height, 1); expect(right.x).toBeCloseTo(s.width / 2)
      expect(base.x).toBeLessThan(left.x + left.sx * 64) // No seam between neighbors.
      expect(body.y + body.sy * 100).toBeGreaterThan(left.y)
    }
  })
  it('follow the spring between few frames, at least as closely as one frame per refresh', () => {
    for (const [from, to, spring] of [[shapeFor('idle', notch, 0, prefs), shapeFor('expanded', notch, 0, prefs, 120), opening(prefs)],
      [shapeFor('expanded', notch, 0, prefs, 120), shapeFor('live', notch, 72, prefs), closing(prefs)], [shapeFor('idle', pill, 0, prefs), shapeFor('expanded', pill, 0, prefs), opening({ ...prefs, motion: 'lively' })]] as const) {
      const start = toVector(from), end = toVector(to), duration = Math.max(...end.map((v, i) => settling(spring, start[i]! - v, 0)))
      const at = (p: number) => lengthsOf(fromVector(p >= 1 ? end : end.map((v, i) => v + evaluate(spring, start[i]! - v, 0, p * duration)[0])))
      /** The furthest that straight lines between these moments get from the real movement. */
      const strays = (moments: number[]) => Math.max(...moments.slice(1).flatMap((b, i) => {
        const a = moments[i]!, first = at(a), last = at(b)
        return [0.2, 0.4, 0.6, 0.8].flatMap(f => at(a + (b - a) * f).map((v, k) => Math.abs(first[k]! + (last[k]! - first[k]!) * f - v)))
      }))
      const refreshes = Math.ceil(duration * 120), few = knots(at, Math.ceil(duration * 480), 0.2)
      expect([few[0], few.at(-1)]).toEqual([0, 1])
      expect(few.length).toBeLessThan(refreshes * 0.75)
      expect(strays(few)).toBeLessThan(0.25)
      expect(strays(few)).toBeLessThan(strays(Array.from({ length: refreshes + 1 }, (_, i) => i / refreshes)))
    }
  })
  it('flattens the upper corners before growing the shoulders and reverses without a seam', () => {
    const shape = shapeFor('live', notch, 72, prefs)
    const attached = toVector(shape), floating = toVector({ ...shape, floating: true })
    for (let i = 0; i <= 40; i++) {
      const t = (i + .5) / 41, between = fromVector(attached.map((v, j) => v + t * (floating[j]! - v)))
      const p = piecesOf(between), upper = read(p.leftUpper), flare = read(p.leftFlare), lower = read(p.leftCorner)
      // Never both, and neither before the last stretch: flat corners in midair look cut off.
      expect(upper.sy < 0).toBe(t > JOIN)
      expect(flare.sy > 0).toBe(t < JOIN)
      if (t > JOIN + FOLD) expect(upper.sy).toBeCloseTo(-lower.sy, 2)
      expect(upper.y + upper.sy * 64).toBeCloseTo(0, 1)
      expect(read(p.body).y).toBeLessThanOrEqual(upper.y)
      // The corners of one side share its height.
      expect(upper.y).toBeLessThanOrEqual(lower.y + .01)
    }
  })
  it('vanish with the shape', () => expect(JSON.stringify(piecesOf({ width: 176, height: 0, top: 0, bottom: 0 }))).not.toMatch(/NaN|Infinity/))
})

describe('cleaning up at rest', () => {
  it('waits for the panel to stay closed, once per rest', () => {
    vi.useFakeTimers()
    try {
      const tidy = vi.fn(), moved = afterRest(tidy)
      vi.advanceTimersByTime(REST - 1)
      moved(true)
      vi.advanceTimersByTime(REST * 10)
      expect(tidy).not.toHaveBeenCalled()
      moved(false)
      vi.advanceTimersByTime(REST - 1)
      moved(false)
      vi.advanceTimersByTime(REST - 1)
      expect(tidy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(REST * 10)
      expect(tidy).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })
})
