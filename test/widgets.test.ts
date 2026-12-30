import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { contentHeight, HOME_GAP, INDICATOR_WING, metricsFrom, NOTICE_WING, shapeFor } from '@shared/geometry'
import { homeTray, liveWing, MUSIC_WING, panelExtra } from '../src/shared/phase'
import { emptyAgents } from '../src/main/agents/store'
import { describe, expect, it, vi } from 'vitest'
import { applyLine, compareMedia, flip, mainOf, Media, nowPlaying, readSources, scriptFor } from '../src/main/widgets/media'
import { parseBattery, parseMemory, parseNetwork } from '../src/main/widgets/system'
import { Clocks } from '../src/main/widgets/time'
import { merge, PrefsFile } from '../src/main/prefs'
import { parseNotice } from '../src/main/system-events'
import { defaults } from '../src/shared/defaults'
import { emptyWidgets, homeRest, homeTabs, type MediaState } from '../src/shared/widgets'

vi.mock('electron', () => ({ shell: {} }))
const processes = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn<(file: string, args: string[], options: { timeout: number }, reply: (error: Error | null, stdout: string, stderr: string) => void) => void>()
}))
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<object>(), ...processes }))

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
describe('media of every app', () => {
  const item = (id: string, over: Record<string, unknown> = {}) => ({ id, app: id, bundleIdentifier: `app.${id}`, title: `track ${id}`, artist: 'x', playing: false, elected: false, duration: 200, can: [0, 1, 2], ...over })
  const read = (list: unknown[], before = [] as ReturnType<typeof readSources> & object) => readSources(JSON.stringify({ type: 'sources', list }), before)!
  it('lists them in a steady order and keeps covers that did not change', () => {
    const first = read([item('1', { artworkData: 'AA', artworkMimeType: 'image/png' }), item('2', { elected: 1, playing: 1, can: [4, 5] })])
    expect(first.map(s => [s.id, s.playing, s.control, s.skips])).toEqual([['1', false, false, false], ['2', true, true, true]])
    const next = read([item('3'), item('2'), item('1', { sameArtwork: true }), item('4', { title: '' })], first)
    expect(next.map(s => s.id)).toEqual(['1', '2', '3'])
    expect(next[0]!.artwork).toBe('data:image/png;base64,AA')
    expect(read([item('1')], first)[0]!.artwork).toBeUndefined()
    expect(readSources('nope', [])).toBeNull()
  })
  it('puts what plays first, then the app that gets the media keys', () => {
    expect(mainOf(read([item('1'), item('2', { elected: true })]))).toBe('2')
    expect(mainOf(read([item('1', { playing: true }), item('2', { elected: true })]))).toBe('1')
    expect(mainOf([])).toBeUndefined()
  })
  it('announces a start, a resume, a pause and a new track, once each', () => {
    let heard = new Map<string, string>()
    const step = (...list: unknown[]) => { const r = compareMedia(heard, read(list)); heard = r.heard; return r.news && [r.news.source.id, r.news.playing] }
    const on = { playing: true }
    expect(step(item('1'))).toBeUndefined()
    expect(step(item('1', on))).toEqual(['1', true])
    expect(step(item('1', on))).toBeUndefined()
    expect(step(item('1', { ...on, title: 'next' }), item('2'))).toEqual(['1', true])
    expect(step(item('1', { title: 'next' }), item('2', on))).toEqual(['2', true])
    expect(step(item('1', { title: 'next' }), item('2'))).toEqual(['2', false])
    expect(step(item('1', { ...on, title: 'next' }), item('2'))).toEqual(['1', true])
    expect(step(item('2'))).toBeUndefined()
    // An app's alert sound.
    expect(step(item('3', { ...on, duration: 2 }))).toBeUndefined()
  })
  it('pauses and resumes from where the track is', () => {
    const [on] = read([item('1', { playing: true, elapsedTime: 10, timestamp: new Date(1000).toISOString() })])
    const off = flip(on!, false, 6000)
    expect(off).toMatchObject({ playing: false, elapsed: 15, at: 6000 })
    expect(flip(off, true, 9000)).toMatchObject({ playing: true, elapsed: 15, at: 9000 })
    expect(flip(off, false, 9000)).toBe(off)
  })
  it('writes AppleScript only for the apps that have it', () => {
    expect(scriptFor('com.spotify.client', 'toggle')).toBe('if application id "com.spotify.client" is running then tell application id "com.spotify.client" to playpause')
    expect(scriptFor('com.apple.Music', 12.7)).toContain('set player position to 12')
    expect(scriptFor('com.brave.Browser', 'toggle')).toBeNull()
  })
  it('opens Spotify after an Automation denial and restores controls when it gets the media keys', () => {
    const root = mkdtempSync(join(tmpdir(), 'knotch-media-'))
    const resources = join(root, 'Resources')
    mkdirSync(resources)
    mkdirSync(join(root, 'Frameworks', 'MediaRemoteAdapter.framework'), { recursive: true })
    writeFileSync(join(resources, 'knotch-media.pl'), '')
    writeFileSync(join(resources, 'mediaremote-adapter.pl'), '')
    const stdout = new PassThrough()
    processes.spawn.mockReturnValueOnce(Object.assign(new EventEmitter(), { stdout, kill: vi.fn() }))
    processes.execFile.mockClear()
    let state: MediaState = { available: true, sources: [] }
    const media = new Media(resources, next => { state = next })
    const publish = (spotifyElected: boolean) => stdout.write(JSON.stringify({ type: 'sources', list: [
      item('1', { bundleIdentifier: 'com.spotify.client', path: '/Applications/Spotify.app', elected: spotifyElected }),
      item('2', { bundleIdentifier: 'com.brave.Browser', elected: !spotifyElected })
    ] }) + '\n')
    try {
      media.start()
      publish(false)
      media.send('toggle', '1')
      expect(processes.execFile.mock.calls[0]?.[0]).toBe('/usr/bin/osascript')
      processes.execFile.mock.calls[0]?.[3](new Error('Denied'), '', 'Not authorized to send Apple events to Spotify. (-1743)')
      expect(state.sources.map(s => [s.control, s.playing])).toEqual([[false, false], [true, false]])
      expect(processes.execFile.mock.calls[1]?.slice(0, 2)).toEqual(['/usr/bin/open', ['-a', '/Applications/Spotify.app']])
      publish(true)
      expect(state.sources.map(s => s.control)).toEqual([true, false])
      media.send('toggle', '1')
      expect(processes.execFile.mock.calls[2]?.slice(0, 2)).toEqual(['/usr/bin/perl', [join(resources, 'knotch-media.pl'), join(root, 'Frameworks', 'MediaRemoteAdapter.framework', 'MediaRemoteAdapter'), 'send', '1', '2']])
    } finally {
      media.stop()
      rmSync(root, { recursive: true, force: true })
    }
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
  it('keeps up to four known tiles in Home, in order, and shows those with their tab on', () => {
    const p = merge(defaults('darwin'), { tabs: ['music', 'files'], home: ['files', 'home', 'nope', 'files', 'agents', 'time', 'music', 'system'] })
    expect(p.home).toEqual(['files', 'agents', 'time', 'music'])
    expect(homeTabs(p)).toEqual(['files', 'agents', 'music'])
  })
  it('grows Home to fit whole tabs, up to most of the screen, and gives way to a request', () => {
    const metrics = { notch: { width: 185, height: 32 }, physical: true, screen: 982 }, one = contentHeight(metrics, defaults('darwin'))
    const extra = (home: string[], screen = 982, pending: unknown[] = []) => panelExtra({ metrics: { ...metrics, screen }, prefs: merge(defaults('darwin'), { home }), agents: { ...emptyAgents(), pending } as never, widgets: { ...emptyWidgets(), tab: 'home' } })
    expect(extra([])).toBe(0)
    expect(extra(['music'])).toBe(0)
    expect(extra(['music', 'system'])).toBe(one + HOME_GAP)
    expect(extra(['music', 'system', 'time', 'files'], 700)).toBeCloseTo(700 * 0.8 - 244)
    expect(extra(['music', 'system'], 982, [{}])).toBe(0)
  })
  it('gives a tab in Home the height chosen for it, within what it needs', () => {
    const metrics = { notch: { width: 185, height: 32 }, physical: true, screen: 982 }, base = merge(defaults('darwin'), { home: ['music', 'calendar'] }), one = contentHeight(metrics, base)
    const p = merge(base, { homeHeights: { music: 20, calendar: 300.4, home: 200, nope: 200, time: 'x' } })
    expect(p.homeHeights).toEqual({ music: 148, calendar: 300 })
    const extra = (prefs: typeof p) => panelExtra({ metrics, prefs, agents: emptyAgents(), widgets: { ...emptyWidgets(), tab: 'home' } })
    expect(extra(p)).toBe(148 + 300 + HOME_GAP - one)
    // Customizing it makes room for the tools to add.
    const editing = panelExtra({ metrics, prefs: p, agents: emptyAgents(), widgets: { ...emptyWidgets(), tab: 'home' }, editingHome: true })
    expect(homeRest(p)).not.toContain('music')
    expect(editing).toBe(extra(p) + homeTray(p))
    // Lower than a tab of its own, the panel gets shorter.
    expect(extra(merge(base, { home: ['calendar'], homeHeights: { calendar: 100 } }))).toBe(100 - one)
  })
  it('offers music and the calendar only where they work, also with settings saved before', () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), mac = defaults('darwin')
    expect([mac.tabs, mac.home]).toEqual([['home', 'music', 'agents', 'system', 'files', 'calendar', 'time', 'shortcuts'], ['agents', 'music', 'calendar']])
    expect([defaults('linux').tabs, defaults('win32').home]).toEqual([['home', 'agents', 'system', 'files', 'time', 'shortcuts'], ['agents']])
    writeFileSync(join(folder, 'preferences.json'), JSON.stringify({ format: 5, tabs: mac.tabs, home: ['calendar', 'files', 'music'] }))
    const { tabs, home } = new PrefsFile(folder).load('win32')
    expect([tabs, home]).toEqual([defaults('win32').tabs, ['files']])
    expect(new PrefsFile(folder).load('darwin')).toMatchObject({ tabs: mac.tabs, home: ['calendar', 'files', 'music'] })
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
    widgets.media = { available: true, main: '1', sources: [{ id: '1', app: '', bundle: '', elected: true, control: true, skips: true, title: 'a', artist: '', album: '', playing: true, duration: 0, elapsed: 0, at: 0, rate: 1 }] }
    expect(liveWing({ agents: emptyAgents(), prefs, widgets })).toBe(MUSIC_WING)
    expect(liveWing({ agents: emptyAgents(), prefs: { ...prefs, musicCompact: false }, widgets })).toBe(0)
  })
})
