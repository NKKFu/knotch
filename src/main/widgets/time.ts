import type { Count, TimeState } from '@shared/widgets'

const WORK = 25 * 60000, REST = 5 * 60000
const leftOf = (c: Count, now: number) => (c.since ? Math.max(0, c.left - (now - c.since)) : c.left)
const toggle = <T extends Count>(c: T, now: number): T => (c.since ? { ...c, since: undefined, left: leftOf(c, now) } : c.left > 0 ? { ...c, since: now } : c)

/** Lives in the main process, so counting goes on with the panel closed. */
export class Clocks {
  private alarm?: NodeJS.Timeout
  constructor(private read: () => TimeState, private write: (time: TimeState) => void, private ring: (title: string) => void) {}

  run(kind: string, minutes = 0, now = Date.now()): void {
    const t = this.read()
    if (kind === 'timer.start') {
      const total = Math.min(24 * 60, Math.max(1, Math.round(minutes) || 1)) * 60000
      this.set({ ...t, timer: { since: now, left: total, total } })
    } else if (kind === 'timer.extend') {
      if (t.timer.total) this.set({ ...t, timer: { ...t.timer, left: t.timer.left + 60000, total: t.timer.total + 60000 } })
    } else if (kind === 'pomodoro.skip') {
      const rest = !t.pomodoro.rest, total = rest ? REST : WORK
      this.set({ ...t, pomodoro: { left: total, total, rest, rounds: t.pomodoro.rounds + (rest ? 1 : 0), since: now } })
    } else if (kind === 'timer.toggle') this.set({ ...t, timer: toggle(t.timer, now) })
    else if (kind === 'timer.reset') this.set({ ...t, timer: { left: 0, total: 0 } })
    else if (kind === 'pomodoro.toggle') this.set({ ...t, pomodoro: toggle(t.pomodoro, now) })
    else if (kind === 'pomodoro.reset') this.set({ ...t, pomodoro: { left: WORK, total: WORK, rest: false, rounds: 0 } })
    else if (kind === 'stopwatch.toggle') {
      const s = t.stopwatch
      this.set({ ...t, stopwatch: s.since ? { elapsed: s.elapsed + now - s.since } : { elapsed: s.elapsed, since: now } })
    } else if (kind === 'stopwatch.reset') this.set({ ...t, stopwatch: { elapsed: 0 } })
  }
  private set(time: TimeState): void { this.write(time); this.schedule() }
  /** One timeout for whichever count ends first. */
  private schedule(): void {
    clearTimeout(this.alarm)
    const now = Date.now(), t = this.read()
    const waits = [t.timer, t.pomodoro].filter(c => c.since).map(c => leftOf(c, now))
    if (waits.length) this.alarm = setTimeout(() => this.expire(), Math.min(...waits))
  }
  private expire(): void {
    const now = Date.now(), t = this.read()
    let { timer, pomodoro } = t
    if (timer.since && leftOf(timer, now) <= 0) { timer = { left: 0, total: 0 }; this.ring('Timer finished') }
    if (pomodoro.since && leftOf(pomodoro, now) <= 0) {
      const rest = !pomodoro.rest, total = rest ? REST : WORK
      pomodoro = { left: total, total, rest, rounds: pomodoro.rounds + (rest ? 1 : 0) }
      this.ring(rest ? 'Time for a break' : 'Back to focus')
    }
    this.set({ ...t, timer, pomodoro })
  }
  private paused: string[] = []
  setEnabled(on: boolean): void {
    if (!on && !this.paused.length) {
      const time = this.read()
      this.paused = (['timer', 'pomodoro', 'stopwatch'] as const).filter(k => time[k].since)
      for (const name of this.paused) this.run(name + '.toggle')
    } else if (on) {
      for (const name of this.paused) this.run(name + '.toggle')
      this.paused = []
    }
  }
  stop(): void { clearTimeout(this.alarm) }
}
