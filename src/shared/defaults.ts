import { PROVIDERS, type Prefs } from './types'

export const defaults = (platform: string): Prefs => ({
  // Away from a physical notch, a visible pill is the only hint that Knotch is there.
  language: 'en', autoUpdate: true,
  hideWhenIdle: platform === 'darwin', display: 'builtIn', peekBehind: true, launchAtLogin: false, hotkey: '', hotkeyWaiting: '',
  expandedWidth: 660, expandedHeight: 232, motion: 'natural', animationSpeed: 1,
  trigger: 'hover', hoverDelay: 0, collapseDelay: 0,
  agentsOnly: false, agentProviders: [...PROVIDERS], agentPassive: true, agentCloud: true, agentCompact: true, agentUsage: true, agentUsageRemaining: true, agentApprovals: true, agentApprovalTimeout: 90,
  agentNotifyDone: true, agentNotifyWaiting: true, agentNotifyError: true, agentShowCommands: true, agentMinimumDuration: 5, agentHistoryDays: 14,
  // The clipboard history is kept only if asked for.
  indicators: ['charger', 'lowBattery', 'audioDevice', 'microphone', 'camera', 'capsLock'], replaceSystemHUD: false, lowBattery: 20,
  hoverMargin: 4, cornerRadius: 30, topRadius: 14, accentColor: '#7C9CFF', artworkTint: true,
  showMenuBarIcon: true, inFullscreen: 'show', activityBelow: false, musicCompact: true, musicTrackPeek: true, reminders: true, meetingNotice: true,
  hotkeyAgents: '', hotkeyPlayPause: '', hotkeyClipboard: '', hotkeyFiles: '',
  home: ['agents', 'music', 'calendar'], homeHeights: {},
  tabs: ['home', 'music', 'agents', 'system', 'files', 'calendar', 'time', 'shortcuts'], timeZones: ['America/Sao_Paulo', 'America/New_York', 'Europe/London', 'Asia/Tokyo'],
  sounds: true, soundDone: 'Glass', soundWaiting: 'Ping', soundError: 'Basso'
})
