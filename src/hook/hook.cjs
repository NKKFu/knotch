// knotch-hook <tool> [--reply]
// Reads the hook's JSON from stdin, sends a summary to Knotch over a local channel and, with --reply, prints the decision.
// Golden rule: any failure exits with code 0 and no decision, so the agent never gets stuck.
'use strict'
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
// This runs before every tool an agent calls: load only what each system needs.
const sha256 = text => require('node:crypto').createHash('sha256').update(text).digest('hex')

const started = Date.now()
const [provider, ...flags] = process.argv.slice(2)
const wantsReply = flags.includes('--reply')
// These tools expect a JSON object even when there is nothing to say.
const nothing = ['antigravity', 'cursor', 'gemini'].includes(provider) ? '{}' : ''
const quit = (text = nothing, code = 0) => (text ? process.stdout.write(text, () => process.exit(code)) : process.exit(code))
process.on('uncaughtException', () => quit())

let socket = process.platform === 'win32'
  ? `\\\\.\\pipe\\knotch-desktop-${sha256(os.homedir().toLowerCase()).slice(0, 16)}`
  : path.join(os.homedir(), '.knotch-desktop', 'hook.sock')

if (process.platform !== 'win32' && Buffer.byteLength(socket) > 103) {
  const id = sha256(path.dirname(socket)).slice(0, 24)
  const dir = path.join('/tmp', 'knotch-channel-' + id)
  const stat = require('node:fs').lstatSync(dir, { throwIfNoEntry: false })
  if (!stat?.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) quit()
  socket = path.join(dir, 'hook.sock')
}

function exchange(message, waiting, limit, done) {
  let answer = ''
  const connection = net.connect(socket)
  const timer = setTimeout(() => { connection.destroy(); done(null) }, limit)
  connection.setEncoding('utf8')
  connection.on('connect', () => connection.write(JSON.stringify(message) + '\n', () => { if (!waiting) connection.end() }))
  connection.on('data', chunk => { answer += chunk })
  connection.on('error', () => { clearTimeout(timer); done(null) })
  connection.on('end', () => { clearTimeout(timer); connection.end(); done(answer) })
}

// Only the necessary fields get through. Prompts, replies and tool output are left out.
const ALLOWED = ['session_id', 'turn_id', 'cwd', 'hook_event_name', 'tool_name', 'tool_use_id', 'tool_call_id', 'request_id', 'notification_type', 'source', 'reason', 'model', 'agent_id', 'permission_mode',
  'conversation_id', 'conversationId', 'rootConversationId', 'workspacePaths', 'workspace_roots', 'hookEventName', 'model_id', 'modelName', 'terminationReason', 'fullyIdle', 'status']
const USEFUL = ['command', 'cmd', 'CommandLine', 'Path', 'description', 'file_path', 'notebook_path', 'path', 'pattern', 'query', 'url']

const trimmed = input => {
  const out = {}
  if (input && typeof input === 'object') for (const key of USEFUL) if (typeof input[key] === 'string') out[key] = input[key].slice(0, 400)
  return out
}

function summarize(input) {
  const payload = {}
  for (const key of ALLOWED) if (input[key] !== undefined) payload[key] = input[key]
  for (const key of ['error', 'message']) if (typeof input[key] === 'string') payload[key] = input[key].slice(0, 300)
  if (wantsReply) payload.tool_input = input.tool_input // In full: this is what the user is about to authorize.
  else if (input.tool_input) payload.tool_input = trimmed(input.tool_input)
  if (input.toolCall && typeof input.toolCall === 'object') payload.toolCall = { name: input.toolCall.name, args: trimmed(input.toolCall.args) }
  if (Array.isArray(input.background_tasks)) payload.background_types = input.background_tasks.map(t => t && t.type).filter(t => typeof t === 'string')
  return payload
}

if (provider === 'ctl') {
  if (!flags.length) quit('usage: knotch-hook ctl toggle|expand|collapse|status\n')
  else exchange({ v: 1, ctl: flags }, true, 3000, answer => (answer === null ? quit('Knotch is not running.\n', 1) : quit(answer + '\n')))
} else {
  let raw = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => { raw += chunk })
  process.stdin.on('end', () => {
    let input
    try { input = JSON.parse(raw) } catch { return quit() }
    if (!input || typeof input !== 'object') return quit()
    exchange({ v: 1, provider, time: started, reply: wantsReply, ppid: process.ppid, payload: summarize(input) }, true, wantsReply ? 595000 : 2000, answer => quit(answer || undefined))
  })
}
