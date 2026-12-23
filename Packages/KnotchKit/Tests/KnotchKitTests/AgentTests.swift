import Testing
import Foundation
import os
import KnotchCore
@testable import AgentManager
@testable import Integrations

private func session(_ events: [AgentEvent]) -> AgentSession {
    var s = AgentSession(provider: .claude, sessionID: "s", lastEventAt: .distantPast)
    events.forEach { AgentReducer.apply($0, to: &s) }
    return s
}
private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private func e(_ kind: AgentEvent.Kind, _ t: Double, _ origin: AgentEvent.Origin = .hook) -> AgentEvent { AgentEvent(.claude, "s", kind, time: t0 + t, origin: origin, cwd: "/tmp/project") }

@Suite struct ReducerTests {
    @Test func fullTurn() {
        #expect(session([e(.turnStarted, 0)]).status == .processing)
        let working = session([e(.turnStarted, 0), e(.toolStarted(name: "Terminal", summary: "make"), 1)])
        #expect(working.status == .working && working.activity == "Terminal · make" && working.project == "project")
        #expect(session([e(.turnStarted, 0), e(.waiting(reason: "x"), 2)]).status == .waiting)
        let done = session([e(.turnStarted, 0), e(.toolStarted(name: "a", summary: nil), 1), e(.turnFinished, 9)])
        #expect(done.status == .done && done.elapsed() == 9)
        #expect(session([e(.turnStarted, 0), e(.failed(message: "m"), 3)]).status == .error)
    }
    @Test func lateEventsDoNotRevertState() {
        #expect(session([e(.turnStarted, 0), e(.turnFinished, 5), e(.toolFinished(failed: false), 4)]).status == .done)
        #expect(session([e(.turnStarted, 0), e(.failed(message: "m"), 3), e(.turnFinished, 4)]).status == .error)
    }
    @Test func hooksOutrankPassive() {
        #expect(session([e(.turnStarted, 0), e(.turnFinished, 2, .passive)]).status == .processing)
        #expect(session([e(.thinking, 0, .passive), e(.turnFinished, 2, .passive)]).status == .done)
    }
}

@Suite struct AdapterTests {
    private func envelope(_ p: AgentProvider, _ payload: [String: Any]) -> HookEnvelope { HookEnvelope(provider: p, time: t0, process: ProcessContext(), payload: payload) }
    private func kinds(_ a: any AgentAdapter, _ payload: [String: Any]) -> [AgentEvent.Kind] { a.events(from: envelope(a.provider, payload)).map(\.kind) }
    private func home() -> URL { FileManager.default.temporaryDirectory.appending(path: "knotch-\(UUID())") }

