import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, extname, join } from 'node:path'
import type { Provider, UsageWindow } from '@shared/types'
import { writeSecure } from '../files'
import { antigravityAppUsage, parseAntigravityUsage } from './antigravity'
import { parseClaudeCloud, type CloudSession } from './claude-cloud'
import { parseClaudeUsage } from './claude'
import { parseCodexExtras, parseCodexUsage } from './codex'

const text = (file: string, args: string[], timeout = 3000) =>
  new Promise<string>(resolve => execFile(file, args, { timeout, windowsHide: true, maxBuffer: 8_000_000 }, (e, out) => resolve(e ? '' : out)))
const works = (file: string, args: string[], timeout = 3000) => new Promise<boolean>(resolve => execFile(file, args, { timeout, windowsHide: true }, e => resolve(!e)))
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])

/** The agent's own process: the first ancestor that is not a shell. */
export async function agentPid(pid: number): Promise<number | undefined> {
  if (process.platform === 'win32') return undefined
  for (let i = 0; i < 8 && pid > 1; i++) {
    const match = /^\s*(\d+)\s+(.+)$/.exec((await text('ps', ['-o', 'ppid=,comm=', '-p', String(pid)])).trim())
    if (!match) return undefined
    if (!SHELLS.has(match[2]!.replace(/^-/, '').split('/').pop()!)) return pid
    pid = Number(match[1])
  }
  return undefined
}

/** The app a process runs in, on macOS: the outermost one, since agents and helpers can be bundles themselves. */
async function appOf(pid: number): Promise<string | undefined> {
  let app: string | undefined
  for (let i = 0; i < 24 && pid > 1; i++) {
    const match = /^\s*(\d+)\s+(.+)$/.exec((await text('ps', ['-o', 'ppid=,comm=', '-p', String(pid)])).trim())
    if (!match) break
    app = /^(\/.*?\.app)\//.exec(match[2]!)?.[1] ?? app
    pid = Number(match[1])
  }
  return app
}
/** Whether the session runs inside the tool's own desktop app and not in a terminal. */
export async function insideApp(provider: Provider, pid?: number): Promise<boolean> {
  if (process.platform !== 'darwin' || !pid) return false
  const app = await appOf(pid)
  return !!app && BUNDLES[provider].includes(await bundleOf(app))
}
const bundleOf = async (app: string) => (await text('/usr/bin/defaults', ['read', `${app}/Contents/Info`, 'CFBundleIdentifier'])).trim()

const EDITORS = new Set(['com.microsoft.VSCode', 'com.microsoft.VSCodeInsiders', 'com.todesktop.230313mzl4w4u92', 'com.google.antigravity', 'com.google.antigravity-ide', 'dev.zed.Zed', 'com.vscodium'])
/** Finds the tab by its terminal device. `tty` is checked before it gets here. */
const TABS: Record<string, (tty: string) => string> = {
  'com.apple.Terminal': tty => `tell application "Terminal"
repeat with w in windows
repeat with t in tabs of w
if tty of t is "${tty}" then
set selected of t to true
set index of w to 1
activate
return "ok"
end if
end repeat
end repeat
end tell`,
  'com.googlecode.iterm2': tty => `tell application "iTerm2"
repeat with w in windows
repeat with t in tabs of w
repeat with s in sessions of t
if tty of s is "${tty}" then
select w
select t
select s
activate
return "ok"
end if
end repeat
end repeat
end repeat
end tell`
}
/** The exact tab in Terminal and iTerm, the project's window in editors, and the app itself elsewhere. */
async function focusMac(pid: number, cwd?: string): Promise<boolean> {
  const app = await appOf(pid)
  if (!app) return false
  const bundle = await bundleOf(app), tab = TABS[bundle]
  if (tab) {
    const tty = (await text('ps', ['-o', 'tty=', '-p', String(pid)])).trim()
    // macOS asks once whether Knotch may control the terminal; without it, the app still comes forward.
    if (/^ttys?[a-zA-Z0-9]+$/.test(tty) && (await text('/usr/bin/osascript', ['-e', tab(`/dev/${tty}`)], 60000)).includes('ok')) return true
  }
  await text('/usr/bin/open', EDITORS.has(bundle) && cwd && existsSync(cwd) ? ['-a', app, cwd] : [app])
  return true
}

