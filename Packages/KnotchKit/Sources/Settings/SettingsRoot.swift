import SwiftUI
import AppKit
import ServiceManagement
import KnotchCore
import WidgetSystem
import NotchWindow
import AgentManager
import Integrations
import ClipboardManager
import NotificationManager
import MediaManager
import Productivity

public enum SettingsPane: String, CaseIterable, Identifiable {
    case general, appearance, motion, music, agents, monitoring, files, clipboard, notifications, shortcuts, privacy, advanced
    public var id: String { rawValue }
    var title: String {
        switch self {
        case .general: "General"
        case .appearance: "Appearance"
        case .motion: "Animations"
        case .music: "Music"
        case .agents: "AI Agents"
        case .monitoring: "Monitoring"
        case .files: "Files"
        case .clipboard: "Clipboard"
        case .notifications: "Notifications"
        case .shortcuts: "Shortcuts"
        case .privacy: "Privacy"
        case .advanced: "Advanced"
        }
    }
    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .appearance: "paintbrush"
        case .motion: "wand.and.rays"
        case .music: "music.note"
        case .agents: "sparkles"
        case .monitoring: "gauge.with.dots.needle.50percent"
        case .files: "tray.full"
        case .clipboard: "doc.on.clipboard"
        case .notifications: "bell.badge"
        case .shortcuts: "command"
        case .privacy: "hand.raised"
        case .advanced: "slider.horizontal.3"
        }
    }
}

/// Dependencies of the settings screens.
@Observable
public final class SettingsModel {
    public var pane = SettingsPane.general
    let prefs: Preferences, state: NotchState, registry: WidgetRegistry, hub: AgentHub
    let clipboard: ClipboardWidget, music: MusicWidget, indicators: IndicatorCenter
    let hotkeyFailures: () -> Set<String>
    let diagnostics: () -> String
    public init(prefs: Preferences, state: NotchState, registry: WidgetRegistry, hub: AgentHub, clipboard: ClipboardWidget, music: MusicWidget,
                indicators: IndicatorCenter, hotkeyFailures: @escaping () -> Set<String>, diagnostics: @escaping () -> String) {
        self.prefs = prefs; self.state = state; self.registry = registry; self.hub = hub; self.clipboard = clipboard; self.music = music
        self.indicators = indicators; self.hotkeyFailures = hotkeyFailures; self.diagnostics = diagnostics
    }
    func bind<T: Equatable>(_ path: WritableKeyPath<PreferencesData, T>) -> Binding<T> {
        Binding { self.prefs.data[keyPath: path] } set: { value in self.prefs.mutate { $0[keyPath: path] = value } }
    }
    func contains<T: Hashable>(_ path: WritableKeyPath<PreferencesData, Set<T>>, _ item: T) -> Binding<Bool> {
        Binding { self.prefs.data[keyPath: path].contains(item) } set: { on in
            self.prefs.mutate { if on { $0[keyPath: path].insert(item) } else { $0[keyPath: path].remove(item) } }
        }
    }
}

public final class SettingsWindowController: NSWindowController {
    public let model: SettingsModel
    public init(model: SettingsModel) {
        self.model = model
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 860, height: 640), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: true)
        window.title = "Knotch Settings"
        window.isReleasedWhenClosed = false
        window.contentMinSize = CGSize(width: 780, height: 520)
        window.contentViewController = NSHostingController(rootView: SettingsRoot(model: model))
        window.setContentSize(CGSize(width: 860, height: 640))
        window.center()
        window.setFrameAutosaveName("KnotchSettings")
        super.init(window: window)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    public func show(_ pane: SettingsPane? = nil) {
        if let pane { model.pane = pane }
        model.hub.refresh()
        NSApp.activate()
        window?.makeKeyAndOrderFront(nil)
    }
}

