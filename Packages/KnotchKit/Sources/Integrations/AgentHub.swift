import Foundation
import Observation
import KnotchCore
import AgentManager

/// Connects the adapters, the hook server and the session store.
@Observable
public final class AgentHub {
    public let store: AgentStore
    public private(set) var adapters: [any AgentAdapter]
    /// Incremented when the install state changes, so the interface rereads the files.
    public private(set) var revision = 0
    public private(set) var serverError: String?
    @ObservationIgnored private var server: HookServer?
    @ObservationIgnored private var running = false
    /// Local automation commands (`knotch-hook ctl`).
    @ObservationIgnored public var onControl: (([String]) -> String)?
    private let prefs: Preferences

    public init(store: AgentStore, prefs: Preferences, adapters: [any AgentAdapter]? = nil) {
        self.store = store; self.prefs = prefs
        self.adapters = adapters ?? [ClaudeAdapter(), CodexAdapter(), AntigravityAdapter(), OpenCodeAdapter(), CursorAdapter(), GeminiAdapter()]
        store.historyDays = prefs.agentHistoryDays
        store.isEnabled = { [prefs] in prefs.agentProviders.contains($0.rawValue) }
        prefs.onChange { [weak self] old, new in
            guard let self else { return }
            self.store.historyDays = new.agentHistoryDays
            if old.agentProviders != new.agentProviders || old.agentPassive != new.agentPassive { self.syncPassive() }
        }
    }

    public func adapter(_ provider: AgentProvider) -> (any AgentAdapter)? { adapters.first { $0.provider == provider } }

    public func start() {
        guard !running else { return }
        running = true
        let server = HookServer(path: Paths.socket.path) { [weak self] message, onHangup in
            Task { @MainActor in self?.receive(message, onHangup: onHangup) }
        }
        do { try server.start(); self.server = server; serverError = nil } catch {
            serverError = "Could not open the agents' local channel: \(error.localizedDescription)"
            Log.agents.error("Hook server: \(error.localizedDescription)")
        }
        // Hooks already installed start using this version's helper.
        if FileManager.default.fileExists(atPath: Paths.helper.path) { try? HelperInstaller.deploy() }
        syncPassive()
    }

    /// The server stays up with the widget off, because it also serves local automation.
    public func setAgentsEnabled(_ on: Bool) {
        agentsEnabled = on
        syncPassive()
        if !on { AgentProvider.allCases.forEach(store.removeAll) }
    }
    @ObservationIgnored private var agentsEnabled = false

    public func stop() {
        running = false
        visible?.cancel()
        server?.stop(); server = nil
        adapters.forEach { $0.stopPassive() }
        for item in store.pending { store.decide(item.id, .defer_) }
        store.saveHistory()
    }

    // MARK: Open tools and limits

    public private(set) var isFetchingUsage = false
    @ObservationIgnored private var lastFetch = Date.distantPast
    @ObservationIgnored private var visible: Task<Void, Never>?

    /// While the tab is visible, checks the processes; on opening, refreshes limits older than 3 minutes.
    public func setVisible(_ on: Bool) {
        visible?.cancel(); visible = nil
        guard on, running, agentsEnabled else { return }
        visible = Task { [weak self] in
            while !Task.isCancelled {
                let open = await Task.detached(priority: .utility) { ProcessTree.runningProviders() }.value
                guard let self, !Task.isCancelled else { return }
                self.store.setTools(self.adapters.filter { self.prefs.agentProviders.contains($0.provider.rawValue) }.compactMap {
                    let isOpen = open.contains($0.provider)
                    return isOpen || $0.installState != .toolMissing ? .init(provider: $0.provider, isRunning: isOpen) : nil
                })
                self.refreshUsage(olderThan: 180)
                try? await Task.sleep(for: .seconds(8), tolerance: .seconds(2))
            }
        }
    }
    public func refreshUsage(olderThan age: Double = 0) {
        guard prefs.agentUsage, running, agentsEnabled, !isFetchingUsage, -lastFetch.timeIntervalSinceNow > age else { return }
        isFetchingUsage = true; lastFetch = .now
        let wanted = adapters.filter { $0.capabilities.usage && prefs.agentProviders.contains($0.provider.rawValue) }
        let queries = wanted.map { adapter in
            Task { if let report = await adapter.fetchUsage() { store.setUsage(report, of: adapter.provider) } }
        }
        Task { [weak self] in
            for query in queries { await query.value }
            self?.isFetchingUsage = false
        }
    }

    private func syncPassive() {
        for adapter in adapters {
            let on = running && agentsEnabled && prefs.agentProviders.contains(adapter.provider.rawValue)
            if on, prefs.agentPassive {
                adapter.startPassive { [weak self] events in Task { @MainActor in events.forEach { self?.store.apply($0) } } }
            } else { adapter.stopPassive() }
            if !on { store.removeAll(of: adapter.provider) }
        }
    }

    private func receive(_ message: HookServer.Message, onHangup: (@escaping @Sendable () -> Void) -> Void) {
        let o = message.object, reply = message.reply
        if let control = o["ctl"] as? [String] { reply.send(onControl?(control) ?? "unavailable"); return }
        guard agentsEnabled, let provider = (o["provider"] as? String).flatMap(AgentProvider.init), store.isEnabled(provider),
              let adapter = adapter(provider), let payload = o["payload"] as? [String: Any] else { reply.send(""); return }
        let process = ProcessContext(pid: (o["pid"] as? NSNumber)?.int32Value, ancestors: (o["ancestors"] as? [NSNumber] ?? []).map(\.int32Value),
                                     tty: o["tty"] as? String, environment: o["env"] as? [String: String] ?? [:])
        let time = min((o["time"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) } ?? .now, .now)
        let envelope = HookEnvelope(provider: provider, time: time, process: process, payload: payload)
        adapter.events(from: envelope).forEach(store.apply)

        guard o["reply"] as? Bool == true, prefs.agentApprovals,
              let request = adapter.permission(from: envelope, deadline: .now.addingTimeInterval(prefs.agentApprovalTimeout)) else { reply.send(""); return }
        onHangup { [weak self] in Task { @MainActor in self?.store.withdraw(request.id) } }
        store.enqueue(request) { decision in reply.send(adapter.reply(to: decision)) }
    }

    // MARK: Installation — called only after explicit consent

    public func install(_ provider: AgentProvider) throws { defer { revision += 1 }; try adapter(provider)?.install() }
    public func uninstall(_ provider: AgentProvider) throws { defer { revision += 1 }; try adapter(provider)?.uninstall() }
    public func refresh() { revision += 1 }

    public var claudeStatusLine: InstallState { (adapter(.claude) as? ClaudeAdapter)?.statusLineState ?? .toolMissing }
    public func setClaudeStatusLine(_ on: Bool) throws { defer { revision += 1 }; try (adapter(.claude) as? ClaudeAdapter)?.setStatusLine(on) }
}
