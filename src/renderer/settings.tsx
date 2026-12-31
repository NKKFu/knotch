import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { createRoot } from 'react-dom/client'
import { defaults } from '@shared/defaults'
import { acceleratorOf, HOTKEYS } from '@shared/hotkey'
import { Bot, Check, ChevronDown, Download, Keyboard, LayoutGrid, LogOut, Minus, Palette, SlidersHorizontal } from 'lucide-react'
import { ACCOUNT_PROVIDERS, type Account, type AccountAction, type AccountProvider, PROVIDER_TITLES, PROVIDERS, type DisplayInfo, type HookInfo, type Prefs, INDICATORS } from '@shared/types'
import { leastWidth } from '@shared/geometry'
import { TAB_TITLES, tabsFor, type TabId } from '@shared/widgets'
import './style.css'
import { Pill, ProviderIcon, Switch, useConfirm } from './parts'
import { connect, send, useKnotch, useText } from './state'

const PANES = { general: { title: 'General', icon: SlidersHorizontal, view: General }, tabs: { title: 'Tabs & notices', icon: LayoutGrid, view: TabsAndNotices }, agents: { title: 'AI agents', icon: Bot, view: Agents }, motion: { title: 'Appearance', icon: Palette, view: Appearance }, shortcuts: { title: 'Keyboard', icon: Keyboard, view: Hotkeys }, updates: { title: 'Updates', icon: Download, view: Updates } }
type Pane = keyof typeof PANES
const paneFrom = (name: string): Pane => (Object.hasOwn(PANES, name) ? (name as Pane) : 'general')

function SettingsWindow() {
  const t = useText()
  const [pane, setPane] = useState<Pane>(paneFrom(location.hash.slice(1)))
  useEffect(() => window.knotch.onPane(name => setPane(paneFrom(name))), [])
  const { title, view: View } = PANES[pane], version = useKnotch(s => s.version)
  return (
    <div className="flex h-full">
      <aside className="flex w-[174px] shrink-0 flex-col border-r border-white/8 bg-(--settings-sidebar) px-3 py-4">
        <div className="px-3 pt-1 pb-6"><p className="text-[14px] font-semibold">Knotch Desktop</p><p className="mt-1 text-[11px] text-secondary tabular-nums">{version}</p></div>
        <nav aria-label={t('Knotch Settings')} className="flex flex-col gap-1">
          {(Object.keys(PANES) as Pane[]).map(p => {
            const { title, icon: Icon } = PANES[p]
            return <button key={p} type="button" aria-current={p === pane ? 'page' : undefined} onClick={() => setPane(p)} className="settings-tab tint flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-left font-medium"><Icon aria-hidden size={17} />{t(title)}</button>
          })}
        </nav>
        <div className="mt-auto border-t border-white/8 pt-3">
          <button type="button" onClick={() => send({ type: 'quit' })} className="tint flex min-h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-secondary hover:bg-fill hover:text-white"><LogOut aria-hidden size={16} />{t('Quit Knotch')}</button>
        </div>
      </aside>
      <main key={pane} className="settings-scroll min-w-0 flex-1 overflow-y-auto">
        <header className="sticky top-0 z-10 border-b border-white/8 bg-(--settings-background)/95 backdrop-blur-md">
          <h1 className="mx-auto max-w-[700px] px-6 py-5 text-2xl font-semibold tracking-tight">{t(title)}</h1>
        </header>
        <div className="mx-auto max-w-[700px] px-6 pt-5 pb-2"><View /></div>
      </main>
    </div>
  )
}

// MARK: Rows

const CARD = 'rounded-xl border border-white/9 bg-(--settings-card)'

