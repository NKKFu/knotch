import Foundation
import SQLite3
import AgentManager

nonisolated enum LogTime {
    static func parse(_ text: String?) -> Date? {
        guard let text else { return nil }
        return (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ?? (try? Date(text, strategy: .iso8601))
    }
}

/// Reads only what was appended to a JSON lines file since last time.
/// Huge lines (embedded images, long output) are skipped without filling memory.
nonisolated final class LineTail {
    static let longest = 400_000
    private let path: String
    private var offset: UInt64?
    private var partial = Data()
    /// Dropping the rest of a huge line, or of one that began before the reading point.
    private var skipping = false
    init(path: String, offset: UInt64? = nil) { self.path = path; self.offset = offset }

    /// On the first read, or when far behind, returns only the end of the file.
    func readNew(limit: UInt64 = 300_000, backlog: UInt64 = 4_000_000) -> [Data] {
        guard let handle = FileHandle(forReadingAtPath: path) else { return [] }
        defer { try? handle.close() }
        let size = (try? handle.seekToEnd()) ?? 0
        var start = offset ?? 0
        if size < start { start = 0; partial = Data(); skipping = false }
        if size > start + (offset == nil ? limit : backlog) { start = size - limit; partial = Data(); skipping = true }
        offset = start
        guard size > start, (try? handle.seek(toOffset: start)) != nil else { return [] }
        var lines: [Data] = [], left = Int(size - start)
        while left > 0, let chunk = try? handle.read(upToCount: min(left, 262_144)), !chunk.isEmpty {
            left -= chunk.count
            offset! += UInt64(chunk.count)
            split(chunk, into: &lines)
        }
        return lines
    }
    private func split(_ chunk: Data, into lines: inout [Data]) {
        chunk.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            guard let base = raw.baseAddress else { return }
            var from = 0
            while from < raw.count {
                let end = memchr(base + from, 0x0A, raw.count - from).map { base.distance(to: UnsafeRawPointer($0)) }
                let piece = (end ?? raw.count) - from
                if !skipping {
                    if partial.count + piece > Self.longest { skipping = true; partial = Data() }
                    else { partial.append((base + from).assumingMemoryBound(to: UInt8.self), count: piece) }
                }
                guard let end else { return }
                if !skipping, !partial.isEmpty { lines.append(partial) }
                partial = Data(); skipping = false
                from = end + 1
            }
        }
    }
}

