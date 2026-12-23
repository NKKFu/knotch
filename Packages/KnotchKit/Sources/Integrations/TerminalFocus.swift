import AppKit
import KnotchCore
import AgentManager

/// Brings forward the window where the session is running. Only acts on a user click.
public enum TerminalFocus {
    private static let editors: Set<String> = ["com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "com.todesktop.230313mzl4w4u92",
                                               "com.google.antigravity", "com.google.antigravity-ide", "dev.zed.Zed", "com.vscodium"]
    private static let fallback: [AgentProvider: [String]] = [
        .claude: ["com.anthropic.claudefordesktop"], .codex: ["com.openai.codex"], .antigravity: ["com.google.antigravity"],
        .opencode: ["ai.opencode.desktop"], .cursor: ["com.todesktop.230313mzl4w4u92"], .gemini: [],
    ]

    /// Opens the tool's app, even when closed. Without an installed app, goes to its latest session.
    public static func open(_ provider: AgentProvider, sessions: [AgentSession]) {
        if let app = application(of: provider) { NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration()) }
        else if let session = sessions.first(where: { $0.provider == provider }) { focus(session) }
    }
    public static func application(of provider: AgentProvider) -> URL? {
        fallback[provider]?.lazy.compactMap { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }.first
    }

    /// `false` when no window was found.
    @discardableResult
    public static func focus(_ session: AgentSession) -> Bool {
        var chain = session.process?.ancestors ?? []
        if chain.isEmpty, let pid = session.process?.pid { chain = ProcessTree.ancestors(of: pid) }
        let app = chain.lazy.compactMap { NSRunningApplication(processIdentifier: $0) }
            .first { $0.activationPolicy == .regular && $0.bundleIdentifier != Bundle.main.bundleIdentifier }
            ?? fallback[session.provider]?.lazy.compactMap { NSRunningApplication.runningApplications(withBundleIdentifier: $0).first }.first
        guard let app else {
            guard let url = application(of: session.provider) else { return false }
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
            return true
        }
        let tty = session.process?.tty ?? session.process?.pid.flatMap(ProcessTree.tty)
        switch app.bundleIdentifier {
        case "com.apple.Terminal": if let tty { select(terminal: tty) } else { activate(app) }
        case "com.googlecode.iterm2": if let tty { select(iterm: tty) } else { activate(app) }
        case let id? where editors.contains(id):
            // Opening the folder in the editor activates the window that already contains it.
            if let cwd = session.cwd, let url = app.bundleURL, FileManager.default.fileExists(atPath: cwd) {
                NSWorkspace.shared.open([URL(filePath: cwd)], withApplicationAt: url, configuration: NSWorkspace.OpenConfiguration())
            } else { activate(app) }
        default: activate(app)
        }
        return true
    }

    private static func activate(_ app: NSRunningApplication) {
        guard let url = app.bundleURL else { app.activate(); return }
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
    }

    private static func run(_ source: String, app: String) {
        var error: NSDictionary?
        NSAppleScript(source: source)?.executeAndReturnError(&error)
        guard let error else { return }
        Log.agents.info("Tab selection unavailable: \(error[NSAppleScript.errorNumber] as? Int ?? 0)")
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: app).first { activate(running) }
    }
    private static func safe(_ tty: String) -> Bool { tty.wholeMatch(of: /\/dev\/tty[a-zA-Z0-9]+/) != nil }

    private static func select(terminal tty: String) {
        guard safe(tty) else { return }
        run("""
        tell application "Terminal"
          repeat with w in windows
            repeat with t in tabs of w
              if tty of t is "\(tty)" then
                set selected of t to true
                set index of w to 1
                activate
                return
              end if
            end repeat
          end repeat
          activate
        end tell
        """, app: "com.apple.Terminal")
    }
    private static func select(iterm tty: String) {
        guard safe(tty) else { return }
        run("""
        tell application "iTerm2"
          repeat with w in windows
            repeat with t in tabs of w
              repeat with s in sessions of t
                if tty of s is "\(tty)" then
                  select w
                  select t
                  select s
                  activate
                  return
                end if
              end repeat
            end repeat
          end repeat
          activate
        end tell
        """, app: "com.googlecode.iterm2")
    }
}
