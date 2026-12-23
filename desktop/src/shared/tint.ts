import type { AgentStatus, SoundName } from './types'

export const TINT = { blue: '#5c9cff', purple: '#b37aff', yellow: '#ffc93d', green: '#4adb82', red: '#ff615c', white: '#ffffff' } as const
export const STATUS_TINT: Record<AgentStatus, string> = { idle: 'rgba(255,255,255,.4)', processing: TINT.purple, working: TINT.blue, background: TINT.yellow, waiting: TINT.yellow, done: TINT.green, error: TINT.red }
export const STATUS_TITLE: Record<AgentStatus, string> = { idle: 'Idle', processing: 'Processing', working: 'Working', background: 'Running in the background', waiting: 'Waiting for you', done: 'Done', error: 'Error' }
export const NOTICE_TINT: Record<SoundName, string> = { done: TINT.green, waiting: TINT.yellow, error: TINT.red }