/** Brings forward the window the agent runs in. */
export async function focusProcess(pid: number, cwd?: string): Promise<boolean> {
  if (process.platform === 'win32') {
    const script = `$id=${pid};for($i=0;$i -lt 16 -and $id;$i++){$p=Get-Process -Id $id -ErrorAction SilentlyContinue
if($p -and $p.MainWindowHandle -ne 0){(New-Object -ComObject WScript.Shell).AppActivate($id)|Out-Null;'ok';break}
$id=(Get-CimInstance Win32_Process -Filter "ProcessId=$id").ParentProcessId}`
    return (await text('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 8000)).includes('ok')
  }
  if (process.platform === 'darwin') return focusMac(pid, cwd)
  for (let i = 0; i < 16 && pid > 1; i++) {
    const match = /^\s*(\d+)\s+(.+)$/.exec((await text('ps', ['-o', 'ppid=,comm=', '-p', String(pid)])).trim())
    if (!match) return false
    if (await raiseWindow(pid)) return true
    pid = Number(match[1])
  }
  return false
}
const BUNDLES: Record<Provider, string[]> = {
  claude: ['com.anthropic.claudefordesktop'], codex: ['com.openai.codex'], antigravity: ['com.google.antigravity', 'com.google.antigravity-ide'],
  opencode: ['ai.opencode.desktop'], cursor: ['com.todesktop.230313mzl4w4u92'], gemini: []
}
export async function openApp(provider: Provider): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  for (const bundle of BUNDLES[provider])
    if (await works('/usr/bin/open', ['-b', bundle], 5000)) return true
  return false
}

/** The tool a running program belongs to, from its path or, where the system gives no path, its name. */
export function providerOf(executable: string): Provider | null {
  const path = executable.replaceAll('\\', '/'), name = path.split('/').pop()!.replace(/\.exe$/i, '')
  const app = (title: string) => path.includes(`/${title}.app/Contents/MacOS/`)
  if (name === 'claude' || path.includes('/claude/versions/')) return 'claude'
  if (name === 'codex' || app('Codex') || path.includes('/.codex/packages/')) return 'codex'
  if (name === 'agy' || app('Antigravity') || /^antigravity$/i.test(name)) return 'antigravity'
  if (name === 'opencode' || name === 'opencode-cli' || app('OpenCode')) return 'opencode'
  if (name === 'cursor-agent' || app('Cursor') || /^cursor$/i.test(name)) return 'cursor'
  return null
}
export async function runningTools(): Promise<Set<Provider>> {
  const out = process.platform === 'win32' ? await text('tasklist', ['/fo', 'csv', '/nh'], 6000) : await text('ps', ['-axo', 'comm='])
  return new Set(out.split('\n').flatMap(line => providerOf(process.platform === 'win32' ? (/^"([^"]+)"/.exec(line)?.[1] ?? '') : line.trim()) ?? []))
}

/** With either of the two programs, where one is installed. */
async function raiseWindow(pid: number): Promise<boolean> {
  // After a search with nothing but options, xdotool would take the next command as a name to look for.
  const [visible] = (await text('xdotool', ['search', '--onlyvisible', '--pid', String(pid)])).trim().split('\n')
  if (visible && await works('xdotool', ['windowactivate', visible])) return true
  const id = (await text('wmctrl', ['-lp'])).split('\n').map(l => l.split(/\s+/)).find(f => f[2] === String(pid))?.[0]
  return !!id && works('wmctrl', ['-ia', id])
}

export function toolFolders(): string[] {
  const home = homedir()
  // Apps opened from the desktop do not get the terminal's PATH.
  return [...(process.env['PATH'] ?? '').split(delimiter), join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global/bin'), join(home, '.bun/bin'),
    join(home, '.volta/bin'), join(home, '.claude/local'), join(home, '.opencode/bin'), ...(process.env['APPDATA'] ? [join(process.env['APPDATA'], 'npm')] : [])].filter(Boolean)
}
export function findTool(name: string): string | undefined {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const folder of new Set(toolFolders())) for (const binary of names) {
    const path = join(folder, binary)
    if (existsSync(path)) return path
  }
  return undefined
}

export const queryFolder = (folder: string) => join(folder, 'query')

/** `notes`: lines beside the windows, such as credits. */
type UsageResult = UsageWindow[] | { windows: UsageWindow[]; notes: string[] } | 'claude-signed-out' | 'claude-cli-missing' | null

export function claudeSignedOut(output: string): boolean {
  try { return (JSON.parse(output) as { loggedIn?: boolean } | null)?.loggedIn === false }
  catch { return false }
}

/** The windows of a result, or none when the tool did not answer. */
export const windowsOf = (result: UsageResult): UsageWindow[] | null => Array.isArray(result) ? result : result && typeof result === 'object' ? result.windows : null

/** Asks the tool itself for its limits: Antigravity's open app, or the tool's official command with its own login. No model is called. */
export async function fetchUsage(provider: Provider, folder: string, profile?: string): Promise<UsageResult> {
  if (provider === 'antigravity') { const windows = await antigravityAppUsage(); if (windows) return windows }
  const tool = findTool(provider === 'antigravity' ? 'agy' : provider), cwd = queryFolder(folder)
  if (!tool) return provider === 'claude' ? 'claude-cli-missing' : null
  if (!['claude', 'codex', 'antigravity'].includes(provider)) return null
  mkdirSync(cwd, { recursive: true })
  if (provider === 'antigravity') return parseAntigravityUsage(await converse(tool, ['usage', '--json'], cwd))
  const run = (args: string[], input?: string, until?: RegExp, timeout?: number) =>
    converse(tool, args, cwd, input, until, timeout, profile ? { [provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR']: profile } : {})
  if (provider === 'codex') {
    const input = [{ id: 1, method: 'initialize', params: { clientInfo: { name: 'knotch', title: 'Knotch', version: '1' } } }, { method: 'initialized' }, { id: 2, method: 'account/rateLimits/read' }]
    const reply = await run(['app-server'], input.map(m => JSON.stringify(m)).join('\n') + '\n', /"id":2\b.*\n/)
    const windows = parseCodexUsage(reply)
    return windows && { windows, notes: parseCodexExtras(reply) }
  }
  const usage = parseClaudeUsage(await run(['-p', '/usage', ...claudeQuery(cwd)]))
  if (usage) return usage
  return claudeSignedOut(await run(['auth', 'status', '--json'], undefined, undefined, 5000)) ? 'claude-signed-out' : null
}

function claudeQuery(cwd: string): string[] {
  const settings = join(cwd, 'settings.json')
  writeSecure(settings, '{"disableAllHooks":true}')
  return ['--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--settings', settings]
}

/** Asks the Claude Code CLI for the account's cloud sessions. It uses its own login; no message is sent and no model is called. */
export async function fetchClaudeCloud(folder: string): Promise<CloudSession[] | null> {
  // The CLI refuses this to programs started inside a Claude Code session. converse() removes the variables that tell it so.
  if (process.env['CLAUDECODE']) return null
  const tool = findTool('claude'), cwd = queryFolder(folder)
  if (!tool) return null
  mkdirSync(cwd, { recursive: true })
  const input = [['start', 'initialize'], ['cloud', 'list_cloud_sessions']].map(([request_id, subtype]) => JSON.stringify({ type: 'control_request', request_id, request: { subtype } }) + '\n').join('')
  return parseClaudeCloud(await converse(tool, ['-p', '--input-format', 'stream-json', ...claudeQuery(cwd)], cwd, input, /"request_id":"cloud".*\n/))
}

function converse(tool: string, args: string[], cwd: string, input?: string, until?: RegExp, timeout = 25000, profile: NodeJS.ProcessEnv = {}): Promise<string> {
  return new Promise(resolve => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...profile, PATH: toolFolders().join(delimiter) }
    for (const key of Object.keys(env)) if (/^(CLAUDE(?!_CONFIG_DIR)|KNOTCH_|ELECTRON_)/.test(key)) delete env[key]
    if (Object.keys(profile).length) {
      for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY']) delete env[key]
    }
    // Batch files only run through the command interpreter; none of these arguments come from outside.
    const batch = extname(tool).toLowerCase() === '.cmd'
    const child = spawn(batch ? `"${tool}"` : tool, batch ? args.map(a => `"${a}"`) : args, { cwd, env, windowsHide: true, shell: batch, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'] })
    let out = '', finished = false
    const finish = () => { if (finished) return; finished = true; clearTimeout(timer); child.kill(); resolve(out) }
    const timer = setTimeout(finish, timeout)
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => { out += chunk; if (out.length > 4_000_000 || until?.test(out)) finish() })
    child.on('error', finish).on('close', finish)
    child.stdin?.on('error', () => {})
    if (input) child.stdin!.write(input)
  })
}