struct SettingsRoot: View {
    @Bindable var model: SettingsModel
    var body: some View {
        NavigationSplitView {
            List(SettingsPane.allCases, selection: Binding { model.pane } set: { model.pane = $0 ?? model.pane }) { pane in
                Label(pane.title, systemImage: pane.symbol).tag(pane)
            }
            .frame(minWidth: 215)
            .navigationSplitViewColumnWidth(min: 215, ideal: 220, max: 260)
            .toolbar(removing: .sidebarToggle)
        } detail: {
            Group {
                switch model.pane {
                case .general: GeneralPane(model: model)
                case .appearance: AppearancePane(model: model)
                case .motion: MotionPane(model: model)
                case .music: MusicPane(model: model)
                case .agents: AgentsPane(model: model)
                case .monitoring: MonitoringPane(model: model)
                case .files: FilesPane(model: model)
                case .clipboard: ClipboardPane(model: model)
                case .notifications: NotificationsPane(model: model)
                case .shortcuts: ShortcutsPane(model: model)
                case .privacy: PrivacyPane(model: model)
                case .advanced: AdvancedPane(model: model)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(model.pane.title)
        }
        .tint(Color(hex: model.prefs.accentHex))
    }
}

/// Helper text under a control.
struct Note: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
}

struct ValueSlider: View {
    let title: String, range: ClosedRange<Double>, step: Double, format: (Double) -> String
    @Binding var value: Double
    init(_ title: String, value: Binding<Double>, in range: ClosedRange<Double>, step: Double, format: @escaping (Double) -> String) {
        self.title = title; self.range = range; self.step = step; self.format = format; _value = value
    }
    var body: some View {
        LabeledContent(title) {
            HStack(spacing: 10) {
                Slider(value: Binding { value } set: { value = ($0 / step).rounded() * step }, in: range).frame(width: 190)
                Text(format(value)).monospacedDigit().foregroundStyle(.secondary).frame(width: 62, alignment: .trailing)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Preview stage: the app's own surface, with the real data of the moment.
struct PreviewStage: View {
    let model: SettingsModel
    @State private var phase = NotchPhase.idle
    @State private var pinned = false

    var body: some View {
        let height = model.prefs.expandedHeight + 56
        let scale = min(1, 560 / (model.prefs.expandedWidth + 60))
        VStack(spacing: 10) {
            ZStack(alignment: .top) {
                LinearGradient(colors: [Color(hex: "#23395D"), Color(hex: "#4B6C9E"), Color(hex: "#C98F78")], startPoint: .topLeading, endPoint: .bottomTrailing)
                Rectangle().fill(.black.opacity(0.22)).frame(height: 32 * scale)
                SurfacePreview(state: model.state, registry: model.registry, prefs: model.prefs, phase: phase)
                    .frame(width: 560 / scale, height: height)
                    .scaleEffect(scale, anchor: .top)
                    .frame(width: 560, height: height * scale, alignment: .top)
            }
            .frame(maxWidth: .infinity).frame(height: height * scale)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
            .onHover { inside in if !pinned { phase = inside ? .expanded : collapsed } }
            .onChange(of: collapsed) { _, new in if phase != .expanded { phase = new } }
            HStack {
                Text("Move the cursor over the preview to open it.").font(.callout).foregroundStyle(.secondary)
                Spacer()
                Toggle("Keep open", isOn: $pinned).toggleStyle(.checkbox)
            }
        }
        .onChange(of: pinned) { _, on in phase = on ? .expanded : collapsed }
        .onAppear { phase = collapsed }
        .accessibilityLabel("Knotch preview")
    }
    private var collapsed: NotchPhase { model.registry.compactItems.isEmpty ? .idle : .compact }
}

struct GeneralPane: View {
    let model: SettingsModel
    @State private var login = SMAppService.mainApp.status == .enabled
    @State private var loginError: String?
    @State private var screens = NSScreen.screens
    var body: some View {
        Form {
            Section {
                Toggle("Open at login", isOn: Binding { login } set: { on in
                    do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }; loginError = nil } catch { loginError = "macOS did not accept the change: \(error.localizedDescription)" }
                    login = SMAppService.mainApp.status == .enabled
                })
                if let loginError { Note(loginError) }
                if SMAppService.mainApp.status == .requiresApproval { Button("Approve in System Settings") { SMAppService.openSystemSettingsLoginItems() } }
                Toggle("Show icon in the menu bar", isOn: model.bind(\.showMenuBarIcon))
                if !model.prefs.showMenuBarIcon { Note("Without the icon, open the settings from the gear in the panel or by opening the app again.") }
            }
            Section("Screen") {
                Picker("Show on", selection: model.bind(\.display)) {
                    Text("MacBook screen").tag(DisplayTarget.builtIn)
                    Text("Main screen").tag(DisplayTarget.main)
                    Text("All screens").tag(DisplayTarget.all)
                    if !specific.isEmpty { Divider() }
                    ForEach(specific, id: \.0) { Text($0.1).tag(DisplayTarget.specific($0.0)) }
                }
                Toggle("Also use on screens without a notch", isOn: model.bind(\.showOnDisplaysWithoutNotch))
                Toggle("Stay invisible when there is nothing to show", isOn: model.bind(\.hideWhenIdle))
                Picker("Activity while the panel is collapsed", selection: model.bind(\.activityPlacement)) { ForEach(CompactPlacement.allCases, id: \.self) { Text($0.title).tag($0) } }
                if model.prefs.activityPlacement == .sides {
                    Toggle("Hide when entering from the ends", isOn: model.bind(\.peekBehind))
                    Note("Move along the menu bar into either end and Knotch disappears, so you can use the menus and icons behind it. It returns when the cursor leaves the bar. Coming from below opens the panel.")
                }
                Picker("In full screen", selection: model.bind(\.inFullscreen)) { ForEach(FullscreenBehavior.allCases, id: \.self) { Text($0.title).tag($0) } }
            }
            Section {
                WidgetOrderList(model: model)
            } header: { Text("Widgets") } footer: { Text("Drag to change the order of the tabs.").foregroundStyle(.secondary) }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in screens = NSScreen.screens }
    }
    private var specific: [(String, String)] {
        var list = screens.compactMap { s in s.uuid.map { ($0, s.localizedName) } }
        if case .specific(let id) = model.prefs.display, !list.contains(where: { $0.0 == id }) { list.append((id, "Display disconnected")) }
        return list
    }
}

struct WidgetOrderList: View {
    let model: SettingsModel
    var body: some View {
        List {
            ForEach(model.prefs.widgetOrder) { id in
                HStack {
                    Image(systemName: id.symbol).frame(width: 22).foregroundStyle(.tint)
                    Text(id.title)
                    if id == .clipboard || id == .terminal { Text("optional").font(.callout).foregroundStyle(.secondary) }
                    Spacer()
                    Toggle(id.title, isOn: model.contains(\.enabledWidgets, id)).labelsHidden().toggleStyle(.switch).controlSize(.small)
                }
            }
            .onMove { from, to in model.prefs.mutate { $0.widgetOrder.move(fromOffsets: from, toOffset: to) } }
        }
        .frame(height: 290).scrollDisabled(true)
    }
}

struct AppearancePane: View {
    let model: SettingsModel
    var body: some View {
        Form {
            Section { PreviewStage(model: model) }
            Section("Panel size") {
                ValueSlider("Width", value: model.bind(\.expandedWidth), in: 540...860, step: 10) { "\(Int($0)) pt" }
                ValueSlider("Height", value: model.bind(\.expandedHeight), in: 220...380, step: 4) { "\(Int($0)) pt" }
                ValueSlider("Corner radius", value: model.bind(\.cornerRadius), in: 12...48, step: 1) { "\(Int($0)) pt" }
                ValueSlider("Top curve", value: model.bind(\.topRadius), in: 4...28, step: 1) { "\(Int($0)) pt" }
            }
            Section("Color") {
                ColorPicker("Accent color", selection: Binding { Color(hex: model.prefs.accentHex) } set: { model.prefs.accentHex = $0.hex }, supportsOpacity: false)
                Toggle("Use the album cover's color for music", isOn: model.bind(\.artworkTint))
                Toggle("Subtle glowing outline", isOn: model.bind(\.edgeGlow))
            }
            Button("Restore default appearance") {
                let d = PreferencesData()
                model.prefs.mutate { $0.expandedWidth = d.expandedWidth; $0.expandedHeight = d.expandedHeight; $0.cornerRadius = d.cornerRadius; $0.topRadius = d.topRadius; $0.accentHex = d.accentHex; $0.artworkTint = d.artworkTint; $0.edgeGlow = d.edgeGlow }
            }
        }
    }
}

struct MotionPane: View {
    let model: SettingsModel
    var body: some View {
        Form {
            Section { PreviewStage(model: model) }
            Section("Motion") {
                Picker("Style", selection: model.bind(\.motion)) { ForEach(MotionStyle.allCases, id: \.self) { Text($0.title).tag($0) } }.pickerStyle(.segmented)
                ValueSlider("Speed", value: model.bind(\.animationSpeed), in: 0.5...2, step: 0.05) { String(format: "%.2f×", locale: .current, $0) }
                Toggle("Haptic feedback on the trackpad", isOn: model.bind(\.haptics))
                if Motion.reduced { Note("Reduce Motion is on in macOS. Knotch replaces the animations with simple transitions.") }
            }
            Section("Opening and closing") {
                Picker("Open on", selection: model.bind(\.trigger)) { ForEach(ExpandTrigger.allCases, id: \.self) { Text($0.title).tag($0) } }
                ValueSlider("Delay before opening", value: model.bind(\.hoverDelay), in: 0...1, step: 0.02) { String(format: "%.2f s", locale: .current, $0) }.disabled(model.prefs.trigger != .hover)
                ValueSlider("Delay before closing", value: model.bind(\.collapseDelay), in: 0.1...3, step: 0.1) { String(format: "%.1f s", locale: .current, $0) }
                ValueSlider("Cursor-sensitive margin", value: model.bind(\.hoverMargin), in: 0...24, step: 1) { "\(Int($0)) pt" }
                Note("Clicking and swiping down always open the panel. Swiping up closes it, and swiping sideways changes tabs.")
            }
        }
    }
}

struct MusicPane: View {
    let model: SettingsModel
    var body: some View {
        Form {
            Section {
                Toggle("Show artwork and audio beside the notch", isOn: model.bind(\.musicCompact))
                Toggle("Notify when the track changes", isOn: model.bind(\.musicTrackPeek))
                Toggle("Colors taken from the artwork", isOn: model.bind(\.artworkTint))
            }
            Section("Audio visualizer") {
                Toggle("React to the actual sound", isOn: model.bind(\.realVisualizer))
                Note("macOS asks for permission to record system audio. Knotch only measures the strength of the frequencies; nothing is recorded. Without the permission, a static symbol is shown.")
                if model.music.spectrumDenied {
                    Label("macOS refused access to the audio.", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    Button("Open System Settings") { openPrivacy("Privacy_AudioCapture") }
                }
            }
            Section("Players") {
                Note("Works with any app that appears in “Now Playing” in Control Center: Spotify, Apple Music, Podcasts and YouTube videos in the browser. Previous, next and position depend on what each player accepts.")
                LabeledContent("System reading", value: model.music.available ? "Working" : "Unavailable")
            }
        }
    }
}

struct MonitoringPane: View {
    let model: SettingsModel
    var body: some View {
        Form {
            Section("Metrics") {
                ForEach(SystemMetric.allCases) { m in Toggle(m.title, isOn: model.contains(\.metrics, m)) }
                Note("Temperature appears on the CPU card: it is the average of the chip's sensors.")
            }
            Section {
                ValueSlider("Refresh every", value: model.bind(\.monitorInterval), in: 1...10, step: 1) { "\(Int($0)) s" }
                Note("Readings only happen while the System tab is open.")
            }
        }
    }
}

struct FilesPane: View {
    let model: SettingsModel
    var body: some View {
        Form {
            Section {
                Toggle("Remember files when Knotch reopens", isOn: model.bind(\.shelfPersist))
                Picker("Remove from the shelf", selection: model.bind(\.shelfExpireHours)) {
                    Text("Never").tag(0); Text("After 1 hour").tag(1); Text("After 1 day").tag(24); Text("After 1 week").tag(168)
                }
                Note("The shelf only keeps the reference. Removing an item never deletes or moves the original file.")
            }
        }
    }
}

struct ClipboardPane: View {
    let model: SettingsModel
    @State private var confirmClear = false
    var body: some View {
        Form {
            Section {
                Toggle("Keep a history of what I copy", isOn: model.contains(\.enabledWidgets, .clipboard))
                Note("Off by default. Content marked as confidential or temporary, such as from password managers, is ignored. An app that does not mark it cannot be recognized: add it to the list below.")
            }
            Section("Limits") {
                Stepper("Up to \(model.prefs.clipboardLimit) items", value: model.bind(\.clipboardLimit), in: 10...500, step: 10)
                Picker("Delete automatically", selection: model.bind(\.clipboardRetentionDays)) {
                    Text("Never").tag(0); Text("After 1 day").tag(1); Text("After 7 days").tag(7); Text("After 30 days").tag(30)
                }
                Toggle("Keep after Knotch quits", isOn: model.bind(\.clipboardPersist))
                Note("Favorites do not expire. The data stays on this Mac, readable only by your user, without its own encryption and outside Time Machine.")
            }
            Section("Ignore these apps") {
                ForEach(model.prefs.clipboardIgnoredApps, id: \.self) { id in
                    LabeledContent(NSWorkspace.shared.urlForApplication(withBundleIdentifier: id).map { FileManager.default.displayName(atPath: $0.path) } ?? id) {
                        Button("Remove") { model.prefs.mutate { $0.clipboardIgnoredApps.removeAll { $0 == id } } }
                    }
                }
                Button("Add app…") {
                    pick(folders: false, apps: true) { url in
                        guard let id = Bundle(url: url)?.bundleIdentifier else { return }
                        model.prefs.mutate { if !$0.clipboardIgnoredApps.contains(id) { $0.clipboardIgnoredApps.append(id) } }
                    }
                }
            }
            Section {
                Button("Delete all history…", role: .destructive) { confirmClear = true }.disabled(model.clipboard.items.isEmpty)
                    .confirmationDialog("Delete everything, favorites included?", isPresented: $confirmClear) { Button("Delete everything", role: .destructive) { model.clipboard.clear(includingFavorites: true) } }
            }
        }
    }
}

struct NotificationsPane: View {
    let model: SettingsModel
    @State private var trusted = AXIsProcessTrusted()
    var body: some View {
        Form {
            Section("Indicators") {
                ForEach(IndicatorKind.allCases.filter { $0 != .volume && $0 != .brightness }) { kind in
                    Toggle(kind.title, isOn: model.contains(\.indicators, kind))
                }
                if model.prefs.indicators.contains(.bluetooth) { Note("To announce other devices, macOS asks for Bluetooth access.") }
                Stepper("Warn about low battery at \(model.prefs.lowBatteryThreshold)%", value: model.bind(\.lowBatteryThreshold), in: 5...50, step: 5)
                ValueSlider("Notice duration", value: model.bind(\.noticeDuration), in: 1...6, step: 0.2) { String(format: "%.1f s", locale: .current, $0) }
            }
            Section("Volume and brightness") {
                Toggle("Replace the macOS indicators", isOn: Binding { model.prefs.replaceSystemHUD } set: { on in
                    model.prefs.mutate { $0.replaceSystemHUD = on; if on { $0.indicators.formUnion([.volume, .brightness]) } else { $0.indicators.subtract([.volume, .brightness]) } }
                    if on, !AXIsProcessTrusted() { _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary) }
                })
                Note("Knotch takes over the volume and brightness keys so that two indicators do not appear. This needs the Accessibility permission. Brightness works on the built-in display only.")
                if model.prefs.replaceSystemHUD, !model.indicators.replacingHUD {
                    HStack {
                        Label(trusted ? "Permission granted. Applying…" : "The Accessibility permission is missing.", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                        Spacer()
                        Button("Open Settings") { openPrivacy("Privacy_Accessibility") }
                        Button("Check") { trusted = AXIsProcessTrusted(); model.indicators.sync() }
                    }
                }
            }
            Section("Sounds") {
                Toggle("Play sounds", isOn: model.bind(\.soundsEnabled))
                Group {
                    SoundPicker(title: "Task finished", selection: model.bind(\.soundDone))
                    SoundPicker(title: "Waiting for an answer", selection: model.bind(\.soundWaiting))
                    SoundPicker(title: "Error", selection: model.bind(\.soundError))
                }
                .disabled(!model.prefs.soundsEnabled)
            }
        }
    }
}

struct SoundPicker: View {
    let title: String
    @Binding var selection: String
    var body: some View {
        LabeledContent(title) {
            Picker(title, selection: Binding { selection } set: { selection = $0; SoundLibrary.play($0) }) {
                Text("None").tag("")
                Divider()
                ForEach(SoundLibrary.names, id: \.self) { Text($0).tag($0) }
            }
            .labelsHidden().fixedSize()
            Button("Listen", systemImage: "play.circle") { SoundLibrary.play(selection) }.labelStyle(.iconOnly).buttonStyle(.borderless).disabled(selection.isEmpty)
        }
    }
}

func openPrivacy(_ anchor: String) { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)")!) }

func pick(folders: Bool, apps: Bool, _ done: @escaping (URL) -> Void) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = folders
    panel.canChooseFiles = !folders
    if apps { panel.allowedContentTypes = [.application]; panel.directoryURL = URL(filePath: "/Applications") }
    if panel.runModal() == .OK, let url = panel.url { done(url) }
}