/// Read-only query to another tool's SQLite database.
nonisolated enum LocalDatabase {
    static func rows(_ path: String, _ sql: String, _ arguments: [String] = []) -> [[String?]]? {
        guard FileManager.default.fileExists(atPath: path) else { return nil }
        // Without the -wal file nobody is writing, and only then is immutable mode safe.
        let options = FileManager.default.fileExists(atPath: path + "-wal") ? "mode=ro" : "mode=ro&immutable=1"
        let escaped = path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? path
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        guard sqlite3_open_v2("file:\(escaped)?\(options)", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK else { return nil }
        sqlite3_busy_timeout(db, 200)
        var statement: OpaquePointer?
        defer { sqlite3_finalize(statement) }
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return nil }
        for (index, value) in arguments.enumerated() {
            sqlite3_bind_text(statement, Int32(index + 1), value, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        }
        var result: [[String?]] = []
        while sqlite3_step(statement) == SQLITE_ROW {
            result.append((0..<sqlite3_column_count(statement)).map { sqlite3_column_text(statement, $0).map { String(cString: $0) } })
        }
        return result
    }
}

/// Claude Code transcript (`~/.claude/projects/<folder>/<session>.jsonl`): only the tool name and its target.
nonisolated enum ClaudeTranscript {
    static func events(_ line: Data, session: String) -> [AgentEvent] {
        // Other line types, including the ones that hold credentials, are dropped without being interpreted.
        let isCall = line.range(of: Data(#""type":"tool_use""#.utf8)) != nil
        guard isCall || line.range(of: Data(#""type":"tool_result""#.utf8)) != nil,
              let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let type = o["type"] as? String,
              type == "assistant" || type == "user", o["isSidechain"] as? Bool != true,
              let time = LogTime.parse(o["timestamp"] as? String),
              let blocks = (o["message"] as? [String: Any])?["content"] as? [[String: Any]] else { return [] }
        return blocks.compactMap { block in
            let kind: AgentEvent.Kind
            switch block["type"] as? String {
            case "tool_use" where type == "assistant":
                kind = .toolStarted(name: ToolSummary.name(block["name"] as? String ?? "Tool"), summary: ToolSummary.detail(block["input"] as? [String: Any]))
            case "tool_result" where type == "user": kind = .toolFinished(failed: block["is_error"] as? Bool ?? false)
            default: return nil
            }
            return AgentEvent(.claude, session, kind, time: time, origin: .passive)
        }
    }
}

/// Antigravity (app, CLI and IDE). Conversations live in `~/.gemini/<app>/brain/<id>`; the presence file
/// is kept open by the process that owns the conversation.
nonisolated enum AntigravityTranscript {
    static func event(_ line: Data) -> (kind: AgentEvent.Kind, time: Date)? {
        guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let type = o["type"] as? String,
              let time = LogTime.parse(o["created_at"] as? String) else { return nil }
        switch type {
        case "USER_INPUT": return (.turnStarted, time)
        case "PLANNER_RESPONSE":
            guard let call = (o["tool_calls"] as? [[String: Any]])?.last else {
                return ((o["content"] as? String)?.isEmpty == false ? .turnFinished : .thinking, time)
            }
            return (.toolStarted(name: ToolSummary.name(call["name"] as? String ?? "Tool"), summary: ToolSummary.detail(call["args"] as? [String: Any])), time)
        default: return (.toolFinished(failed: o["status"] as? String == "ERROR"), time)
        }
    }
}

nonisolated final class AntigravityPassive: @unchecked Sendable {
    private struct Details { var cwd: String?; var title: String?; var isChild: Bool }
    private let queue = DispatchQueue(label: "app.knotch.antigravity", qos: .utility)
    private let roots: [URL]
    private let sink: @Sendable ([AgentEvent]) -> Void
    private var watcher: DirectoryWatcher?
    private var tails: [String: LineTail] = [:]
    private var details: [String: Details] = [:]
    private var open: Set<String> = []
    private let owners = FileOwners()

    init(home: URL, sink: @escaping @Sendable ([AgentEvent]) -> Void) {
        roots = ["antigravity", "antigravity-cli", "antigravity-ide"].map { home.appending(path: ".gemini/\($0)").realLocation }
            .filter { FileManager.default.fileExists(atPath: $0.path) }
        self.sink = sink
        guard !roots.isEmpty else { return }
        queue.async { [self] in
            for root in roots { scanPresence(root); scanRecent(root) }
            let folders = roots.flatMap { [$0.appending(path: "brain").path, $0.appending(path: "presence").path] }.filter { FileManager.default.fileExists(atPath: $0) }
            watcher = DirectoryWatcher(paths: folders, latency: 0.3, queue: queue) { [weak self] paths in self?.changed(Set(paths)) }
        }
    }
    func stop() { queue.sync { watcher?.stop(); watcher = nil } }

    private func changed(_ paths: Set<String>) {
        for root in roots {
            let mine = paths.filter { $0.hasPrefix(root.path + "/") }
            if mine.contains(where: { $0.contains("/presence/") }) { scanPresence(root, changed: mine) }
            for path in mine where path.hasSuffix("/logs/transcript.jsonl") { read(path, root: root) }
        }
    }
    private func holder(_ id: String, _ root: URL, changed: Set<String> = []) -> Int32? {
        let path = root.appending(path: "presence/\(id).lock").path
        return owners.owner(of: path, fresh: changed.contains(path))
    }

    private func scanPresence(_ root: URL, changed: Set<String> = []) {
        let locks = ((try? FileManager.default.contentsOfDirectory(atPath: root.appending(path: "presence").path)) ?? []).filter { $0.hasSuffix(".lock") }
        for lock in locks {
            let id = String(lock.dropLast(5))
            if let pid = holder(id, root, changed: changed) {
                if open.insert(id).inserted { send(id, root, pid, [(.sessionStarted, .now)]) }
            } else if open.remove(id) != nil { sink([AgentEvent(.antigravity, id, .sessionEnded, origin: .passive)]) }
        }
    }
    private func scanRecent(_ root: URL) {
        for id in (try? FileManager.default.contentsOfDirectory(atPath: root.appending(path: "brain").path)) ?? [] {
            let path = root.appending(path: "brain/\(id)/.system_generated/logs/transcript.jsonl").path
            guard let date = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date, date.timeIntervalSinceNow > -1200 else { continue }
            read(path, root: root)
        }
    }
    private func read(_ path: String, root: URL) {
        let id = path.dropFirst(root.path.count + "/brain/".count).prefix { $0 != "/" }
        guard !id.isEmpty else { return }
        let tail = tails[path] ?? LineTail(path: path)
        tails[path] = tail
        send(String(id), root, holder(String(id), root), tail.readNew().compactMap(AntigravityTranscript.event))
    }
    private func send(_ id: String, _ root: URL, _ pid: Int32?, _ events: [(kind: AgentEvent.Kind, time: Date)]) {
        guard !events.isEmpty else { return }
        if details[id]?.title == nil || details[id]?.cwd == nil { details[id] = lookup(id, root) ?? details[id] }
        let info = details[id]
        guard info?.isChild != true else { return }
        let process = pid.map { ProcessContext(pid: $0) }
        var out = events.map { AgentEvent(.antigravity, id, $0.kind, time: $0.time, origin: .passive, cwd: info?.cwd, process: process) }
        if let title = info?.title { out.append(AgentEvent(.antigravity, id, .info(title: title, model: nil), origin: .passive, cwd: info?.cwd)) }
        sink(out)
    }
    private func lookup(_ id: String, _ root: URL) -> Details? {
        guard let row = LocalDatabase.rows(root.appending(path: "conversation_summaries.db").path,
            "select title, workspace_uris, parent_conversation_id from conversation_summaries where conversation_id = ?", [id])?.first else { return nil }
        let folders = row[1].flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String] }
        return Details(cwd: folders?.first.flatMap { URL(string: $0)?.path(percentEncoded: false) }.map { $0.count > 1 && $0.hasSuffix("/") ? String($0.dropLast()) : $0 },
                       title: row[0].flatMap { $0.isEmpty ? nil : Redactor.clean($0, limit: 60) }, isChild: row[2]?.isEmpty == false)
    }
}

/// OpenCode 2.x: `~/.local/share/opencode/opencode.db`. Queries only the session tables;
/// the account and credential tables, in the same file, never enter a query.
nonisolated final class OpenCodePassive: @unchecked Sendable {
    struct Row: Equatable { var id: String, cwd: String, title: String?, busy: Double, idle: Double, outcome: String?; var isBusy: Bool { busy > idle } }
    private struct Known { var row: Row; var tool: String? }
    private let queue = DispatchQueue(label: "app.knotch.opencode", qos: .utility)
    private let database: URL
    private let sink: @Sendable ([AgentEvent]) -> Void
    private var watcher: DirectoryWatcher?
    private var known: [String: Known] = [:]
    private let owners = FileOwners()

    init(database: URL, sink: @escaping @Sendable ([AgentEvent]) -> Void) {
        self.database = database; self.sink = sink
        guard FileManager.default.fileExists(atPath: database.path) else { return }
        queue.async { [self] in
            scan()
            watcher = DirectoryWatcher(paths: [database.deletingLastPathComponent().path], latency: 0.5, queue: queue) { [weak self] paths in
                if paths.contains(where: { $0.contains("opencode.db") }) { self?.scan() }
            }
        }
    }
    func stop() { queue.sync { watcher?.stop(); watcher = nil } }

    static func rows(_ path: String, since: Date) -> [Row] {
        (LocalDatabase.rows(path, """
            select id, directory, title, time_busy, time_idle, idle_outcome from session_v2
            where parent_id is null and time_archived is null and time_updated > cast(? as integer) order by time_updated desc limit 20
            """, [String(Int(since.timeIntervalSince1970 * 1000))]) ?? []).compactMap { r in
            guard let id = r[0], let cwd = r[1] else { return nil }
            return Row(id: id, cwd: cwd, title: r[2], busy: r[3].flatMap(Double.init) ?? 0, idle: r[4].flatMap(Double.init) ?? 0, outcome: r[5])
        }
    }
    /// The session's last tool and whether it is still running.
    static func tool(_ path: String, session: String) -> (key: String, kind: AgentEvent.Kind)? {
        guard let row = LocalDatabase.rows(path, "select data from session_part where session_id = ? and type = 'tool' order by time_updated desc limit 1", [session])?.first,
              let data = row[0], let o = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any], let state = o["state"] as? [String: Any] else { return nil }
        let status = state["status"] as? String ?? "", key = "\(o["id"] as? String ?? "")·\(status)"
        if status == "completed" || status == "error" { return (key, .toolFinished(failed: status == "error")) }
        return (key, .toolStarted(name: ToolSummary.name(o["name"] as? String ?? "Tool"), summary: ToolSummary.detail(state["input"] as? [String: Any])))
    }

    private func scan() {
        // Short runs close the database right after finishing: the result still has to be read.
        let pid = owners.owner(of: database.path)
        guard pid != nil || !known.isEmpty else { return }
        var events: [AgentEvent] = []
        for row in Self.rows(database.path, since: .now.addingTimeInterval(-1800)) where pid != nil || known[row.id] != nil {
            func event(_ kind: AgentEvent.Kind, _ time: Date = .now) -> AgentEvent {
                AgentEvent(.opencode, row.id, kind, time: time, origin: .passive, cwd: row.cwd, process: pid.map { ProcessContext(pid: $0) })
            }
            let previous = known[row.id]
            var tool = previous?.tool
            if previous == nil { events.append(event(.sessionStarted, Date(timeIntervalSince1970: min(row.busy, row.idle) / 1000))) }
            if row.isBusy {
                if previous?.row.isBusy != true { events.append(event(.turnStarted, Date(timeIntervalSince1970: row.busy / 1000))); tool = Self.tool(database.path, session: row.id)?.key }
                else if let latest = Self.tool(database.path, session: row.id), latest.key != tool { tool = latest.key; events.append(event(latest.kind)) }
            } else if previous?.row.isBusy == true {
                switch row.outcome {
                case "failed", "error": events.append(event(.failed(message: "The task stopped with an error")))
                case "interrupted", "aborted", "cancelled": events.append(event(.interrupted))
                default: events.append(event(.turnFinished))
                }
            }
            if let title = row.title, title != previous?.row.title { events.append(event(.info(title: Redactor.clean(title, limit: 60), model: nil))) }
            known[row.id] = Known(row: row, tool: tool)
        }
        if pid == nil {
            for (id, last) in known where last.row.isBusy { events.append(AgentEvent(.opencode, id, .interrupted, origin: .passive)) }
            known = [:]
        }
        if !events.isEmpty { sink(events) }
    }
}