    @Test func claudeEvents() {
        let a = ClaudeAdapter(home: home()), base: [String: Any] = ["session_id": "s", "cwd": "/tmp"]
        func k(_ extra: [String: Any]) -> [AgentEvent.Kind] { kinds(a, base.merging(extra) { $1 }) }
        #expect(k(["hook_event_name": "UserPromptSubmit"]) == [.turnStarted])
        #expect(k(["hook_event_name": "PreToolUse", "tool_name": "Edit", "tool_input": ["file_path": "/a/b.swift"]]) == [.toolStarted(name: "Editing", summary: "b.swift")])
        #expect(k(["hook_event_name": "Stop"]) == [.turnFinished])
        #expect(k(["hook_event_name": "Stop", "background_types": ["subagent"]]) == [.toolStarted(name: "In the background", summary: nil)])
        #expect(k(["hook_event_name": "Notification", "notification_type": "idle_prompt"]).isEmpty)
        #expect(k(["hook_event_name": "EventoNovo"]).isEmpty)
        #expect(kinds(a, ["hook_event_name": "Stop"]).isEmpty)
        #expect(k(["rate_limits": ["five_hour": ["used_percentage": 42, "resets_at": 1_800_000_100]]]) ==
                [.usage([UsageWindow(label: "5 hours", usedPercent: 42, resetsAt: Date(timeIntervalSince1970: 1_800_000_100))])])
    }

    @Test func permissionRepliesFollowContract() throws {
        for a in [ClaudeAdapter(home: home()), CodexAdapter(home: home())] as [any AgentAdapter] {
            let request = try #require(a.permission(from: envelope(a.provider, ["session_id": "s", "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": ["command": "rm -rf build"]]), deadline: t0))
            #expect(request.detail == "rm -rf build" && request.tool == "Terminal")
            let o = try #require(try JSONSerialization.jsonObject(with: Data(a.reply(to: .allow).utf8)) as? [String: Any])
            let out = try #require(o["hookSpecificOutput"] as? [String: Any])
            #expect(out["hookEventName"] as? String == "PermissionRequest")
            #expect((out["decision"] as? [String: Any])?["behavior"] as? String == "allow")
            #expect(a.reply(to: .deny).contains("deny"))
            #expect(a.reply(to: .defer_).isEmpty)
        }
    }

    @Test func everyAdapterIgnoresGarbage() {
        for a in [ClaudeAdapter(home: home()), CodexAdapter(home: home()), AntigravityAdapter(home: home()), OpenCodeAdapter(home: home()), CursorAdapter(home: home()), GeminiAdapter(home: home())] as [any AgentAdapter] {
            #expect(kinds(a, [:]).isEmpty && kinds(a, ["session_id": 3, "hook_event_name": ["x"]]).isEmpty)
            #expect(a.installState != .installed)
            #expect(!a.plan().addition.isEmpty)
        }
    }

    @Test func codexRollout() throws {
        let meta = try #require(CodexRollout.meta(Data(#"{"type":"session_meta","payload":{"id":"abc","cwd":"/tmp/x","source":"vscode"}}"#.utf8)))
        #expect(meta.id == "abc" && !meta.isSubagent)
        func k(_ s: String) -> [AgentEvent.Kind] { CodexRollout.events(Data(s.utf8), meta: meta).map(\.kind) }
        #expect(k(#"{"timestamp":"2026-12-22T10:00:00.000Z","type":"event_msg","payload":{"type":"task_started"}}"#) == [.turnStarted])
        #expect(k(#"{"timestamp":"2026-12-22T10:00:00.000Z","type":"event_msg","payload":{"type":"task_complete"}}"#) == [.turnFinished])
        #expect(k(#"{"type":"event_msg","payload":{"type":"agent_message","message":"secret"}}"#).isEmpty)
        let usage = k(#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":12.5,"window_minutes":300,"resets_at":4000000000}}}}"#)
        #expect(usage == [.usage([UsageWindow(label: "5 hours", usedPercent: 12.5, resetsAt: Date(timeIntervalSince1970: 4_000_000_000))])])
        #expect(k(#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":90,"window_minutes":300,"resets_at":1}}}}"#).isEmpty)
    }

    @Test func redactsSecrets() {
        for s in ["curl -H 'Authorization: Bearer abcdef1234567890'", "export OPENAI_API_KEY=sk-abcdefghijklmnop", "ghp_abcdefghijklmnopqrstuvwxyz01", "psql postgres://u:hunter22@host/db", "PASSWORD='my password'"] {
            let c = Redactor.clean(s, limit: 400)
            #expect(c.contains("•••") && !c.contains("hunter22") && !c.contains("my password") && !c.contains("abcdefghij") && !c.contains("abcdef123"))
        }
        #expect(Redactor.clean("git status") == "git status")
        // Text cut in the middle of a secret must not leak, and huge commands must be cheap.
        #expect(!Redactor.clean("password=\"" + String(repeating: "abc ", count: 5000) + "\"").contains("abc"))
        let start = ContinuousClock.now
        for _ in 0..<20 { _ = Redactor.clean("python3 - " + String(repeating: "valor = token_x + 1\n", count: 20_000)) }
        #expect(ContinuousClock.now - start < .seconds(1))
    }

    @Test func dueRequestsNeverAutoApprove() {
        let store = AgentStore(historyURL: nil); var answers: [PermissionDecision] = []
        store.enqueue(PermissionRequest(provider: .claude, sessionID: "s", tool: "Terminal", detail: "x", deadline: .now.addingTimeInterval(60))) { answers.append($0) }
        #expect(answers.isEmpty && store.pending.count == 1)
        let id = store.pending[0].id
        store.decide(id, .defer_); store.decide(id, .allow)
        #expect(answers == [.defer_] && store.pending.isEmpty)
    }
}

