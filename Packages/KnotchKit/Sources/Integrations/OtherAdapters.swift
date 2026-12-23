import Foundation
import KnotchCore
import AgentManager

/// Google Antigravity (app, CLI and IDE) — `~/.gemini/config/hooks.json`.
/// `PreToolUse` is left out on purpose: its reply takes part in the permission decision.
final class AntigravityAdapter: AgentAdapter {
    let provider = AgentProvider.antigravity
    let capabilities = AgentCapabilities(
        liveActivity: true, waiting: false, approvals: false, usage: true,
        note: "Shows up from the local logs. Antigravity does not report when it is waiting for approval. Limits come from the agy usage command.")
    private let file: URL, home: URL
    private var passive: AntigravityPassive?
    func startPassive(_ sink: @escaping @Sendable ([AgentEvent]) -> Void) { if passive == nil { passive = AntigravityPassive(home: home, sink: sink) } }
    func stopPassive() { passive?.stop(); passive = nil }
    func fetchUsage() async -> UsageReport? { await UsageQuery.antigravity() }
    init(home: URL = .homeDirectory) { self.home = home; file = home.appending(path: ".gemini/config/hooks.json") }

    private var definition: OrderedJSON {
        let handler = OrderedJSON.dict(["type": .text("command"), "command": .text(HelperInstaller.command(.antigravity)), "timeout": .int(5)])
        return .dict(["SessionStart": .array([handler]), "PreInvocation": .array([handler]),
                      "PostToolUse": .array([.dict(["matcher": .text("*"), "hooks": .array([handler])])]), "Stop": .array([handler])])
    }
    var installState: InstallState {
        guard ToolLocator.find(["agy"]) != nil || ToolLocator.exists("/Applications/Antigravity.app") else { return .toolMissing }
        do {
            guard let ours = try ConfigFile.read(file)["knotch"] else { return .notInstalled }
            return ours == definition ? .installed : .outdated
        } catch { return .blocked(error.localizedDescription) }
    }
    func plan() -> InstallPlan {
        InstallPlan(file: file, addition: OrderedJSON.dict(["knotch": definition]).serialized(), afterNote: "Check with /hooks in the Antigravity CLI. Applies to new conversations.")
    }
    func install() throws {
        try HelperInstaller.deploy()
        var root = try ConfigFile.read(file)
        root["knotch"] = definition
        try ConfigFile.write(root, to: file)
    }
    func uninstall() throws {
        var root = try ConfigFile.read(file)
        guard root["knotch"] != nil else { return }
        root["knotch"] = nil
        try ConfigFile.write(root, to: file)
    }
    func events(from e: HookEnvelope) -> [AgentEvent] {
        guard let id = e.string("rootConversationId") ?? e.string("conversationId") else { return [] }
        let isChild = e.string("conversationId").map { $0 != id } ?? false
        let cwd = e.string("cwd").flatMap { $0.isEmpty ? nil : $0 } ?? (e.payload["workspacePaths"] as? [String])?.first
        func event(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.antigravity, id, kind, time: e.time, cwd: cwd, process: e.process) }
        switch e.string("hookEventName") {
        case "SessionStart": return isChild ? [] : [event(.sessionStarted), event(.info(title: nil, model: e.string("modelName")))]
        case "PreInvocation": return [event(.thinking)]
        case "PostToolUse":
            let call = e.payload["toolCall"] as? [String: Any]
            return [event(.toolStarted(name: ToolSummary.name(call?["name"] as? String ?? "Tool"), summary: ToolSummary.detail(call?["args"] as? [String: Any])))]
        case "Stop":
            if isChild { return [] }
            switch e.string("terminationReason") {
            case "ERROR": return [event(.failed(message: Redactor.clean(e.string("error").flatMap { $0.isEmpty ? nil : $0 } ?? "The task stopped with an error")))]
            case "USER_CANCELED": return [event(.interrupted)]
            default: return [event(e.payload["fullyIdle"] as? Bool == false ? .toolStarted(name: "In the background", summary: nil) : .turnFinished)]
            }
        default: return []
        }
    }
}

