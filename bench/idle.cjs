// macOS-only observer. Run in Node outside Electron so sampling cannot wake the panel.
const { execFileSync, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')

if (process.platform !== 'darwin') throw new Error('The resource sampler requires macOS. Use bench/open.cjs for timings alone.')
const koffi = require('koffi')
const lib = koffi.load('/usr/lib/libSystem.B.dylib')
const timebase = {}
const clock = koffi.struct({ numer: 'uint32_t', denom: 'uint32_t' })
assert.equal(lib.func('mach_timebase_info', 'int', [koffi.out(koffi.pointer(clock))])(timebase), 0)
const tickMs = timebase.numer / timebase.denom / 1e6
// rusage_info_v0 from sys/resource.h. The footprint includes compressed pages.
const record = koffi.struct({
  uuid: 'uint8_t[16]', userTime: 'uint64_t', systemTime: 'uint64_t',
  idleWakeups: 'uint64_t', interruptWakeups: 'uint64_t', pageins: 'uint64_t',
  wired: 'uint64_t', resident: 'uint64_t', footprint: 'uint64_t', start: 'uint64_t', exit: 'uint64_t'
})
const usage = lib.func('proc_pid_rusage', 'int', ['int', 'int', koffi.out(koffi.pointer(record))])
const round = n => +n.toFixed(2)
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2
}

function sample(root) {
  const tree = execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map(s => s.trim().split(/\s+/).map(Number))
  const processes = new Set([root])
  for (const pid of processes) for (const [id, parent] of tree) if (parent === pid) processes.add(id)
  const cpu = {}
  let footprint = 0, resident = 0
  for (const pid of processes) {
    const info = {}
    if (usage(pid, 0, info)) continue
    cpu[pid] = (info.userTime + info.systemTime) * tickMs
    resident += info.resident
    footprint += info.footprint
  }
  assert.ok(Object.keys(cpu).length >= 3 && root in cpu, 'Expected Electron and its helpers')
  return { at: Date.now(), cpu, footprint: footprint / 1048576, resident: resident / 1048576 }
}

async function observe({ restingAt, pause, pid }) {
  assert.ok(pause >= 90000, 'Use a pause of at least 90 seconds')
  const data = []
  // Skip startup and stop well before the approach. Sample at the same offsets on each run.
  for (let offset = 60000; offset <= pause - 10000; offset += 10000) {
    const remaining = restingAt + offset - Date.now()
    if (remaining < -1000) continue
    await delay(Math.max(0, remaining))
    if (Date.now() >= restingAt + pause) break
    const point = sample(pid)
    data.push(point)
    if (process.argv.includes('--samples')) console.log(JSON.stringify({ offset, ...point }))
  }
  assert.ok(data.length >= 2, 'Too few idle samples')
  let cpuMs = 0
  for (let i = 1; i < data.length; i++) {
    const last = data[i - 1].cpu
    for (const [id, ms] of Object.entries(data[i].cpu)) if (id in last) cpuMs += ms - last[id]
  }
  const duration = data.at(-1).at - data[0].at
  console.log(JSON.stringify({ pause, samples: data.length, duration, cpuPercentOfOneCore: round(cpuMs * 100 / duration),
    medianFootprintMiB: round(median(data.map(s => s.footprint))), peakFootprintMiB: round(Math.max(...data.map(s => s.footprint))),
    medianRssMiB: round(median(data.map(s => s.resident))) }))
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const seconds = Number(args.find(value => !value.startsWith('--')) ?? 300)
  assert.ok(seconds >= 90 && seconds <= 600, 'Choose a pause between 90 and 600 seconds')
  if (!args.some(value => !value.startsWith('--'))) args.unshift(String(seconds))
  if (!args.includes('--direct')) args.push('--hover')
  const child = spawn(process.execPath, [join(__dirname, 'open.cjs'), ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
  const frames = []
  child.on('close', code => {
    if (code !== 0 || frames.length !== 8) { process.exitCode = 1; return }
    const warm = frames.slice(3).map(s => s.frameAt)
    console.log(JSON.stringify({ restedMs: frames[2].restedMs, firstFrameMs: frames[2].frameAt,
      nextFrameMs: frames[2].nextAt, warmMedianMs: median(warm), warmMs: warm }))
  })
  createInterface({ input: child.stdout }).on('line', line => {
    console.log(line)
    if (line.startsWith('{"hover":')) frames.push(JSON.parse(line))
    if (line.startsWith('{"restingAt":')) observe(JSON.parse(line)).catch(e => { console.error(e); process.exitCode = 1 })
  })
}
module.exports = { observe, sample }
