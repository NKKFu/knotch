import { baseName } from '@shared/format'

const SECRET = '[A-Z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|credential)[A-Z0-9_-]*'
/** With quotes around it, plain or escaped by the shell, a value goes on to the closing one. */
const VALUE = `(?:\\\\+(["']).*?(?:\\\\+\\2|$)|"(?:\\\\.|[^"\\\\])*(?:"|\\\\?$)|'[^']*(?:'|$)|[^\\s"']+)`
/** NAME=value, name: value and the "name": "value" of JSON. */
const ASSIGNED = new RegExp(`((?<![A-Z0-9_-])${SECRET}(?:\\\\*["'])?\\s*[=:]\\s*)${VALUE}`, 'gi')
/** --password value. The name of another option is not a value. */
const OPTION = new RegExp(`((?:^|\\s)--?(?!\\S*stdin)${SECRET}\\s+(?!-))${VALUE}`, 'gi')

/** Hides anything that looks like a secret before any text reaches the screen or the history. */
export function redact(text: string, limit = 140): string {
  // Only the beginning is shown. The margin keeps any secret near the cut whole.
  const s = text.slice(0, Math.max(2000, limit * 4)).replace(/\s+/g, ' ')
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|glpat|AKIA|AIza|ya29)[-_A-Za-z0-9.]{10,}/gi, '•••')
    .replace(/(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 •••')
    .replace(ASSIGNED, '$1•••')
    .replace(OPTION, '$1•••')
    .replace(/(:\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1•••@')
  return s.length > limit ? s.slice(0, limit - 1) + '…' : s
}

const NAMES: [string, string[]][] = [
  ['Terminal', ['Bash', 'Shell', 'PowerShell', 'run_command', 'run_shell_command', 'exec_command', 'shell', 'shell_command', 'local_shell', 'bash']],
  ['Editing', ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch', 'edit_file', 'write_file', 'replace', 'edit', 'write']],
  ['Reading', ['Read', 'read_file', 'read', 'view_image']],
  ['Searching', ['Grep', 'Glob', 'LS', 'grep', 'glob', 'list', 'search_file_content']],
  ['Web', ['WebFetch', 'WebSearch', 'web_search', 'search_web', 'webfetch', 'google_web_search']],
  ['Subagent', ['Task', 'Agent', 'invoke_subagent', 'spawn_agent']],
  ['Planning', ['TodoWrite', 'update_plan', 'TaskCreate', 'TaskUpdate']]
]
export function toolName(raw: string): string {
  const known = NAMES.find(([, all]) => all.includes(raw))
  return known ? known[0] : raw.startsWith('mcp__') ? raw.slice(5).replaceAll('__', ' · ') : raw
}
type Input = Record<string, unknown>
export const asObject = (v: unknown): Input | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Input) : undefined)

export function toolDetail(value: unknown): string | undefined {
  const input = asObject(value)
  if (!input) return undefined
  for (const key of ['file_path', 'path', 'Path', 'notebook_path', 'filePath']) if (typeof input[key] === 'string' && input[key]) return baseName(input[key])
  for (const key of ['command', 'cmd', 'CommandLine']) {
    const v = input[key]
    if (typeof v === 'string') return redact(v)
    if (Array.isArray(v)) return redact(v.join(' '))
  }
  for (const key of ['description', 'pattern', 'query', 'url']) if (typeof input[key] === 'string' && input[key]) return redact(input[key], 90)
  return undefined
}
/** Full content, for a human decision. */
export function toolFull(value: unknown): string {
  if (value === undefined || value === null) return ''
  const input = asObject(value)
  if (input && typeof input['command'] === 'string' && Object.keys(input).every(k => ['command', 'description', 'timeout'].includes(k))) return input['command']
  return JSON.stringify(value, null, 2)
}
