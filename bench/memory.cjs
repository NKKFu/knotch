// Linux only. Memory of the built app with synthetic logs, in a temporary profile: no provider is contacted.
// node bench/memory.cjs [folder of another build]
const { spawn } = require('node:child_process')
const { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { connect } = require('node:net')
const { join, resolve } = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

if (process.platform !== 'linux') throw new Error('Reads /proc. On macOS use bench/idle.cjs.')
const root = resolve(__dirname, '..'), home = mkdtempSync('/tmp/knotch-memory-'), data = join(home, 'data'), app = join(home, 'app')
const claude = join(home, 'claude'), codex = join(home, 'codex/sessions/2026/01/01')
for (const dir of [data, app, codex, join(claude, 'sessions'), join(claude, 'projects/p')]) mkdirSync(dir, { recursive: true })
cpSync(join(resolve(process.argv[2] ?? root), 'out'), join(app, 'out'), { recursive: true })
for (const dir of ['resources', 'node_modules', 'src']) symlinkSync(join(root, dir), join(app, dir))
writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'knotch-memory', main: 'out/main/index.js', version: '0.0.1' }))
writeFileSync(join(data, 'preferences.json'), JSON.stringify({ format: 5, agentUsage: false, agentCloud: false, sounds: false, trigger: 'click', agentNotifyDone: false }))

// 300 Codex logs, 24 of them long, and three Claude sessions at work with transcripts of 1,500 steps.
const line = value => JSON.stringify(value) + '\n', timestamp = new Date().toISOString()
for (let i = 0; i < 300; i++) writeFileSync(join(codex, `rollout-${i}.jsonl`), line({ type: 'session_meta', payload: { id: 'c' + i, cwd: '/example/' + i } })
  + line({ type: 'response_item', timestamp, payload: { type: 'message', content: 'x'.repeat(2000) } }).repeat(i < 24 ? 400 : 3))
for (let i = 0; i < 3; i++) {
  const sessionId = '00000000-0000-4000-8000-00000000000' + i, now = Date.now()
  writeFileSync(join(claude, 'projects/p', sessionId + '.jsonl'), line({ type: 'assistant', timestamp, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo ' + 'y'.repeat(1500) } }] } }).repeat(1500))
  writeFileSync(join(claude, 'sessions', i + '.json'), JSON.stringify({ sessionId, status: 'busy', cwd: '/example/claude' + i, pid: process.pid, statusUpdatedAt: now, startedAt: now }))
}

const env = { ...process.env, HOME: home, KNOTCH_DATA: data, CODEX_HOME: join(home, 'codex'), CLAUDE_CONFIG_DIR: claude, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, KNOTCH_NOTCH: '185x32', KNOTCH_PLAIN: '1' }
for (const key of Object.keys(env)) if (/^(ELECTRON_R|KNOTCH_CAPTURE|CLAUDECODE)/.test(key)) delete env[key]
const ctl = name => new Promise((done, fail) => {
  let reply = ''
  const socket = connect(join(home, '.knotch-desktop/hook.sock'))
  socket.setTimeout(2000, () => socket.destroy(new Error('The app stopped answering')))
  socket.on('connect', () => socket.write(line({ v: 1, ctl: [name] }))).on('data', s => { reply += s }).on('error', fail).on('end', () => done(reply))
})
/** Memory only this process holds and wrote to, in MiB, for the app and everything it started. */
function sample(top) {
  const parents = new Map(readdirSync('/proc').filter(n => /^\d+$/.test(n)).flatMap(n => {
    try { const stat = readFileSync(`/proc/${n}/stat`, 'utf8'); return [[Number(n), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])]] } catch { return [] }
  }))
  const tree = new Set([top]), found = {}
  for (const pid of tree) for (const [id, parent] of parents) if (parent === pid) tree.add(id)
  for (const pid of tree) try {
    const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8'), kind = /--type=([\w-]+)/.exec(command)?.[1] ?? 'main'
    found[kind] = (found[kind] ?? 0) + Number(/^Private_Dirty:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]) / 1024
  } catch { /* It just ended. */ }
  found.total = Object.values(found).reduce((a, b) => a + b, 0)
  return Object.fromEntries(Object.entries(found).map(([kind, size]) => [kind, +size.toFixed(1)]))
}

async function measure() {
  const child = spawn(require('electron'), [app], { env, stdio: 'ignore' })
  try {
    let status = ''
    for (let i = 0; i < 200 && !status; i++) { await wait(50); status = await ctl('status').catch(() => '') }
    if (!status) throw new Error('The app did not start')
    await wait(3000)
    for (let i = 0; i < 3; i++) { await ctl('expand'); await wait(500); await ctl('collapse'); await wait(300) }
    await wait(8000)
    await ctl('status') // A frozen app would look light.
    console.log(JSON.stringify(sample(child.pid)))
  } finally { child.kill(); await wait(800); child.kill('SIGKILL'); rmSync(home, { recursive: true, force: true }) }
}
measure().catch(error => { console.error(error); process.exitCode = 1 })
