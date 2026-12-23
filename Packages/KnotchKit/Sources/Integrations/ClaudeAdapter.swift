import Foundation
import KnotchCore
import AgentManager

/// Decision format shared by the `PermissionRequest` event (Claude Code and Codex).
nonisolated enum PermissionReply {
    static func json(_ decision: PermissionDecision) -> String {
        switch decision {
        case .allow: #"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}"#
        case .deny: #"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied by the user in Knotch."}}}"#
        case .defer_: ""
        }
    }
}

nonisolated enum ToolLocator {
    static var folders: [String] {
        let home = NSHomeDirectory()
        return ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "\(home)/.npm-global/bin", "\(home)/.bun/bin",
                       "\(home)/.volta/bin", "\(home)/.opencode/bin", "\(home)/.claude/local"]
    }
    static func find(_ names: [String]) -> URL? {
        for folder in folders { for name in names where FileManager.default.isExecutableFile(atPath: "\(folder)/\(name)") {
            return URL(filePath: "\(folder)/\(name)")
        } }
        return nil
    }
    static func exists(_ path: String) -> Bool { FileManager.default.fileExists(atPath: (path as NSString).expandingTildeInPath) }
}

/// Base for adapters whose configuration uses `{ matcher, hooks: [...] }` groups.
class GroupedHookAdapter {
    let file: URL
    let entries: [(event: String, group: OrderedJSON)]
    init(file: URL, entries: [(event: String, group: OrderedJSON)]) { self.file = file; self.entries = entries }

    var isToolPresent: Bool { true }
    var note: String? { nil }

    final var installState: InstallState {
        guard isToolPresent else { return .toolMissing }
        do { return GroupedHooks.state(of: try ConfigFile.read(file), entries: entries) } catch { return .blocked(error.localizedDescription) }
    }
    final func plan() -> InstallPlan {
        InstallPlan(file: file, addition: GroupedHooks.adding(entries, to: .object([])).serialized(), afterNote: note)
    }
    final func install() throws {
        try HelperInstaller.deploy()
        try ConfigFile.write(GroupedHooks.adding(entries, to: try ConfigFile.read(file)), to: file)
    }
    final func uninstall() throws {
        let current = try ConfigFile.read(file), cleaned = GroupedHooks.removing(from: current)
        if cleaned != current { try ConfigFile.write(cleaned, to: file) }
    }

    static func group(_ command: String, matcher: String? = nil, timeout: Int, async: Bool = false) -> OrderedJSON {
        var handler: [OrderedJSON.Member] = [.init(key: "type", value: .text("command")), .init(key: "command", value: .text(command)),
                                             .init(key: "timeout", value: .int(timeout))]
        if async { handler.append(.init(key: "async", value: .yes)) }
        var group: [OrderedJSON.Member] = []
        if let matcher { group.append(.init(key: "matcher", value: .text(matcher))) }
        group.append(.init(key: "hooks", value: .array([.object(handler)])))
        return .object(group)
    }
}

final class ClaudeAdapter: GroupedHookAdapter, AgentAdapter {
    let provider = AgentProvider.claude
    let capabilities = AgentCapabilities(
        liveActivity: true, waiting: true, approvals: true, usage: true,
        note: "Shows up without setup, with every step and the usage limits. To approve requests from Knotch, connect the hooks.")
    private var passive: ClaudePassive?

    init(home: URL = .homeDirectory) {
        let command = HelperInstaller.command(.claude)
        let background = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Notification"]
        var entries = background.map { ($0, Self.group(command, timeout: 10, async: true)) }
        // Synchronous: in short runs, completion must arrive before the session ends.
        for name in ["Stop", "StopFailure", "Interrupt"] { entries.append((name, Self.group(command, timeout: 5))) }
        entries.append(("SessionEnd", Self.group(command, timeout: 5)))
        entries.append(("PermissionRequest", Self.group(HelperInstaller.command(.claude, reply: true), timeout: 600)))
        super.init(file: home.appending(path: ".claude/settings.json"), entries: entries)
    }
    override var isToolPresent: Bool { ToolLocator.find(["claude"]) != nil || ToolLocator.exists("~/.claude") }
    override var note: String? { "Applies to new sessions. Sessions already open need a restart." }