/** `keys`: the settings inside, to offer their defaults once any of them changes. */
function Group({ title, keys = [], children }: { title?: string; keys?: (keyof Prefs)[]; children: ReactNode }) {
  const t = useText()
  const prefs = useKnotch(s => s.prefs), original = defaults(useKnotch(s => s.platform)), changed = keys.filter(k => String(prefs[k]) !== String(original[k]))
  const restore = () => void save(Object.fromEntries(changed.map(k => [k, original[k]])))
  return <section className="mb-6">
    {title && <div className="mb-2 flex min-h-7 items-center justify-between gap-3 px-1">
      <h2 className="text-sm font-semibold">{t(title)}</h2>
      {keys.length > 0 && <button type="button" onClick={restore} className={`shrink-0 rounded px-2 py-1 text-[11px] text-blue hover:bg-blue/10 ${changed.length ? '' : 'invisible'}`}>{t('Restore defaults')}</button>}
    </div>}
    <div className={`${CARD} divide-y divide-white/8`}>{children}</div>
  </section>
}
function Item({ label, note, disabled, children }: { label: string; note?: string; disabled?: boolean; children: ReactNode }) {
  const t = useText()
  return <div aria-disabled={disabled || undefined} className="flex min-h-12 items-center gap-3 px-4 py-2.5 aria-disabled:opacity-50"><div className="min-w-0 flex-1 wrap-anywhere"><span className="font-medium">{t(label)}</span>{note && <p className="mt-0.5 text-[11.5px] leading-snug text-secondary">{t(note)}</p>}</div>{children}</div>
}
type Keys<T> = { [K in keyof Prefs]: Prefs[K] extends T ? K : never }[keyof Prefs]
const save = (patch: Partial<Prefs>) => window.knotch.setPrefs(patch)

function Toggle({ k, label, note }: { k: Keys<boolean>; label: string; note?: string }) {
  const t = useText()
  const on = useKnotch(s => s.prefs[k])
  return <Item label={label} note={note}><Switch label={t(label)} on={on} onChange={v => void save({ [k]: v })} /></Item>
}
function Tabs() {
  const tabs = useKnotch(s => s.prefs.tabs)
  const platform = useKnotch(s => s.platform), only = useKnotch(s => s.prefs.agentsOnly)
  return <Group title="Tabs" keys={['tabs', 'agentsOnly']}>
    <Toggle k="agentsOnly" label="Agents only" note="Pause widgets, system indicators and cloud discovery. Your tab choices are saved." />
    {!only && tabsFor(platform).filter(id => id !== 'agents').map(id => <TabItem key={id} id={id} on={tabs.includes(id)} />)}
  </Group>
}
function TabItem({ id, on }: { id: TabId; on: boolean }) {
  const t = useText(), tabs = useKnotch(s => s.prefs.tabs)
  return <Item label={TAB_TITLES[id]} note={id === 'clipboard' ? 'Keeps the text you copy on this computer, for 7 days.' : undefined}>
    <Switch label={t(TAB_TITLES[id])} on={on} onChange={v => void save({ tabs: v ? [...tabs, id] : tabs.filter(x => x !== id) })} />
  </Item>
}
const INDICATOR_TITLES: Record<string, string> = { volume: 'Volume', brightness: 'Brightness', charger: 'Charger', lowBattery: 'Low battery', audioDevice: 'Audio device', bluetooth: 'Bluetooth', microphone: 'Microphone', camera: 'Camera', capsLock: 'Caps Lock' }
function Indicators() {
  const t = useText(), on = useKnotch(s => s.prefs.indicators), mac = useKnotch(s => s.platform === 'darwin')
  const only = useKnotch(s => s.prefs.agentsOnly)
  if (!mac || only) return null
  return <Group title="System notices" keys={['indicators', 'replaceSystemHUD', 'lowBattery']}>
    {INDICATORS.map(id => <Item key={id} label={INDICATOR_TITLES[id]!}><Switch label={t(INDICATOR_TITLES[id]!)} on={on.includes(id)} onChange={v => void save({ indicators: v ? [...on, id] : on.filter(x => x !== id) })} /></Item>)}
    <Toggle k="replaceSystemHUD" label="Replace the macOS volume and brightness indicator" note="Needs Accessibility. Restart Knotch after allowing it." />
    <Range k="lowBattery" label="Warn at" min={5} max={50} step={5} show={v => `${v}%`} />
  </Group>
}
function Range({ k, label, min, max, step, show }: { k: Keys<number>; label: string; min: number; max: number; step: number; show: (v: number) => string }) {
  const t = useText()
  const value = Math.max(min, useKnotch(s => s.prefs[k]))
  return <Item label={label}><input type="range" aria-label={t(label)} aria-valuetext={show(value)} min={min} max={max} step={step} value={value} onChange={e => void save({ [k]: Number(e.target.value) })} className="w-36 min-w-16 accent-blue" /><span className="min-w-14 shrink-0 rounded-md bg-white/6 px-1.5 py-1 text-center text-[11px] text-secondary tabular-nums">{show(value)}</span></Item>
}
function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  const t = useText()
  return (
    <span className="relative">
      <select aria-label={t(label)} value={value} onChange={e => onChange(e.target.value)} className="h-8 max-w-52 appearance-none truncate rounded-lg border border-white/10 bg-white/6 pr-8 pl-2.5 hover:bg-white/10">{children}</select>
      <ChevronDown aria-hidden size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-secondary" />
    </span>
  )
}
function Choice({ k, label, note, options }: { k: Keys<string>; label: string; note?: string; options: [string, string][] }) {
  const value = useKnotch(s => s.prefs[k])
  const translateOption = useText()
  return <Item label={label} note={note}><Select label={label} value={value} onChange={v => void save({ [k]: v })}>{options.map(([v, t]) => <option key={v} value={v}>{translateOption(t)}</option>)}</Select></Item>
}

