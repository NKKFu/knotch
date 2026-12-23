import AppKit
import KnotchCore
import NotchWindow
import WidgetSystem
import MediaManager
import AgentManager
import Integrations
import SystemMonitor
import FileShelf
import ClipboardManager
import NotificationManager
import Productivity
import Settings

/// Composition root: creates the modules and connects them. No business logic lives here.
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let prefs = Preferences(url: Paths.support.appending(path: "preferences.json"))
    let state = NotchState()
    private lazy var registry = WidgetRegistry(prefs: prefs)
    lazy var store = AgentStore(historyURL: Paths.support.appending(path: "agent-history.json"))
    lazy var hub = AgentHub(store: store, prefs: prefs)
    private lazy var music = MusicWidget(state: state, prefs: prefs)
    lazy var agents = AgentsWidget(state: state, prefs: prefs, store: store)
    lazy var shelf = ShelfWidget(state: state, prefs: prefs, storage: Paths.support.appending(path: "shelf.json"))
    private lazy var clipboard = ClipboardWidget(state: state, prefs: prefs, folder: Paths.support.appending(path: "clipboard"))
    lazy var time = TimeWidget(state: state, prefs: prefs)
    private lazy var shortcuts = ShortcutsWidget(state: state, prefs: prefs)
    lazy var terminal = TerminalWidget(state: state, prefs: prefs)
    private lazy var indicators = IndicatorCenter(state: state, prefs: prefs)
    lazy var windows = WindowManager(state: state, registry: registry, prefs: prefs)
    private lazy var hotkeys = HotkeyCenter { [weak self] in self?.perform($0) }
    private lazy var menuBar = MenuBarIcon(target: self)
    private(set) var settings: SettingsWindowController?
    private var termination: (any DispatchSourceSignal)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !yieldToRunningInstance() else { return }
        let firstLaunch = !FileManager.default.fileExists(atPath: Paths.support.appending(path: "preferences.json").path)
        NSApp.mainMenu = MainMenu.make(target: self)
        Haptics.enabled = prefs.haptics

        for widget in [music, agents, SystemWidget(prefs: prefs), shelf, clipboard, CalendarWidget(state: state, prefs: prefs), time,
                       shortcuts, terminal] as [any NotchWidget] { registry.register(widget) }
        agents.onEnabled = { [hub] in hub.setAgentsEnabled($0) }
        agents.onVisible = { [hub] in hub.setVisible($0) }
        agents.refreshUsage = { [hub] in hub.refreshUsage() }
        agents.isFetchingUsage = { [hub] in hub.isFetchingUsage }
        agents.openTool = { [store] provider in TerminalFocus.open(provider, sessions: store.ordered) }
        agents.focus = { session in Task { _ = TerminalFocus.focus(session) } }
        agents.openSettings = { [weak self] in self?.openSettings(.agents) }
        agents.playSound = SoundLibrary.play
        shortcuts.openSettings = { [weak self] in self?.openSettings(.shortcuts) }
        time.playSound = SoundLibrary.play
        hub.onControl = { [weak self] in self?.control($0) ?? "unavailable" }
        state.onSelectionVisible = { [registry] in registry.setVisible($0) }
        windows.onDrop = { [shelf] in shelf.add($0) }
        windows.openSettings = { [weak self] in self?.openSettings() }

        registry.sync()
        if let first = registry.active.first { state.select(first) }
        hub.start()
        windows.start()
        indicators.start()
        hotkeys.register(prefs.hotkeys)
        menuBar.setVisible(prefs.showMenuBarIcon)
        prefs.onChange { [weak self] old, new in self?.preferencesChanged(old, new) }
        handleTermination()

        if firstLaunch {
            prefs.saveNow()
            state.post(NotchNotice(key: "welcome", style: .banner, symbol: "hand.wave.fill", tint: Theme.blue, title: "Knotch is ready",
                                   detail: "Move the cursor here to open it. Click to see the settings.", duration: 7) { [weak self] in self?.openSettings() })
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        prefs.saveNow()
        terminal.stop()
        indicators.stop()
        music.shutdown()
        hub.stop()
        windows.stop()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool { openSettings(); return false }
    func applicationDidBecomeActive(_ notification: Notification) { indicators.sync() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    private func preferencesChanged(_ old: PreferencesData, _ new: PreferencesData) {
        Haptics.enabled = new.haptics
        if old.enabledWidgets != new.enabledWidgets || old.widgetOrder != new.widgetOrder {
            registry.sync()
            if !registry.active.contains(state.selection), let first = registry.active.first { state.select(first) }
        }
        if old.hotkeys != new.hotkeys { hotkeys.register(new.hotkeys) }
        if old.showMenuBarIcon != new.showMenuBarIcon { menuBar.setVisible(new.showMenuBarIcon) }
    }

    private func perform(_ action: HotkeyAction) {
        switch action {
        case .toggle: windows.toggle()
        case .agents: open(.agents)
        case .playPause: music.toggle()
        case .clipboard: open(.clipboard)
        case .shelf: open(.shelf)
        case .focusWaitingAgent: agents.focusWaiting()
        }
    }
    private func open(_ widget: WidgetID) {
        guard registry.active.contains(widget) else { NSSound.beep(); return }
        windows.toggle(widget)
    }

    // MARK: Menu actions

    @objc func toggleNotch() { windows.toggle() }
    @objc func showSettings() { openSettings() }
    private func openSettings(_ pane: SettingsPane? = nil) {
        state.collapse()
        settingsController().show(pane)
    }
    func settingsController() -> SettingsWindowController {
        if let settings { return settings }
        let model = SettingsModel(prefs: prefs, state: state, registry: registry, hub: hub, clipboard: clipboard, music: music, indicators: indicators,
                                  hotkeyFailures: { [hotkeys] in hotkeys.failed }, diagnostics: { [weak self] in self?.diagnosticText() ?? "" })
        let controller = SettingsWindowController(model: model)
        settings = controller
        return controller
    }

    private func diagnosticText() -> String {
        let info = Bundle.main.infoDictionary
        let system = ProcessInfo.processInfo.operatingSystemVersionString
        var lines = ["Knotch \(info?["CFBundleShortVersionString"] ?? "?") (\(info?["CFBundleVersion"] ?? "?"))", "macOS \(system)", "state: \(state.phase.rawValue)",
                     "media: \(music.available ? "ok" : "unavailable")", "local channel: \(hub.serverError ?? "ok")"]
        lines += windows.diagnostics.sorted { $0.key < $1.key }.map { "\($0.key): \($0.value)" }
        lines += hub.adapters.map { "\($0.provider.title): \($0.installState)" }
        return lines.joined(separator: "\n")
    }

    // MARK: Local automation

    private func control(_ command: [String]) -> String {
        let widget = command.dropFirst().first.flatMap(WidgetID.init)
        switch command.first {
        case "toggle": windows.toggle(widget)
        case "expand":
            guard let display = windows.preferredDisplay else { return "no screen" }
            if widget == nil, command.count > 1 { return "unknown widget" }
            if let widget, !registry.active.contains(widget) { return "widget is off" }
            state.expand(widget, on: display)
        case "collapse": state.collapse()
        case "status": return diagnosticText()
        default:
            #if DEBUG
            return diagnosticsControl(command)
            #else
            return "unknown command"
            #endif
        }
        return "ok"
    }

    // MARK: Lifecycle

    private func yieldToRunningInstance() -> Bool {
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "").filter { $0 != .current }
        #if DEBUG
        if diagnosticsEnabled { return false } // tests run beside the user's copy
        #endif
        guard !others.isEmpty else { return false }
        NSApp.terminate(nil)
        return true
    }
    /// `kill` runs the same cleanup as the Quit menu item.
    private func handleTermination() {
        signal(SIGTERM, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        source.setEventHandler { MainActor.assumeIsolated { NSApp.terminate(nil) } }
        source.resume()
        termination = source
    }
}
