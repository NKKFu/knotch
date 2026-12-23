import Foundation

public nonisolated enum Redactor {
    /// Hides anything that looks like a secret before any text reaches the screen or the history.
    public static func clean(_ text: String, limit: Int = 140) -> String {
        // Only the beginning is shown. The 2,000-character margin keeps any secret near the cut whole,
        // and quotes left open by the cut are hidden too.
        var s = String(text.prefix(max(2000, limit * 4))).replacing(/\s+/, with: " ")
        s = s.replacing(/(?i)\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|glpat|AKIA|AIza|ya29)[-_A-Za-z0-9.]{10,}/, with: "•••")
        s = s.replacing(/(?i)(bearer|basic)\s+[A-Za-z0-9._~+\/=-]{8,}/) { "\($0.output.1) •••" }
        s = s.replacing(/(?i)([A-Z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|credential)[A-Z0-9_-]*\s*[=:]\s*)("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"']+)/) { "\($0.output.1)•••" }
        s = s.replacing(/(:\/\/[^\/\s:@]+:)[^@\s\/]+@/) { "\($0.output.1)•••@" }
        return s.count > limit ? s.prefix(limit - 1) + "…" : s
    }
}

nonisolated enum ToolSummary {
    static func name(_ raw: String) -> String {
        switch raw {
        case "Bash", "Shell", "run_command", "run_shell_command", "exec_command", "shell", "shell_command", "local_shell", "bash": "Terminal"
        case "Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch", "edit_file", "write_file", "replace", "edit", "write": "Editing"
        case "Read", "read_file", "read", "view_image": "Reading"
        case "Grep", "Glob", "LS", "grep", "glob", "list", "search_file_content": "Searching"
        case "WebFetch", "WebSearch", "web_search", "search_web", "webfetch", "google_web_search": "Web"
        case "Task", "Agent", "invoke_subagent", "spawn_agent": "Subagent"
        case "TodoWrite", "update_plan", "TaskCreate", "TaskUpdate": "Planning"
        default:
            raw.hasPrefix("mcp__") ? String(raw.dropFirst(5)).replacing("__", with: " · ") : raw
        }
    }
    static func detail(_ input: [String: Any]?) -> String? {
        guard let input else { return nil }
        for key in ["file_path", "path", "Path", "notebook_path", "filePath"] {
            if let path = input[key] as? String, !path.isEmpty { return URL(filePath: path).lastPathComponent }
        }
        for key in ["command", "cmd", "CommandLine"] {
            if let command = input[key] as? String { return Redactor.clean(command) }
            if let parts = input[key] as? [String] { return Redactor.clean(parts.joined(separator: " ")) }
        }
        for key in ["description", "pattern", "query", "url"] {
            if let text = input[key] as? String, !text.isEmpty { return Redactor.clean(text, limit: 90) }
        }
        return nil
    }
    /// Full content for a human decision.
    static func full(_ input: Any?) -> String {
        guard let input else { return "" }
        if let dictionary = input as? [String: Any], let command = dictionary["command"] as? String,
           Set(dictionary.keys).isSubset(of: ["command", "description", "timeout"]) { return command }
        if let data = try? JSONSerialization.data(withJSONObject: input, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes, .fragmentsAllowed]) {
            return String(decoding: data, as: UTF8.self)
        }
        return String(describing: input)
    }
}