// MARK: Panes

function General() {
  const { platform, metrics } = useKnotch(), [displays, setDisplays] = useState<DisplayInfo[]>([])
  useEffect(() => { void window.knotch.displays().then(setDisplays) }, [])
  return (
    <>
      <Group title="App and display">
        <Choice k="language" label="Language" options={[['en', 'English'], ['pt-BR', 'Português (Brasil)']]} />
        <Toggle k="launchAtLogin" label="Open at login" />
        <Choice k="display" label="Display" options={[['builtIn', 'Built-in, or the main one'], ['primary', 'Main'], ...displays.map((d): [string, string] => [d.id, d.label])]} />
        {!metrics.physical && <Toggle k="hideWhenIdle" label="Hide when nothing is happening" note="Moving up to the top edge of the screen still opens it." />}
        {platform === 'darwin' && <Toggle k="peekBehind" label="Hide when entering from the sides" note="Move along the menu bar into Knotch and it steps aside, so you can use what is behind. Coming from below opens it." />}
        <Toggle k="showMenuBarIcon" label="Show the menu bar icon" note="Without it, open Knotch again from Applications to reach these settings." />
        {platform === 'darwin' && <Choice k="inFullscreen" label="Over full-screen apps" options={[['show', 'Keep Knotch'], ['hide', 'Hide Knotch']]} />}
        <Toggle k="activityBelow" label="Show activity under the notch" note="Keeps the menu bar free." />
      </Group>
      <Group title="Opening" keys={['trigger', 'hoverMargin', 'hoverDelay', 'collapseDelay']}>
        <Choice k="trigger" label="Open with" options={[['hover', 'Hover'], ['click', 'Click'], ['swipe', 'Swipe down only']]} />
        <Range k="hoverMargin" label="Cursor margin" min={0} max={24} step={2} show={v => `${v} pt`} />
        <Range k="hoverDelay" label="Delay before opening" min={0} max={1} step={0.02} show={v => `${Math.round(v * 1000)} ms`} />
        <Range k="collapseDelay" label="Delay before closing" min={0} max={2} step={0.05} show={v => `${Math.round(v * 1000)} ms`} />
      </Group>
      {platform === 'darwin' && <Permissions />}
      <Group><Diagnostics /><RestoreAll /></Group>
    </>
  )
}
function TabsAndNotices() {
  const mac = useKnotch(s => s.platform === 'darwin')
  return (
    <>
      <Tabs />
      {mac && <Group title="Music and calendar" keys={['musicCompact', 'musicTrackPeek', 'reminders', 'meetingNotice']}>
        <Toggle k="musicCompact" label="Show the music beside the notch" />
        <Toggle k="musicTrackPeek" label="Announce tracks, play and pause" />
        <Toggle k="reminders" label="Show reminders in the Calendar tab" />
        <Toggle k="meetingNotice" label="Warn five minutes before a meeting" />
      </Group>}
      <Indicators />
    </>
  )
}
function Hotkeys() {
  const mac = useKnotch(s => s.platform === 'darwin')
  return (
    <Group title="Keyboard shortcuts" keys={[...HOTKEYS]}>
      <Hotkey k="hotkey" label="Open or close Knotch" />
      <Hotkey k="hotkeyWaiting" label="Go to the agent waiting for an answer" />
      <Hotkey k="hotkeyAgents" label="Open Agents" />
      {mac && <Hotkey k="hotkeyPlayPause" label="Play or pause" />}
      <Hotkey k="hotkeyClipboard" label="Open Clipboard" />
      <Hotkey k="hotkeyFiles" label="Open Files" />
    </Group>
  )
}
function Permissions() {
  const panes = [['Accessibility', 'Volume and brightness keys, background playback'], ['Calendars', 'Calendar tab'], ['Reminders', 'Reminders']] as const
  return <Group title="Permissions">{panes.map(([pane, label]) => <Item key={pane} label={label}><Pill onClick={() => window.knotch.send({ type: 'permission', pane })}>Open System Settings</Pill></Item>)}</Group>
}
function Diagnostics() {
  const [copied, setCopied] = useState(false)
  return <Item label="Diagnostics" note="Version, system and which parts are working. No paths, names or copied text."><Pill onClick={() => { window.knotch.send({ type: 'diagnostics' }); setCopied(true) }}>{copied ? 'Copied' : 'Copy'}</Pill></Item>
}
function RestoreAll() {
  const platform = useKnotch(s => s.platform), [asking, setAsking] = useState(false)
  return (
    <Item label={asking ? 'Restore every setting?' : 'Restore all settings'} note="Returns every page to how Knotch came. Your history and connected tools stay.">
      {asking && <Pill onClick={() => setAsking(false)}>Cancel</Pill>}
      <Pill kind={asking ? 'deny' : 'plain'} onClick={() => { if (asking) void save(defaults(platform)); setAsking(!asking) }}>{asking ? 'Restore' : 'Restore…'}</Pill>
    </Item>
  )
}

