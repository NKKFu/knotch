import Foundation
import KnotchCore
import AgentManager

public nonisolated enum HookError: LocalizedError {
    case unreadable(String), noHelper, conflict(String)
    public var errorDescription: String? {
        switch self {
        case .unreadable(let file): "\(file) is not valid JSON. Knotch changed nothing; fix the file and try again."
        case .noHelper: "The knotch-hook helper was not found inside the app."
        case .conflict(let why): why
        }
    }
}

/// Safe reading, backup and writing of configuration files that belong to others.
public nonisolated enum ConfigFile {
    public static func read(_ url: URL) throws -> OrderedJSON {
        guard FileManager.default.fileExists(atPath: url.path) else { return .object([]) }
        let data = try Data(contentsOf: url)
        if String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .object([]) }
        guard let json = try? OrderedJSON(parsing: data), json.members != nil else { throw HookError.unreadable(url.lastPathComponent) }
        return json
    }

    public static func write(_ json: OrderedJSON, to url: URL, backups: URL = Paths.support.appending(path: "backups")) throws {
        let fm = FileManager.default
        // Keeps symbolic links (dotfiles) pointing to the same place.
        let target = url.realLocation
        try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        var permissions: Any = 0o600
        if fm.fileExists(atPath: target.path) {
            permissions = try fm.attributesOfItem(atPath: target.path)[.posixPermissions] ?? 0o600
            try fm.createDirectory(at: backups, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let stamp = Date.now.formatted(.iso8601.timeSeparator(.omitted).dateSeparator(.omitted))
            let owner = target.deletingLastPathComponent().lastPathComponent.trimmingCharacters(in: CharacterSet(charactersIn: "."))
            let copy = backups.appending(path: "\(owner)-\(stamp)-\(UUID().uuidString.prefix(4))-\(target.lastPathComponent)")
            try fm.copyItem(at: target, to: copy)
        }
        try Data((json.serialized() + "\n").utf8).write(to: target, options: .atomic)
        try fm.setAttributes([.posixPermissions: permissions], ofItemAtPath: target.path)
    }
}

/// Edits only Knotch's entries in a hooks object shaped like
/// `{ event: [ { matcher?, hooks: [handler] } ] }`, shared by Claude Code, Codex and Gemini CLI.
public nonisolated enum GroupedHooks {
    /// Includes the helper from when the app was called Notch, so reconnecting replaces those entries.
    static let markers = ["/.knotch/bin/knotch-hook", "/.notch/bin/notch-hook"]

    static func isOurs(_ value: OrderedJSON) -> Bool {
        if let command = value["command"]?.stringValue, markers.contains(where: command.contains) { return true }
        return value["hooks"]?.elements?.contains(where: isOurs) ?? false
    }

    public static func removing(from root: OrderedJSON) -> OrderedJSON {
        guard let events = root["hooks"]?.members else { return root }
        var root = root
        let kept = events.compactMap { event -> OrderedJSON.Member? in
            guard let groups = event.value.elements, groups.contains(where: isOurs) else { return event }
            let rest = groups.compactMap { group -> OrderedJSON? in
                guard isOurs(group) else { return group }
                // A group can mix our handlers with the user's.
                guard let handlers = group["hooks"]?.elements else { return nil }
                let others = handlers.filter { !isOurs($0) }
                guard !others.isEmpty else { return nil }
                var group = group
                group["hooks"] = .array(others)
                return group
            }
            return rest.isEmpty ? nil : .init(key: event.key, value: .array(rest))
        }
        root["hooks"] = kept.isEmpty ? nil : .object(kept)
        return root
    }

    public static func adding(_ entries: [(event: String, group: OrderedJSON)], to root: OrderedJSON) -> OrderedJSON {
        var root = removing(from: root)
        var hooks = root["hooks"] ?? .object([])
        for (event, group) in entries { hooks[event] = .array((hooks[event]?.elements ?? []) + [group]) }
        root["hooks"] = hooks
        return root
    }

    static func state(of root: OrderedJSON, entries: [(event: String, group: OrderedJSON)]) -> InstallState {
        let ours = (root["hooks"]?.members ?? []).flatMap { m in (m.value.elements ?? []).filter(isOurs).map { (m.key, $0) } }
        if ours.isEmpty { return .notInstalled }
        let complete = ours.count == entries.count && entries.allSatisfy { e in ours.contains { $0.0 == e.event && $0.1 == e.group } }
        return complete ? .installed : .outdated
    }
}

public nonisolated enum HelperInstaller {
    /// Command written into the hooks. If Knotch is removed, it exits silently and the agent carries on.
    public static func command(_ provider: AgentProvider, reply: Bool = false) -> String {
        let bin = "\"$HOME/.knotch/bin/knotch-hook\""
        return "[ -x \(bin) ] && \(bin) \(provider.rawValue)\(reply ? " --reply" : "") || true"
    }

    /// Copies the helper to a stable path, outside the app bundle.
    public static func deploy() throws {
        guard let source = Bundle.main.url(forAuxiliaryExecutable: "knotch-hook") else { throw HookError.noHelper }
        let fm = FileManager.default, target = Paths.helper
        try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if fm.contentsEqual(atPath: source.path, andPath: target.path) { return }
        let staged = target.deletingLastPathComponent().appending(path: ".knotch-hook-\(UUID().uuidString)")
        try fm.copyItem(at: source, to: staged)
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: staged.path)
        guard rename(staged.path, target.path) == 0 else { throw HookError.noHelper }
    }
}
