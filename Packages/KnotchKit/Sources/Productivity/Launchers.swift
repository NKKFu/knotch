import SwiftUI
import AppKit
import Carbon.HIToolbox
import KnotchCore
import WidgetSystem

@Observable
public final class ShortcutsWidget: NotchWidget {
    public let id = WidgetID.shortcuts
    let prefs: Preferences
    private let state: NotchState
    @ObservationIgnored public var openSettings: (() -> Void)?
    public init(state: NotchState, prefs: Preferences) { self.state = state; self.prefs = prefs }

    public func run(_ item: LauncherItem) {
        let path = (item.target as NSString).expandingTildeInPath
        var ok = false
        switch item.kind {
        case .app, .folder:
            ok = FileManager.default.fileExists(atPath: path) && NSWorkspace.shared.open(URL(filePath: path))
        case .url:
            ok = URL(string: item.target).map { $0.scheme != nil && NSWorkspace.shared.open($0) } ?? false
        case .shortcut:
            var link = URLComponents(string: "shortcuts://run-shortcut")
            link?.queryItems = [URLQueryItem(name: "name", value: item.target)]
            ok = link?.url.map(NSWorkspace.shared.open) ?? false
        }
        state.collapse()
        if !ok { state.post(NotchNotice(key: "launcher", style: .banner, symbol: "exclamationmark", tint: Theme.red, title: "\(item.title) did not open", detail: "Check the target in Settings > Shortcuts.", duration: 4)) }
    }
    public func makeView() -> AnyView { AnyView(LaunchersView(widget: self)) }
}

struct LaunchersView: View {
    let widget: ShortcutsWidget
    var body: some View {
        if widget.prefs.launchers.isEmpty {
            EmptyHint("square.grid.2x2", "Your shortcuts live here", "Add apps, links, folders and Apple Shortcuts.",
                      button: PillButton("Add shortcut", symbol: "plus") { widget.openSettings?() })
        } else {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 8)], spacing: 8) {
                    ForEach(widget.prefs.launchers) { item in
                        Button { widget.run(item) } label: {
                            VStack(spacing: 6) {
                                icon(item).frame(width: 36, height: 36)
                                Text(item.title).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
                            }
                            .frame(maxWidth: .infinity).frame(height: 76)
                            .background(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(Theme.fill))
                        }
                        .buttonStyle(PressStyle()).help(item.target)
                    }
                }
            }
            .scrollIndicators(.never)
        }
    }
    @ViewBuilder private func icon(_ item: LauncherItem) -> some View {
        switch item.kind {
        case .app, .folder: Image(nsImage: NSWorkspace.shared.icon(forFile: (item.target as NSString).expandingTildeInPath)).resizable()
        case .url: Image(systemName: "globe").font(.system(size: 24)).foregroundStyle(.tint)
        case .shortcut: Image(systemName: "wand.and.stars").font(.system(size: 22)).foregroundStyle(.tint)
        }
    }
}

/// Runs one command at a time in zsh, without an interactive terminal. Off by default.
@Observable
public final class TerminalWidget: NotchWidget {
    public let id = WidgetID.terminal
    public private(set) var output = ""
    public private(set) var running = false
    public private(set) var exitCode: Int32?
    public private(set) var recent: [String] = []
    @ObservationIgnored private var process: Process?
    private let state: NotchState
    let prefs: Preferences
    public init(state: NotchState, prefs: Preferences) { self.state = state; self.prefs = prefs }
    public func setEnabled(_ enabled: Bool) { if !enabled { stop(); output = "" } }