function Hotkey({ k, label }: { k: (typeof HOTKEYS)[number]; label: string }) {
  const t = useText()
  const hotkey = useKnotch(s => s.prefs[k]), mac = useKnotch(s => s.platform === 'darwin'), [recording, setRecording] = useState(false), [problem, setProblem] = useState<string | null>(null)
  const record = (e: KeyboardEvent) => {
    if (!recording) return
    if (e.key === 'Escape') { setRecording(false); return }
    const keys = acceleratorOf(e, mac)
    if (!keys) return
    e.preventDefault()
    setRecording(false)
    void save({ [k]: keys }).then(setProblem)
  }
  return (
    <Item label={label} note={problem ?? (recording ? 'Press the keys, or Esc to cancel.' : undefined)}>
      <button type="button" onKeyDown={record} onBlur={() => setRecording(false)} onClick={() => { setProblem(null); setRecording(true) }} className="h-7 min-w-28 rounded-md bg-white/12 px-2.5">{recording ? t('Recording…') : hotkey || t('Record')}</button>
      {hotkey && !recording && <Pill onClick={() => void save({ [k]: '' }).then(setProblem)}>Clear</Pill>}
    </Item>
  )
}

function Agents() {
  const t = useText()
  const problem = useKnotch(s => s.agents.problem), entries = useKnotch(s => s.historyCount ?? 0), usage = useKnotch(s => s.prefs.agentUsage), passive = useKnotch(s => s.prefs.agentPassive), sounds = useKnotch(s => s.prefs.sounds)
  const [tools, setTools] = useState<HookInfo[]>([]), [names, setNames] = useState<string[]>([])
  const reload = () => void window.knotch.hooks().then(setTools)
  useEffect(() => { reload(); void window.knotch.sounds().then(setNames) }, [])
  return (
    <>
      {problem && <p role="alert" className="mb-3 text-yellow">{t(problem)}</p>}
      <p className="mb-4 text-secondary">{t('Knotch only changes a tool’s configuration when you confirm. Approval requests always require a decision.')}</p>
      {tools.map(t => <ToolSettings key={t.provider} info={t} reload={reload} />)}
      <Group title="Tracking" keys={['agentPassive', 'agentCloud', 'agentCompact', 'agentShowCommands', 'agentUsage', 'agentUsageRemaining', 'agentUsageYellow', 'agentUsageRed']}>
        <Toggle k="agentPassive" label="Detect sessions without any setup" note="Reads local session activity. On Windows, it also checks the visible Claude Desktop view for Remote Control." />
        {passive && <Toggle k="agentCloud" label="Claude Code cloud sessions" note="Asks the Claude Code CLI, which contacts its service every minute, or more often while one runs. No model is called." />}
        <Toggle k="agentCompact" label="Show agents beside the notch" />
        <Toggle k="agentShowCommands" label="Show commands and files in use" note="Knotch masks common secret formats. Approval cards show the full request." />
        <Toggle k="agentUsage" label="Plan limits" note="Runs each tool's own command, which may contact its service. No model is called." />
        {usage && <>
          <Toggle k="agentUsageRemaining" label="Show limits as what is left" />
          <Range k="agentUsageYellow" label="Yellow bar when less than this is left" min={5} max={100} step={5} show={v => `${v}%`} />
          <Range k="agentUsageRed" label="Red bar when this or less is left" min={0} max={95} step={5} show={v => `${v}%`} />
        </>}
      </Group>
      <Subscriptions enabled={usage} />
      <Group title="Approvals" keys={['agentApprovals', 'agentApprovalTimeout']}>
        <Toggle k="agentApprovals" label="Approve from the notch" note="For Claude Code, Codex and OpenCode, once connected. Nothing is ever approved without your click." />
        <Range k="agentApprovalTimeout" label="Give the question back after" min={15} max={300} step={15} show={v => `${v} s`} />
      </Group>
      <Group title="Notices" keys={['agentNotifyWaiting', 'agentNotifyDone', 'agentNotifyError', 'agentNotifyLimits', 'agentMinimumDuration', 'sounds', 'soundWaiting', 'soundDone', 'soundError']}>
        <Toggle k="agentNotifyWaiting" label="Waiting for you" />
        <Toggle k="agentNotifyDone" label="Finished" />
        <Toggle k="agentNotifyError" label="Errors" />
        {usage && <Toggle k="agentNotifyLimits" label="Plan limits almost used up" note="At 90% and when a limit is reached. While Claude Code works, its CLI is asked every 15 minutes, which contacts its service. No model is called." />}
        <Range k="agentMinimumDuration" label="Skip tasks shorter than" min={0} max={120} step={5} show={v => `${v} s`} />
        <Toggle k="sounds" label="Sounds" />
        {sounds && <><SoundChoice k="soundWaiting" label="Sound when waiting for you" names={names} /><SoundChoice k="soundDone" label="Sound when finished" names={names} /><SoundChoice k="soundError" label="Sound on errors" names={names} /></>}
      </Group>
      <Group title="History" keys={['agentHistoryDays']}>
        <Range k="agentHistoryDays" label="Keep for" min={1} max={90} step={1} show={v => `${v} ${t(v === 1 ? 'day' : 'days')}`} />
        <ClearHistory entries={entries} />
      </Group>
    </>
  )
}
function ClearHistory({ entries }: { entries: number }) {
  const t = useText(), { asking, ready, press, cancel } = useConfirm(() => send({ type: 'clearHistory' }))
  return <Item label={asking ? 'Clear the finished tasks?' : entries === 1 ? '1 finished task' : `${entries} ${t('finished tasks')}`}>
    {asking && <Pill onClick={cancel}>Cancel</Pill>}
    <Pill kind={asking ? 'deny' : 'plain'} disabled={asking ? !ready : !entries} onClick={press}>{asking ? 'Clear' : 'Clear…'}</Pill>
  </Item>
}
function Subscriptions({ enabled }: { enabled: boolean }) {
  const t = useText(), providers = useKnotch(s => s.prefs.agentProviders)
  const [accounts, setAccounts] = useState<Account[]>([]), [provider, setProvider] = useState<AccountProvider>('codex')
  const [label, setLabel] = useState(''), [key, setKey] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const api = provider === 'cursor' || provider === 'opencode'
  const change = async (action: AccountAction) => {
    setBusy(true)
    setKey('')
    try {
      const result = await window.knotch.accounts(action)
      setAccounts(result.accounts)
      setError(result.error ?? '')
      if (!result.error && action.kind === 'add') setLabel('')
    } catch { setError('Could not save account') }
    finally { setBusy(false) }
  }
  useEffect(() => { void change({ kind: 'list' }) }, [])
  useEffect(() => {
    if (!enabled) setKey('')
    if (!enabled || !api) return
    window.knotch.enteringKey(true)
    return () => window.knotch.enteringKey(false)
  }, [enabled, api])
  if (!enabled && !accounts.length) return null
  const field = 'h-7 min-w-0 rounded-md bg-white/10 px-2 text-[12px] select-text'
  const title = (p: AccountProvider) => p === 'opencode' ? 'OpenCode Go' : PROVIDER_TITLES[p]
  return <Group title="Additional accounts">
    {accounts.map(a => <Item key={a.id} label={a.label} note={title(a.provider) + (providers.includes(a.provider) && enabled ? '' : ' · ' + t('Paused'))}>
      <Pill disabled={busy} onClick={() => void change({ kind: 'remove', id: a.id })}>Remove</Pill>
    </Item>)}
    {enabled && <div className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex gap-2">
        <Select label="Provider" value={provider} onChange={v => { setProvider(v as AccountProvider); setKey(''); setError('') }}>
          {ACCOUNT_PROVIDERS.map(p => <option key={p} value={p}>{title(p)}</option>)}
        </Select>
        <input className={field + ' flex-1'} aria-label={t('Account name')} placeholder={t('Account name')} value={label} maxLength={40} onChange={e => setLabel(e.target.value)} />
      </div>
      {api && <input type="password" autoComplete="off" spellCheck={false} className={field} aria-label={t('API key')} placeholder={t('API key')} value={key} maxLength={4096} onChange={e => setKey(e.target.value)} />}
      <div className="flex items-center gap-3">
        <p className="flex-1 text-[11.5px] text-secondary">{t(!providers.includes(provider) ? 'Enable this provider above to read its limits.' : api
          ? 'Connect to encrypt this key, remove matching entries from Knotch clipboard history and check limits with this provider.'
          : 'Choose another trusted, signed-in CLI profile folder to check its limits.')}</p>
        <Pill disabled={busy || !providers.includes(provider) || !label.trim() || (api && !key.trim())}
          onClick={() => void change({ kind: 'add', label, provider, key: api ? key : undefined })}>{api ? 'Connect' : 'Choose folder…'}</Pill>
      </div>
    </div>}
    {error && <p role="alert" className="p-3 text-yellow">{t(error)}</p>}
  </Group>
}
function SoundChoice({ k, label, names }: { k: 'soundDone' | 'soundWaiting' | 'soundError'; label: string; names: string[] }) {
  const t = useText()
  const value = useKnotch(s => s.prefs[k]), play = (name: string) => send({ type: 'playSound', name })
  return (
    <Item label={label}>
      <Select label={label} value={value} onChange={v => { void save({ [k]: v }); play(v) }}><option value="">{t('None')}</option>{names.map(n => <option key={n}>{n}</option>)}</Select>
      <Pill disabled={!value} onClick={() => play(value)}>Listen</Pill>
    </Item>
  )
}
/** One tool: whether to follow it, what it allows, and its hooks. */
function ToolSettings({ info, reload }: { info: HookInfo; reload: () => void }) {
  const t = useText()
  const providers = useKnotch(s => s.prefs.agentProviders), passive = useKnotch(s => s.prefs.agentPassive)
  const [review, setReview] = useState(false), [problem, setProblem] = useState<string | null>(null)
  const { provider, status: { state } } = info, title = PROVIDER_TITLES[provider], on = providers.includes(provider)
  const logs = passive && provider !== 'cursor' && provider !== 'gemini'
  const status = info.status.state === 'blocked' ? info.status.why
    : { missing: 'Not found on this computer', notInstalled: logs ? 'Following through local logs' : 'Not connected', installed: 'Connected', outdated: 'Needs an update' }[info.status.state]
  const apply = async (connect: boolean) => { setProblem(await window.knotch.setHook(provider, connect)); setReview(false); reload() }
  return (
    <section className={`${CARD} mb-3 p-4`}>
      <div className="flex items-center gap-3">
        <span className={state === 'missing' ? 'opacity-45' : ''}><ProviderIcon provider={provider} size={26} /></span>
        <span className="flex-1"><strong className="font-medium">{title}</strong><span className={`block text-[11.5px] ${state === 'installed' ? 'text-green' : state === 'outdated' || state === 'blocked' ? 'text-yellow' : 'text-secondary'}`}>{t(status)}</span></span>
        {(state === 'installed' || state === 'outdated') && <Pill onClick={() => void apply(false)}>Disconnect</Pill>}
        {(state === 'notInstalled' || state === 'outdated') && !review && <Pill disabled={!on} onClick={() => setReview(true)}>{state === 'outdated' ? 'Update…' : 'Connect…'}</Pill>}
        {state !== 'missing' && <Switch label={`${t('Follow')} ${title}`} on={on} onChange={v => void save({ agentProviders: PROVIDERS.filter(x => (x === provider ? v : providers.includes(x))) })} />}
      </div>
      {state !== 'missing' && (
        <>
          <ul className="mt-2.5 flex gap-4 text-[11.5px]">
            {([['Activity', 'activity'], ['Waiting', 'waiting'], ['Approval', 'approvals'], ['Usage', 'usage']] as const).map(([name, key]) => {
              const Mark = info.features[key] ? Check : Minus
              return <li key={key} aria-label={`${t(name)}: ${t(info.features[key] ? 'available' : 'unavailable')}`} className={`flex items-center gap-1 ${info.features[key] ? '' : 'text-tertiary'}`}><Mark size={12} strokeWidth={2.6} />{t(name)}</li>
            })}
          </ul>
          <p className="mt-1.5 text-[11.5px] text-secondary">{t(info.about)}</p>
        </>
      )}
      {problem && <p role="alert" className="mt-2 text-red">{t(problem)}</p>}
      {state === 'installed' && <p className="mt-1.5 text-[11.5px] text-secondary">{t(info.note)}</p>}
      {review && (
        <div className="fade card mt-3">
          <p className="text-secondary">{provider === 'opencode' ? <>{t('This plugin is saved as')} <code className="font-mono text-[11.5px] text-white select-text">{info.file}</code>. {t('Disconnecting deletes only that file.')}</>
            : <>{t('This is added to')} <code className="font-mono text-[11.5px] text-white select-text">{info.file}</code>. {t('Your own entries stay as they are, and a copy of the file is saved first.')}</>}</p>
          <pre className="my-2 max-h-44 overflow-auto rounded-lg bg-fill p-2.5 font-mono text-[11px] select-text">{info.addition}</pre>
          <div className="flex justify-end gap-2"><Pill onClick={() => setReview(false)}>Cancel</Pill><Pill kind="allow" onClick={() => void apply(true)}>Connect</Pill></div>
        </div>
      )}
    </section>
  )
}

