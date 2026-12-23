import Foundation
import AppKit
import Observation
import KnotchCore

@Observable
public final class AgentStore {
    public struct Pending: Identifiable {
        public let request: PermissionRequest
        let respond: (PermissionDecision) -> Void
        public var id: UUID { request.id }
    }

    public private(set) var sessions: [String: AgentSession] = [:]
    public private(set) var usage: [AgentProvider: [UsageWindow]] = [:]
    public private(set) var usageNotes: [AgentProvider: [String]] = [:]
    /// Tools that are installed or open; each one gets a card in the tab.
    public private(set) var tools: [Tool] = []
    public struct Tool: Identifiable, Equatable {
        public let provider: AgentProvider, isRunning: Bool
        public var id: String { provider.rawValue }
        public init(provider: AgentProvider, isRunning: Bool) { self.provider = provider; self.isRunning = isRunning }
    }
    public func setTools(_ new: [Tool]) { if new != tools { tools = new } }
    @ObservationIgnored private var usageTime: [AgentProvider: Date] = [:]
    public func setUsage(_ report: UsageReport, of provider: AgentProvider) {
        guard isEnabled(provider) else { return }
        usageTime[provider] = .now
        if usage[provider] != report.windows { usage[provider] = report.windows }
        if usageNotes[provider] != report.note { usageNotes[provider] = report.note }
    }
    public private(set) var pending: [Pending] = []
    public private(set) var history: [HistoryEntry] = []

    @ObservationIgnored public var onTransition: ((_ session: AgentSession, _ from: AgentStatus) -> Void)?
    @ObservationIgnored public var onRequest: ((PermissionRequest) -> Void)?
    @ObservationIgnored private let historyURL: URL?
    @ObservationIgnored private var sweep: Task<Void, Never>?
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored public var historyDays = 14
    @ObservationIgnored public var isEnabled: (AgentProvider) -> Bool = { _ in true }

    public init(historyURL: URL?) {
        self.historyURL = historyURL
        if let historyURL, let data = try? Data(contentsOf: historyURL),
           let saved = try? JSONDecoder().decode([HistoryEntry].self, from: data) { history = saved }
    }

    // MARK: Reading

    /// Whoever needs you first, then whoever is working, then the most recent.
    public var ordered: [AgentSession] {
        func rank(_ s: AgentStatus) -> Int {
            switch s { case .waiting: 0; case .error: 1; case .working, .processing: 2; case .done: 3; case .idle: 4 }
        }
        return sessions.values.sorted {
            let a = rank($0.status), b = rank($1.status)
            return a != b ? a < b : $0.lastEventAt != $1.lastEventAt && !$0.status.isActive
                ? $0.lastEventAt > $1.lastEventAt : $0.id < $1.id
        }
    }
    public var active: [AgentSession] { ordered.filter(\.status.isActive) }

    // MARK: Events

    public func apply(_ event: AgentEvent) {
        guard isEnabled(event.provider) else { return }
        if case .usage(let windows) = event.kind {
            // An old log line never replaces a newer query.
            if let last = usageTime[event.provider], event.time < last { return }
            usageTime[event.provider] = event.time
            if usage[event.provider] != windows { usage[event.provider] = windows }
            return
        }
        let key = event.provider.rawValue + ":" + event.sessionID
        // The end or metadata of an unknown session does not create an empty row.
        if sessions[key] == nil {
            switch event.kind {
            case .sessionEnded, .info, .context, .interrupted: return
            case .turnFinished where event.origin == .passive: return
            default: break
            }
        }
        var session = sessions[key] ?? AgentSession(provider: event.provider, sessionID: event.sessionID, lastEventAt: .distantPast)
        let old = session
        AgentReducer.apply(event, to: &session)
        guard session != old || sessions[key] == nil else { return }
        // The agent moved on: the answer was given in the tool itself.
        if old.status == .waiting, session.status != .waiting { dropRequests(of: session) }
        if event.kind == .sessionEnded { sessions[key] = nil } else { sessions[key] = session }
        if session.status != old.status {
            // Events read from old logs update the list but trigger no notice and no history entry.
            if event.time.timeIntervalSinceNow > -20 {
                record(session, from: old)
                onTransition?(session, old.status)
            }
        }
        scheduleSweep()
    }