/// Cursor — `~/.cursor/hooks.json`. Uses only events that do not block the agent.
final class CursorAdapter: AgentAdapter {
    let provider = AgentProvider.cursor
    let capabilities = AgentCapabilities(
        liveActivity: true, waiting: false, approvals: false, usage: false,
        note: "Cursor's hooks report neither when it is waiting for you nor the plan's usage.")
    private let file: URL
    private let entries: [(event: String, group: OrderedJSON)]
    init(home: URL = .homeDirectory) {
        file = home.appending(path: ".cursor/hooks.json")
        let handler = OrderedJSON.dict(["command": .text(HelperInstaller.command(.cursor)), "timeout": .int(5)])
        entries = ["sessionStart", "afterAgentThought", "postToolUse", "postToolUseFailure", "stop", "sessionEnd"].map { ($0, handler) }
    }
    private func merged(_ root: OrderedJSON) -> OrderedJSON {
        var root = root
        if root["version"] == nil { root["version"] = .int(1) }
        return GroupedHooks.adding(entries, to: root)
    }
    var installState: InstallState {
        guard ToolLocator.exists("/Applications/Cursor.app") || ToolLocator.exists("~/.cursor") || ToolLocator.find(["cursor", "cursor-agent"]) != nil else { return .toolMissing }
        do { return GroupedHooks.state(of: try ConfigFile.read(file), entries: entries) } catch { return .blocked(error.localizedDescription) }
    }
    func plan() -> InstallPlan { InstallPlan(file: file, addition: merged(.object([])).serialized(), afterNote: "Cursor reloads the hooks when reopened.") }
    func install() throws { try HelperInstaller.deploy(); try ConfigFile.write(merged(try ConfigFile.read(file)), to: file) }
    func uninstall() throws {
        let current = try ConfigFile.read(file), cleaned = GroupedHooks.removing(from: current)
        if cleaned != current { try ConfigFile.write(cleaned, to: file) }
    }
    func events(from e: HookEnvelope) -> [AgentEvent] {
        guard let id = e.string("conversation_id") ?? e.string("session_id") else { return [] }
        let cwd = (e.payload["workspace_roots"] as? [String])?.first ?? e.string("cwd")
        func event(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.cursor, id, kind, time: e.time, cwd: cwd, process: e.process) }
        switch e.string("hook_event_name") {
        case "sessionStart": return [event(.sessionStarted), event(.info(title: nil, model: e.string("model_id") ?? e.string("model")))]
        case "afterAgentThought": return [event(.thinking)]
        case "postToolUse", "postToolUseFailure":
            return [event(.toolStarted(name: ToolSummary.name(e.string("tool_name") ?? "Tool"), summary: ToolSummary.detail(e.payload["tool_input"] as? [String: Any])))]
        case "stop":
            switch e.string("status") {
            case "error": return [event(.failed(message: "The task stopped with an error"))]
            case "aborted": return [event(.interrupted)]
            default: return [event(.turnFinished)]
            }
        case "sessionEnd": return [event(.sessionEnded)]
        default: return []
        }
    }
}

/// Gemini CLI — `~/.gemini/settings.json`.
final class GeminiAdapter: GroupedHookAdapter, AgentAdapter {
    let provider = AgentProvider.gemini
    let capabilities = AgentCapabilities(
        liveActivity: true, waiting: true, approvals: false, usage: false,
        note: "Tells you when it asks for permission, but the answer can only be given in the terminal. Usage is not published locally.")
    init(home: URL = .homeDirectory) {
        let events = ["SessionStart", "BeforeAgent", "BeforeTool", "AfterTool", "AfterAgent", "Notification", "SessionEnd"]
        super.init(file: home.appending(path: ".gemini/settings.json"),
                   entries: events.map { ($0, Self.group(HelperInstaller.command(.gemini), timeout: 3000)) }) // milliseconds
    }
    override var isToolPresent: Bool { ToolLocator.find(["gemini"]) != nil }
    func events(from e: HookEnvelope) -> [AgentEvent] {
        guard let id = e.string("session_id") else { return [] }
        func event(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.gemini, id, kind, time: e.time, cwd: e.string("cwd"), process: e.process) }
        switch e.string("hook_event_name") {
        case "SessionStart": return [event(.sessionStarted)]
        case "BeforeAgent": return [event(.turnStarted)]
        case "BeforeTool": return [event(.toolStarted(name: ToolSummary.name(e.string("tool_name") ?? "Tool"), summary: ToolSummary.detail(e.payload["tool_input"] as? [String: Any])))]
        case "AfterTool": return [event(.toolFinished(failed: false))]
        case "AfterAgent": return [event(.turnFinished)]
        case "Notification": return e.string("notification_type") == "ToolPermission" ? [event(.waiting(reason: e.string("message").map { Redactor.clean($0) }))] : []
        case "SessionEnd": return [event(.sessionEnded)]
        default: return []
        }
    }
}

