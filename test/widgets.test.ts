import { INDICATOR_WING, metricsFrom, NOTICE_WING, shapeFor } from '@shared/geometry'
import { liveWing, MUSIC_WING } from '../src/shared/phase'
import { emptyAgents } from '../src/main/agents/store'
import { describe, expect, it, vi } from 'vitest'
import { applyLine, nowPlaying } from '../src/main/widgets/media'
import { parseBattery, parseMemory, parseNetwork } from '../src/main/widgets/system'
import { Clocks } from '../src/main/widgets/time'
import { merge } from '../src/main/prefs'
import { parseNotice } from '../src/main/system-events'
import { defaults } from '../src/shared/defaults'
import { emptyWidgets } from '../src/shared/widgets'

describe('system readings', () => {
  it('parses memory, network and battery', () => {
    expect(parseMemory('(page size of 16384 bytes)\nPages wired down: 10.\nPages purgeable: 2.\nAnonymous pages: 20.\nPages occupied by compressor: 4.')).toBe(32 * 16384)
    expect(parseNetwork('en0 1500 <Link#4> aa:bb 10 0 1000 5 0 200 0\nutun0 1380 <Link#9> 1 0 9 1 0 9 0')).toEqual([1000, 200])
    expect(parseBattery(' -InternalBattery-0 (id=1)\t80%; discharging; 3:12 remaining')).toEqual({ level: 0.8, charging: false, plugged: false, remaining: '3:12' })
  })
})
describe('now playing', () => {
  it('accumulates diffs and drops nulls', () => {
    const first = applyLine({}, '{"type":"data","diff":false,"payload":{"title":"A","artist":"B","playing":true}}')!
    const next = applyLine(first, '{"type":"data","diff":true,"payload":{"playing":false,"artist":null}}')!
    expect(nowPlaying(next)).toMatchObject({ title: 'A', artist: '', playing: false })
    expect(applyLine(next, 'not json')).toBeNull()
  })
})
describe('clocks', () => {
  it('counts, pauses and rings once', () => {
    vi.useFakeTimers()
    let time = emptyWidgets().time
    const ring = vi.fn(), clocks = new Clocks(() => time, t => { time = t }, ring)
    clocks.run('timer.start', 1)
    vi.advanceTimersByTime(20000)
    clocks.run('timer.toggle')
    vi.advanceTimersByTime(120000)
    expect(ring).not.toHaveBeenCalled()
    expect(time.timer.left).toBe(40000)
    clocks.run('timer.toggle')
    vi.advanceTimersByTime(40000)
    expect(ring).toHaveBeenCalledExactlyOnceWith('Timer finished')
    clocks.run('pomodoro.toggle')
    vi.advanceTimersByTime(25 * 60000)
    expect(time.pomodoro).toMatchObject({ rest: true, left: 5 * 60000 })
    clocks.stop(); vi.useRealTimers()
  })
})
describe('tab preferences', () => {
  it('keeps agents and drops unknown tabs and zones', () => {
    const p = merge(defaults('darwin'), { tabs: ['clipboard', 'nope'], timeZones: ['Europe/Paris', 'No/Where'] })
    expect(p.tabs).toEqual(['agents', 'clipboard'])
    expect(p.timeZones).toEqual(['Europe/Paris'])
  })
  it('leaves the clipboard history off until asked for', () => expect(defaults('darwin').tabs).not.toContain('clipboard'))
})

describe('system notices', () => {
  it('turns a helper line into an indicator and ignores anything else', () => {
    const notice = parseNotice('{"type":"notice","key":"volume","symbol":"speaker.wave.2.fill","tint":"white","title":"Volume","level":0.5,"duration":1.4}', s => s)
    expect(notice).toMatchObject({ key: 'system-volume', style: 'indicator', level: 0.5, duration: 1.4 })
    expect(parseNotice('{"type":"hud"}', s => s)).toBeNull()
    expect(parseNotice('nope', s => s)).toBeNull()
  })
})

describe('activity beside the notch', () => {
  it('announces a track without growing below the notch or cutting the agents', () => {
    const prefs = defaults('darwin'), metrics = metricsFrom({ width: 185, height: 32 }, 32)
    const track = (wing: number, p = prefs) => shapeFor('notification', metrics, wing, p, 0, 'track')
    expect(track(0)).toMatchObject({ width: 185 + 2 * INDICATOR_WING, height: 32 })
    expect(track(229)).toEqual(shapeFor('live', metrics, 229, prefs))
    const below = { ...prefs, activityBelow: true }
    expect(track(62, below)).toEqual(shapeFor('live', metrics, 62, below))
    // Neither does any other notice.
    expect(shapeFor('notification', metrics, 0, prefs)).toMatchObject({ width: 185 + 2 * NOTICE_WING, height: 32 })
    expect(shapeFor('notification', metrics, 229, prefs, 0, 'indicator')).toEqual(shapeFor('live', metrics, 229, prefs))
    expect(shapeFor('notification', metrics, 0, below)).toEqual(shapeFor('live', metrics, 62, below))
  })
  it('gives way to agents and shows music only while it plays', () => {
    const prefs = defaults('darwin'), widgets = emptyWidgets()
    expect(liveWing({ agents: emptyAgents(), prefs, widgets })).toBe(0)
    widgets.media.now = { title: 'a', artist: '', album: '', playing: true, duration: 0, elapsed: 0, at: 0, rate: 1 }
    expect(liveWing({ agents: emptyAgents(), prefs, widgets })).toBe(MUSIC_WING)
    expect(liveWing({ agents: emptyAgents(), prefs: { ...prefs, musicCompact: false }, widgets })).toBe(0)
  })
})
