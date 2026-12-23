import Foundation

public nonisolated enum AgentProvider: String, Codable, CaseIterable, Sendable, Identifiable {
    case claude, codex, antigravity, opencode, cursor, gemini
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .antigravity: "Antigravity"
        case .opencode: "OpenCode"
        case .cursor: "Cursor"
        case .gemini: "Gemini CLI"
        }
    }
    /// Used when the tool's app is not installed and there is no icon.
    public var monogram: String {
        switch self {
        case .claude: "C"
        case .codex: "X"
        case .antigravity: "A"
        case .opencode: "O"
        case .cursor: "U"
        case .gemini: "G"
        }
    }
}

public nonisolated enum AgentStatus: String, Codable, Sendable {
    case idle, processing, working, waiting, done, error
    public var isActive: Bool { self == .processing || self == .working || self == .waiting }
    public var title: String {
        switch self {
        case .idle: "Idle"
        case .processing: "Processing"
        case .working: "Working"
        case .waiting: "Waiting for you"
        case .done: "Done"
        case .error: "Error"
        }
    }
}

public nonisolated struct UsageWindow: Equatable, Sendable, Codable, Identifiable {
    public var label: String
    /// Model family, when the tool splits its limits.
    public var group: String?
    public var usedPercent: Double
    public var resetsAt: Date?
    public var id: String { (group ?? "") + label }
    public static func label(minutes: Int) -> String {
        minutes >= 10080 ? "Weekly" : minutes >= 1440 ? "\(minutes / 1440) days" : "\(max(1, minutes / 60)) hours"
    }
    /// Time until the reset, short enough for the card: "5d3h", "2h14m", "48m".
    public func untilReset(from now: Date) -> String? {
        guard let resetsAt, resetsAt > now else { return nil }
        let minutes = Int((resetsAt.timeIntervalSince(now) / 60).rounded(.up))
        if minutes >= 1440 { return "\(minutes / 1440)d\(minutes % 1440 / 60)h" }
        return minutes >= 60 ? "\(minutes / 60)h" + String(format: "%02dm", minutes % 60) : "\(minutes)m"
    }
    /// Rounds usage so that left + used always add up to 100.
    public func percent(remaining: Bool) -> Int {
        let used = Int(min(100, max(0, usedPercent)).rounded())
        return remaining ? 100 - used : used
    }
    public init(label: String, group: String? = nil, usedPercent: Double, resetsAt: Date?) {
        self.label = label; self.group = group; self.usedPercent = usedPercent; self.resetsAt = resetsAt
    }
}

public nonisolated struct UsageReport: Equatable, Sendable {
    public var windows: [UsageWindow]
    /// Short text for tools without a limit of their own (one line per item).
    public var note: [String]
    public init(windows: [UsageWindow], note: [String] = []) { self.windows = windows; self.note = note }
}

/// Where the session is running; used only to bring the right window forward.
public nonisolated struct ProcessContext: Equatable, Sendable {
    public var pid: Int32?
    public var ancestors: [Int32]
    public var tty: String?
    public var environment: [String: String]
    public init(pid: Int32? = nil, ancestors: [Int32] = [], tty: String? = nil, environment: [String: String] = [:]) {
        self.pid = pid; self.ancestors = ancestors; self.tty = tty; self.environment = environment
    }
}

public nonisolated struct PermissionRequest: Equatable, Sendable, Identifiable {
    public var id: UUID
    public var provider: AgentProvider
    public var sessionID: String
    public var tool: String
    /// Full content of the request: never truncated, because this is what is being authorized.
    public var detail: String
    public var reason: String?
    public var receivedAt: Date
    public var deadline: Date
    public init(id: UUID = UUID(), provider: AgentProvider, sessionID: String, tool: String, detail: String,
                reason: String? = nil, receivedAt: Date = .now, deadline: Date) {
        self.id = id; self.provider = provider; self.sessionID = sessionID; self.tool = tool; self.detail = detail
        self.reason = reason; self.receivedAt = receivedAt; self.deadline = deadline
    }
}

public nonisolated enum PermissionDecision: String, Sendable { case allow, deny, defer_ }

