import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync, lstatSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { adding, commandFor, deployHelper, entriesFor, removing, stateOf, writeConfig } from '../src/main/agents/hooks'
import { HookServer, socketPath, type HookMessage, type Reply } from '../src/main/agents/server'

const mine = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }], Custom: [] }, z: 1 }
const legacy = '[ -x "$HOME/.knotch/bin/knotch-hook" ] && "$HOME/.knotch/bin/knotch-hook" claude || true'

describe('configuration', () => {
  it('adds and removes only its own entries', () => {
    const entries = entriesFor('claude', 'darwin'), on = adding(entries, mine)
    expect(stateOf(mine, entries)).toEqual({ state: 'notInstalled' })
    expect(stateOf(on, entries)).toEqual({ state: 'installed' })
    expect(removing(on)).toEqual(mine)
    expect(Object.keys(on)).toEqual(['model', 'hooks', 'z'])
    expect(adding(entries, on)).toEqual(on)
  })
  it('keeps the user handler of a shared group, and preserves legacy integrations', () => {
    const user = { type: 'command', command: 'mine' }, group = (hooks: object[]) => ({ hooks: { Stop: [{ hooks }] } })
    expect(removing(group([user, { command: commandFor('claude', false, 'linux') }]))).toEqual(group([user]))
    expect(removing(group([{ command: legacy }]))).toEqual(group([{ command: legacy }]))
  })
  it('notices an older version, and recognizes Windows paths', () => {
    const entries = entriesFor('codex', 'linux'), on = adding(entries, {}) as { hooks: Record<string, unknown> }
    delete on.hooks['Stop']
    expect(stateOf(on, entries)).toEqual({ state: 'outdated' })
    const windows = adding(entriesFor('claude', 'win32'), {})
    expect(removing(windows)).toEqual({})
  })
  it('backs the file up, follows links and keeps permissions', () => {
    const folder = mkdtempSync(join(tmpdir(), 'knotch-')), target = join(folder, 'config'), link = join(folder, 'linked')
    mkdirSync(target)
    const real = join(target, 'settings.json')
    writeFileSync(real, '{"a":1}', { mode: 0o644 })
    const originalMode = statSync(real).mode & 0o777
    let settings = link
    try { symlinkSync(real, link) } catch (error) {
      // Standard Windows accounts can link a directory without Developer Mode.
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      symlinkSync(target, link, 'junction')
      settings = join(link, 'settings.json')
    }
    writeConfig(settings, { a: 2 }, join(folder, 'backups'))
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ a: 2 })
    expect(statSync(real).mode & 0o777).toBe(originalMode)
    expect(readFileSync(join(folder, 'backups', readdirSync(join(folder, 'backups'))[0]!), 'utf8')).toBe('{"a":1}')
  })
})

describe.skipIf(process.platform === 'win32')('the helper, end to end', () => {
  let server: HookServer | undefined
  afterEach(() => server?.stop())
  const start = async (onMessage: (m: HookMessage, r: Reply) => void) => {
    // Short path: Unix sockets allow about 100 characters.
    const home = mkdtempSync('/tmp/knotch-'), knotch = join(home, '.knotch-desktop')
    mkdirSync(knotch)
    deployHelper(join(import.meta.dirname, '../src/hook/hook.cjs'), knotch, process.execPath)
    server = new HookServer(knotch, onMessage)
    await server.start()
    return home
  }
  /** Runs the very command written into the hooks, as the agent would. */
  const run = (home: string, command: string, input: object) => new Promise<{ code: number; out: string }>((resolve, reject) => {
    const child = execFile('/bin/sh', ['-c', command], { env: { ...process.env, HOME: home } }, (error, out) => resolve({ code: error ? 1 : 0, out }))
    // The shell exits before reading stdin when the helper is missing.
    child.stdin!.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') reject(error) })
    child.stdin!.end(JSON.stringify(input))
  })
  const input = { session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls', extra: 'kept' }, prompt: 'private' }

  it('carries the full request there and the decision back', async () => {
    let got: HookMessage | undefined
    const home = await start((m, r) => { got = m; setTimeout(() => r.send('{"ok":true}'), 50) })
    expect(await run(home, commandFor('claude', true, 'linux'), input)).toEqual({ code: 0, out: '{"ok":true}' })
    expect(got).toMatchObject({ provider: 'claude', reply: true, payload: { tool_input: { command: 'ls', extra: 'kept' } } })
    expect(got!.payload).not.toHaveProperty('prompt')
  })
  it('connects from a home directory longer than the Unix socket limit', async () => {
    const root = mkdtempSync('/tmp/knotch-'), home = join(root, 'á'.repeat(50)), folder = join(home, '.knotch-desktop')
    deployHelper(join(import.meta.dirname, '../src/hook/hook.cjs'), folder, process.execPath)
    server = new HookServer(folder, (_, reply) => reply.send('ok'))
    const path = socketPath(folder)
    await server.start()
    try {
      expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103)
      expect(statSync(dirname(path)).mode & 0o077).toBe(0)
      expect(await run(home, commandFor('claude', true, 'linux'), input)).toEqual({ code: 0, out: 'ok' })
    } finally {
      server.stop()
      server = undefined
      rmdirSync(dirname(path))
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('sends only a summary when no decision is needed', async () => {
    let got: HookMessage | undefined
    const home = await start((m, r) => { got = m; r.send('') })
    expect(await run(home, commandFor('claude', false, 'linux'), { ...input, tool_response: 'private' })).toEqual({ code: 0, out: '' })
    expect(got!.payload).toMatchObject({ tool_input: { command: 'ls' } })
    expect(JSON.stringify(got)).not.toMatch(/private|kept/)
  })
  it('passes on which turn an event belongs to', async () => {
    let got: HookMessage | undefined
    const home = await start((m, r) => { got = m; r.send('') })
    await run(home, commandFor('codex', false, 'linux'), { session_id: 's', turn_id: 't1', hook_event_name: 'Stop' })
    expect(got!.payload).toMatchObject({ session_id: 's', turn_id: 't1' })
  })
  it('gives an empty JSON object to the tools that expect one', async () => {
    const home = await start((_, r) => r.send(''))
    expect(await run(home, commandFor('gemini', false, 'linux'), { session_id: 's', hook_event_name: 'BeforeAgent', prompt: 'private' })).toEqual({ code: 0, out: '{}' })
  })
  it('never blocks the agent when Knotch is closed or missing', async () => {
    const home = await start(() => {})
    server!.stop()
    server = undefined
    expect(await run(home, commandFor('claude', true, 'linux'), input)).toEqual({ code: 0, out: '' })
    expect(await run(mkdtempSync('/tmp/knotch-'), commandFor('claude', true, 'linux'), input)).toEqual({ code: 0, out: '' })
  })
  it('notices when the agent gives up', async () => {
    const hungUp = new Promise<void>(done => {
      void start((_, r) => r.onHangup(done)).then(home => {
        const child = execFile('/bin/sh', ['-c', commandFor('claude', true, 'linux').replace('&& "$HOME', '&& exec "$HOME')], { env: { ...process.env, HOME: home } })
        child.stdin!.end(JSON.stringify(input))
        setTimeout(() => child.kill(), 700)
      })
    })
    await hungUp
  })
})
