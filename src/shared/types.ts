import type { TabId, WidgetAction, WidgetsState } from './widgets'
export type Phase = 'idle' | 'live' | 'hover' | 'notification' | 'expanded'

export interface Prefs {
  // General
  language: 'en' | 'pt-BR'
  autoUpdate: boolean
  hideWhenIdle: boolean
  /** 'builtIn', 'primary' or a display id. */
  display: string
  /** Compact center X and top Y as fractions of the display. Null docks at the top. */
  position: { display: number; x: number; y: number } | null
  peekBehind: boolean
  launchAtLogin: boolean
  hotkey: string
  /** Goes to the agent waiting for an answer. */
  hotkeyWaiting: string
  // Appearance and motion
  expandedWidth: number
  expandedHeight: number
  motion: 'calm' | 'natural' | 'lively'
  animationSpeed: number
  trigger: 'hover' | 'click' | 'swipe'
  /** Room around the notch that already counts as over it, in points. */
  hoverMargin: number
  cornerRadius: number
  topRadius: number
  notchColor: string
  separateNotchColors: boolean
  openNotchColor: string | null
  accentColor: string
  /** Music takes its color from the cover. */
  artworkTint: boolean
  showMenuBarIcon: boolean
  inFullscreen: 'show' | 'hide'
  /** Activity in a strip under the notch, without covering the menu bar. */
  activityBelow: boolean
  musicCompact: boolean
  musicTrackPeek: boolean
  reminders: boolean
  meetingNotice: boolean
  hotkeyAgents: string
  hotkeyPlayPause: string
  hotkeyClipboard: string
  hotkeyFiles: string
  hoverDelay: number
  collapseDelay: number
  // Agents
  agentProviders: Provider[]
  /** Finds sessions from the tools' own logs, without hooks. */
  agentsOnly: boolean
  agentPassive: boolean
  /** Icons beside the notch while the panel is closed. */
  agentCompact: boolean
  /** Claude Code sessions in the cloud, asked of its CLI. */
  agentCloud: boolean
  agentUsage: boolean
  /** Limits as what is left (the bar empties) or as what has been used. */
  agentUsageRemaining: boolean
  /** Percent left: the bar is yellow below the first and red from the second down. */
  agentUsageYellow: number
  agentUsageRed: number
  agentApprovals: boolean
  agentApprovalTimeout: number
  agentNotifyDone: boolean
  agentNotifyWaiting: boolean
  agentNotifyError: boolean
  /** When a plan limit is almost used up, and when it is. */
  agentNotifyLimits: boolean
  agentShowCommands: boolean
  agentMinimumDuration: number
  agentHistoryDays: number
  /** Tabs of the panel; agents is always one. */
  tabs: string[]
  /** What the Home tab shows, in order. */
  home: TabId[]
  /** Heights chosen for the tabs in Home; the others get the height they have on their own. */
  homeHeights: Partial<Record<TabId, number>>
  timeZones: string[]
  /** System changes shown beside the notch. */
  indicators: string[]
  /** Takes the volume and brightness keys, so only Knotch's indicator appears. Needs Accessibility. */
  replaceSystemHUD: boolean
  lowBattery: number
  sounds: boolean
  /** Names of system sounds; empty for none. */
  soundDone: string
  soundWaiting: string
  soundError: string
}

/** `screen`: height of the display, which limits how tall the panel gets. */
export interface Metrics { notch: { width: number; height: number }; physical: boolean; screen?: number }

