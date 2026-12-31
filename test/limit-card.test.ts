import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../src/shared/defaults'
import type { UsageWindow } from '../src/shared/types'

const HOUR = 3600_000, NOW = 1_000_000 * HOUR
const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
vi.mock('../src/renderer/state', () => ({
  useKnotch: (select: (s: unknown) => unknown) => select(state.current), useText: () => (label: string) => label, useNow: () => NOW, send: () => {}
}))
import { ToolCard } from '../src/renderer/Panel'

let prefs = defaults('darwin')
beforeEach(() => { prefs = defaults('darwin') })
function card(window: Omit<UsageWindow, 'label' | 'readAt'>) {
  state.current = { prefs, art: { symbols: {}, apps: {} }, agents: { usage: { codex: [{ label: 'Weekly', readAt: NOW, ...window }] }, notes: {}, staleUsage: {}, running: [], sessions: [] } }
  const html = renderToStaticMarkup(createElement(ToolCard, { provider: 'codex', many: false }))
  return { title: /title="([^"]*)"/.exec(html)![1]!, body: html.replace(/title="[^"]*"/, '') }
}

it('shows the time until the reset beside the bar and the forecast only in the tooltip', () => {
  // 34% used in the first 37 hours: at this pace it ends 71 hours from now, long before the reset.
  const { title, body } = card({ usedPercent: 34, resetsAt: NOW + 131 * HOUR })
  expect(title).toContain('at this pace, runs out in 2d23h')
  expect(body).toContain('>5d11h<')
  expect(body).not.toContain('2d23h')
  expect(body).toContain('--color-green')
  expect(body).not.toContain('yellow')
})

it('uses the chosen thresholds, whether the card shows what is left or used', () => {
  const window = { usedPercent: 65, resetsAt: NOW + HOUR }
  for (const remaining of [true, false]) {
    prefs = { ...defaults('darwin'), agentUsageRemaining: remaining }
    expect(card(window).body).toContain('--color-yellow')
    prefs = { ...prefs, agentUsageYellow: 30 }
    expect(card(window).body).toContain('--color-green')
    prefs = { ...prefs, agentUsageRed: 35 }
    expect(card(window).body).toContain('--color-red')
  }
})

it('keeps the bar red when nothing is left to fill it', () => {
  const track = /bg-white\/18" style="background:color-mix\(in srgb, var\(--color-red\) 45%, transparent\)"/
  expect(card({ usedPercent: 100, resetsAt: NOW + HOUR }).body).toMatch(track)
  expect(card({ usedPercent: 99, resetsAt: NOW + HOUR }).body).not.toMatch(track)
  prefs = { ...prefs, agentUsageRemaining: false }
  expect(card({ usedPercent: 0, resetsAt: NOW + HOUR }).body).not.toMatch(track)
})