function Updates() {
  const t = useText()
  const { update, version, pendingCount, platform } = useKnotch()
  const mac = platform === 'darwin'
  const status = update?.status ?? 'idle', ready = status === 'ready', busy = ['checking', 'downloading', 'installing'].includes(status)
  const message = {
    idle: 'Ready to check for updates.', checking: 'Checking for updates…', current: 'Knotch is up to date.',
    available: 'A new version is available.', downloading: 'Downloading…',
    ready: pendingCount ? 'Finish pending approvals before installing.' : mac
      ? 'Verified by Sparkle. Restart now or let Knotch update when you quit.' : 'Update ready to install.',
    installing: 'Installing…', failed: 'Update failed. Check your connection or open the release page.',
    manual: 'Download the new version from GitHub for this installation.'
  }[status]
  const action = ready ? 'install' : status === 'available' ? 'download' : 'check'
  const label = ready ? 'Restart and install'
    : status === 'available' ? 'Download update' : status === 'failed' ? 'Retry' : 'Check for updates'
  return <>
    <Group>
      <Item label="Installed version"><span className="tabular-nums">{version}</span></Item>
      <Toggle k="autoUpdate" label="Automatic updates" note={mac
        ? 'Check GitHub after launch and every six hours. Sparkle downloads and verifies updates. Restart only with your permission.'
        : 'Check GitHub after launch and every six hours. Download supported updates automatically. Restart only with your permission.'} />
    </Group>
    <section className={`${CARD} p-4`}>
      <div role="status" className="mb-3">
        {update?.version && <strong className="mb-1 block">Knotch Desktop {update.version}</strong>}
        <p className={status === 'failed' ? 'text-yellow' : 'text-secondary'}>{t(message)} {status === 'downloading' && update?.percent + '%'}</p>
        {status === 'downloading' && <progress className="mt-3 h-2 w-full accent-blue" max={100} value={update?.percent} />}
      </div>
      <div className="flex flex-wrap gap-2">
        <Pill disabled={busy || (ready && !!pendingCount)} kind="allow" onClick={() => void window.knotch.update(action)}>{label}</Pill>
        <Pill onClick={() => void window.knotch.update('releases')}>View releases</Pill>
      </div>
    </section>
  </>
}