export type SoundName = 'done' | 'waiting' | 'error'
export const INDICATORS = ['volume', 'brightness', 'charger', 'lowBattery', 'audioDevice', 'bluetooth', 'microphone', 'camera', 'capsLock']
export interface Notice {
  id: number
  /** Notices with the same key update in place instead of queueing. */
  key: string
  kind: SoundName
  title: string
  detail: string
  duration: number
  /** Every notice is one line, where the activity sits. These two take a little less room than the others. */
  style?: 'indicator' | 'track'
  /** What fits next to the agents, when the title does not. */
  short?: string
  /** Where there is no room for the detail, the account and its usage take the place of `short`. */
  account?: { name: string; used: string }
  /** The agent it is about: its icon takes the place of the symbol. */
  provider?: Provider
  /** A picture in place of the symbol, such as an album cover. */
  image?: string
  /** Tab to open on click. */
  tab?: 'music' | 'calendar'
  /** Meeting to join on click. */
  link?: string
  symbol?: string
  tint?: string
  level?: number
  /** Session to bring forward on click; without it, the click opens the panel. */
  session?: string
}

export type Provider = 'claude' | 'codex' | 'antigravity' | 'opencode' | 'cursor' | 'gemini'
export const PROVIDERS: Provider[] = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'gemini']
export const PROVIDER_TITLES: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', cursor: 'Cursor', gemini: 'Gemini CLI' }
/** `background`: the reply is over, but something it started is still running. */
export type AgentStatus = 'idle' | 'processing' | 'working' | 'background' | 'waiting' | 'done' | 'error'
export interface AgentSession {
  id: string; provider: Provider; sessionID: string; status: AgentStatus
  title?: string; model?: string; cwd?: string; activity?: string
  turnID?: string; turnStartedAt?: number; turnEndedAt?: number; lastEventAt: number; lastHookAt?: number
  contextPercent?: number; pid?: number
  /** The chat's id inside the tool's desktop app. */
  host?: string
}
export interface PermissionRequest {
  id: string; provider: Provider; sessionID: string; tool: string
  /** The tool's identifier, when it includes one in subsequent events. */
  externalID?: string
  /** Never truncated: this is what is being authorized. */
  detail: string
  reason?: string; receivedAt: number; deadline: number
}
export const ACCOUNT_PROVIDERS = ['codex', 'claude', 'cursor', 'opencode'] as const
export type AccountProvider = typeof ACCOUNT_PROVIDERS[number]
export interface Account { id: string; provider: AccountProvider; label: string }
export interface AccountReading extends Account { windows: UsageWindow[]; notes?: string[]; checkedAt?: number; failed?: boolean }
export type AccountAction = { kind: 'list' } | { kind: 'remove'; id: string }
  | { kind: 'add'; provider: AccountProvider; label: string; key?: string }
export interface UsageWindow { label: string; group?: string; usedPercent: number; resetsAt?: number; /** When it was read, for the forecast. */ readAt?: number }
export interface HistoryEntry { id: string; provider: Provider; project: string; outcome: AgentStatus; startedAt: number; endedAt: number; message?: string }
export interface AgentsState {
  sessions: AgentSession[]
  pending: PermissionRequest[]
  history: HistoryEntry[]
  accounts?: AccountReading[]
  usage: Partial<Record<Provider, UsageWindow[]>>
  /** Limits whose last check failed, with the time of the reading still on screen. */
  staleUsage: Partial<Record<Provider, number>>
  /** Short text for tools without a limit of their own, one line per item. */
  notes: Partial<Record<Provider, string[]>>
  /** Installed or open tools; each one gets a card. */
  tools: Provider[]
  /** The ones with a process open right now. */
  running: Provider[]
  /** Why hooks cannot reach Knotch, if they cannot. */
  problem: string | null
  /** Finished, not seen yet. */
  unseen: string[]
  fetchingUsage: boolean
}
export type HookState = { state: 'missing' | 'notInstalled' | 'installed' | 'outdated' } | { state: 'blocked'; why: string }
export interface Features { activity: boolean; waiting: boolean; approvals: boolean; usage: boolean }
export interface HookInfo { provider: Provider; file: string; status: HookState; addition: string; note: string; features: Features; about: string }

export type SymbolName = 'sparkles' | 'history' | 'gear' | 'refresh' | 'close' | 'open' | 'check' | 'hand' | 'alert' | 'link'
/** Images read from this computer. Symbol sizes are relative to the font size. */
export interface Art { apps: Partial<Record<Provider, string>>; symbols: Partial<Record<string, { width: number; height: number; image: string }>> }

