import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../src/shared/defaults'
import { SystemEvents } from '../src/main/system-events'

type Helper = EventEmitter & { stdout: EventEmitter; written: string[]; killed: boolean }
const started = vi.hoisted(() => [] as Helper[])
vi.mock('node:child_process', () => ({
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding() { return this } }), stdin: Object.assign(new EventEmitter(), { writable: true, write(line: string) { child.written.push(line) } }), written: [] as string[], killed: false, kill() { child.killed = true } }) as Helper
    started.push(child)
    return child
  }
}))
const platform = process.platform
afterEach(() => { vi.useRealTimers(); Object.defineProperty(process, 'platform', { value: platform }) })

it('starts the notices helper again whenever it stops once in a while, and gives up on one that never works', () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const events = new SystemEvents(import.meta.filename, () => defaults('darwin'), () => {})
  events.update()
  for (let day = 1; day <= 10; day++) {
    vi.advanceTimersByTime(864e5)
    started.at(-1)!.emit('close')
    vi.advanceTimersByTime(60000)
    expect(started).toHaveLength(day + 1)
  }
  for (let i = 0; i < 10; i++) { started.at(-1)!.emit('close'); vi.advanceTimersByTime(60000) }
  expect(started.length).toBeLessThan(17)
  events.stop()
})

it('reads the system through the helper only while the System tab is watched', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  started.length = 0
  const lines: string[] = [], prefs = { ...defaults('darwin'), indicators: [], replaceSystemHUD: false, inFullscreen: 'show' as const }
  const events = new SystemEvents(import.meta.filename, () => prefs, line => lines.push(line))
  events.update()
  expect(started).toHaveLength(0)
  expect(await events.sample()).toBeUndefined()
  events.watch(true)
  const helper = started[0]!, asked = events.sample()
  // An older helper reads only the configuration, and must not lose it.
  const request = JSON.parse(helper.written.at(-1)!) as { sample: number }
  expect(request).toEqual({ ...JSON.parse(helper.written[0]!) as object, sample: 1 })
  // An answer can arrive in pieces, among notices.
  helper.stdout.emit('data', '{"type":"notice"}\n{"type":"sample","id":1,"mem')
  helper.stdout.emit('data', 'oryUsed":5}\n')
  expect(await asked).toMatchObject({ memoryUsed: 5 })
  expect(lines).toEqual(['{"type":"notice"}'])
  const late = events.sample()
  vi.advanceTimersByTime(3000)
  expect(await late).toBeUndefined()
  // An answer that comes too late is not the next one's.
  const next = events.sample()
  helper.stdout.emit('data', '{"type":"sample","id":2,"memoryUsed":6}\n{"type":"sample","id":3,"memoryUsed":7}\n')
  expect(await next).toMatchObject({ memoryUsed: 7 })
  const orphan = events.sample()
  helper.emit('close')
  expect(await orphan).toBeUndefined()
  vi.advanceTimersByTime(2000)
  const cut = events.sample()
  events.watch(false)
  expect(await cut).toBeUndefined()
  expect(started[1]!.killed).toBe(true)
  events.stop()
})
