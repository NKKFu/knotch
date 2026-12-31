import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Notice, Prefs } from '../src/shared/types'
import { writeSecure } from '../src/main/files'
import { onceEach, Widgets } from '../src/main/widgets'
import { fakeHub } from './helpers'

const env = vi.hoisted(() => ({ copied: '', messages: [] as string[], icon: async (_path: string): Promise<string> => 'icon' }))
vi.mock('electron', () => ({
  app: { getFileIcon: async (path: string) => { const icon = await env.icon(path); return { toDataURL: () => icon } }, getAppPath: () => '.', focus() {} },
  clipboard: { readText: async () => env.copied, writeText: async () => {} },
  dialog: { showMessageBox: async ({ message }: { message: string }) => { env.messages.push(message); return { response: 0 } } },
  nativeImage: { createThumbnailFromPath: async () => { throw new Error('None') } }, shell: {}
}))

const board = vi.hoisted(() => ({ changes: 0, secret: false, missing: false }))
vi.mock('../src/main/pasteboard', () => ({ pasteboard: async () => (board.missing ? null : { count: () => board.changes, concealed: () => board.secret }) }))

const DAY = 864e5, posix = process.platform !== 'win32', path = process.env['PATH'], platform = process.platform
let widgets: Widgets | undefined
afterEach(() => {
  widgets?.stop(); widgets = undefined
  vi.useRealTimers(); vi.restoreAllMocks()
  process.env['PATH'] = path; Object.defineProperty(process, 'platform', { value: platform })
  env.copied = ''; env.messages = []; env.icon = async () => 'icon'
  Object.assign(board, { changes: 0, secret: false, missing: false })
})
const until = (ready: () => boolean) => vi.waitFor(() => { if (!ready()) throw new Error('Not yet') }, { timeout: 5000, interval: 10 })
const script = (file: string, body: string) => { writeFileSync(file, '#!/bin/sh\n' + body); chmodSync(file, 0o755) }
function open(prefs: Partial<Prefs>, saved: Record<string, unknown> = {}, folder = mkdtempSync(join(tmpdir(), 'knotch-'))) {
  const hub = fakeHub(), notices: Omit<Notice, 'id'>[] = []
  hub.set({ prefs: { ...hub.state.prefs, home: [], ...prefs } })
  for (const [name, value] of Object.entries(saved)) writeFileSync(join(folder, name), JSON.stringify(value))
  const all = widgets = new Widgets(hub, folder, folder, () => {}, () => {}, notice => notices.push(notice))
  const set = (patch: Partial<Prefs>) => { hub.set({ prefs: { ...hub.state.prefs, ...patch } }); all.update() }
  return { hub, folder, all, set, notices, state: () => hub.state.widgets! }
}

describe('the shelf', () => {
  it('keeps what was added or removed while the icons were being read', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), [a, b, c] = ['a', 'b', 'c'].map(name => { const file = join(folder, name); writeFileSync(file, ''); return file }) as [string, string, string]
    let answer = () => {}
    const read = new Promise<void>(done => { answer = done })
    env.icon = async file => { await read; return 'icon of ' + file }
    const { all, state } = open({ tabs: ['files', 'shortcuts'] }, { 'shelf.json': [{ path: a }, { path: b }], 'launchers.json': [{ kind: 'folder', title: 'a', target: a }, { kind: 'folder', title: 'b', target: b }] }, folder)
    // The reading at launch is still waiting for its icons.
    all.handle({ kind: 'files.add', paths: [c] })
    all.handle({ kind: 'files.remove', path: a })
    all.handle({ kind: 'launcher.remove', index: 0 })
    answer()
    await until(() => state().files.every(f => f.icon))
    await new Promise(done => setTimeout(done, 20))
    expect(state().files.map(f => [f.path, f.icon])).toEqual([[c, 'icon of ' + c], [b, 'icon of ' + b]])
    expect(state().launchers.map(l => [l.target, l.icon])).toEqual([[b, 'icon of ' + b]])
  })
  it('opens with damaged lists, and goes on when nothing can be saved', () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), file = join(folder, 'file'), error = vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(file, '')
    const damaged = open({ tabs: ['files', 'shortcuts', 'clipboard'] }, { 'shelf.json': [null, 1, { path: file }], 'clipboard.json': [null], 'launchers.json': [null, {}] })
    expect(damaged.state()).toMatchObject({ files: [{ path: file }], clips: [], launchers: [] })
    damaged.all.stop()
    // A file where the folder should be.
    const { all, state } = open({ tabs: ['files'] }, {}, join(file, 'missing'))
    all.handle({ kind: 'files.add', paths: [file] })
    expect(state().files).toHaveLength(1)
    expect(error).toHaveBeenCalled()
  })
  it('leaves no half-written file behind', () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-'))
    expect(() => writeSecure(folder, 'x')).toThrow()
    expect(readdirSync(join(folder, '..')).filter(name => name.startsWith(folder.split(/[\\/]/).pop()! + '.'))).toEqual([])
  })
})