/// OpenCode 2.x — local plugin in `~/.config/opencode/plugins/knotch.js`, using `ctx.event` and `ctx.permission`.
final class OpenCodeAdapter: AgentAdapter {
    let provider = AgentProvider.opencode
    let capabilities = AgentCapabilities(
        liveActivity: true, waiting: true, approvals: true, usage: true,
        note: "Shows up from the local database (OpenCode 2.x); waiting and approval need the plugin. OpenCode has no limit of its own, so usage shows today's tokens and cost.")
    private let file: URL, database: URL
    private var passive: OpenCodePassive?
    func startPassive(_ sink: @escaping @Sendable ([AgentEvent]) -> Void) { if passive == nil { passive = OpenCodePassive(database: database, sink: sink) } }
    func stopPassive() { passive?.stop(); passive = nil }
    func fetchUsage() async -> UsageReport? { let database = database; return await Task.detached { UsageQuery.openCode(database) }.value }
    init(home: URL = .homeDirectory) {
        database = home.appending(path: ".local/share/opencode/opencode.db").realLocation
        file = home.appending(path: ".config/opencode/plugins/knotch.js")
    }

    var installState: InstallState {
        guard ToolLocator.find(["opencode"]) != nil || ToolLocator.exists("/Applications/OpenCode.app") else { return .toolMissing }
        guard let current = try? String(contentsOf: file, encoding: .utf8) else { return .notInstalled }
        return current == Self.plugin ? .installed : .outdated
    }
    func plan() -> InstallPlan { InstallPlan(file: file, addition: Self.plugin, afterNote: "OpenCode reloads plugins on its own; if it does not show up, restart it.") }
    func install() throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(Self.plugin.utf8).write(to: file, options: .atomic)
    }
    func uninstall() throws {
        guard let current = try? String(contentsOf: file, encoding: .utf8) else { return }
        guard current.contains("app.knotch.bridge") else { throw HookError.conflict("knotch.js was not created by Knotch and was kept.") }
        try FileManager.default.removeItem(at: file)
    }

    func events(from e: HookEnvelope) -> [AgentEvent] {
        guard let id = e.string("session_id") else { return [] }
        func event(_ kind: AgentEvent.Kind) -> AgentEvent { AgentEvent(.opencode, id, kind, time: e.time, cwd: e.string("cwd"), process: e.process) }
        switch e.string("hook_event_name") {
        case "session.created": return [event(.sessionStarted)]
        case "session.execution.started": return [event(.turnStarted)]
        case "session.tool.called": return [event(.toolStarted(name: ToolSummary.name(e.string("tool_name") ?? "Tool"), summary: ToolSummary.detail(e.payload["tool_input"] as? [String: Any])))]
        case "session.tool.success": return [event(.toolFinished(failed: false))]
        case "session.tool.failed": return [event(.toolFinished(failed: true))]
        case "session.execution.succeeded": return [event(.turnFinished)]
        case "session.execution.failed": return [event(.failed(message: Redactor.clean(e.string("error") ?? "The task stopped with an error")))]
        case "session.execution.interrupted": return [event(.interrupted)]
        case "session.deleted": return [event(.sessionEnded)]
        case "permission.asked": return [event(.waiting(reason: "Permission for \(e.string("tool_name").map(ToolSummary.name) ?? "an action")"))]
        case "permission.replied", "form.replied", "form.cancelled": return [event(.thinking)]
        case "form.created": return [event(.waiting(reason: "Has a question for you"))]
        default: return []
        }
    }
    func permission(from e: HookEnvelope, deadline: Date) -> PermissionRequest? {
        guard e.string("hook_event_name") == "permission.asked", let id = e.string("session_id") else { return nil }
        let detail = (e.payload["resources"] as? [String])?.joined(separator: "\n") ?? ""
        guard !detail.isEmpty else { return nil } // without knowing what would be authorized, the decision stays in OpenCode
        return PermissionRequest(provider: .opencode, sessionID: id, tool: ToolSummary.name(e.string("tool_name") ?? "Action"), detail: detail, deadline: deadline)
    }
    func reply(to decision: PermissionDecision) -> String {
        switch decision { case .allow: "once"; case .deny: "reject"; case .defer_: "" }
    }

    static let plugin = #"""
    // app.knotch.bridge v1 — created by Knotch. It can be removed in Knotch > Settings > AI Agents.
    // Sends session state to Knotch over a local socket. Never sends prompts, replies or tool output.
    import net from "node:net"
    import os from "node:os"
    import path from "node:path"

    const SOCKET = path.join(os.homedir(), ".knotch", "knotch.sock")
    const TYPES = [
      "session.created", "session.deleted", "session.execution.started", "session.execution.succeeded",
      "session.execution.failed", "session.execution.interrupted", "session.tool.called", "session.tool.success",
      "session.tool.failed", "permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled",
    ]

    function send(payload, reply) {
      return new Promise((resolve) => {
        let output = ""
        const socket = net.createConnection(SOCKET)
        socket.on("connect", () => {
          socket.write(JSON.stringify({ v: 1, provider: "opencode", time: Date.now() / 1000, reply, pid: process.pid, ancestors: [process.pid], env: {}, payload }) + "\n")
          if (!reply) socket.end()
        })
        socket.on("data", (chunk) => { output += chunk })
        socket.on("error", () => resolve(""))
        socket.on("close", () => resolve(output))
      })
    }

    const brief = (value) => {
      const out = {}
      for (const key of ["command", "description", "filePath", "file_path", "path", "pattern", "query", "url"])
        if (typeof value?.[key] === "string") out[key] = value[key].slice(0, 400)
      return out
    }

    export default {
      id: "app.knotch.bridge",
      setup(ctx) {
        const controller = new AbortController()
        const directories = new Map()
        const directoryOf = async (sessionID) => {
          if (!directories.has(sessionID)) {
            const session = await ctx.session.get({ sessionID }).catch(() => undefined)
            const info = session?.data ?? session
            directories.set(sessionID, info?.location?.directory ?? info?.directory ?? null)
          }
          return directories.get(sessionID)
        }
        const handle = async (event) => {
          const data = event.data ?? event.properties ?? {}
          const sessionID = data.sessionID ?? data.form?.sessionID ?? data.info?.id
          if (!sessionID) return
          const cwd = event.type === "session.deleted" ? directories.get(sessionID) : await directoryOf(sessionID)
          // Each open folder loads its own copy of the plugin; only the one that owns the session speaks for it.
          if (cwd && cwd !== ctx.location.directory) return
          const payload = {
            hook_event_name: event.type, session_id: sessionID, cwd: cwd ?? ctx.location.directory,
            tool_name: data.tool ?? data.name ?? data.action, tool_input: brief(data.input), resources: data.resources,
            error: typeof data.error?.message === "string" ? data.error.message.slice(0, 300) : undefined,
          }
          if (event.type !== "permission.asked") return void send(payload, false)
          const decision = await send(payload, true)
          if (decision === "once" || decision === "reject")
            await ctx.permission.reply({ sessionID, requestID: data.id, decision }).catch(() => {})
        }
        void (async () => {
          try {
            for await (const event of ctx.event.subscribe({ types: TYPES, signal: controller.signal })) void handle(event).catch(() => {})
          } catch {}
        })()
        return () => controller.abort()
      },
    }

    """#
}