/// Normalized event: every adapter translates its tool's format into this vocabulary.
public nonisolated struct AgentEvent: Equatable, Sendable {
    public enum Origin: Sendable { case hook, passive }
    public enum Kind: Equatable, Sendable {
        case sessionStarted
        case turnStarted
        case thinking
        case toolStarted(name: String, summary: String?)
        case toolFinished(failed: Bool)
        case waiting(reason: String?)
        case turnFinished
        case failed(message: String)
        case interrupted
        case sessionEnded
        case usage([UsageWindow])
        case context(percent: Double)
        case info(title: String?, model: String?)
    }
    public var provider: AgentProvider
    public var sessionID: String
    public var kind: Kind
    public var time: Date
    public var origin: Origin
    public var cwd: String?
    public var process: ProcessContext?
    public init(_ provider: AgentProvider, _ sessionID: String, _ kind: Kind, time: Date = .now, origin: Origin = .hook,
                cwd: String? = nil, process: ProcessContext? = nil) {
        self.provider = provider; self.sessionID = sessionID; self.kind = kind; self.time = time
        self.origin = origin; self.cwd = cwd; self.process = process
    }
}

public nonisolated struct AgentSession: Identifiable, Equatable, Sendable {
    public let provider: AgentProvider
    public let sessionID: String
    public var id: String { provider.rawValue + ":" + sessionID }
    public var status: AgentStatus = .idle
    public var title: String?
    public var model: String?
    public var cwd: String?
    public var activity: String?
    public var turnStartedAt: Date?
    public var turnEndedAt: Date?
    public var lastEventAt: Date
    public var lastHookAt: Date?
    public var contextPercent: Double?
    public var process: ProcessContext?

    public init(provider: AgentProvider, sessionID: String, lastEventAt: Date = .now) {
        self.provider = provider; self.sessionID = sessionID; self.lastEventAt = lastEventAt
    }
    public var project: String {
        guard let cwd, !cwd.isEmpty else { return provider.title }
        return cwd == NSHomeDirectory() ? "~" : URL(filePath: cwd).lastPathComponent
    }
    public var displayPath: String? { cwd.map { ($0 as NSString).abbreviatingWithTildeInPath } }
    public func elapsed(at now: Date = .now) -> TimeInterval? {
        turnStartedAt.map { (status.isActive ? now : turnEndedAt ?? lastEventAt).timeIntervalSince($0) }
    }
}

public nonisolated struct HistoryEntry: Codable, Identifiable, Equatable, Sendable {
    public var id = UUID()
    public var provider: AgentProvider
    public var project: String
    public var cwd: String?
    public var outcome: AgentStatus
    public var startedAt: Date
    public var endedAt: Date
    public var message: String?
}

/// Pure reducer: applies an event to a session.
public nonisolated enum AgentReducer {
    /// Even when asynchronous hooks arrive out of order, an old event never reverts the state.
    public static func apply(_ event: AgentEvent, to session: inout AgentSession) {
        if let cwd = event.cwd, !cwd.isEmpty, session.cwd == nil || event.kind == .sessionStarted { session.cwd = cwd }
        if let process = event.process {
            if session.process == nil || event.origin == .hook { session.process = process }
        }
        switch event.kind {
        case .info(let title, let model):
            if let title, !title.isEmpty { session.title = title }
            if let model, !model.isEmpty { session.model = model }
            return
        case .context(let percent):
            session.contextPercent = percent
            return
        case .usage: return
        default: break
        }
        // With hooks active, passive reading stops deciding the state.
        if event.origin == .passive, session.lastHookAt != nil, event.kind != .sessionEnded { return }
        guard event.time >= session.lastEventAt.addingTimeInterval(-0.0005) else { return }
        session.lastEventAt = event.time
        if event.origin == .hook { session.lastHookAt = event.time }

        func begin() {
            if !session.status.isActive { session.turnStartedAt = event.time; session.turnEndedAt = nil }
        }
        func end(_ status: AgentStatus) {
            if session.status.isActive { session.turnEndedAt = event.time }
            session.status = status; session.activity = nil
        }
        switch event.kind {
        case .sessionStarted:
            if !session.status.isActive { session.status = .idle; session.activity = nil }
        case .turnStarted:
            session.turnStartedAt = event.time; session.turnEndedAt = nil
            session.status = .processing; session.activity = nil
        case .thinking:
            begin(); session.status = .processing; session.activity = nil
        case .toolStarted(let name, let summary):
            begin(); session.status = .working
            session.activity = [name, summary].compactMap { $0 }.joined(separator: " · ")
        case .toolFinished:
            begin(); session.status = .processing
        case .waiting(let reason):
            begin(); session.status = .waiting; session.activity = reason
        case .turnFinished:
            // A late `idle` does not erase an error already shown.
            if session.status != .error || session.turnEndedAt == nil { end(.done) }
        case .failed(let message):
            begin(); end(.error); session.activity = message
        case .interrupted, .sessionEnded:
            end(.idle)
        case .info, .context, .usage: break
        }
    }
}
