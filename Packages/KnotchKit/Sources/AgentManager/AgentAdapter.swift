import Foundation

/// What each tool actually allows. Shown to the user in Settings.
public nonisolated struct AgentCapabilities: Sendable {
    public var liveActivity: Bool
    public var waiting: Bool
    public var approvals: Bool
    public var usage: Bool
    /// A real limitation, in plain language.
    public var note: String
    public init(liveActivity: Bool, waiting: Bool, approvals: Bool, usage: Bool, note: String) {
        self.liveActivity = liveActivity; self.waiting = waiting; self.approvals = approvals; self.usage = usage; self.note = note
    }
}

/// Message sent by the `knotch-hook` binary.
public nonisolated struct HookEnvelope: @unchecked Sendable {
    public var provider: AgentProvider
    public var time: Date
    public var process: ProcessContext
    public var payload: [String: Any]
    public init(provider: AgentProvider, time: Date, process: ProcessContext, payload: [String: Any]) {
        self.provider = provider; self.time = time; self.process = process; self.payload = payload
    }
    public func string(_ key: String) -> String? { payload[key] as? String }
}

public nonisolated enum InstallState: Equatable, Sendable {
    case toolMissing, notInstalled, installed, outdated, blocked(String)
}

/// Proposed change to a configuration file, shown before it is applied.
public nonisolated struct InstallPlan: Sendable {
    public var file: URL
    public var addition: String
    public var afterNote: String?
    public init(file: URL, addition: String, afterNote: String? = nil) { self.file = file; self.addition = addition; self.afterNote = afterNote }
}

/// One adapter per tool, with no dependencies between them.
public protocol AgentAdapter: AnyObject {
    var provider: AgentProvider { get }
    var capabilities: AgentCapabilities { get }

    // Integration through official hooks, installed only with consent.
    var installState: InstallState { get }
    func plan() -> InstallPlan
    func install() throws
    func uninstall() throws

    func events(from envelope: HookEnvelope) -> [AgentEvent]
    /// Permission request contained in the message, if the tool accepts outside decisions.
    func permission(from envelope: HookEnvelope, deadline: Date) -> PermissionRequest?
    /// Reply in the tool's official format. `defer_` must hand control back to its normal flow.
    func reply(to decision: PermissionDecision) -> String

    // Passive reading of local files; nothing is changed.
    func startPassive(_ sink: @escaping @Sendable ([AgentEvent]) -> Void)
    func stopPassive()

    /// Plan limits, asked of the tool itself.
    func fetchUsage() async -> UsageReport?
}

public extension AgentAdapter {
    func permission(from envelope: HookEnvelope, deadline: Date) -> PermissionRequest? { nil }
    func reply(to decision: PermissionDecision) -> String { "" }
    func startPassive(_ sink: @escaping @Sendable ([AgentEvent]) -> Void) {}
    func stopPassive() {}
    func fetchUsage() async -> UsageReport? { nil }
}