it('forgets copied text after 7 days, also while the app stays open', async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 10) })
  const clip = (id: number, days: number, favorite = false) => ({ id, text: String(id), at: Date.now() - days * DAY, favorite })
  const { state, folder } = open({ tabs: ['clipboard'] }, { 'clipboard.json': [clip(1, 1), clip(2, 8), clip(3, 30, true)] })
  const saved = () => (JSON.parse(readFileSync(join(folder, 'clipboard.json'), 'utf8')) as { id: number }[]).map(c => c.id)
  expect(state().clips.map(c => c.id)).toEqual([1, 3])
  expect(saved()).toEqual([1, 3])
  vi.setSystemTime(Date.UTC(2026, 0, 17))
  await vi.advanceTimersByTimeAsync(10 * 60000)
  expect(state().clips.map(c => c.id)).toEqual([3])
  expect(saved()).toEqual([3])
})

describe('the clipboard history on a Mac', () => {
  const start = async () => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const opened = open({ tabs: ['clipboard'] })
    await vi.advanceTimersByTimeAsync(0)
    const copy = async (text: string, secret = false) => { env.copied = text; board.secret = secret; board.changes++; await vi.advanceTimersByTimeAsync(700); return opened.state().clips.map(c => c.text) }
    return { ...opened, copy }
  }
  it('keeps new copies, and never what a password manager marked', async () => {
    env.copied = 'before'
    const { copy } = await start()
    await vi.advanceTimersByTimeAsync(1400)
    expect(await copy('a')).toEqual(['a'])
    expect(await copy('password', true)).toEqual(['a'])
    expect(await copy('b')).toEqual(['b', 'a'])
  })
  it('does not take a password copied while the text was being read', async () => {
    const { copy } = await start()
    const { clipboard } = await import('electron')
    vi.spyOn(clipboard, 'readText').mockImplementationOnce(async () => { board.changes++; board.secret = true; return 'password' })
    expect(await copy('a')).toEqual([])
    await vi.advanceTimersByTimeAsync(1400)
    expect(await copy('b')).toEqual(['b'])
  })
  it('sees a mark that a password manager adds after the text', async () => {
    const { copy } = await start(), { clipboard } = await import('electron')
    vi.spyOn(clipboard, 'readText').mockImplementationOnce(async () => { board.secret = true; return 'password' })
    expect(await copy('password')).toEqual([])
    await vi.advanceTimersByTimeAsync(1400)
    expect(await copy('b')).toEqual(['b'])
  })
  it('keeps nothing when it cannot tell passwords apart', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    board.missing = true
    const { copy } = await start()
    expect(await copy('a')).toEqual([])
  })
})

