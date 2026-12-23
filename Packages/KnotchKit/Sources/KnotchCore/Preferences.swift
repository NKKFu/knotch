import Foundation
import Observation

public nonisolated enum WidgetID: String, Codable, CaseIterable, Sendable, Identifiable {
    case music, agents, system, shelf, calendar, time, clipboard, shortcuts, terminal
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .music: "Music"
        case .agents: "Agents"
        case .system: "System"
        case .shelf: "Files"
        case .calendar: "Calendar"
        case .time: "Time"
        case .clipboard: "Clipboard"
        case .shortcuts: "Shortcuts"
        case .terminal: "Terminal"
        }
    }

    public var symbol: String {
        switch self {
        case .music: "music.note"
        case .agents: "sparkles"
        case .system: "gauge.with.dots.needle.50percent"
        case .shelf: "tray.full"
        case .calendar: "calendar"
        case .time: "timer"
        case .clipboard: "doc.on.clipboard"
        case .shortcuts: "square.grid.2x2"
        case .terminal: "terminal"
        }
    }
}

public nonisolated enum ExpandTrigger: String, Codable, CaseIterable, Sendable {
    case hover, click, swipe
    public var title: String {
        switch self {
        case .hover: "Hover"
        case .click: "Click"
        case .swipe: "Two-finger swipe"
        }
    }
}

public nonisolated enum DisplayTarget: Codable, Hashable, Sendable {
    case builtIn, main, all
    case specific(String)
}

/// Where activity goes while the panel is collapsed.
public nonisolated enum CompactPlacement: String, Codable, CaseIterable, Sendable {
    case sides, below
    public var title: String { self == .below ? "Below the notch" : "Beside the notch" }
}

public nonisolated enum FullscreenBehavior: String, Codable, CaseIterable, Sendable {
    case normal, compactOnly, hidden
    public var title: String {
        switch self {
        case .normal: "Work as usual"
        case .compactOnly: "Notices only, no opening on hover"
        case .hidden: "Hide"
        }
    }
}

public nonisolated enum MotionStyle: String, Codable, CaseIterable, Sendable {
    case calm, natural, lively
    public var title: String {
        switch self {
        case .calm: "Calm"
        case .natural: "Natural"
        case .lively: "Lively"
        }
    }
}

public nonisolated enum SystemMetric: String, Codable, CaseIterable, Sendable, Identifiable {
    case cpu, gpu, memory, temperature, network, battery, disk
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .cpu: "CPU"
        case .gpu: "GPU"
        case .memory: "Memory"
        case .temperature: "Temperature"
        case .network: "Network"
        case .battery: "Battery"
        case .disk: "Disk"
        }
    }
}

public nonisolated enum IndicatorKind: String, Codable, CaseIterable, Sendable, Identifiable {
    case volume, brightness, charger, lowBattery, bluetooth, audioDevice, microphone, camera, capsLock
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .volume: "Volume"
        case .brightness: "Brightness"
        case .charger: "Charger"
        case .lowBattery: "Low battery"
        case .bluetooth: "AirPods and Bluetooth"
        case .audioDevice: "Audio device"
        case .microphone: "Microphone in use"
        case .camera: "Camera in use"
        case .capsLock: "Caps Lock"
        }
    }
}

public nonisolated enum HotkeyAction: String, Codable, CaseIterable, Sendable, Identifiable {
    case toggle, agents, playPause, clipboard, shelf, focusWaitingAgent
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .toggle: "Open or close Knotch"
        case .agents: "Open Agents"
        case .playPause: "Play or pause"
        case .clipboard: "Open Clipboard"
        case .shelf: "Open Files"
        case .focusWaitingAgent: "Go to the agent waiting for an answer"
        }
    }
}

public nonisolated struct KeyCombo: Codable, Hashable, Sendable {
    public var keyCode: UInt32
    /// Carbon mask (cmdKey, optionKey, …).
    public var modifiers: UInt32
    public var label: String
    public init(keyCode: UInt32, modifiers: UInt32, label: String) {
        self.keyCode = keyCode; self.modifiers = modifiers; self.label = label
    }
}

public nonisolated struct LauncherItem: Codable, Hashable, Sendable, Identifiable {
    public enum Kind: String, Codable, CaseIterable, Sendable {
        case app, url, folder, shortcut
        public var title: String {
            switch self {
            case .app: "App"
            case .url: "Link"
            case .folder: "Folder"
            case .shortcut: "Apple Shortcut"
            }
        }
    }
    public var id = UUID()
    public var title: String
    public var kind: Kind
    public var target: String
    public init(title: String, kind: Kind, target: String) {
        self.title = title; self.kind = kind; self.target = target
    }
}