    func events(from e: HookEnvelope) -> [AgentEvent] {
        guard let id = e.string("session_id") else { return [] }
        func event(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.claude, id, kind, time: e.time, cwd: e.string("cwd"), process: e.process) }
        if let limits = e.payload["rate_limits"] as? [String: Any], e.string("hook_event_name") == nil {
            var out = [event(.usage(Self.windows(limits)))]
            if let used = ((e.payload["context_window"] as? [String: Any])?["used_percentage"] as? NSNumber)?.doubleValue { out.append(event(.context(percent: used))) }
            return out
        }
        let tool = e.string("tool_name") ?? "", input = e.payload["tool_input"] as? [String: Any]
        switch e.string("hook_event_name") {
        case "SessionStart": return [event(.sessionStarted), event(.info(title: nil, model: e.string("model")))]
        case "UserPromptSubmit": return [event(.turnStarted)]
        case "PreToolUse":
            if tool == "AskUserQuestion" { return [event(.waiting(reason: "Has a question for you"))] }
            if tool == "ExitPlanMode" { return [event(.waiting(reason: "Plan ready for review"))] }
            let name = ToolSummary.name(tool)
            return [event(.toolStarted(name: e.string("agent_id") == nil ? name : "Subagent · \(name)", summary: ToolSummary.detail(input)))]
        case "PostToolUse": return [event(.toolFinished(failed: false))]
        case "PostToolUseFailure": return [event(.toolFinished(failed: true))]
        case "PermissionRequest": return [event(.waiting(reason: "Permission for \(ToolSummary.name(tool))"))]
        case "Notification":
            switch e.string("notification_type") {
            case "permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input":
                return [event(.waiting(reason: e.string("message").map { Redactor.clean($0) }))]
            default: return []
            }
        case "Stop":
            // Subagents still running: the turn is not really over.
            let running = Set(e.payload["background_types"] as? [String] ?? []).intersection(["subagent", "workflow", "teammate"])
            return [event(running.isEmpty ? .turnFinished : .toolStarted(name: "In the background", summary: nil))]
        case "StopFailure": return [event(.failed(message: Self.explain(e.string("error"))))]
        case "Interrupt": return [event(.interrupted)]
        case "SessionEnd": return [event(.sessionEnded)]
        default: return []
        }
    }

    static func explain(_ error: String?) -> String {
        switch error {
        case "rate_limit": "Usage limit reached"
        case "authentication_failed", "oauth_org_not_allowed": "Authentication failed"
        case "billing_error", "account_on_hold": "Billing problem on the account"
        case "server_error": "Server overloaded or unavailable"
        case "max_output_tokens": "The reply went over the maximum size"
        case "model_not_found": "Model not found"
        default: "The task stopped with an error"
        }
    }

    static func windows(_ limits: [String: Any]) -> [UsageWindow] {
        [("five_hour", "5 hours"), ("seven_day", "Weekly")].compactMap { key, label in
            guard let w = limits[key] as? [String: Any], let used = (w["used_percentage"] as? NSNumber)?.doubleValue else { return nil }
            return UsageWindow(label: label, usedPercent: used, resetsAt: (w["resets_at"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) })
        }
    }

    func permission(from e: HookEnvelope, deadline: Date) -> PermissionRequest? {
        guard e.string("hook_event_name") == "PermissionRequest", let id = e.string("session_id"), let tool = e.string("tool_name"),
              !["AskUserQuestion", "ExitPlanMode"].contains(tool) else { return nil } // these need an answer in the tool itself
        let input = e.payload["tool_input"]
        return PermissionRequest(provider: .claude, sessionID: id, tool: ToolSummary.name(tool), detail: ToolSummary.full(input),
                                 reason: (input as? [String: Any])?["description"] as? String, deadline: deadline)
    }
    func reply(to decision: PermissionDecision) -> String { PermissionReply.json(decision) }

    func startPassive(_ sink: @escaping @Sendable ([AgentEvent]) -> Void) {
        guard passive == nil else { return }
        passive = ClaudePassive(directory: URL.homeDirectory.appending(path: ".claude/sessions").realLocation,
                                projects: URL.homeDirectory.appending(path: ".claude/projects").realLocation, sink: sink)
    }
    func stopPassive() { passive?.stop(); passive = nil }
    func fetchUsage() async -> UsageReport? { await UsageQuery.claude() }

    // MARK: Status line (usage limits)

    private var statusCommand: OrderedJSON {
        .dict(["type": .text("command"), "command": .text(HelperInstaller.command(.claude).replacing("knotch-hook\" claude", with: "knotch-hook\" claude --statusline"))])
    }
    var statusLineState: InstallState {
        guard let root = try? ConfigFile.read(file) else { return .blocked("settings.json could not be read.") }
        guard let line = root["statusLine"], line != .literal("null") else { return .notInstalled }
        return GroupedHooks.isOurs(line) ? .installed : .blocked("You already have a status line of your own; Knotch does not replace it.")
    }
    func setStatusLine(_ on: Bool) throws {
        var root = try ConfigFile.read(file)
        switch statusLineState {
        case .notInstalled where on:
            try HelperInstaller.deploy()
            root["statusLine"] = statusCommand
        case .installed where !on: root["statusLine"] = nil
        case .blocked(let why): throw HookError.conflict(why)
        default: return
        }
        try ConfigFile.write(root, to: file)
    }
}

