import { isActive } from '@shared/phase'
import type { TabId } from '@shared/widgets'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, powerMonitor, Menu, nativeImage, nativeTheme, Notification, screen, session, shell, Tray, type IpcMainEvent, type IpcMainInvokeEvent, systemPreferences, clipboard } from 'electron'
import { HOTKEYS } from '@shared/hotkey'
import { translate } from '@shared/locale'
import { REPOSITORY, Updates } from './updates'
import { metricsFrom } from '@shared/geometry'
import { ACCOUNT_PROVIDERS, type AccountAction, PROVIDERS, type Command, type HookInfo, type Prefs, type Provider, type SoundName, type StatePatch } from '@shared/types'
import { ADAPTERS } from './agents/adapters'
import { deployHelper, describe, KNOTCH_HOME, setHooks } from './agents/hooks'
import { NO_ART, readArt } from './art'
import { AgentService } from './agents/service'
import { AgentStore, emptyAgents } from './agents/store'
import { listDisplays } from './displays'
import { readJSON, writeSecure } from './files'
import { Hub, settingsPatch } from './hub'
import { NoticeCenter } from './notices'
import { watchDisplaySleep } from './mac'
import { Overlay } from './overlay'
import { merge, PrefsFile } from './prefs'
import { Widgets } from './widgets'
import { parseNotice, SystemEvents } from './system-events'
import { WarmUp } from './warmup'

app.setName('Knotch Desktop')
if (process.env['KNOTCH_DATA']) app.setPath('userData', process.env['KNOTCH_DATA']) // Separate data, for development.
// Wayland lets no app place its own windows or read the cursor; XWayland does.
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11')
// The windows keep about 6 MB alive. V8 by default lets garbage grow far beyond that before it cleans up.
app.commandLine.appendSwitch('js-flags', '--initial-old-space-size=8,--max-semi-space-size=1')

const SOUNDS = '/System/Library/Sounds'
/** Elsewhere, short tones stand in for the three default sounds. */
let availableSounds: string[] | undefined
function soundNames(): string[] {
  if (process.platform !== 'darwin') return ['Glass', 'Ping', 'Basso']
  try { return availableSounds ??= readdirSync(SOUNDS).filter(f => f.endsWith('.aiff')).map(f => f.slice(0, -5)).sort() }
  catch { return [] }
}
const root = app.getAppPath()
const helper = app.isPackaged ? join(process.resourcesPath, 'hook.cjs') : join(root, 'src/hook/hook.cjs')

if (!app.requestSingleInstanceLock()) app.quit()
else void app.whenReady().then(main)

