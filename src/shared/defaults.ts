import { PROVIDERS, type Prefs } from './types'
import { tabsFor, type TabId } from './widgets'

const HOME: TabId[] = ['agents', 'music', 'calendar'], OFF: TabId[] = ['clipboard', 'terminal']

export const defaults = (platform: string): Prefs => ({
  // Away from a physical notch, a visible pill is the only hint that Knotch is there.
  language: 'en', autoUpdate: true,
  hideWhenIdle: platform === 'darwin', display: 'builtIn', position: null, peekBehind: true, launchAtLogin: false, hotkey: '', hotkeyWaiting: '',
  expandedWidth: 660, expandedHeight: 232, motion: 'natural', animationSpeed: 1,
  trigger: 'hover', hoverDelay: 0, collapseDelay: 0,
  agentsOnly: false, agentProviders: [...PROVIDERS], agentPassive: true, agentCloud: true, agentCompact: true, agentUsage: true, agentUsageRemaining: true, agentUsageYellow: 40, agentUsageRed: 20, agentApprovals: true, agentApprovalTimeout: 90,
  agentNotifyDone: true, agentNotifyWaiting: true, agentNotifyError: true, agentNotifyLimits: true, agentShowCommands: true, agentMinimumDuration: 5, agentHistoryDays: 14,
  indicators: ['charger', 'lowBattery', 'audioDevice', 'microphone', 'camera', 'capsLock'], replaceSystemHUD: false, lowBattery: 20,
  hoverMargin: 4, cornerRadius: 30, topRadius: 14, notchColor: '#000000', separateNotchColors: false, openNotchColor: null, accentColor: '#7C9CFF', artworkTint: true,
  showMenuBarIcon: true, inFullscreen: 'show', activityBelow: false, musicCompact: true, musicTrackPeek: true, reminders: true, meetingNotice: true,
  hotkeyAgents: '', hotkeyPlayPause: '', hotkeyClipboard: '', hotkeyFiles: '',
  home: HOME.filter(t => tabsFor(platform).includes(t)), homeHeights: {},
  // The clipboard history is kept only if asked for.
  tabs: tabsFor(platform).filter(t => !OFF.includes(t)), timeZones: ['America/Sao_Paulo', 'America/New_York', 'Europe/London', 'Asia/Tokyo'],
  sounds: true, soundDone: 'Glass', soundWaiting: 'Ping', soundError: 'Basso'
})