/// Watches the session records Claude Code keeps on disk. Reads only `<pid>.json`;
/// the `.key` files in the same folder are secrets and are never opened. Undocumented format: any
/// missing field makes the session be ignored.
nonisolated final class ClaudePassive: @unchecked Sendable {
    private struct Known: Equatable { var session: String; var status: String }
    private let queue = DispatchQueue(label: "app.knotch.claude", qos: .utility)
    private let directory: URL, projects: URL
    private var tails: [String: LineTail] = [:]
    private let sink: @Sendable ([AgentEvent]) -> Void
    private var watcher: DirectoryWatcher?
    private var known: [String: Known] = [:]

    init(directory: URL, projects: URL, sink: @escaping @Sendable ([AgentEvent]) -> Void) {
        self.directory = directory; self.projects = projects; self.sink = sink
        queue.async { [self] in
            scan()
            watcher = DirectoryWatcher(paths: [directory.path, projects.path], latency: 0.25, queue: queue) { [weak self] paths in
                guard let self else { return }
                if paths.contains(where: { $0.hasPrefix(self.directory.path) }) { self.scan() }
                for path in Set(paths) where path.hasSuffix(".jsonl") { self.readTranscript(path) }
            }
        }
    }
    func stop() { queue.sync { watcher?.stop(); watcher = nil } }

    /// Session steps, for anyone who has not connected the hooks. Only for sessions that are open and busy now.
    private func readTranscript(_ path: String) {
        let id = URL(filePath: path).deletingPathExtension().lastPathComponent
        guard known.values.contains(where: { $0.session == id && $0.status == "busy" }) else { return }
        let tail = tails[path] ?? LineTail(path: path)
        tails[path] = tail
        let events = tail.readNew().flatMap { ClaudeTranscript.events($0, session: id) }
        if !events.isEmpty { sink(events) }
    }
    private func openTranscript(_ session: String) {
        for folder in (try? FileManager.default.contentsOfDirectory(atPath: projects.path)) ?? [] {
            let path = projects.appending(path: "\(folder)/\(session).jsonl").path
            if FileManager.default.fileExists(atPath: path) { readTranscript(path); return }
        }
    }

    private func scan() {
        var opened: [String] = []
        let files = ((try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "json" }
        var events: [AgentEvent] = [], present: Set<String> = []
        for file in files {
            guard let data = try? Data(contentsOf: file), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let parsed = Self.parse(object), !parsed.cwd.hasPrefix(UsageQuery.folder.path) else { continue }
            let name = file.lastPathComponent
            present.insert(name)
            let previous = known[name], next = Known(session: parsed.session, status: parsed.status)
            events.append(contentsOf: parsed.info)
            guard previous != next else { continue }
            if let previous, previous.session != next.session { events.append(AgentEvent(.claude, previous.session, .sessionEnded, origin: .passive)) }
            known[name] = next
            if next.status == "busy" { opened.append(next.session) }
            events.append(parsed.event(wasBusy: previous?.session == next.session && previous?.status != "idle"))
        }
        for (name, gone) in known where !present.contains(name) {
            known[name] = nil
            events.append(AgentEvent(.claude, gone.session, .sessionEnded, origin: .passive))
        }
        if !events.isEmpty { sink(events) }
        opened.forEach(openTranscript)
    }

    struct Parsed {
        var session: String, status: String, cwd: String, time: Date, process: ProcessContext, title: String?, waitingFor: String?
        func make(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.claude, session, kind, time: time, origin: .passive, cwd: cwd, process: process) }
        static func reason(_ raw: String?) -> String {
            switch raw {
            case let r? where r.contains("permission"): "Needs your permission"
            case let r? where r.contains("input"): "Asked you a question"
            default: "Waiting for you"
            }
        }
        var info: [AgentEvent] { [make(.info(title: title, model: nil))] }
        func event(wasBusy: Bool) -> AgentEvent {
            switch status {
            case "idle": make(wasBusy ? .turnFinished : .sessionStarted)
            case "busy": make(.thinking)
            default: make(.waiting(reason: Self.reason(waitingFor)))
            }
        }
    }
    static func parse(_ o: [String: Any]) -> Parsed? {
        guard let session = o["sessionId"] as? String, let raw = o["status"] as? String, let cwd = o["cwd"] as? String,
              let pid = (o["pid"] as? NSNumber)?.int32Value, kill(pid, 0) == 0 || errno == EPERM else { return nil }
        // We only recognize known states; anything else counts as busy.
        let status = raw == "idle" ? "idle" : raw.contains("wait") || raw.contains("input") ? "waiting" : "busy"
        let stamp = (o["statusUpdatedAt"] as? NSNumber ?? o["updatedAt"] as? NSNumber)?.doubleValue
        return Parsed(session: session, status: status, cwd: cwd, time: stamp.map { Date(timeIntervalSince1970: $0 / 1000) } ?? .now,
                      process: ProcessContext(pid: pid), title: o["name"] as? String, waitingFor: o["waitingFor"] as? String)
    }
}