public nonisolated struct PreferencesData: Codable, Equatable, Sendable {
    // General
    public var hideWhenIdle = true
    public var display: DisplayTarget = .builtIn
    public var showOnDisplaysWithoutNotch = true
    public var inFullscreen: FullscreenBehavior = .normal
    public var activityPlacement = CompactPlacement.sides
    /// Entering with the cursor through the ends, along the menu bar, hides Knotch for a moment; coming from below opens it.
    public var peekBehind = true
    public var showMenuBarIcon = true
    // Appearance
    public var expandedWidth: Double = 660
    public var expandedHeight: Double = 232
    public var cornerRadius: Double = 30
    public var topRadius: Double = 14
    public var accentHex = "#7C9CFF"
    public var artworkTint = true
    public var edgeGlow = true
    // Animations and interaction
    public var motion: MotionStyle = .natural
    public var animationSpeed: Double = 1
    public var haptics = true
    public var trigger: ExpandTrigger = .hover
    public var hoverDelay: Double = 0.14
    public var collapseDelay: Double = 0.4
    public var hoverMargin: Double = 4
    // Widgets
    public var widgetOrder: [WidgetID] = WidgetID.allCases
    public var enabledWidgets: Set<WidgetID> = [.music, .agents, .system, .shelf, .calendar, .time, .shortcuts]
    // Music
    public var musicCompact = true
    public var musicTrackPeek = true
    public var realVisualizer = false
    // Agents
    public var agentProviders: Set<String> = ["claude", "codex", "antigravity", "opencode", "cursor", "gemini"]
    public var agentCompact = true
    public var agentPassive = true
    public var agentUsage = true
    /// Limits as what is left (the bar empties) or as what has been used.
    public var agentUsageRemaining = true
    public var agentApprovals = true
    public var agentApprovalTimeout: Double = 90
    public var agentNotifyDone = true
    public var agentNotifyError = true
    public var agentNotifyWaiting = true
    public var agentShowCommands = true
    public var agentMinimumDuration: Double = 5
    public var agentHistoryDays = 14
    public var soundsEnabled = true
    public var soundDone = "Glass"
    public var soundWaiting = "Ping"
    public var soundError = "Basso"
    // Monitoring
    public var metrics: Set<SystemMetric> = Set(SystemMetric.allCases)
    public var monitorInterval: Double = 2
    // Files
    public var shelfPersist = true
    public var shelfExpireHours = 0
    // Clipboard
    public var clipboardLimit = 60
    public var clipboardRetentionDays = 7
    public var clipboardPersist = true
    public var clipboardIgnoredApps: [String] = []
    // Indicators
    public var indicators: Set<IndicatorKind> = Set(IndicatorKind.allCases).subtracting([.bluetooth, .volume, .brightness])
    public var replaceSystemHUD = false
    public var lowBatteryThreshold = 20
    public var noticeDuration: Double = 2.2
    // Shortcuts
    public var hotkeys: [String: KeyCombo] = [:]
    // Productivity
    public var calendarReminders = true
    public var meetingLeadMinutes = 5
    public var pomodoroWork = 25
    public var pomodoroBreak = 5
    public var timeZones: [String] = ["America/Sao_Paulo", "America/New_York", "Europe/London", "Asia/Tokyo"]
    public var launchers: [LauncherItem] = []
    public var terminalDirectory = "~"

    public init() {}
}

/// Observable preferences, stored as JSON with delayed writes.
@Observable
@dynamicMemberLookup
public final class Preferences {
    public private(set) var data: PreferencesData
    @ObservationIgnored private let url: URL?
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var observers: [(PreferencesData, PreferencesData) -> Void] = []

    /// `url: nil` keeps everything in memory (tests).
    public init(url: URL?) {
        self.url = url
        self.data = url.flatMap { try? Data(contentsOf: $0) }.map(Self.decodeTolerant) ?? PreferencesData()
    }

    public subscript<T: Equatable>(dynamicMember path: WritableKeyPath<PreferencesData, T>) -> T {
        get { data[keyPath: path] }
        set { mutate { $0[keyPath: path] = newValue } }
    }

    public func mutate(_ change: (inout PreferencesData) -> Void) {
        let old = data
        var new = data
        change(&new)
        guard new != old else { return }
        data = new
        observers.forEach { $0(old, new) }
        scheduleSave()
    }

    public func onChange(_ handler: @escaping (_ old: PreferencesData, _ new: PreferencesData) -> Void) {
        observers.append(handler)
    }

    public func reset() { mutate { $0 = PreferencesData() } }

    /// A missing or invalid field falls back to its default without losing the rest of the file.
    public nonisolated static func decodeTolerant(_ raw: Data) -> PreferencesData {
        let defaults = PreferencesData()
        guard let saved = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let base = try? JSONEncoder().encode(defaults),
              var merged = try? JSONSerialization.jsonObject(with: base) as? [String: Any]
        else { return defaults }
        for (key, value) in saved where merged[key] != nil {
            let previous = merged[key]
            merged[key] = value
            if let data = try? JSONSerialization.data(withJSONObject: merged),
               (try? JSONDecoder().decode(PreferencesData.self, from: data)) != nil { continue }
            merged[key] = previous
        }
        guard let data = try? JSONSerialization.data(withJSONObject: merged),
              var result = try? JSONDecoder().decode(PreferencesData.self, from: data) else { return defaults }
        // Widgets added in newer versions go to the end of the saved order.
        result.widgetOrder += WidgetID.allCases.filter { !result.widgetOrder.contains($0) }
        return result
    }

    private func scheduleSave() {
        guard url != nil else { return }
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            self?.saveNow()
        }
    }

    public func saveNow() {
        guard let url else { return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let raw = try? encoder.encode(data) else { return }
        SecureFile.write(raw, to: url)
    }
}