function ColorPicker({ k, label, disabled }: { k: 'notchColor' | 'openNotchColor' | 'accentColor'; label: string; disabled?: boolean }) {
  const value = useKnotch(s => s.prefs[k] ?? s.prefs.notchColor), t = useText()
  return <Item label={label} disabled={disabled}>
    <span aria-hidden className="font-mono text-[11px] text-secondary uppercase">{value}</span>
    <input type="color" aria-label={t(label)} value={value} disabled={disabled} onChange={e => void save({ [k]: e.target.value })} className="settings-swatch h-7 w-10 shrink-0 rounded-lg border border-white/14 bg-transparent p-1" />
  </Item>
}
function Appearance() {
  const { openNotchColor, notchColor, separateNotchColors } = useKnotch(useShallow(s => ({ openNotchColor: s.prefs.openNotchColor, notchColor: s.prefs.notchColor, separateNotchColors: s.prefs.separateNotchColors })))
  const t = useText(), different = 'Use a different color when open', narrowest = useKnotch(s => Math.max(480, Math.ceil(leastWidth(s.metrics, s.prefs) / 10) * 10))
  const toggleColors = (on: boolean) => void save(on && openNotchColor === null
    ? { separateNotchColors: true, openNotchColor: notchColor }
    : { separateNotchColors: on })
  return (
    <>
      <Group title="Look" keys={['notchColor', 'separateNotchColors', 'openNotchColor', 'accentColor', 'artworkTint']}>
        <ColorPicker k="notchColor" label="Closed notch color" />
        <Item label={different}><Switch label={t(different)} on={separateNotchColors} onChange={toggleColors} /></Item>
        <ColorPicker k="openNotchColor" label="Open notch color" disabled={!separateNotchColors} />
        <ColorPicker k="accentColor" label="Accent color" />
        <Toggle k="artworkTint" label="Music takes its color from the cover" />
      </Group>
      <Group title="Panel size and shape" keys={['expandedWidth', 'expandedHeight', 'cornerRadius', 'topRadius']}>
        <Range k="expandedWidth" label="Width" min={narrowest} max={1000} step={10} show={v => `${v} pt`} />
        <Range k="expandedHeight" label="Height" min={200} max={480} step={4} show={v => `${v} pt`} />
        <Range k="cornerRadius" label="Corner radius" min={10} max={40} step={1} show={v => `${v} pt`} />
        <Range k="topRadius" label="Top curve" min={0} max={20} step={1} show={v => `${v} pt`} />
      </Group>
      <Group title="Motion" keys={['motion', 'animationSpeed']}><Choice k="motion" label="Style" options={[['calm', 'Calm'], ['natural', 'Natural'], ['lively', 'Lively']]} /><Range k="animationSpeed" label="Speed" min={0.5} max={2} step={0.1} show={v => `${v.toFixed(1)}×`} /></Group>
    </>
  )
}

void connect().then(() => createRoot(document.getElementById('root')!).render(<SettingsWindow />))
