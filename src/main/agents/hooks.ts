import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import type { HookState, Provider } from '@shared/types'
import { writeSecure } from '../files'
import { openCodePlugin, PLUGIN_ID } from './plugin'
import { socketPath } from './server'

type Json = Record<string, unknown>
interface Handler { type: 'command'; command: string; timeout: number; async?: boolean }
/** Most tools group handlers; Cursor lists them directly. */
type Entry = [event: string, group: { matcher?: string; hooks: Handler[] } | Omit<Handler, 'type'>]

/** Keep the existing Desktop path so installed hooks continue to work. */
export const KNOTCH_HOME = join(homedir(), '.knotch-desktop')
const MARKER = '.knotch-desktop/bin/knotch-hook'

const isOurs = (h: unknown) => typeof (h as Handler | null)?.command === 'string' && (h as Handler).command.replaceAll('\\', '/').includes(MARKER)
const hasOurs = (g: Json) => isOurs(g) || handlersOf(g).some(isOurs)
const groupsOf = (v: unknown): Json[] => (Array.isArray(v) ? v : [])
const handlersOf = (g: Json): unknown[] => (Array.isArray(g?.['hooks']) ? g['hooks'] : [])

function validateGroups(root: Json, entries: Entry[]): void {
  const events = root['hooks']
  if (events === undefined) return
  if (!events || typeof events !== 'object' || Array.isArray(events)) throw new Error('Unexpected hooks format. Your file was kept.')
  for (const [event] of entries) {
    if (Object.hasOwn(events, event) && !Array.isArray((events as Json)[event])) throw new Error(`Unexpected format for ${event}. Your file was kept.`)
  }
}

export function removing(root: Json): Json {
  const events = root['hooks']
  if (!events || typeof events !== 'object') return root
  const kept: Json = {}
  for (const [event, value] of Object.entries(events)) {
    if (!groupsOf(value).some(hasOurs)) { kept[event] = value; continue }
    // A group can mix our handlers with the user's.
    const rest = groupsOf(value).flatMap(g => {
      if (isOurs(g)) return []
      const others = handlersOf(g).filter(h => !isOurs(h))
      return others.length === handlersOf(g).length ? [g] : others.length ? [{ ...g, hooks: others }] : []
    })
    if (rest.length) kept[event] = rest
  }
  const { hooks: _, ...others } = root
  return Object.keys(kept).length ? { ...root, hooks: kept } : others
}
export function adding(entries: Entry[], root: Json): Json {
  validateGroups(root, entries)
  const base = removing(root), hooks: Json = { ...(base['hooks'] as Json | undefined) }
  for (const [event, group] of entries) hooks[event] = [...groupsOf(hooks[event]), group]
  return { ...base, hooks }
}
export function stateOf(root: Json, entries: Entry[]): HookState {
  validateGroups(root, entries)
  const events = (root['hooks'] ?? {}) as Json
  const ours = Object.entries(events).flatMap(([event, v]) => groupsOf(v).filter(hasOurs).map(g => event + JSON.stringify(g)))
  if (!ours.length) return { state: 'notInstalled' }
  return { state: ours.length === entries.length && entries.every(([e, g]) => ours.includes(e + JSON.stringify(g))) ? 'installed' : 'outdated' }
}

