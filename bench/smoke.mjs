// Runs an isolated copy against a synthetic session. No external AI tools are called.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const windows = process.platform === 'win32'
const binary = process.argv[2] ?? createRequire(import.meta.url)('electron')
const home = mkdtempSync(join(windows ? tmpdir() : '/tmp', 'knotch-smoke-')), data = join(home, 'data'), sessions = join(home, 'codex/sessions')
const socket = windows ? '\\\\.\\pipe\\knotch-desktop-' + createHash('sha256').update(home.toLowerCase()).digest('hex').slice(0, 16)
  : join(home, '.knotch-desktop/hook.sock')
mkdirSync(data)
mkdirSync(sessions, { recursive: true })
writeFileSync(join(data, 'preferences.json'), JSON.stringify({
  format: 4, agentProviders: ['codex'], agentPassive: true, agentUsage: false, agentNotifyDone: false, agentNotifyWaiting: false, sounds: false, trigger: 'click',
  // Whatever plays on this computer would keep it from resting.
  musicCompact: false, musicTrackPeek: false
}))
const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, 'codex'), CLAUDE_CONFIG_DIR: join(home, 'claude'),
  XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, KNOTCH_DATA: data }
for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'KNOTCH_CAPTURE', 'KNOTCH_CAPTURE_CLICK']) delete env[k]
const start = performance.now()
const child = spawn(binary, process.argv[2] ? [] : ['.'], { env, stdio: ['ignore', 'ignore', 'inherit'] })
const exited = once(child, 'exit')
const request = message => new Promise((resolve, reject) => {
  const client = connect(socket)
  let text = ''
  client.setTimeout(2000, () => client.destroy(new Error('Timed out')))
  client.setEncoding('utf8').on('data', part => { text += part }).on('connect', () => client.write(JSON.stringify({ v: 1, ...message }) + '\n'))
  client.on('error', reject).on('end', () => resolve(text))
})
async function until(pattern) {
  let result
  const deadline = performance.now() + 20000
  do {
    assert.equal(child.exitCode, null, 'The Electron main process exited')
    result = await request({ ctl: ['status'] }).catch(() => '')
    if (pattern.test(result)) return
    await delay(20)
  } while (performance.now() < deadline)
  assert.fail('Expected ' + pattern + ', got ' + result)
}
try {
  await until(/0 sessions/)
  const readyMs = Math.round(performance.now() - start)
  const line = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n'
  const folder = join(sessions, '2026/01/01')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'rollout-smoke.jsonl')
  const written = performance.now()
  writeFileSync(path, line('session_meta', { id: 's', cwd: '/example' }) + line('event_msg', { type: 'task_started' }))
  await until(/live .*1 sessions/)
  const detectionMs = Math.round(performance.now() - written)
  appendFileSync(path, line('event_msg', { type: 'task_complete' }))
  const history = join(data, 'agent-history.json')
  for (let i = 0; !existsSync(history) && i < 100; i++) await delay(50)
  assert.deepEqual(JSON.parse(readFileSync(history, 'utf8')).map(entry => entry.outcome), ['done'])
  assert.match(await request({ ctl: ['expand'] }), /expanded/)
  assert.doesNotMatch(await request({ ctl: ['collapse'] }), /expanded/)
  await until(/idle .*1 sessions/)
  const answer = request({ provider: 'codex', reply: true, payload: { session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'echo example' } } })
  await until(/1 waiting for approval/)
  await request({ provider: 'codex', payload: { session_id: 's', hook_event_name: 'SessionEnd' } })
  assert.equal(await answer, '')
  await until(/0 sessions .*0 waiting/)
  // Five seconds of rest set off the cleanups (src/shared/rest.ts): the app and its log reader must come out of them alive.
  await delay(6000)
  writeFileSync(join(folder, 'rollout-later.jsonl'), line('session_meta', { id: 'later', cwd: '/example' }) + line('event_msg', { type: 'task_started' }))
  await until(/live .*1 sessions/)
  console.log({ readyMs, detectionMs, result: 'OK' })
} finally {
  if (child.exitCode === null) child.kill('SIGTERM')
  const frozen = setTimeout(() => child.kill('SIGKILL'), 5000)
  await exited
  clearTimeout(frozen)
  rmSync(home, { recursive: true, force: true })
}