export interface UpdateState {
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'failed' | 'manual'
  version?: string
  percent?: number
}
export type UpdateAction = 'check' | 'download' | 'install' | 'releases'

export interface Snapshot {
  update?: UpdateState
  platform: string
  version: string
  metrics: Metrics
  phase: Phase
  pinned: boolean
  locked?: boolean
  /** Compact center and top in window coordinates, plus the available space. */
  floating?: { x: number; y: number; width: number; height: number; dockTarget?: boolean } | null
  moving?: boolean
  docking?: { x: number; y: number } | null
  /** The last drag was called off, and the strip is back where it began. */
  cancelled?: boolean
  /** Hidden for a moment, to reach what is behind. */
  peeking: boolean
  /** The panel is being dragged by a corner: it follows the cursor without springs. */
  resizing?: boolean
  /** The Home tab is being customized. */
  editingHome?: boolean
  widgets?: WidgetsState
  notice: Notice | null
  prefs: Prefs
  agents: AgentsState
  /** Settings receives just the count, without private session data. */
  historyCount?: number
  pendingCount?: number
  art: Art
}

/** IPC updates replace individual agent fields. Unchanged lists stay in the renderer. */
export type StatePatch = Partial<Omit<Snapshot, 'agents' | 'widgets'>> & {
  widgets?: Partial<WidgetsState>
  agents?: Partial<AgentsState>
  /** Complete replacement rows when membership and order are unchanged. */
  sessionChanges?: [index: number, session: AgentSession][]
}

export type Edge = 'left' | 'right' | 'bottom'
export type Decision = 'allow' | 'deny' | 'defer'
/** Everything the interface can ask the main process to do. */
export type Command =
  | { type: 'click' } | { type: 'expand' } | { type: 'collapse' } | { type: 'quit' }
  | { type: 'lock' }
  | { type: 'move'; grab: { x: number; y: number } | null; cancel?: boolean }
  | { type: 'pin'; on: boolean }
  | { type: 'editHome'; on: boolean }
  /** A text field of the panel starts or stops being used. */
  | { type: 'typing'; on: boolean }
  /** Drag of a border: the sides change the width, the bottom the height; `null` releases it. */
  | { type: 'resize'; edge: Edge | null; /** The tab in Home above the line being dragged. */ block?: TabId }
  | { type: 'widget'; action: WidgetAction }
  | { type: 'openSettings'; pane?: string }
  | { type: 'decide'; id: string; decision: Decision }
  | { type: 'openSession'; id: string } | { type: 'openTool'; provider: Provider } | { type: 'removeSession'; id: string }
  | { type: 'limitsVisible'; on: boolean }
  | { type: 'playSound'; name: string } | { type: 'refreshUsage' } | { type: 'clearHistory' }
  | { type: 'diagnostics' } | { type: 'permission'; pane: 'Accessibility' | 'Calendars' | 'Reminders' }

export interface DisplayInfo { id: string; label: string }
export interface KnotchAPI {
  update(action: UpdateAction): Promise<void>
  enteringKey(on: boolean): void
  accounts(action: AccountAction): Promise<{ accounts: Account[]; error?: string }>
  snapshot(): Promise<Snapshot>
  onPatch(listener: (patch: StatePatch) => void): () => void
  onPrepare(listener: () => void): () => void
  onSound(listener: (name: string) => void): () => void
  onPane(listener: (pane: string) => void): () => void
  send(command: Command): void
  /** Where a dropped file is on disk. */
  pathFor(file: File): string
  /** Starts a native drag of a file on the shelf. */
  drag(path: string): void
  /** These three return what went wrong, or `null`. */
  setPrefs(patch: Partial<Prefs>): Promise<string | null>
  setHook(provider: Provider, on: boolean): Promise<string | null>
  hooks(): Promise<HookInfo[]>
  displays(): Promise<DisplayInfo[]>
  sounds(): Promise<string[]>
}