describe('the calendar', () => {
  it.runIf(posix)('uses a recent reading again, and never lets an older answer win', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), calls = join(folder, 'calls')
    // The first quiet reading is slow, and finishes after the one that follows.
    script(join(folder, 'knotch-calendar'), `echo "$*" >> '${calls}'\ncase "$*" in quiet) sleep 0.4; s=prompt;; *) s=ready;; esac\necho '{"status":"'$s'","events":[],"reminders":[]}'`)
    const asked = () => (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').slice(0, -1) : [])
    const { all, state } = open({ tabs: ['home', 'calendar'], home: ['calendar'], meetingNotice: true }, {}, folder)
    await until(() => asked().length === 1)
    all.handle({ kind: 'tab', tab: 'calendar' }); all.setOpen(true)
    await until(() => state().calendar.status === 'ready')
    await new Promise(done => setTimeout(done, 500))
    expect(state().calendar.status).toBe('ready')
    const before = asked().length
    all.handle({ kind: 'tab', tab: 'home' }); all.setOpen(false); all.setOpen(true)
    await new Promise(done => setTimeout(done, 100))
    expect(asked()).toHaveLength(before)
  })
  it.runIf(posix)('follows its settings at once, without waiting for the next reading', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), calls = join(folder, 'calls'), start = Date.now() + 180000
    const event = { title: 'Standup', start, end: start + 900000, allDay: false, color: '#fff' }
    script(join(folder, 'knotch-calendar'), `echo "$*" >> '${calls}'\necho '${JSON.stringify({ status: 'ready', events: [event], reminders: [] })}'`)
    const asked = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [])
    const { state, set, notices } = open({ tabs: ['calendar'], reminders: true, meetingNotice: true }, {}, folder)
    await until(() => !!state().calendar.upcoming)
    expect(notices.map(n => n.title)).toEqual(['Standup'])
    set({ meetingNotice: false })
    expect(state().calendar.upcoming).toBeUndefined()
    set({ reminders: false })
    await until(() => asked().length === 3)
    // Never the permission prompt: only the tab may cause it.
    expect(asked().sort()).toEqual(['quiet', 'reminders quiet', 'reminders quiet'])
    set({ hoverDelay: 1 })
    set({ tabs: [] })
    await new Promise(done => setTimeout(done, 50))
    expect(asked()).toHaveLength(3)
    set({ tabs: ['calendar'], meetingNotice: true })
    await until(() => !!state().calendar.upcoming)
  })
  it('announces every meeting five minutes before, also those that overlap', () => {
    vi.useFakeTimers()
    const { hub, all, notices, state } = open({ tabs: ['calendar'], meetingNotice: true }), start = Date.now(), minutes = 60000
    const events = [['A', 6], ['B', 6], ['C', 7]].map(([title, at]) => ({ title: String(title), start: start + Number(at) * minutes, end: start + 60 * minutes, allDay: false, color: '' }))
    hub.set({ widgets: { ...state(), calendar: { status: 'ready', events, reminders: [] } } })
    ;(all as unknown as { plan(): void }).plan()
    const after = (ms: number) => { vi.advanceTimersByTime(ms); return notices.map(n => n.title).join('') }
    expect([after(0.9 * minutes), after(0.2 * minutes), after(0.8 * minutes), after(0.2 * minutes)]).toEqual(['', 'AB', 'AB', 'ABC'])
    // Two at once wait in line instead of taking each other's place.
    expect(new Set(notices.map(n => n.key)).size).toBe(3)
    expect([state().calendar.upcoming?.title, after(6 * minutes), state().calendar.upcoming?.title, after(minutes), state().calendar.upcoming]).toEqual(['A', 'ABC', 'C', 'ABC', undefined])
  })
  it('shows an event of two calendars once, with its link', () => {
    const event = { title: 'A', start: 1, end: 2, allDay: false, color: 'red' }, link = 'https://meet.google.com/x'
    expect(onceEach([event, { ...event, title: 'B' }, { ...event, color: 'blue', link }, { ...event, end: 3 }])).toEqual([{ ...event, link }, { ...event, title: 'B', link: undefined }, { ...event, end: 3, link: undefined }])
  })
})

it('explains in the chosen language why nothing was added', async () => {
  const { all } = open({ tabs: ['shortcuts'], language: 'pt-BR' })
  env.copied = 'not a link'
  all.handle({ kind: 'launcher.add', type: 'url' })
  await until(() => env.messages.length > 0)
  expect(env.messages).toEqual(['Copie um link antes de adicioná-lo.'])
})

it.runIf(posix)('ends everything a command started, on Windows too', async () => {
  const { all, state, folder } = open({ tabs: ['terminal'] }), log = join(folder, 'log')
  script(join(folder, 'cmd.exe'), 'echo ready\nexec sleep 20')
  script(join(folder, 'taskkill'), `echo "$*" > '${log}'\nkill "$2"`)
  process.env['PATH'] = folder + delimiter + path
  Object.defineProperty(process, 'platform', { value: 'win32' })
  all.handle({ kind: 'terminal.run', command: 'x' })
  await until(() => state().terminal.output.includes('ready'))
  all.handle({ kind: 'terminal.stop' })
  await until(() => state().terminal.running === false)
  expect(readFileSync(log, 'utf8')).toMatch(/^\/pid \d+ \/t \/f\n$/)
})