    private func record(_ session: AgentSession, from old: AgentSession) {
        guard old.status.isActive, session.status == .done || session.status == .error, let start = session.turnStartedAt else { return }
        history.insert(HistoryEntry(provider: session.provider, project: session.project, cwd: session.cwd, outcome: session.status,
                                    startedAt: start, endedAt: session.turnEndedAt ?? .now,
                                    message: session.status == .error ? session.activity : nil), at: 0)
        trimHistory()
        saveTask?.cancel()
        saveTask = Task { try? await Task.sleep(for: .seconds(1)); if !Task.isCancelled { saveHistory() } }
    }

    private func trimHistory() {
        let limit = Date.now.addingTimeInterval(-Double(historyDays) * 86400)
        history = Array(history.filter { $0.endedAt > limit }.prefix(500))
    }
    public func saveHistory() {
        guard let historyURL, let data = try? JSONEncoder().encode(history) else { return }
        SecureFile.write(data, to: historyURL)
    }
    public func clearHistory() { history = []; saveHistory() }
    public func remove(_ session: AgentSession) { dropRequests(of: session); sessions[session.id] = nil }
    public func removeAll(of provider: AgentProvider) {
        for session in sessions.values where session.provider == provider { remove(session) }
        usage[provider] = nil; usageNotes[provider] = nil; usageTime[provider] = nil
    }

    // MARK: Approvals — always by an explicit user action

    public func enqueue(_ request: PermissionRequest, respond: @escaping (PermissionDecision) -> Void) {
        pending.append(Pending(request: request, respond: respond))
        onRequest?(request)
        Task { [weak self] in
            try? await Task.sleep(until: .now + .seconds(max(0, request.deadline.timeIntervalSinceNow)))
            self?.decide(request.id, .defer_) // no answer: the tool asks as usual
        }
    }

    public func decide(_ id: UUID, _ decision: PermissionDecision) {
        guard let index = pending.firstIndex(where: { $0.id == id }) else { return }
        let item = pending.remove(at: index)
        item.respond(decision)
        guard decision != .defer_ else { return }
        let r = item.request
        apply(AgentEvent(r.provider, r.sessionID, .thinking))
    }

    /// The connection dropped: the request was already settled elsewhere.
    public func withdraw(_ id: UUID) { pending.removeAll { $0.id == id } }

    private func dropRequests(of session: AgentSession) {
        for item in pending where item.request.provider == session.provider && item.request.sessionID == session.sessionID {
            decide(item.id, .defer_)
        }
    }

    // MARK: Cleanup

    /// Runs once a minute, and only while there are sessions.
    private func scheduleSweep() {
        guard sweep == nil, !sessions.isEmpty else { return }
        sweep = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60), tolerance: .seconds(15))
                guard let self, !self.sessions.isEmpty else { break }
                self.sweepNow()
            }
            self?.sweep = nil
        }
    }

    public func sweepNow(now: Date = .now) {
        for (key, session) in sessions {
            let quiet = now.timeIntervalSince(session.lastEventAt)
            let dead = session.process?.pid.map { kill($0, 0) != 0 && errno == ESRCH } ?? false
            if dead || (!session.status.isActive && quiet > (session.process?.pid == nil ? 600 : 3 * 3600)) {
                dropRequests(of: session)
                sessions[key] = nil
            } else if session.status.isActive, session.status != .waiting, session.process?.pid == nil, quiet > 20 * 60 {
                // No known process and no signal for 20 min: we do not claim it is still working.
                sessions[key]?.status = .idle
                sessions[key]?.activity = "No recent signal"
            }
        }
    }
}
