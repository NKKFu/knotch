import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Features, Provider } from '@shared/types'
import { hookEvents, needsTool, type Payload } from './claude'
import { claudeHome, codexHome, geminiHome, openCodeDatabase } from './hooks'
import type { EventKind } from './reducer'
import { asObject, redact, toolDetail, toolFull, toolName } from './summary'
import { findTool } from './processes'

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const first = (v: unknown) => (Array.isArray(v) ? str(v[0]) : undefined)
const FAILED = 'The task stopped with an error'
const step = (name: unknown, input: unknown): EventKind => ({ type: 'toolStarted', name: toolName(str(name) ?? 'Tool'), summary: toolDetail(input) })

/** What each tool allows and how its hook messages read. */
interface Adapter {
  features: Features
  /** A real limitation, in plain language. */
  note: string
  installed(): boolean
  session(p: Payload): string | undefined
  cwd(p: Payload): string | undefined
  events(p: Payload): EventKind[]
  /** The request a message carries, when the tool accepts an answer from outside. */
  asks?(p: Payload): { tool: string; detail: string; reason?: string } | null
}

const claudeLike = {
  session: (p: Payload) => str(p['session_id']), cwd: (p: Payload) => str(p['cwd']), events: hookEvents,
  asks(p: Payload) {
    const tool = str(p['tool_name'])
    if (p['hook_event_name'] !== 'PermissionRequest' || !tool || needsTool(tool)) return null
    const detail = toolFull(p['tool_input'])
    if (!detail.trim() || detail === '{}' || detail === '[]') return null
    return { tool: toolName(tool), detail, reason: str(asObject(p['tool_input'])?.['description']) }
  }
}
const macApp = (name: string) => process.platform === 'darwin' && existsSync(`/Applications/${name}.app`)
const elsewhere = (path: string) => process.platform !== 'darwin' && existsSync(path)