    public func run(_ command: String) {
        guard !running, !command.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        recent.removeAll { $0 == command }; recent.append(command)
        let p = Process(), pipe = Pipe()
        p.executableURL = URL(filePath: "/bin/zsh")
        p.arguments = ["-lc", command]
        let directory = (prefs.terminalDirectory as NSString).expandingTildeInPath
        p.currentDirectoryURL = URL(filePath: FileManager.default.fileExists(atPath: directory) ? directory : NSHomeDirectory())
        p.standardOutput = pipe; p.standardError = pipe; p.standardInput = FileHandle.nullDevice
        output = ""; exitCode = nil; running = true
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            let text = String(decoding: data, as: UTF8.self).replacing(/\u{1B}\[[0-9;?]*[A-Za-z]/, with: "")
            Task { @MainActor in self?.append(text) }
        }
        p.terminationHandler = { [weak self] ended in
            let code = ended.terminationStatus
            Task { @MainActor in self?.running = false; self?.exitCode = code; self?.process = nil }
        }
        do { try p.run(); process = p } catch { running = false; output = error.localizedDescription }
    }
    private func append(_ text: String) { output += text; if output.count > 40_000 { output = String(output.suffix(30_000)) } }
    public func stop() { process?.terminate() }
    func hold(_ on: Bool) { state.hold("terminal", on) }
    public func makeView() -> AnyView { AnyView(TerminalView(widget: self)) }
}

struct TerminalView: View {
    let widget: TerminalWidget
    @State private var command = ""
    @FocusState private var focused: Bool
    var body: some View {
        VStack(spacing: 8) {
            ScrollView {
                Text(widget.output.isEmpty ? "Output shows up here. One command at a time, no interactive programs." : widget.output)
                    .foregroundStyle(widget.output.isEmpty ? Theme.tertiary : Theme.primary)
                    .font(.system(size: 11.5, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(10)
            }
            .defaultScrollAnchor(.bottom)
            .background(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(Theme.fill))
            HStack(spacing: 8) {
                Text("%").font(.system(size: 13, weight: .bold, design: .monospaced)).foregroundStyle(.tint)
                TextField("Command in \(widget.prefs.terminalDirectory)", text: $command).textFieldStyle(.plain).font(.system(size: 12.5, design: .monospaced)).focused($focused)
                    .onSubmit { widget.run(command); if widget.running { command = "" } }
                    .onKeyPress(.upArrow) { if let last = widget.recent.last { command = last }; return .handled }
                if widget.running { IconButton("stop.fill", help: "Stop", size: 11, tint: Theme.red) { widget.stop() } }
                else if let code = widget.exitCode { Text(code == 0 ? "ok" : "exit \(code)").font(.system(size: 11, weight: .semibold)).foregroundStyle(code == 0 ? Theme.green : Theme.red) }
            }
            .padding(.horizontal, 12).frame(height: 30).background(Capsule().fill(Theme.fill))
        }
        .onChange(of: focused) { _, on in widget.hold(on) }
        .onDisappear { widget.hold(false) }
    }
}

/// Global shortcuts through Carbon: they need no Accessibility permission and do not watch the keyboard.
public final class HotkeyCenter {
    private var references: [EventHotKeyRef] = []
    private var actions: [UInt32: HotkeyAction] = [:]
    private var handler: EventHandlerRef?
    public private(set) var failed: Set<String> = []
    private let perform: (HotkeyAction) -> Void

    public init(perform: @escaping (HotkeyAction) -> Void) {
        self.perform = perform
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, info in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            guard let info else { return noErr }
            MainActor.assumeIsolated {
                let center = Unmanaged<HotkeyCenter>.fromOpaque(info).takeUnretainedValue()
                if let action = center.actions[id.id] { center.perform(action) }
            }
            return noErr
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
    }
    public func register(_ keys: [String: KeyCombo]) {
        references.forEach { UnregisterEventHotKey($0) }
        references = []; actions = [:]; failed = []
        for (index, action) in HotkeyAction.allCases.enumerated() {
            guard let combo = keys[action.rawValue] else { continue }
            var ref: EventHotKeyRef?
            let id = UInt32(index + 1)
            if RegisterEventHotKey(combo.keyCode, combo.modifiers, EventHotKeyID(signature: 0x4E54_4348, id: id), GetApplicationEventTarget(), 0, &ref) == noErr, let ref {
                references.append(ref); actions[id] = action
            } else { failed.insert(action.rawValue) }
        }
    }
}