/** If Knotch is removed, the command exits silently and the agent carries on. */
export function commandFor(provider: Provider, reply: boolean, platform = process.platform, home = homedir()): string {
  const args = `${provider}${reply ? ' --reply' : ''}`
  if (platform === 'win32') {
    const path = join(home, '.knotch-desktop/bin/knotch-hook.cmd').replaceAll('\\', '/')
    return `"${path}" ${args}`
  }
  const bin = `"$HOME/${MARKER}"`
  return `[ -x ${bin} ] && ${bin} ${args} || true`
}
export function entriesFor(provider: Provider, platform = process.platform): Entry[] {
  if (provider === 'cursor')
    return ['sessionStart', 'afterAgentThought', 'postToolUse', 'postToolUseFailure', 'stop', 'sessionEnd'].map(e => [e, { command: commandFor(provider, false, platform), timeout: 5 }])
  const group = (timeout: number, async = false, reply = false): Entry[1] =>
    ({ hooks: [{ type: 'command', command: commandFor(provider, reply, platform), timeout, ...(async ? { async: true } : {}) }] })
  if (provider === 'gemini') // Milliseconds here.
    return ['SessionStart', 'BeforeAgent', 'BeforeTool', 'AfterTool', 'AfterAgent', 'Notification', 'SessionEnd'].map(e => [e, group(3000)])
  const background = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', ...(provider === 'claude' ? ['PostToolUseFailure', 'Notification'] : [])]
  // Synchronous: in short runs, completion must arrive before the session ends.
  const final = provider === 'claude' ? ['Stop', 'StopFailure', 'Interrupt', 'SessionEnd'] : ['Stop', 'Interrupt', 'SessionEnd']
  return [...background.map((e): Entry => [e, group(10, true)]), ...final.map((e): Entry => [e, group(5)]), ['PermissionRequest', group(600, false, true)]]
}

export const claudeHome = () => process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude')
export const codexHome = () => process.env['CODEX_HOME'] || join(homedir(), '.codex')
export const geminiHome = () => join(homedir(), '.gemini')
export const openCodeDatabase = () => join(process.env['XDG_DATA_HOME'] || join(homedir(), '.local/share'), 'opencode/opencode.db')
const FILES: Record<Provider, () => string> = {
  claude: () => join(claudeHome(), 'settings.json'), codex: () => join(codexHome(), 'hooks.json'), antigravity: () => join(geminiHome(), 'config/hooks.json'),
  opencode: () => join(process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'opencode/plugins/knotch-desktop.js'),
  cursor: () => join(homedir(), '.cursor/hooks.json'), gemini: () => join(geminiHome(), 'settings.json')
}
const NOTES: Record<Provider, string> = {
  claude: 'Applies to new sessions. Sessions already open need a restart.',
  codex: "Codex only runs hooks you have reviewed: open the Codex CLI, type /hooks and trust Knotch's entries.",
  antigravity: 'Check with /hooks in the Antigravity CLI. Applies to new conversations.',
  opencode: 'OpenCode reloads plugins on its own; if it does not show up, restart it.',
  cursor: 'Cursor reloads the hooks when reopened.', gemini: 'Applies to new sessions.'
}

/** Antigravity keeps each program's hooks under a name of its own. `PreToolUse` is left out: its reply takes part in the permission decision. */
const NAME = 'knotch-desktop'
function antigravityHooks(): Json {
  const handler = { type: 'command', command: commandFor('antigravity', false), timeout: 5 }
  return { SessionStart: [handler], PreInvocation: [handler], PostToolUse: [{ matcher: '*', hooks: [handler] }], Stop: [handler] }
}
function validateAntigravity(root: Json): void {
  if (!Object.hasOwn(root, NAME)) return
  const previous = root[NAME]
  if (previous && typeof previous === 'object' && !Array.isArray(previous)) {
    const events = Object.values(previous)
    if (events.length && events.every(list => Array.isArray(list) && list.length && list.every(g => isOurs(g) ||
      (handlersOf(g).length && handlersOf(g).every(isOurs))))) return
  }
  throw new Error('The knotch-desktop section contains other settings. Your file was kept.')
}
export function merged(provider: Provider, root: Json): Json {
  if (provider === 'antigravity') { validateAntigravity(root); return { ...root, [NAME]: antigravityHooks() } }
  return adding(entriesFor(provider), provider === 'cursor' && root['version'] === undefined ? { ...root, version: 1 } : root)
}
export function cleaned(provider: Provider, root: Json): Json {
  if (provider !== 'antigravity') return removing(root)
  validateAntigravity(root)
  const { [NAME]: _, ...rest } = root
  return rest
}
function statusOf(provider: Provider, root: Json): HookState {
  if (provider !== 'antigravity') return stateOf(root, entriesFor(provider))
  validateAntigravity(root)
  return { state: !root[NAME] ? 'notInstalled' : JSON.stringify(root[NAME]) === JSON.stringify(antigravityHooks()) ? 'installed' : 'outdated' }
}

