import { execFile } from 'node:child_process'
import { join } from 'node:path'
import type { AgentEvent } from './reducer'
import { asObject, redact } from './summary'

// Read only controls under an on-screen Claude Code document. No input, request, or transcript is read.
const snapshotScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]::Descendants
$type = [System.Windows.Automation.ControlType]

function Find-Control($root, $kind, $name) {
  $properties = @(
    (New-Object System.Windows.Automation.PropertyCondition($element::ControlTypeProperty, $kind)),
    (New-Object System.Windows.Automation.PropertyCondition($element::NameProperty, $name)),
    (New-Object System.Windows.Automation.PropertyCondition($element::IsOffscreenProperty, $false))
  )
  $condition = New-Object System.Windows.Automation.AndCondition([System.Windows.Automation.Condition[]]$properties)
  $root.FindFirst($scope, $condition)
}

$documents = New-Object System.Windows.Automation.PropertyCondition($element::ControlTypeProperty, $type::Document)
$rows = @(foreach ($process in (Get-Process Claude -ErrorAction SilentlyContinue)) {
  if (!$process.MainWindowHandle) { continue }
  try {
    $window = $element::FromHandle($process.MainWindowHandle)
    foreach ($document in $window.FindAll($scope, $documents)) {
      if ($document.Current.IsOffscreen) { continue }
      $value = $null
      if (!$document.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$value)) { continue }
      $address = $value.Current.Value
      if ($address -cnotmatch '^https://claude\.ai/(?:epitaxy|code)/((?:session_|cse_)[A-Za-z0-9]{8,64})/?$') { continue }
      $session = $Matches[1]
      $environment = Find-Control $document $type::Group 'Environment'
      if (!$environment -or !(Find-Control $environment $type::Text 'Remote Control')) { continue }
      if (!(Find-Control $document $type::Button 'Stop')) { continue }
      [pscustomobject]@{ session = $session; title = $document.Current.Name; pid = $process.Id }
    }
  } catch {
    # The window or its accessibility tree may have closed during the scan.
    continue
  }
})
ConvertTo-Json -InputObject $rows -Compress
`

type RemoteSession = { session: string; title: string; pid: number }

export function parseClaudeRemoteSnapshot(output: string): RemoteSession[] | null {
  try {
    const rows: unknown = JSON.parse(output)
    if (!Array.isArray(rows)) return null
    return rows.flatMap((row: unknown) => {
      const item = asObject(row), session = item?.['session'], title = item?.['title'], pid = item?.['pid']
      if (typeof session !== 'string' || !/^(?:session_|cse_)[A-Za-z0-9]{8,64}$/.test(session) ||
          typeof title !== 'string' || !title.trim() || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return []
      return [{ session, title: redact(title, 60), pid }]
    })
  } catch { return null }
}

function readClaudeRemoteSessions(): Promise<RemoteSession[] | null> {
  const windows = process.env['SystemRoot']
  if (process.platform !== 'win32' || !windows) return Promise.resolve(null)
  const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = Buffer.from(snapshotScript, 'utf16le').toString('base64')
  return new Promise(resolve => execFile(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', script],
    { windowsHide: true, timeout: 4000, maxBuffer: 64_000 }, (error, output) => resolve(error ? null : parseClaudeRemoteSnapshot(output))))
}

/** Remote Control has no local transcript on the viewing machine. Track the active view while the panel is open. */
export class ClaudeRemoteSessions {
  private generation = 0
  private reading = false
  private seen = new Map<string, RemoteSession>()
  constructor(private sink: (events: AgentEvent[]) => void, private read = readClaudeRemoteSessions) {}

  async refresh(): Promise<void> {
    if (this.reading) return
    const generation = this.generation
    this.reading = true
    try {
      const rows = await this.read()
      // A failed or timed out read says nothing about the sessions: keep them until the next one.
      if (!rows || generation !== this.generation) return
      const next = new Map(rows.map(row => [row.session, row]))
      const events = this.removed(next)
      for (const row of next.values()) {
        const old = this.seen.get(row.session)
        if (old?.title === row.title && old.pid === row.pid) continue
        const base = { provider: 'claude', sessionID: row.session, pid: row.pid, time: Date.now(), origin: 'passive' } as const
        if (old && old.pid !== row.pid) events.push({ ...base, kind: { type: 'sessionEnded' } })
        if (!old || old.pid !== row.pid) events.push({ ...base, kind: { type: 'thinking' } })
        events.push({ ...base, kind: { type: 'info', title: row.title } })
      }
      this.seen = next
      if (events.length) this.sink(events)
    } finally { this.reading = false }
  }

  clear(): void {
    this.generation++
    const empty = new Map<string, RemoteSession>(), events = this.removed(empty)
    this.seen = empty
    if (events.length) this.sink(events)
  }

  private removed(next: ReadonlyMap<string, RemoteSession>): AgentEvent[] {
    return [...this.seen.keys()].filter(sessionID => !next.has(sessionID)).map(sessionID =>
      ({ provider: 'claude', sessionID, time: Date.now(), origin: 'passive', kind: { type: 'sessionEnded' } }))
  }
}
