export const TABS = ['home', 'music', 'agents', 'system', 'files', 'calendar', 'time', 'clipboard', 'shortcuts', 'terminal'] as const
export type TabId = (typeof TABS)[number]
export const TAB_TITLES: Record<TabId, string> = { home: 'Home', agents: 'Agents', music: 'Music', system: 'System', files: 'Files', calendar: 'Calendar', time: 'Time', clipboard: 'Clipboard', shortcuts: 'Shortcuts', terminal: 'Terminal' }

/** What is playing and the calendar can only be read on macOS. */
export const tabsFor = (platform: string): TabId[] => TABS.filter(t => platform === 'darwin' || (t !== 'music' && t !== 'calendar'))

/** What the Home tab can hold, up to four at a time. */
export const HOME_TABS: readonly TabId[] = TABS.filter(t => t !== 'home')
export const HOME_LIMIT = 4
/** What can still be added, in the order of the tabs. */
export const homeRest = ({ home, tabs }: { home: TabId[]; tabs: string[] }): TabId[] => HOME_TABS.filter(id => (id === 'agents' || tabs.includes(id)) && !home.includes(id))
/** The least each one needs to be of use. */
const HOME_LEAST: Partial<Record<TabId, number>> = { agents: 140, music: 148, system: 130, files: 148, time: 124 }
export const homeLimit = (tab: TabId, height: number): number => Math.round(Math.min(480, Math.max(HOME_LEAST[tab] ?? 96, height)))
/** Each one shows only while its tab is turned on. */
export const homeTabs = ({ home, tabs }: { home: TabId[]; tabs: string[] }): TabId[] => home.filter(t => t === 'agents' || tabs.includes(t))

export interface NowPlaying { title: string; artist: string; album: string; playing: boolean; duration: number; elapsed: number; at: number; rate: number; artwork?: string }
/** What one app has to play. `control`: its buttons can work from here; without it, the app has to be opened. */
export interface MediaSource extends NowPlaying { id: string; app: string; bundle: string; path?: string; icon?: string; elected: boolean; control: boolean; skips: boolean; panelOnly?: boolean }
export interface MediaState { available: boolean; sources: MediaSource[]; /** The one to show first. */ main?: string }
export const mainSource = (media?: MediaState): MediaSource | undefined => media?.sources.find(s => s.id === media.main)
export interface SystemSample {
  cpu?: number; gpu?: number; memoryUsed: number; memoryTotal: number
  download?: number; upload?: number; diskFree?: number; diskTotal?: number
  battery?: { level: number; charging: boolean; plugged: boolean; watts?: number; remaining?: string }
  temperature?: number
}
export interface ShelfFile { path: string; name: string; icon?: string; thumb?: string }
export interface Clip { id: number; text: string; at: number; favorite?: boolean }
export interface Launcher { kind: 'app' | 'folder' | 'url' | 'shortcut'; title: string; target: string; icon?: string }
/** A running count keeps `since`; a paused one only what it had. Times in milliseconds. */
export interface Count { since?: number; left: number; total: number }
export interface TimeState { timer: Count; stopwatch: { since?: number; elapsed: number }; pomodoro: Count & { rest: boolean; rounds: number } }
export interface CalendarEvent { title: string; start: number; end: number; allDay: boolean; color: string; link?: string }
export interface WidgetsState {
  tab: TabId
  media: MediaState
  system: SystemSample | null
  files: ShelfFile[]
  clips: Clip[]
  launchers: Launcher[]
  time: TimeState
  calendar: { /** `prompt`: nobody was asked for the permission yet. */ status: 'loading' | 'prompt' | 'ready' | 'denied' | 'unavailable'; events: CalendarEvent[]; reminders: Reminder[]; upcoming?: { title: string; start: number; link?: string } }
  terminal: { output: string; running: boolean; code?: number; recent: string[] }
}
export interface Reminder { id: string; title: string; due?: number }

export const emptyWidgets = (): WidgetsState => ({
  tab: 'agents', media: { available: true, sources: [] }, system: null, files: [], clips: [], launchers: [],
  time: { timer: { left: 0, total: 0 }, stopwatch: { elapsed: 0 }, pomodoro: { left: 25 * 60000, total: 25 * 60000, rest: false, rounds: 0 } },
  calendar: { status: 'loading', events: [], reminders: [] },
  terminal: { output: '', running: false, recent: [] }
})

export type WidgetAction =
  | { kind: 'tab'; tab: TabId }
  | { kind: 'media'; command: 'toggle' | 'next' | 'previous'; id?: string } | { kind: 'media.seek'; seconds: number; id?: string } | { kind: 'media.open'; id: string }
  | { kind: 'files.add'; paths: string[] } | { kind: 'files.open' | 'files.reveal' | 'files.remove'; path: string } | { kind: 'files.clear' }
  | { kind: 'files.quicklook' | 'files.airdrop' | 'files.copy' | 'files.discard'; paths: string[] }
  | { kind: 'clips.copy' | 'clips.remove' | 'clips.favorite'; id: number } | { kind: 'clips.clear' }
  | { kind: 'launch' | 'launcher.remove'; index: number } | { kind: 'launcher.add'; type: Launcher['kind'] }
  | { kind: 'timer.start'; minutes: number } | { kind: 'timer.toggle' | 'timer.reset' | 'stopwatch.toggle' | 'stopwatch.reset' | 'pomodoro.toggle' | 'pomodoro.reset' | 'pomodoro.skip' | 'timer.extend' }
  | { kind: 'terminal.run'; command: string } | { kind: 'terminal.stop' }
  | { kind: 'reminder.complete'; id: string }
  | { kind: 'calendar.join'; index: number } | { kind: 'calendar.refresh' }
