import Foundation
import KnotchCore
import AgentManager

final class CodexAdapter: GroupedHookAdapter, AgentAdapter {
    let provider = AgentProvider.codex
    let capabilities = AgentCapabilities(
        liveActivity: true, waiting: true, approvals: true, usage: true,
        note: "The CLI and desktop app show up without setup, from the local logs. Approval requests only appear with the hooks.")
    private var passive: CodexPassive?
    private let home: URL

    init(home: URL? = nil) {
        let root = home ?? ProcessInfo.processInfo.environment["CODEX_HOME"].map { URL(filePath: $0) } ?? .homeDirectory.appending(path: ".codex")
        self.home = root
        let command = HelperInstaller.command(.codex)
        var entries = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"].map { ($0, Self.group(command, timeout: 10, async: true)) }
        entries.append(("Stop", Self.group(command, timeout: 5)))
        entries.append(("Interrupt", Self.group(command, timeout: 3)))
        entries.append(("SessionEnd", Self.group(command, timeout: 3)))
        entries.append(("PermissionRequest", Self.group(HelperInstaller.command(.codex, reply: true), timeout: 600)))
        super.init(file: root.appending(path: "hooks.json"), entries: entries)
    }
    override var isToolPresent: Bool { ToolLocator.find(["codex"]) != nil || FileManager.default.fileExists(atPath: home.path) }
    override var note: String? { "Codex only runs hooks you have reviewed: open the Codex CLI, type /hooks and trust Knotch's entries." }

    func events(from e: HookEnvelope) -> [AgentEvent] {
        guard let id = e.string("session_id") else { return [] }
        func event(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.codex, id, kind, time: e.time, cwd: e.string("cwd"), process: e.process) }
        let tool = e.string("tool_name") ?? ""
        switch e.string("hook_event_name") {
        case "SessionStart": return [event(.sessionStarted), event(.info(title: nil, model: e.string("model")))]
        case "UserPromptSubmit": return [event(.turnStarted)]
        case "PreToolUse": return [event(.toolStarted(name: ToolSummary.name(tool), summary: ToolSummary.detail(e.payload["tool_input"] as? [String: Any])))]
        case "PostToolUse": return [event(.toolFinished(failed: false))]
        case "PermissionRequest": return [event(.waiting(reason: "Permission for \(ToolSummary.name(tool))"))]
        case "Stop": return [event(.turnFinished)]
        case "Interrupt": return [event(.interrupted)]
        case "SessionEnd": return [event(.sessionEnded)]
        default: return []
        }
    }
    func permission(from e: HookEnvelope, deadline: Date) -> PermissionRequest? {
        guard e.string("hook_event_name") == "PermissionRequest", let id = e.string("session_id"), let tool = e.string("tool_name") else { return nil }
        let input = e.payload["tool_input"]
        return PermissionRequest(provider: .codex, sessionID: id, tool: ToolSummary.name(tool), detail: ToolSummary.full(input),
                                 reason: (input as? [String: Any])?["description"] as? String, deadline: deadline)
    }
    func reply(to decision: PermissionDecision) -> String { PermissionReply.json(decision) }

    func startPassive(_ sink: @escaping @Sendable ([AgentEvent]) -> Void) {
        guard passive == nil else { return }
        passive = CodexPassive(directory: home.appending(path: "sessions").realLocation, sink: sink)
    }
    func stopPassive() { passive?.stop(); passive = nil }
    func fetchUsage() async -> UsageReport? { await UsageQuery.codex() }
}