/// Formats copied from the tools' real structure, with made-up values.
@Suite struct LocalLogTests {
    @Test func claudeStepsComeFromTranscript() {
        let call = #"{"type":"assistant","timestamp":"2026-12-22T10:00:00.123Z","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}}"#
        #expect(ClaudeTranscript.events(Data(call.utf8), session: "s").map(\.kind) == [.toolStarted(name: "Terminal", summary: "npm test")])
        let secret = #"{"type":"credential","credential":"x \"type\":\"tool_use\"","provider":"p"}"#
        #expect(ClaudeTranscript.events(Data(secret.utf8), session: "s").isEmpty)
    }
    @Test func tailSkipsHugeLinesAndResumes() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "tail-\(UUID()).jsonl"); defer { try? FileManager.default.removeItem(at: url) }
        try Data("a\nb".utf8).write(to: url)
        let tail = LineTail(path: url.path); #expect(tail.readNew() == [Data("a".utf8)])
        let handle = try FileHandle(forWritingTo: url); defer { try? handle.close() }
        try handle.seekToEnd(); try handle.write(contentsOf: Data("c\n".utf8) + Data(repeating: 0x78, count: 900_000)); #expect(tail.readNew() == [Data("bc".utf8)])
        try handle.write(contentsOf: Data("xx\nd\n".utf8)); #expect(tail.readNew() == [Data("d".utf8)])
        try handle.write(contentsOf: Data(repeating: 0x79, count: 5_000_000) + Data("\ne\n".utf8)); #expect(tail.readNew() == [Data("e".utf8)])
    }
    @Test func antigravityTranscript() {
        func kind(_ s: String) -> AgentEvent.Kind? { AntigravityTranscript.event(Data(s.utf8))?.kind }
        #expect(kind(#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-22T10:00:00Z","content":"","tool_calls":[{"name":"read_file","args":{"Path":"/a/b.txt"}}]}"#) == .toolStarted(name: "Reading", summary: "b.txt"))
        #expect(kind(#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-22T10:00:00Z","content":"ok"}"#) == .turnFinished)
        #expect(kind(#"{"type":"USER_INPUT","created_at":"2026-12-22T10:00:00Z"}"#) == .turnStarted)
    }
    @Test func usageReports() {
        let claude = UsageQuery.parseClaude(Data(#"{"type":"assistant","usage_report":{"rate_limits":{"limits":[{"kind":"session","group":"session","percent":36,"resets_at":"2026-12-23T01:30:00+00:00"},{"kind":"weekly_all","group":"weekly","percent":30}]}}}"#.utf8))
        #expect(claude?.windows.map(\.id) == ["5 hours", "Weekly"] && claude?.windows[0].usedPercent == 36 && claude?.windows[0].resetsAt != nil)
        let agy = UsageQuery.parseAntigravity(Data(#"{"command":{"data":{"groups":[{"name":"G","buckets":[{"window":"weekly","remaining_fraction":0.75}]}]}}}"#.utf8))
        #expect(agy?.windows == [UsageWindow(label: "Weekly", group: "G", usedPercent: 25, resetsAt: nil)])
        let codex = UsageQuery.parseCodex(Data(#"{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":64,"windowDurationMins":10080,"resetsAt":1798322327},"secondary":null}}}"#.utf8))
        #expect(codex?.windows.first?.label == "Weekly" && codex?.windows.count == 1)
        #expect(UsageQuery.parseClaude(Data("error".utf8)) == nil)
    }
    @Test func providersFromExecutables() {
        #expect(ProcessTree.provider(ofExecutable: "/Users/a/.local/share/claude/versions/2.1.3") == .claude)
        #expect(ProcessTree.provider(ofExecutable: "/Applications/Antigravity.app/Contents/MacOS/Antigravity") == .antigravity)
        #expect(ProcessTree.provider(ofExecutable: "/Applications/Claude.app/Contents/MacOS/Claude") == nil)
    }
    @Test func olderLogDoesNotReplaceFreshUsage() {
        let store = AgentStore(historyURL: nil), fresh = UsageWindow(label: "Weekly", usedPercent: 64, resetsAt: nil)
        store.setUsage(UsageReport(windows: [fresh]), of: .codex)
        store.apply(AgentEvent(.codex, "s", .usage([UsageWindow(label: "Weekly", usedPercent: 10, resetsAt: nil)]), time: .now - 60, origin: .passive))
        #expect(store.usage[.codex] == [fresh])
    }
}

@Suite struct OpenLogTests {
    /// Codex keeps its log open, so the end of the turn must be noticed without the file being closed.
    @Test func codexTurnEndsWhileTheFileStaysOpen() async throws {
        let day = FileManager.default.temporaryDirectory.appending(path: "knotch-\(UUID())"); defer { try? FileManager.default.removeItem(at: day) }
        try FileManager.default.createDirectory(at: day, withIntermediateDirectories: true)
        let file = day.appending(path: "rollout-test.jsonl"), now = Date.now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        func line(_ type: String) -> Data { Data(#"{"timestamp":"\#(now)","type":"event_msg","payload":{"type":"\#(type)"}}"#.utf8) + Data("\n".utf8) }
        try (Data(#"{"type":"session_meta","payload":{"id":"s","cwd":"/tmp/project","source":"vscode"}}"#.utf8) + Data("\n".utf8)).write(to: file)
        let handle = try FileHandle(forWritingTo: file); defer { try? handle.close() }
        try handle.seekToEnd()
        let seen = OSAllocatedUnfairLock(initialState: [String]())
        let passive = CodexPassive(directory: day.realLocation) { events in
            seen.withLock { list in for e in events { switch e.kind { case .turnStarted: list.append("start"); case .turnFinished: list.append("end"); default: break } } }
        }
        defer { passive.stop() }
        func wait(for expected: [String]) async throws { for _ in 0..<40 where seen.withLock({ $0 }) != expected { try await Task.sleep(for: .milliseconds(50)) } }
        try await Task.sleep(for: .milliseconds(300))
        try handle.write(contentsOf: line("task_started")); try await wait(for: ["start"])
        #expect(seen.withLock { $0 } == ["start"])
        try handle.write(contentsOf: line("task_complete")); try await wait(for: ["start", "end"])
        #expect(seen.withLock { $0 } == ["start", "end"])
    }
}

@Suite struct RenameTests {
    /// Entries written when the app was called Notch are recognized, so they can be removed or replaced.
    @Test func oldHooksAreStillOurs() throws {
        let old = try OrderedJSON(parsing: Data(#"{"hooks":{"Stop":[{"hooks":[{"command":"\"$HOME/.notch/bin/notch-hook\" claude"},{"command":"mine"}]}]}}"#.utf8))
        let text = GroupedHooks.removing(from: old).serialized()
        #expect(text.contains("mine") && !text.contains("notch-hook"))
    }
}

@Suite struct UsageDisplayTests {
    @Test func timeUntilReset() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        func text(_ minutes: Double?) -> String? { UsageWindow(label: "Weekly", usedPercent: 1, resetsAt: minutes.map { now.addingTimeInterval($0 * 60) }).untilReset(from: now) }
        #expect(text(134) == "2h14m" && text(60) == "1h00m" && text(47.2) == "48m" && text(0.3) == "1m")
        #expect(text(1440 * 5 + 200) == "5d3h" && text(1439) == "23h59m" && text(-5) == nil && text(nil) == nil)
    }
    @Test func remainingAndUsedAddUp() {
        for used in [0, 0.4, 62.5, 99.6, 100, 104] {
            let w = UsageWindow(label: "Weekly", usedPercent: used, resetsAt: nil)
            #expect(w.percent(remaining: true) + w.percent(remaining: false) == 100 && w.percent(remaining: true) >= 0)
        }
        #expect(UsageWindow(label: "5 hours", usedPercent: 63, resetsAt: nil).percent(remaining: true) == 37)
    }
}

@Suite struct WaitingTests {
    /// Format written by Claude Code, in the terminal and in the app.
    @Test func claudeWaitingNeedsNoHooks() throws {
        func kind(_ status: String, _ why: String?) -> AgentEvent.Kind? {
            var o: [String: Any] = ["sessionId": "s", "cwd": "/tmp", "status": status, "pid": NSNumber(value: getpid())]
            o["waitingFor"] = why
            return ClaudePassive.parse(o)?.event(wasBusy: true).kind
        }
        guard case .waiting(let permission) = kind("waiting", "permission prompt"), case .waiting(let question) = kind("waiting", "input needed") else { Issue.record("did not wait"); return }
        #expect(permission == "Needs your permission" && question == "Asked you a question")
        guard case .thinking = kind("busy", nil) else { Issue.record("did not resume"); return }
    }
}

@Suite struct FileOwnersTests {
    @Test func ownerIsRememberedAndReleased() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "owner-\(UUID())"); defer { try? FileManager.default.removeItem(at: url) }
        try Data("x".utf8).write(to: url)
        let path = url.realLocation.path, tail = Process(), owners = FileOwners()
        tail.executableURL = URL(filePath: "/usr/bin/tail"); tail.arguments = ["-f", path]; tail.standardOutput = FileHandle.nullDevice
        #expect(owners.owner(of: path) == nil && owners.owner(of: path) == nil && owners.searches == 1)
        try tail.run(); defer { tail.terminate() }
        for _ in 0..<100 where !ProcessTree.holds(tail.processIdentifier, path) { usleep(20_000) }
        #expect(owners.owner(of: path, fresh: true) == tail.processIdentifier)
        for _ in 0..<50 { #expect(owners.owner(of: path) == tail.processIdentifier) }
        #expect(owners.searches == 2)
        tail.terminate(); tail.waitUntilExit()
        #expect(owners.owner(of: path) == nil)
    }
}

@Suite struct PinTests {
    @Test func pinnedPanelOnlyClosesAfterUnpinning() {
        let state = NotchState()
        state.setPinned(true); #expect(!state.isPinned) // nothing to pin while closed
        state.expand(.agents, on: 1); state.setPinned(true)
        state.collapse(); #expect(state.phase == .expanded)
        state.beginDrag(on: 1); state.endDrag(keepOpen: false); #expect(state.phase == .expanded)
        state.setPinned(false); #expect(state.phase == .expanded)
        state.collapse(); #expect(state.phase == .idle)
        state.expand(on: 1); state.setPinned(true); state.collapse(force: true); #expect(state.phase == .idle && !state.isPinned)
    }
}

@Suite struct StripTests {
    /// One finishes while the other works: both stay side by side, in the same order, until the tab is seen.
    @Test func finishedSessionsStayBesideRunningOnes() {
        let store = AgentStore(historyURL: nil), prefs = Preferences(url: nil)
        let widget = AgentsWidget(state: NotchState(), prefs: prefs, store: store)
        store.apply(AgentEvent(.claude, "a", .turnStarted)); store.apply(AgentEvent(.claude, "b", .turnStarted))
        #expect(widget.strip.map(\.sessionID) == ["a", "b"])
        store.apply(AgentEvent(.claude, "a", .turnFinished))
        #expect(widget.strip.map(\.status) == [.done, .processing])
        widget.setVisible(true); widget.setVisible(false)
        #expect(widget.strip.map(\.sessionID) == ["b"])
        for n in 0..<9 { store.apply(AgentEvent(.codex, "\(n)", .turnStarted)) }
        #expect(widget.strip.count == 8)
        // Even with too many, the finished one stays in sight.
        store.apply(AgentEvent(.claude, "b", .turnFinished))
        #expect(widget.strip.contains { $0.sessionID == "b" })
        prefs[dynamicMember: \.activityPlacement] = .below
        #expect(widget.strip.count == 4 && widget.strip.contains { $0.sessionID == "b" })
    }
}

@Suite struct SweepTests {
    private func store(pid: Int32?, quiet: Double) -> AgentStore {
        let store = AgentStore(historyURL: nil)
        store.apply(AgentEvent(.claude, "s", .thinking, time: .now - quiet, origin: .passive, process: ProcessContext(pid: pid)))
        store.sweepNow()
        return store
    }
    @Test func longTasksOfLiveProcessesStayActive() { #expect(store(pid: getpid(), quiet: 7200).active.count == 1) }
    @Test func unknownProcessGoesQuiet() { #expect(store(pid: nil, quiet: 7200).sessions["claude:s"]?.status == .idle) }
    @Test func deadProcessIsRemoved() { #expect(store(pid: 999_999, quiet: 1).sessions.isEmpty) }
}

@Suite struct HookFileTests {
    let original = """
    {
      "theme": "dark",
      "numbers": [1.50, 1e3, -0],
      "hooks": {
        "Stop": [
          {"hooks": [{"type": "command", "command": "say done"}]}
        ]
      },
      "z": {"a": null, "\\u00e9": true}
    }
    """
    private func entries() -> [(event: String, group: OrderedJSON)] { ClaudeAdapter(home: URL(filePath: "/does/not/exist")).entries }

    @Test func mergeKeepsUserContentAndUninstallRestores() throws {
        let root = try OrderedJSON(parsing: Data(original.utf8))
        let added = GroupedHooks.adding(entries(), to: root)
        #expect(added["hooks"]?["Stop"]?.elements?.count == 2)
        #expect(added["theme"]?.stringValue == "dark" && added.members?.map(\.key) == root.members?.map(\.key))
        #expect(GroupedHooks.state(of: added, entries: entries()) == .installed)
        #expect(GroupedHooks.adding(entries(), to: added) == added)
        #expect(GroupedHooks.removing(from: added) == root)
        #expect(added.serialized().contains("1.50") && added.serialized().contains("1e3"))
    }
    @Test func userHandlerInsideOurGroupSurvives() throws {
        let mixed = try OrderedJSON(parsing: Data(#"{"hooks":{"Stop":[{"hooks":[{"command":"\"$HOME/.knotch/bin/knotch-hook\" claude"},{"command":"mine"}]}]}}"#.utf8))
        #expect(GroupedHooks.removing(from: mixed).serialized().contains("mine") && !GroupedHooks.removing(from: mixed).serialized().contains("knotch-hook"))
    }
    @Test func writesBackupAndKeepsPermissions() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "knotch-\(UUID())"), file = dir.appending(path: "settings.json"), backups = dir.appending(path: "b")
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data(original.utf8).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o640], ofItemAtPath: file.path)
        try ConfigFile.write(GroupedHooks.adding(entries(), to: ConfigFile.read(file)), to: file, backups: backups)
        let copies = try FileManager.default.contentsOfDirectory(at: backups, includingPropertiesForKeys: nil)
        let saved = try Data(contentsOf: #require(copies.first))
        #expect(copies.count == 1 && saved == Data(original.utf8))
        #expect(try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int == 0o640)
    }
    @Test func invalidFileIsNeverTouched() throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: file) }
        for bad in ["{ // comment\n}", "{\"a\":1,}", "[1]", "{\"a\":1} x"] {
            try Data(bad.utf8).write(to: file)
            #expect(throws: (any Error).self) { try ConfigFile.read(file) }
        }
    }
    @Test func deepNestingDoesNotCrash() { #expect(throws: (any Error).self) { try OrderedJSON(parsing: Data(String(repeating: "[", count: 200_000).utf8)) } }
}

@Suite struct ServerTests {
    private nonisolated static func client(_ path: String, _ text: String, hangUp: Bool = false) -> String {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0); defer { close(fd) }
        var a = sockaddr_un(); a.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &a.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
        _ = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        _ = text.withCString { write(fd, $0, strlen($0)) }
        if hangUp { return "" }
        var out = Data(), buffer = [UInt8](repeating: 0, count: 1024)
        while case let n = read(fd, &buffer, 1024), n > 0 { out.append(contentsOf: buffer[0..<n]) }
        return String(decoding: out, as: UTF8.self)
    }

    @Test(.timeLimit(.minutes(1))) func roundTripAndHangup() async throws {
        let path = "/tmp/knotch-test-\(UUID().uuidString.prefix(6))/s.sock"
        defer { try? FileManager.default.removeItem(at: URL(filePath: path).deletingLastPathComponent()) }
        let (hangups, signal) = AsyncStream<Void>.makeStream()
        let kept = Box()
        let server = HookServer(path: path) { message, onHangup in
            if message.object["wait"] != nil { kept.reply = message.reply; onHangup { signal.yield() } } else { message.reply.send("echo \(message.object["n"] ?? "")") }
        }
        try server.start(); defer { server.stop() }
        let mode = try #require(try FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? Int)
        #expect(mode & 0o077 == 0)
        await withTaskGroup(of: Bool.self) { group in
            for n in 0..<20 { group.addTask { await Task.detached { Self.client(path, "{\"n\":\(n)}\n") == "echo \(n)" }.value } }
            for await ok in group { #expect(ok) }
        }
        _ = await Task.detached { Self.client(path, "{\"wait\":1}\n", hangUp: true) }.value
        for await _ in hangups { break }
        kept.reply?.send("late") // must not hang or write to another descriptor
        #expect(await Task.detached { Self.client(path, "this is not json\n") }.value == "")
    }
    private nonisolated final class Box: @unchecked Sendable { var reply: HookServer.Reply? }
}