async function main(): Promise<void> {
  if (process.platform === 'darwin') app.dock?.hide()
  // Nothing here is prose. Outside macOS, the checker would also download a dictionary from Google at launch:
  // turned off alone it still does, without languages it does not.
  session.defaultSession.setSpellCheckerLanguages([])
  session.defaultSession.setSpellCheckerEnabled(false)
  const folder = app.getPath('userData'), file = new PrefsFile(folder), prefs = file.load(process.platform)
  const hub = new Hub({
    platform: process.platform, version: app.getVersion(), metrics: metricsFrom(null, 24), phase: 'idle', pinned: false, peeking: false,
    notice: null, prefs, agents: emptyAgents(), art: NO_ART
  })
  let settings: BrowserWindow | null = null
  const art = readArt()

  const notices = new NoticeCenter(notice => hub.set({ notice }))
  const playSound = (name: string) => {
    if (!soundNames().includes(name)) return
    if (process.platform === 'darwin') execFile('/usr/bin/afplay', [`${SOUNDS}/${name}.aiff`], () => {})
    else overlay.window.webContents.send('sound', name)
  }
  const sound = (name: SoundName) => {
    const { prefs } = hub.state
    if (prefs.sounds) playSound({ done: prefs.soundDone, waiting: prefs.soundWaiting, error: prefs.soundError }[name])
  }
  const store = new AgentStore(hub, folder, n => notices.post(n), key => notices.dismiss(key), sound)
  const agents = new AgentService(hub, store, folder, control)
  const overlay: Overlay = new Overlay(hub, open => { agents.setVisible(open); widgets.setOpen(open) }, prefs => file.schedule(prefs))
  const ring = (title: string) => {
    notices.post({ key: 'clock', kind: 'done', title: translate(hub.state.prefs.language, title), detail: '', duration: 8 })
    sound('done')
  }
  const resources = app.isPackaged ? process.resourcesPath : join(root, 'build/native')
  const widgets = new Widgets(hub, folder, resources, ring, () => overlay.collapse(), n => notices.post(n),
    { watch: on => system.watch(on), sample: () => system.sample() })

  const text = (label: string) => translate(hub.state.prefs.language, label)
  const system = new SystemEvents(join(resources, 'knotch-events'), () => hub.state.prefs, line => {
    const notice = parseNotice(line, label => (label ? text(label) : ''))
    if (notice) notices.post(notice)
    else if (line.startsWith('{') && line.includes('"fullscreen"')) overlay.setFullscreen(/"on":(true|1)/.test(line))
  })
  system.update()
  const packaged = app.isPackaged && !process.env['KNOTCH_DATA']
  let notifiedVersion: string | undefined
  const updates = new Updates({
    lookup: async () => (await import('./updateSource')).lookup(),
    change: update => {
      hub.set({ update })
      if ((update.status === 'ready' || update.status === 'manual') && update.version !== notifiedVersion &&
          !settings?.isVisible() && Notification.isSupported()) {
        notifiedVersion = update.version
        const alert = new Notification({ title: 'Knotch Desktop ' + update.version, body: text('A new version is available.') })
        alert.on('click', () => openSettings('updates'))
        alert.show()
      }
    },
    pending: () => hub.state.agents.pending.length > 0,
    confirm: async () => {
      const result = await dialog.showMessageBox({
        type: 'question', title: 'Knotch Desktop',
        message: text('Restart Knotch to install the update?'),
        buttons: [text('Cancel'), text('Restart and install')], defaultId: 0, cancelId: 0
      })
      return result.response === 1
    },
    releases: () => shell.openExternal(REPOSITORY + '/releases/latest')
  })

  // MARK: Windows

  const warmUp = new WarmUp(), inUse = ({ phase, moving }: StatePatch) => moving || !!phase && phase !== 'idle' && phase !== 'live'
  overlay.onApproach = () => warmUp.pause()
  hub.onPatch(patch => {
    if (inUse(patch)) warmUp.pause()
    if (!overlay.window.isDestroyed()) overlay.window.webContents.send('patch', patch)
    if (settings && !settings.isDestroyed()) {
      const changes = settingsPatch(patch)
      if (Object.keys(changes).length) settings.webContents.send('patch', changes)
    }
  })
  function openSettings(pane = 'general'): void {
    if (settings) { settings.webContents.send('pane', pane); settings.show(); settings.focus(); return }
    const window = settings = new BrowserWindow({
      width: 750, height: 590, minWidth: 660, minHeight: 440, show: false, title: text('Knotch Settings'),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#161618' : '#f6f7fa', autoHideMenuBar: true,
      webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true }
    })
    secure(window)
    window.once('ready-to-show', () => { window.show(); app.focus({ steal: true }) })
    window.on('closed', () => { settings = null; widgets.setEnteringKey(false) })
    void load(window, 'settings', pane)
  }

  // MARK: Commands

  function control([command]: string[]): string {
    if (command === 'toggle') overlay.toggle()
    else if (command === 'expand') overlay.expand()
    else if (command === 'collapse') { overlay.pin(false); overlay.collapse() }
    else if (command !== 'status') return 'unknown command'
    const { version, phase, agents: a } = hub.state
    return `Knotch Desktop ${version} · ${phase} · ${a.sessions.length} sessions · ${a.pending.length} waiting for approval · ${a.sessions.filter(s => isActive(s) && s.status !== 'waiting').length} running · ${a.sessions.filter(s => s.status === 'waiting').length} waiting for input`
  }
  async function openSession(id: string): Promise<void> { overlay.collapse(); await agents.open(id) }

  /** Straight to whoever is waiting for an answer. */
  function focusWaiting(): void {
    const { pending, sessions } = hub.state.agents, session = sessions.find(s => s.status === 'waiting')
    if (pending.length) overlay.expand()
    else if (session) void openSession(session.id)
  }

  function handle(c: Command): void {
    switch (c.type) {
      case 'lock': overlay.lock(); break
      case 'move': if (overlay.move(c.grab, c.cancel) === 'click') handle({ type: 'click' }); break
      case 'click': {
        const { notice } = hub.state
        if (notice) notices.dismiss(notice.key)
        if (notice?.session) void openSession(notice.session)
        else if (notice?.link?.startsWith('https://')) void shell.openExternal(notice.link)
        // Opened by a swipe only: a click on the resting notch does nothing.
        else if (notice || hub.state.prefs.trigger !== 'swipe') { overlay.expand(); if (notice?.tab) widgets.handle({ kind: 'tab', tab: notice.tab }) }
        break
      }
      case 'expand': overlay.expand(); break
      case 'collapse': overlay.collapse(); break
      case 'pin': overlay.pin(c.on); break
      case 'editHome': overlay.editHome(c.on === true); break
      case 'typing': overlay.type(c.on === true); break
      case 'resize':
        if (c.edge !== null && !['left', 'right', 'bottom'].includes(c.edge)) break
        overlay.resize(c.edge, c.block)
        if (!c.edge) file.schedule(hub.state.prefs)
        break
      case 'openSettings': overlay.collapse(); openSettings(c.pane); break
      case 'decide': if (['allow', 'deny', 'defer'].includes(c.decision)) store.decide(c.id, c.decision); break
      case 'openSession': void openSession(c.id); break
      case 'openTool': if (PROVIDERS.includes(c.provider)) { overlay.collapse(); void agents.openTool(c.provider) } break
      case 'removeSession': store.remove(c.id); break
      case 'playSound': playSound(c.name); break
      case 'limitsVisible': agents.setLimitsVisible(c.on === true); break
      case 'refreshUsage': void agents.refreshUsage(); break
      case 'clearHistory': store.clearHistory(); break
      case 'widget': if (c.action.kind === 'tab') overlay.editHome(false); widgets.handle(c.action); break
      case 'diagnostics': void clipboard.writeText(diagnostics()); break
      case 'permission': if (process.platform === 'darwin' && ['Accessibility', 'Calendars', 'Reminders'].includes(c.pane)) void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${c.pane}`); break
      case 'quit': app.quit()
    }
  }
  /** Facts about this installation, without paths, names or anything that was copied or played. */
  function diagnostics(): string {
    const { version, platform, prefs, metrics, agents: a } = hub.state
    const helpers = ['knotch-calendar', 'knotch-events', 'knotch-media.pl', 'mediaremote-adapter.pl'].map(f => `${f}: ${existsSync(join(resources, f)) ? 'ok' : 'missing'}`)
    return [`Knotch Desktop ${version} · ${platform} ${process.getSystemVersion()} · ${process.arch}`, `notch: ${metrics.physical ? `${metrics.notch.width}x${metrics.notch.height}` : 'none'}`,
      `tabs: ${prefs.tabs.join(', ')}`, `notices: ${prefs.indicators.join(', ')}`, `sessions: ${a.sessions.length}`,
      ...(platform === 'darwin' ? [`accessibility: ${systemPreferences.isTrustedAccessibilityClient(false) ? 'allowed' : 'not allowed'}`, ...helpers] : [])].join('\n')
  }
  /** Only Knotch's own two windows may talk to the main process. */
  const trusted = (e: IpcMainEvent | IpcMainInvokeEvent) => e.sender === overlay.window.webContents || e.sender === settings?.webContents
  ipcMain.on('command', (e, c: Command) => {
    if (!trusted(e)) return
    if (e.sender === overlay.window.webContents && hub.state.locked && !['move', 'lock', 'limitsVisible'].includes(c.type)) return
    handle(c)
  })
  ipcMain.on('drag', (e, path: unknown) => { if (e.sender === overlay.window.webContents && typeof path === 'string') widgets.drag(e.sender, path) })
  ipcMain.handle('update', (e, action) => {
    if (e.sender !== settings?.webContents || e.senderFrame !== settings.webContents.mainFrame ||
        !['check', 'download', 'install', 'releases'].includes(action)) throw new Error('Not allowed')
    return updates.run(action)
  })
  const answer = <A extends unknown[], R>(channel: string, action: (...args: A) => R) =>
    ipcMain.handle(channel, (e, ...args) => { if (!trusted(e)) throw new Error('Not allowed'); return action(...(args as A)) })
  ipcMain.handle('snapshot', e => {
    const sample = warmUp.answer(e.sender)
    if (sample) return sample
    if (!trusted(e)) throw new Error('Not allowed')
    if (e.sender !== settings?.webContents) return hub.state
    const { agents } = hub.state
    // Settings never receives the clipboard or the calendar.
    return { ...hub.state, widgets: undefined, notice: null, agents: { ...emptyAgents(), problem: agents.problem }, historyCount: agents.history.length, pendingCount: agents.pending.length }
  })
  ipcMain.on('enteringKey', (e, on) => {
    if (settings && e.sender === settings.webContents && e.senderFrame === settings.webContents.mainFrame)
      widgets.setEnteringKey(on === true)
  })
  let connecting = false
  ipcMain.handle('accounts', async (e, action: AccountAction) => {
    const owner = settings
    if (!owner || e.sender !== owner.webContents || e.senderFrame !== owner.webContents.mainFrame) throw new Error('Not allowed')
    const result = (error?: string) => ({ accounts: agents.accounts.list(), error })
    if (action.kind === 'list') return result()
    if (connecting) return result('Try again')
    connecting = true
    try {
      if (action.kind === 'remove') agents.removeAccount(action.id)
      else if (action.kind === 'add' && ACCOUNT_PROVIDERS.includes(action.provider)) {
        let value = action.key ?? ''
        if (action.provider === 'codex' || action.provider === 'claude') {
          const choice = await dialog.showOpenDialog(owner, { properties: ['openDirectory', 'showHiddenFiles'], title: text('Select a trusted CLI profile folder') })
          if (choice.canceled || !choice.filePaths[0]) return result()
          value = choice.filePaths[0]
        }
        const error = await agents.accounts.add(action.provider, action.label, value, key => widgets.forgetKey(key))
        if (error) return result(error)
      } else return result('Invalid account')
      agents.accountsChanged()
      return result()
    } catch { return result('Could not save account') }
    finally { connecting = false }
  })
  answer('displays', listDisplays)
  answer('sounds', soundNames)
  answer('hooks', (): HookInfo[] => PROVIDERS.map(p => ({ provider: p, ...describe(p, ADAPTERS[p].installed()), features: ADAPTERS[p].features, about: ADAPTERS[p].note })))
  answer('setHook', (provider: Provider, on: boolean) => {
    if (!PROVIDERS.includes(provider)) return 'Unknown tool'
    try {
      setHooks(provider, on, folder, helper)
      if (!on) store.disconnect(provider)
      return null
    } catch (error) { return (error as Error).message }
  })
  answer('setPrefs', (patch: Partial<Prefs>) => {
    const old = hub.state.prefs, next = merge(old, patch)
    if (next.display !== old.display) next.position = null
    let problem: string | null = null
    if (next.agentsOnly && !old.agentsOnly && hub.state.widgets?.terminal.running) {
      const stop = dialog.showMessageBoxSync({
        type: 'question', message: text('Stop the running terminal command and enable Agents only?'),
        buttons: [text('Cancel'), text('Stop command')], defaultId: 0, cancelId: 0
      })
      if (stop !== 1) return null
    }
    if ((next.agentsOnly !== old.agentsOnly || HOTKEYS.some(k => next[k] !== old[k])) && !bind(next)) {
      problem = 'That shortcut is not valid, or something else is using it.'
      for (const k of HOTKEYS) next[k] = old[k]
      next.agentsOnly = old.agentsOnly
      bind(old)
    }
    hub.set({ prefs: next })
    if (next.autoUpdate !== old.autoUpdate) updates.configure(packaged && next.autoUpdate)
    if (next.language !== old.language) settings?.setTitle(text('Knotch Settings'))
    if (next.language !== old.language || next.showMenuBarIcon !== old.showMenuBarIcon) refreshTray()
    if (next.agentHistoryDays !== old.agentHistoryDays) store.pruneHistory()
    if (next.agentsOnly !== old.agentsOnly) overlay.editHome(false)
    if (next.agentsOnly !== old.agentsOnly || String(next.tabs) !== String(old.tabs) || String(next.home) !== String(old.home) || next.reminders !== old.reminders || next.meetingNotice !== old.meetingNotice) widgets.update()
    // The system asks for the permission; the keys are taken over once it is given and Knotch restarts.
    if (next.replaceSystemHUD && !old.replaceSystemHUD && process.platform === 'darwin') systemPreferences.isTrustedAccessibilityClient(true)
    system.update()
    file.schedule(next)
    if (old.position && !next.position && hub.state.floating) overlay.resetPosition()
    if (next.launchAtLogin !== old.launchAtLogin) launchAtLogin(next.launchAtLogin)
    if (next.agentsOnly !== old.agentsOnly || String(next.agentProviders) !== String(old.agentProviders) || next.agentPassive !== old.agentPassive || next.agentUsage !== old.agentUsage || next.agentCloud !== old.agentCloud) agents.update()
    if (old.agentNotifyLimits && !next.agentNotifyLimits) store.muteLimits()
    if (!next.agentApprovals) store.deferAll()
    return problem
  })
  function openTab(tab: TabId): void { overlay.expand(); widgets.handle({ kind: 'tab', tab }) }
  function bind(p: Prefs): boolean {
    globalShortcut.unregisterAll()
    const actions: Record<(typeof HOTKEYS)[number], () => void> = {
      hotkey: () => overlay.toggle(), hotkeyWaiting: focusWaiting, hotkeyAgents: () => openTab('agents'),
      hotkeyPlayPause: () => widgets.handle({ kind: 'media', command: 'toggle' }), hotkeyClipboard: () => openTab('clipboard'), hotkeyFiles: () => openTab('files')
    }
    const keys = HOTKEYS.filter(k => !p.agentsOnly || ['hotkey', 'hotkeyWaiting', 'hotkeyAgents'].includes(k))
    const used = keys.map(k => p[k]).filter(Boolean)
    const register = (keys: string, action: () => void) => { try { return !keys || globalShortcut.register(keys, () => { if (!hub.state.locked) action() }) } catch { return false } }
    return new Set(used).size === used.length && keys.map(k => register(p[k], actions[k])).every(Boolean)
  }
  bind(prefs)

  secure(overlay.window)
  void art.then(found => hub.set({ art: found }))
  await load(overlay.window, 'overlay')
  await overlay.show()

  // Lock and suspend may overlap. Hooks and pending approval deadlines remain live.
  const pauses = new Set<string>()
  function pause(reason: string, on: boolean) {
    const before = pauses.size > 0
    if (on) pauses.add(reason)
    else pauses.delete(reason)
    const asleep = pauses.size > 0
    if (before === asleep) return
    if (asleep) warmUp.pause()
    overlay.setSleeping(asleep)
    widgets.setSleeping(asleep)
    agents.setSleeping(asleep)
  }
  powerMonitor.on('lock-screen', () => pause('lock', true))
  const wake = (reason: string) => {
    pause('display', false)
    pause(reason, false)
  }
  powerMonitor.on('unlock-screen', () => wake('lock'))
  powerMonitor.on('suspend', () => pause('sleep', true))
  powerMonitor.on('resume', () => wake('sleep'))
  if (process.platform === 'darwin') {
    overlay.window.webContents.on('before-mouse-event', () => {
      if (pauses.has('display')) pause('display', false)
    })
    const stop = await watchDisplaySleep(on => pause('display', on))
    app.once('will-quit', stop)
  }

  // Only after an update of the app or the system: macOS keeps what it compiled.
  const compiled = join(folder, 'compiled.json'), versions = [app.getVersion(), process.versions.electron, process.getSystemVersion()].join(' ')
  if (process.platform === 'darwin' && (packaged || process.env['KNOTCH_WARM_UP']) && readJSON<{ versions?: string } | null>(compiled, null)?.versions !== versions) {
    void art.then(() => warmUp.run(() => hub.state, () => overlay.window.getBounds(), window => { secure(window); return load(window, 'overlay') }, () => inUse(hub.state) || pauses.size > 0))
      .then(done => { if (done) writeSecure(compiled, JSON.stringify({ versions })) }).catch(console.error)
  }

  // MARK: Menu bar or system tray

  const mac = process.platform === 'darwin'
  const image = nativeImage.createFromPath(join(root, 'resources', mac ? 'trayTemplate.png' : 'tray.png'))
  if (mac) image.setTemplateImage(true)
  let tray: Tray | null = null
  /** Without the icon, opening the app again shows the settings. */
  function refreshTray() {
    if (!hub.state.prefs.showMenuBarIcon) { tray?.destroy(); tray = null; return }
    if (!tray) { tray = new Tray(image); tray.setToolTip('Knotch') }
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: text('Open or close Knotch'), click: () => overlay.toggle() },
      { label: text('Reset Knotch position'), click: () => overlay.resetPosition() },
      { label: text('Settings…'), click: () => openSettings() },
      { label: text('Updates'), click: () => openSettings('updates') },
      { type: 'separator' },
      { label: text('Quit Knotch'), click: () => app.quit() }
    ]))
  }
  refreshTray()
  updates.configure(packaged && prefs.autoUpdate)
  app.once('will-quit', () => updates.configure(false))

  app.on('second-instance', () => openSettings())
  app.on('activate', () => openSettings())
  app.on('window-all-closed', () => { /* Closing Settings does not quit. */ })
  app.on('will-quit', () => { globalShortcut.unregisterAll(); overlay.stop(); widgets.stop(); system.stop(); agents.stop(); store.stop(); file.flush(); tray?.destroy() })

  // The hooks point to this copy: after an update or a move, the helper has to follow.
  if (existsSync(join(KNOTCH_HOME, 'bin/hook.cjs'))) try { deployHelper(helper) } catch (error) { console.error(error) }
  await agents.start().catch((error: Error) => console.error('Hooks are unavailable:', error.message))

  if (process.env['KNOTCH_CAPTURE']) (await import('./capture')).capture(overlay, openSettings, () => settings, screen.getPrimaryDisplay())
}

function load(window: BrowserWindow, page: 'overlay' | 'settings', hash = ''): Promise<void> {
  const dev = process.env['ELECTRON_RENDERER_URL']
  return !app.isPackaged && dev ? window.loadURL(`${dev}/${page}.html#${hash}`) : window.loadFile(join(__dirname, `../renderer/${page}.html`), { hash })
}
function secure(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) void shell.openExternal(url); return { action: 'deny' } })
  window.webContents.on('will-navigate', e => e.preventDefault())
}
function launchAtLogin(on: boolean): void {
  if (process.platform !== 'linux') { app.setLoginItemSettings({ openAtLogin: on }); return }
  const entry = join(process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'autostart/knotch-desktop.desktop')
  if (on) writeSecure(entry, `[Desktop Entry]\nType=Application\nName=Knotch\nExec="${process.env['APPIMAGE'] || process.execPath}" --ozone-platform=x11\n`)
  else rmSync(entry, { force: true })
}
