import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { AgentStore } from '../src/main/agents/store'
import type { AgentEvent } from '../src/main/agents/reducer'
import { CodexWatcher } from '../src/main/agents/codex'
import { Hub } from '../src/main/hub'
import { wingOf } from '../src/shared/phase'
import { fakeHub } from '../test/helpers'

const median = (ms: number[]) => +ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)]!.toFixed(2)
const temporary = () => mkdtempSync(join(tmpdir(), 'knotch-bench-'))

it('replays 100 bursts of 100 events across 64 sessions with 500 history entries', async () => {
  const folder = temporary()
  try {
    const hub = new Hub(fakeHub().state), now = Date.now()
    const history = Array.from({ length: 500 }, (_, i) => ({ id: String(i), provider: 'codex', project: 'project', outcome: 'done', startedAt: now - 10000, endedAt: now }))
    writeFileSync(join(folder, 'agent-history.json'), JSON.stringify(history))
    const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
    const sample = (i: number): AgentEvent => ({ sessionID: String(i % 64), provider: 'codex', kind: { type: 'toolStarted', name: 'Terminal', summary: 'echo ' + i }, time: now + i, origin: 'passive' })
    for (let i = 0; i < 64; i++) store.apply(sample(i))
    await tick()
    let bytes = 0, events = 64, width = 0
    hub.onPatch(patch => { bytes += Buffer.byteLength(JSON.stringify(patch)) })
    const replays: number[] = [], widths: number[] = []
    for (let round = 0; round < 6; round++) {
      const bursts = Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => sample(events++)))
      bytes = 0
      const start = performance.now()
      for (const batch of bursts) {
        // The original Desktop release received one log event at a time.
        const target = store as AgentStore & { applyBatch?(events: AgentEvent[]): void }
        if (target.applyBatch) target.applyBatch(batch)
        else for (const e of batch) store.apply(e)
        await tick()
      }
      const end = performance.now()
      for (let i = 0; i < 10000; i++) width += wingOf(hub.state.agents)
      if (round) { replays.push(end - start); widths.push(performance.now() - end) }
    }
    expect(hub.state.agents.sessions).toHaveLength(64)
    expect(hub.state.agents.history).toHaveLength(500)
    expect(width).toBeGreaterThan(0)
    expect(bytes).toBeGreaterThan(0)
    if (process.env['KNOTCH_BUDGETS']) {
      expect(bytes).toBeLessThan(1500000)
      expect(median(replays)).toBeLessThan(150)
      expect(median(widths)).toBeLessThan(25)
    }
    store.stop?.()
    console.log({ replayMs: median(replays), patchesJsonBytes: bytes, widthsMs: median(widths) })
  } finally { rmSync(folder, { recursive: true, force: true }) }
})

it('updates one row per event-loop turn in a list of 64 sessions', async () => {
  const folder = temporary(), hub = new Hub(fakeHub().state)
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  try {
    const now = Date.now(), times: number[] = [], cpuTimes: number[] = []
    const usage = process.threadCpuUsage ?? process.cpuUsage
    const event = (i: number): AgentEvent => ({
      sessionID: String(i % 64), provider: 'codex', time: now + i, origin: 'passive',
      kind: { type: 'toolStarted', name: 'Terminal', summary: 'echo ' + i }
    })
    for (let i = 0; i < 64; i++) store.apply(event(i))
    await tick()
    let bytes = 0, count = 0
    hub.onPatch(patch => { bytes += Buffer.byteLength(JSON.stringify(patch)); count++ })
    for (let round = 0; round < 6; round++) {
      const events = Array.from({ length: 1000 }, (_, i) => event(1000 * (round + 1) + i))
      bytes = count = 0
      const initial = usage(), start = performance.now()
      for (const e of events) { store.apply(e); await tick() }
      const end = performance.now(), cpu = usage(initial)
      if (round) {
        times.push(end - start)
        cpuTimes.push((cpu.user + cpu.system) / 1000)
      }
      expect(count).toBe(1000)
    }
    expect(hub.state.agents.sessions).toHaveLength(64)
    console.log({ singleRowMs: median(times), singleRowCpuMs: median(cpuTimes), singleRowJsonBytes: bytes })
    if (process.env['KNOTCH_BUDGETS']) {
      expect(bytes).toBeLessThan(300000)
      // Keep wall time in the report. A shared runner can deschedule this thread
      // between any of the 1,000 event-loop turns, so gate the cost in CPU time.
      expect(median(cpuTimes)).toBeLessThan(600)
    }
  } finally { store.stop?.(); rmSync(folder, { recursive: true, force: true }) }
})

it('detects a new Codex conversation after startup in an empty folder', async () => {
  const folder = temporary()
  let finish!: () => void
  const detected = new Promise<void>(resolve => { finish = resolve })
  const watcher = new CodexWatcher(folder, e => { if (e.kind.type === 'turnStarted') finish() })
  try {
    await watcher.start()
    const at = performance.now()
    const lines = [{ type: 'session_meta', payload: { id: 's', cwd: '/work' } }, { type: 'event_msg', payload: { type: 'task_started' } }]
    writeFileSync(join(folder, 'rollout-test.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    await detected
    const newSessionMs = +(performance.now() - at).toFixed(2)
    console.log({ newSessionMs })
    if (process.env['KNOTCH_BUDGETS']) expect(newSessionMs).toBeLessThan(3000)
  } finally { watcher.stop(); rmSync(folder, { recursive: true, force: true }) }
})
