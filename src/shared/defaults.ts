import { PROVIDERS, type Prefs } from './types'

export const defaults = (platform: string): Prefs => ({
  // Away from a physical notch, a visible pill is the only hint that Knotch is there.
  language: 'en', autoUpdate: true,
  hideWhenIdle: platform === 'darwin', display: 'builtIn', peekBehind: true, launchAtLogin: false, hotkey: '', hotkeyWaiting: '',
  expandedWidth: 660, expandedHeight: 232, motion: 'natural', animationSpeed: 1,
  trigger: 'hover', hoverDelay: 0, collapseDelay: 0,
  agentProviders: [...PROVIDERS], agentPassive: true, agentCompact: true, agentUsage: true, agentUsageRemaining: true, agentApprovals: true, agentApprovalTimeout: 90,
  agentNotifyDone: true, agentNotifyWaiting: true, agentNotifyError: true, agentShowCommands: true, agentMinimumDuration: 5, agentHistoryDays: 14,
  sounds: true, soundDone: 'Glass', soundWaiting: 'Ping', soundError: 'Basso'
})
