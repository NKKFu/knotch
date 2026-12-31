import { join } from 'node:path'
import { defaults } from '@shared/defaults'
import { INDICATORS, PROVIDERS, type Prefs } from '@shared/types'
import { HOME_LIMIT, homeLimit, HOME_TABS, TABS, tabsFor, type TabId } from '@shared/widgets'
import { readJSON, writeSecure } from './files'

const RANGES: Partial<Record<keyof Prefs, [number, number]>> = {
  expandedWidth: [480, 1000], expandedHeight: [200, 480], animationSpeed: [0.25, 3], hoverDelay: [0, 2], collapseDelay: [0, 5],
  lowBattery: [5, 50], hoverMargin: [0, 24], cornerRadius: [10, 40], topRadius: [0, 20], agentUsageYellow: [5, 100], agentUsageRed: [0, 95], agentApprovalTimeout: [10, 590], agentMinimumDuration: [0, 600], agentHistoryDays: [1, 365]
}

/** Keeps only known keys of the right type, so a damaged or older file never breaks the app. */
export function merge(base: Prefs, patch: unknown): Prefs {
  if (!patch || typeof patch !== 'object') return base
  const next = { ...base } as Record<string, unknown>
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(next, key)) continue
    if (key === 'position') {
      if (value === null) next[key] = null
      else if (typeof value === 'object') {
        const { display, x, y } = value
        if (Number.isSafeInteger(display) && Number.isFinite(x) && x >= 0 && x <= 1 && Number.isFinite(y) && y >= 0 && y <= 1)
          next[key] = { display, x, y }
      }
      continue
    }
    if (key === 'language' && value !== 'en' && value !== 'pt-BR') continue
    if (key === 'motion' && !['calm', 'natural', 'lively'].includes(value)) continue
    if (key === 'trigger' && !['hover', 'click', 'swipe'].includes(value)) continue
    if (key === 'inFullscreen' && !['show', 'hide'].includes(value)) continue
    if (key === 'accentColor' || key === 'notchColor' || key === 'openNotchColor') {
      if ((key === 'openNotchColor' && value === null) || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))) next[key] = value
      continue
    }
    const current = next[key]
    if (current === undefined || typeof value !== typeof current || Array.isArray(value) !== Array.isArray(current)) continue
    const range = RANGES[key as keyof Prefs]
    if (range) {
      if (!Number.isFinite(value)) continue
      next[key] = Math.min(range[1], Math.max(range[0], value as number))
    } else next[key] = value
  }
  const out = next as unknown as Prefs
  out.agentProviders = [...new Set(out.agentProviders.filter(p => PROVIDERS.includes(p)))]
  out.tabs = TABS.filter(t => t === 'agents' || out.tabs.includes(t))
  out.home = [...new Set(out.home)].filter(t => HOME_TABS.includes(t)).slice(0, HOME_LIMIT)
  out.homeHeights = Object.fromEntries(Object.entries(out.homeHeights ?? {}).filter(([t, h]) => HOME_TABS.includes(t as TabId) && Number.isFinite(h)).map(([t, h]) => [t, homeLimit(t as TabId, h)]))
  out.indicators = INDICATORS.filter(i => out.indicators.includes(i))
  out.timeZones = out.timeZones.filter(validZone).slice(0, 8)
  return out
}
function validZone(zone: unknown): boolean {
  try { return typeof zone === 'string' && !!new Intl.DateTimeFormat('en', { timeZone: zone }) }
  catch { return false }
}

export class PrefsFile {
  private path: string
  private pending?: Prefs
  private timer?: NodeJS.Timeout
  constructor(folder: string) { this.path = join(folder, 'preferences.json') }
  load(platform: string): Prefs {
    const saved = readJSON<Record<string, unknown>>(this.path, {})
    // Every value is stored; the ones that were an older version's default were not a choice.
    const format = Number(saved?.['format'] ?? 1), old = format < 2 ? [0.14, 0.4] : format < 4 ? [0.04, 0.15] : []
    if (saved && saved['hoverDelay'] === old[0]) delete saved['hoverDelay']
    if (saved && saved['collapseDelay'] === old[1]) delete saved['collapseDelay']
    // Tools added later start turned on, like in a new installation.
    if (format < 3 && Array.isArray(saved?.['agentProviders'])) saved['agentProviders'] = [...saved['agentProviders'] as unknown[], ...PROVIDERS.slice(2)]
    // The Home tab came later and starts turned on.
    if (format < 5 && Array.isArray(saved?.['tabs'])) saved['tabs'] = ['home', ...saved['tabs'] as unknown[]]
    const prefs = merge(defaults(platform), saved), works = tabsFor(platform) as string[]
    // Earlier versions used the presence of an open color as the switch.
    if (saved?.['separateNotchColors'] === undefined) prefs.separateNotchColors = prefs.openNotchColor !== null
    return { ...prefs, tabs: prefs.tabs.filter(t => works.includes(t)), home: prefs.home.filter(t => works.includes(t)) }
  }
  schedule(prefs: Prefs): void {
    this.pending = prefs
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 150)
  }
  flush(): void {
    clearTimeout(this.timer)
    if (!this.pending) return
    try { this.save(this.pending); this.pending = undefined }
    catch (error) { console.error('Could not save preferences', error) }
  }
  save(prefs: Prefs): void { writeSecure(this.path, JSON.stringify({ format: 5, ...prefs }, null, 2)) }
}