/// Interprets the log lines (`rollout-*.jsonl`). The format is not a stable Codex interface,
/// so only known types are read and conversation text is dropped without being interpreted.
nonisolated enum CodexRollout {
    struct Meta { var id: String; var cwd: String?; var isSubagent: Bool; var originator: String?; var pid: Int32? }

    static func meta(_ line: Data) -> Meta? {
        guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], o["type"] as? String == "session_meta",
              let p = o["payload"] as? [String: Any], let id = p["id"] as? String ?? p["session_id"] as? String else { return nil }
        return Meta(id: id, cwd: p["cwd"] as? String, isSubagent: p["source"] is [String: Any], originator: p["originator"] as? String)
    }

    static func events(_ line: Data, meta: Meta) -> [AgentEvent] {
        // Cheap triage on the header: avoids decoding long messages and output.
        let head = String(decoding: line.prefix(260), as: UTF8.self)
        guard head.contains("\"event_msg\"") || head.contains("_call\"") else { return [] }
        guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let p = o["payload"] as? [String: Any],
              let type = p["type"] as? String else { return [] }
        let time = (o["timestamp"] as? String).flatMap { try? Date($0, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) } ?? .now
        func event(_ kind: AgentEvent.Kind) -> AgentEvent {
            AgentEvent(.codex, meta.id, kind, time: time, origin: .passive, cwd: meta.cwd,
                       process: ProcessContext(pid: meta.pid, environment: meta.originator.map { ["originator": $0] } ?? [:]))
        }
        switch type {
        case "task_started", "turn_started": return [event(.turnStarted)]
        case "task_complete", "turn_complete": return [event(.turnFinished)]
        case "turn_aborted": return [event(.interrupted)]
        case "error": return [event(.failed(message: Redactor.clean(p["message"] as? String ?? "The task stopped with an error")))]
        case "function_call", "custom_tool_call", "local_shell_call":
            let name = p["name"] as? String ?? "shell"
            let arguments = (p["arguments"] as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
            return [event(.toolStarted(name: ToolSummary.name(name), summary: ToolSummary.detail(arguments)))]
        case "token_count":
            var out: [AgentEvent] = []
            if let limits = p["rate_limits"] as? [String: Any], (limits["limit_id"] as? String ?? "codex") == "codex" {
                let windows = ["primary", "secondary"].compactMap { key -> UsageWindow? in
                    guard let w = limits[key] as? [String: Any], let used = (w["used_percent"] as? NSNumber)?.doubleValue else { return nil }
                    let minutes = (w["window_minutes"] as? NSNumber)?.intValue ?? 0
                    let reset = (w["resets_at"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) }
                    // Window already reset: the old number no longer applies.
                    if let reset, reset < .now { return nil }
                    return UsageWindow(label: UsageWindow.label(minutes: minutes), usedPercent: used, resetsAt: reset)
                }
                if !windows.isEmpty { out.append(event(.usage(windows))) }
            }
            if let info = p["info"] as? [String: Any], let size = (info["model_context_window"] as? NSNumber)?.doubleValue, size > 0,
               let total = ((info["last_token_usage"] as? [String: Any])?["total_tokens"] as? NSNumber)?.doubleValue {
                out.append(event(.context(percent: min(100, total / size * 100))))
            }
            return out
        default: return []
        }
    }
}

nonisolated final class CodexPassive: @unchecked Sendable {
    private final class Tail { var lines: LineTail?; var meta: CodexRollout.Meta?; var ignored = false }
    private let queue = DispatchQueue(label: "app.knotch.codex", qos: .utility)
    private let directory: URL
    private let sink: @Sendable ([AgentEvent]) -> Void
    private var watcher: DirectoryWatcher?
    private var files: FileWatcher?
    private var tails: [String: Tail] = [:]
    /// Once the initial read is done, everything that arrives is new activity.
    private var primed = false

    init(directory: URL, sink: @escaping @Sendable ([AgentEvent]) -> Void) {
        self.directory = directory; self.sink = sink
        queue.async { [self] in
            files = FileWatcher(queue: queue) { [weak self] in self?.read($0) }
            initialScan()
            primed = true
            watcher = DirectoryWatcher(paths: [directory.path], latency: 0.4, queue: queue) { [weak self] paths in
                for path in Set(paths) where path.hasSuffix(".jsonl") { self?.read(path) }
            }
        }
    }
    func stop() { queue.sync { watcher?.stop(); watcher = nil; files?.stop(); files = nil } }

    private func initialScan() {
        guard let all = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        var files: [(String, Date)] = []
        for case let url as URL in all where url.pathExtension == "jsonl" {
            if let date = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate { files.append((url.path, date)) }
        }
        files.sort { $0.1 > $1.1 }
        // An older session can be resumed at any time.
        for file in files.prefix(40) { self.files?.watch(file.0) }
        // The latest session carries the current limits even when it is stopped.
        for (index, file) in files.prefix(12).enumerated() where index == 0 || file.1.timeIntervalSinceNow > -3600 { read(file.0) }
    }

    private func read(_ path: String) {
        let tail = tails[path] ?? Tail()
        tails[path] = tail
        if !tail.ignored { files?.watch(path) }
        guard !tail.ignored, let handle = FileHandle(forReadingAtPath: path) else { return }
        defer { try? handle.close() }
        let size = (try? handle.seekToEnd()) ?? 0
        if tail.meta == nil {
            try? handle.seek(toOffset: 0)
            var first = Data()
            while first.count < 2_000_000, let chunk = try? handle.read(upToCount: 65536), !chunk.isEmpty {
                first.append(chunk)
                if chunk.contains(0x0A) { break }
            }
            guard let end = first.firstIndex(of: 0x0A), let meta = CodexRollout.meta(first[..<end]) else { return }
            if meta.isSubagent { tail.ignored = true; files?.unwatch(path); return } // subagents already show up in the main session
            tail.meta = meta
            // Codex keeps the log open while the session lives. With no owner, an unfinished turn was interrupted.
            tail.meta?.pid = ProcessTree.holders(of: path).first
            tail.lines = size > 400_000 ? LineTail(path: path) : LineTail(path: path, offset: UInt64(end + 1))
        }
        guard let meta = tail.meta, let lines = tail.lines else { return }
        var events = lines.readNew(limit: 400_000).flatMap { CodexRollout.events($0, meta: meta) }
        if !events.isEmpty, !primed, meta.pid == nil {
            events = events.filter { if case .usage = $0.kind { true } else { false } }
        }
        if !events.isEmpty { sink(events) }
    }
}