export const ADAPTERS: Record<Provider, Adapter> = {
  claude: {
    ...claudeLike, features: { activity: true, waiting: true, approvals: true, usage: true }, installed: () => !!findTool('claude') || existsSync(claudeHome()),
    note: 'Shows up without setup, with every step and the usage limits. To approve requests from Knotch, connect the hooks.'
  },
  codex: {
    ...claudeLike, features: { activity: true, waiting: true, approvals: true, usage: true }, installed: () => !!findTool('codex') || existsSync(codexHome()),
    note: 'Shows up without setup, with every step and the usage limits. Knowing when it waits, and approving, need the hooks.'
  },
  antigravity: {
    features: { activity: true, waiting: true, approvals: false, usage: true },
    note: 'Shows up without setup, with every step and when it waits for you. The answer can only be given in Antigravity. Limits come from the open app, or from the agy command.',
    installed: () => !!findTool('agy') || macApp('Antigravity') || elsewhere(join(geminiHome(), 'antigravity')),
    session: p => str(p['rootConversationId']) ?? str(p['conversationId']), cwd: p => str(p['cwd']) ?? first(p['workspacePaths']),
    events(p) {
      const root = str(p['rootConversationId']), child = !!root && !!str(p['conversationId']) && p['conversationId'] !== root
      switch (p['hookEventName']) {
        case 'SessionStart': return child ? [] : [{ type: 'sessionStarted' }, { type: 'info', model: str(p['modelName']) }]
        case 'PreInvocation': return [{ type: 'thinking' }]
        case 'PostToolUse': { const call = asObject(p['toolCall']); return [step(call?.['name'], call?.['args'])] }
        case 'Stop':
          if (child) return []
          if (p['terminationReason'] === 'ERROR') return [{ type: 'failed', message: redact(str(p['error']) ?? FAILED) }]
          if (p['terminationReason'] === 'USER_CANCELED') return [{ type: 'interrupted' }]
          return [p['fullyIdle'] === false ? { type: 'background' } : { type: 'turnFinished' }]
        default: return []
      }
    }
  },
  opencode: {
    features: { activity: true, waiting: true, approvals: true, usage: true },
    note: "Shows up from the local database (OpenCode 2.x); waiting and approval need the plugin. Connect OpenCode Go for subscription limits or view today’s local tokens and cost.",
    installed: () => !!findTool('opencode') || macApp('OpenCode') || elsewhere(openCodeDatabase()),
    session: p => str(p['session_id']), cwd: p => str(p['cwd']),
    events(p) {
      switch (p['hook_event_name']) {
        case 'session.created': return [{ type: 'sessionStarted' }]
        case 'session.execution.started': return [{ type: 'turnStarted' }]
        case 'session.tool.called': return [step(p['tool_name'], p['tool_input'])]
        case 'session.tool.success': case 'session.tool.failed': return [{ type: 'toolFinished' }]
        case 'session.execution.succeeded': return [{ type: 'turnFinished' }]
        case 'session.execution.failed': return [{ type: 'failed', message: redact(str(p['error']) ?? FAILED) }]
        case 'session.execution.interrupted': return [{ type: 'interrupted' }]
        case 'session.deleted': return [{ type: 'sessionEnded' }]
        case 'permission.asked': return [{ type: 'waiting', reason: `Permission for ${str(p['tool_name']) ? toolName(String(p['tool_name'])) : 'an action'}` }]
        case 'permission.replied': case 'form.replied': case 'form.cancelled': return [{ type: 'thinking' }]
        case 'form.created': return [{ type: 'waiting', reason: 'Has a question for you' }]
        default: return []
      }
    },
    asks(p) {
      const detail = Array.isArray(p['resources']) ? p['resources'].filter(r => typeof r === 'string').join('\n') : ''
      // Without knowing what would be authorized, the decision stays in OpenCode.
      return p['hook_event_name'] === 'permission.asked' && detail ? { tool: toolName(str(p['tool_name']) ?? 'Action'), detail } : null
    }
  },
  cursor: {
    features: { activity: true, waiting: false, approvals: false, usage: true }, note: "Connect a Cursor account to see plan limits. Its hooks do not report waiting.",
    installed: () => macApp('Cursor') || existsSync(join(homedir(), '.cursor')) || !!findTool('cursor') || !!findTool('cursor-agent'),
    session: p => str(p['conversation_id']) ?? str(p['session_id']), cwd: p => first(p['workspace_roots']) ?? str(p['cwd']),
    events(p) {
      switch (p['hook_event_name']) {
        case 'sessionStart': return [{ type: 'sessionStarted' }, { type: 'info', model: str(p['model_id']) ?? str(p['model']) }]
        case 'afterAgentThought': return [{ type: 'thinking' }]
        case 'postToolUse': case 'postToolUseFailure': return [step(p['tool_name'], p['tool_input'])]
        case 'stop': return [p['status'] === 'error' ? { type: 'failed', message: FAILED } : { type: p['status'] === 'aborted' ? 'interrupted' : 'turnFinished' }]
        case 'sessionEnd': return [{ type: 'sessionEnded' }]
        default: return []
      }
    }
  },
  gemini: {
    features: { activity: true, waiting: true, approvals: false, usage: false }, installed: () => !!findTool('gemini'),
    note: 'Tells you when it asks for permission, but the answer can only be given in the terminal. Usage is not published locally.',
    session: p => str(p['session_id']), cwd: p => str(p['cwd']),
    events(p) {
      switch (p['hook_event_name']) {
        case 'SessionStart': return [{ type: 'sessionStarted' }]
        case 'BeforeAgent': return [{ type: 'turnStarted' }]
        case 'BeforeTool': return [step(p['tool_name'], p['tool_input'])]
        case 'AfterTool': return [{ type: 'toolFinished' }]
        case 'AfterAgent': return [{ type: 'turnFinished' }]
        case 'Notification': return p['notification_type'] === 'ToolPermission' ? [{ type: 'waiting', reason: str(p['message']) && redact(String(p['message'])) }] : []
        case 'SessionEnd': return [{ type: 'sessionEnded' }]
        default: return []
      }
    }
  }
}
