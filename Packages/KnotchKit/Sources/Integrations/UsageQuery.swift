import Foundation
import Darwin
import KnotchCore
import AgentManager

/// Asks the tool itself for its limits, with its official command. The tool uses the login it already has;
/// Knotch neither reads nor receives credentials. None of these queries calls a model.
nonisolated enum UsageQuery {
    /// Neutral folder for the queries; sessions opened in it are ours and stay out of the list.
    static var folder: URL { Paths.support.appending(path: "query") }

    static func claude() async -> UsageReport? {
        guard let tool = ToolLocator.find(["claude"]) else { return nil }
        let output = await run(tool, ["-p", "/usage", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
                                      "--strict-mcp-config", "--settings", #"{"disableAllHooks":true}"#])
        return output.flatMap(parseClaude)
    }
    static func parseClaude(_ output: Data) -> UsageReport? {
        for line in output.split(separator: 0x0A) where line.range(of: Data("usage_report".utf8)) != nil {
            guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
                  let limits = ((o["usage_report"] as? [String: Any])?["rate_limits"] as? [String: Any])?["limits"] as? [[String: Any]] else { continue }
            let windows = limits.compactMap { w -> UsageWindow? in
                guard let used = (w["percent"] as? NSNumber)?.doubleValue, let kind = w["kind"] as? String else { return nil }
                let model = ((w["scope"] as? [String: Any])?["model"] as? [String: Any])?["display_name"] as? String
                return UsageWindow(label: w["group"] as? String == "session" ? "5 hours" : "Weekly", group: kind == "session" || kind == "weekly_all" ? nil : model ?? kind,
                                   usedPercent: used, resetsAt: LogTime.parse(w["resets_at"] as? String))
            }
            return windows.isEmpty ? nil : UsageReport(windows: windows)
        }
        return nil
    }

    static func antigravity() async -> UsageReport? {
        guard let tool = ToolLocator.find(["agy"]) else { return nil }
        return await run(tool, ["usage", "--json"]).flatMap(parseAntigravity)
    }
    static func parseAntigravity(_ output: Data) -> UsageReport? {
        guard let o = try? JSONSerialization.jsonObject(with: output) as? [String: Any],
              let groups = ((o["command"] as? [String: Any])?["data"] as? [String: Any])?["groups"] as? [[String: Any]] else { return nil }
        let windows = groups.flatMap { group -> [UsageWindow] in
            (group["buckets"] as? [[String: Any]] ?? []).compactMap { b in
                guard let left = (b["remaining_fraction"] as? NSNumber)?.doubleValue, let window = b["window"] as? String else { return nil }
                return UsageWindow(label: window == "weekly" ? "Weekly" : window == "5h" ? "5 hours" : window, group: group["name"] as? String,
                                   usedPercent: (1 - left) * 100, resetsAt: LogTime.parse(b["reset_time"] as? String))
            }
        }
        return windows.isEmpty ? nil : UsageReport(windows: windows)
    }

    static func codex() async -> UsageReport? {
        guard let tool = ToolLocator.find(["codex"]) else { return nil }
        let messages = [#"{"id":1,"method":"initialize","params":{"clientInfo":{"name":"knotch","title":"Knotch","version":"1"}}}"#,
                        #"{"method":"initialized"}"#, #"{"id":2,"method":"account/rateLimits/read"}"#]
        return await run(tool, ["app-server"], input: messages, until: Data(#""id":2"#.utf8)).flatMap(parseCodex)
    }
    static func parseCodex(_ output: Data) -> UsageReport? {
        for line in output.split(separator: 0x0A) {
            guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], (o["id"] as? NSNumber)?.intValue == 2,
                  let limits = (o["result"] as? [String: Any])?["rateLimits"] as? [String: Any] else { continue }
            let windows = ["primary", "secondary"].compactMap { key -> UsageWindow? in
                guard let w = limits[key] as? [String: Any], let used = (w["usedPercent"] as? NSNumber)?.doubleValue else { return nil }
                return UsageWindow(label: UsageWindow.label(minutes: (w["windowDurationMins"] as? NSNumber)?.intValue ?? 0), usedPercent: used,
                                   resetsAt: (w["resetsAt"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) })
            }
            return windows.isEmpty ? nil : UsageReport(windows: windows)
        }
        return nil
    }

    /// OpenCode uses each provider's key and has no limit of its own; we show today's usage.
    static func openCode(_ database: URL) -> UsageReport? {
        let start = Calendar.current.startOfDay(for: .now).timeIntervalSince1970 * 1000
        guard let row = LocalDatabase.rows(database.path, """
            select coalesce(sum(json_extract(data,'$.cost')),0),
              coalesce(sum(coalesce(json_extract(data,'$.tokens.input'),0)+coalesce(json_extract(data,'$.tokens.output'),0)+coalesce(json_extract(data,'$.tokens.reasoning'),0)
                +coalesce(json_extract(data,'$.tokens.cache.read'),0)+coalesce(json_extract(data,'$.tokens.cache.write'),0)),0)
            from session_message where type = 'assistant' and time_created >= cast(? as integer)
            """, [String(Int(start))])?.first, let cost = row[0].flatMap(Double.init), let tokens = row[1].flatMap(Double.init) else { return nil }
        guard tokens > 0 else { return UsageReport(windows: [], note: ["No usage today"]) }
        let count = tokens.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)))
        return UsageReport(windows: [], note: ["\(count) tokens today", cost.formatted(.currency(code: "USD"))])
    }

    // MARK: Running

    /// Runs without a terminal and with a time limit. `until`: stops as soon as the expected reply arrives.
    @concurrent static func run(_ tool: URL, _ arguments: [String], input: [String] = [], until: Data? = nil, timeout: Double = 25) async -> Data? {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let process = Process(), output = Pipe(), feed = Pipe()
        process.executableURL = tool; process.arguments = arguments; process.currentDirectoryURL = folder
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = ToolLocator.folders.joined(separator: ":") + ":/usr/bin:/bin:/usr/sbin:/sbin"
        for key in environment.keys where key.hasPrefix("CLAUDE") || key.hasPrefix("KNOTCH_") { environment[key] = nil }
        process.environment = environment
        process.standardOutput = output; process.standardError = FileHandle.nullDevice
        process.standardInput = input.isEmpty ? FileHandle.nullDevice : feed
        do { try process.run() } catch { return nil }
        let pid = process.processIdentifier
        let watchdog = DispatchWorkItem { kill(pid, SIGKILL) }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout, execute: watchdog)
        for line in input { try? feed.fileHandleForWriting.write(contentsOf: Data((line + "\n").utf8)) }
        var data = Data()
        while data.count < 4_000_000 {
            let chunk = output.fileHandleForReading.availableData
            if chunk.isEmpty { break }
            data.append(chunk)
            if let until, data.range(of: until) != nil, data.last == 0x0A { break }
        }
        if !input.isEmpty { try? feed.fileHandleForWriting.close() }
        if until != nil { process.terminate() }
        process.waitUntilExit()
        watchdog.cancel()
        return data
    }
}