function read(path: string): Json {
  if (!existsSync(path)) return {}
  const text = readFileSync(path, 'utf8')
  if (!text.trim()) return {}
  let json: unknown
  try { json = JSON.parse(text) } catch { json = null }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(`${basename(path)} is not valid JSON. Knotch changed nothing; fix the file and try again.`)
  return json as Json
}
export function writeConfig(path: string, json: Json, backups: string): void {
  // Keeps symbolic links (dotfiles) pointing to the same place.
  const target = existsSync(path) ? realpathSync(path) : path
  let mode = 0o600
  if (existsSync(target)) {
    mode = statSync(target).mode & 0o777
    backup(target, backups)
  }
  writeSecure(target, JSON.stringify(json, null, 2) + '\n', mode)
}

function backup(target: string, backups: string): void {
  mkdirSync(backups, { recursive: true, mode: 0o700 })
  const name = `${basename(dirname(target)).replace(/^\./, '')}-${Date.now()}-${randomUUID()}-${basename(target)}`
  copyFileSync(target, join(backups, name))
}
function currentPlugin(file: string): string | undefined {
  if (!existsSync(file)) return
  const contents = readFileSync(file, 'utf8')
  if (!contents.startsWith('// ' + PLUGIN_ID + ' ')) throw new Error(`${basename(file)} was not created by Knotch and was kept.`)
  return contents
}

export function describe(provider: Provider, installed: boolean): { file: string; status: HookState; addition: string; note: string } {
  const file = FILES[provider](), plugin = provider === 'opencode', addition = plugin ? openCodePlugin(socketPath(KNOTCH_HOME)) : JSON.stringify(merged(provider, {}), null, 2)
  let status: HookState
  if (!installed) status = { state: 'missing' }
  else try {
    if (plugin) {
      const installedPlugin = currentPlugin(file)
      status = { state: !installedPlugin ? 'notInstalled' : installedPlugin === addition ? 'installed' : 'outdated' }
    } else status = statusOf(provider, read(file))
  } catch (e) { status = { state: 'blocked', why: (e as Error).message } }
  return { file, status, addition, note: NOTES[provider] }
}
export function setHooks(provider: Provider, on: boolean, folder: string, helper: string): void {
  const file = FILES[provider]()
  if (provider === 'opencode') return setPlugin(file, on, socketPath(KNOTCH_HOME), join(folder, 'backups'))
  const current = read(file)
  const next = on ? merged(provider, current) : cleaned(provider, current)
  if (on) deployHelper(helper)
  if (JSON.stringify(next) !== JSON.stringify(current)) writeConfig(file, next, join(folder, 'backups'))
}
export function setPlugin(file: string, on: boolean, socket = socketPath(KNOTCH_HOME), backups?: string): void {
  const current = currentPlugin(file), next = on ? openCodePlugin(socket) : undefined
  if (current === next) return
  if (current && backups) backup(file, backups)
  if (next) writeSecure(file, next)
  else rmSync(file, { force: true })
}

/** Copies the helper to a stable path. It runs on Knotch's own Electron, so Node does not have to be installed. */
export function deployHelper(source: string, home = KNOTCH_HOME, runtime = process.env['APPIMAGE'] || process.execPath): void {
  const bin = join(home, 'bin')
  writeSecure(join(bin, 'hook.cjs'), readFileSync(source, 'utf8'))
  if (process.platform === 'win32') {
    writeSecure(join(bin, 'knotch-hook.cmd'), `@echo off\r\nif not exist "${runtime}" exit /b 0\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${runtime}" "%~dp0hook.cjs" %*\r\nexit /b 0\r\n`)
  } else {
    const quoted = `'${runtime.replaceAll("'", `'\\''`)}'`
    const path = join(bin, 'knotch-hook')
    writeSecure(path, `#!/bin/sh\n[ -x ${quoted} ] || exit 0\nELECTRON_RUN_AS_NODE=1 exec ${quoted} "$(dirname "$0")/hook.cjs" "$@"\n`, 0o700)
    chmodSync(path, 0o700)
  }
}
