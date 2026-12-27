import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../src/shared/defaults'
import { SystemEvents } from '../src/main/system-events'

const started = vi.hoisted(() => [] as EventEmitter[])
vi.mock('node:child_process', () => ({
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding() { return this } }), stdin: Object.assign(new EventEmitter(), { write() {} }), kill() {} })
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
