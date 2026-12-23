#if DEBUG
import AppKit
import KnotchCore
import NotchWindow
import AgentManager
import Integrations
import Productivity
import Settings

/// Test automation. This file is compiled only into Debug builds, where it also needs KNOTCH_DIAGNOSTICS=1.
extension AppDelegate {
    var diagnosticsEnabled: Bool { ProcessInfo.processInfo.environment["KNOTCH_DIAGNOSTICS"] == "1" }

    /// Commands for the end-to-end and visual tests.
    func diagnosticsControl(_ command: [String]) -> String {
        guard diagnosticsEnabled, command.count >= 2 else { return "unknown command" }
        switch command[0] {
        case "capture": return windows.capture(to: URL(filePath: command[1])) ? "ok" : "failed"
        case "record": windows.record(to: URL(filePath: command[1]), seconds: 2.6); return "ok"
        case "shelf": return shelf.add(command.dropFirst().map { URL(filePath: $0) }) ? "ok" : "nothing added"
        case "hooks":
            guard command.count == 3, let provider = AgentProvider(rawValue: command[2]) else { return "usage: hooks install|uninstall agent" }
            do { try command[1] == "install" ? hub.install(provider) : hub.uninstall(provider); return "ok" } catch { return error.localizedDescription }
        case "agents":
            let line = store.sessions.values.sorted { $0.id < $1.id }.map { "\($0.provider.rawValue) \($0.project) \($0.status.rawValue) [\($0.activity ?? "")]" }.joined(separator: "; ")
            let limits = AgentProvider.allCases.compactMap { p in store.usage[p].map { "\(p.rawValue)=" + $0.map { "\($0.id):\(Int($0.usedPercent))" }.joined(separator: ",") + (store.usageNotes[p] ?? []).joined(separator: "/") } }
            return line + " | open: " + store.tools.map { "\($0.provider.rawValue)\($0.isRunning ? "+" : "-")" }.joined(separator: " ") + " | limits: " + limits.joined(separator: " ") + (store.pending.isEmpty ? "" : " | request: " + store.pending.map { "\($0.request.tool): \($0.request.detail)" }.joined(separator: " / "))
        case "time":
            guard let mode = TimeWidget.Mode.allCases.first(where: { "\($0)" == command[1] }) else { return "usage: time timer|stopwatch|pomodoro|clocks [minutes]" }
            time.mode = mode
            guard command.count > 2, let minutes = Double(command[2]) else { return "ok" }
            switch mode { case .timer: time.startTimer(minutes: minutes); case .stopwatch: time.toggleStopwatch(); case .pomodoro: time.togglePomodoro(); case .clocks: break }
            return "ok"
        case "target": // only reports what a click would open, without taking anyone's focus
            return store.tools.map { "\($0.provider.rawValue): \(TerminalFocus.application(of: $0.provider)?.lastPathComponent ?? "latest session")" }.joined(separator: "; ")
        case "peek": return windows.peek() ? "hidden" : "failed"
        case "pin": state.setPinned(command[1] == "on"); return state.isPinned ? "pinned" : "released"
        case "history": agents.showHistory = command[1] == "on"; return "ok"
        case "terminal": terminal.run(command.dropFirst().joined(separator: " ")); return "ok"
        case "drag":
            guard let display = windows.preferredDisplay else { return "no screen" }
            command[1] == "on" ? state.beginDrag(on: display) : state.collapse()
            return "ok"
        case "decide":
            guard let item = store.pending.first, let decision = PermissionDecision(rawValue: command[1]) else { return "no request" }
            store.decide(item.id, decision)
            return "ok"
        case "settings":
            guard let window = settingsController().window, command.count >= 3, let pane = SettingsPane(rawValue: command[1]) else { return "usage: settings pane file" }
            // Off screen and without activating the app, so nobody loses focus while working.
            window.setFrameAutosaveName("")
            window.setFrameOrigin(CGPoint(x: -20000, y: -20000))
            window.orderBack(nil)
            settings?.model.pane = pane
            Task {
                try? await Task.sleep(for: .milliseconds(900))
                if let image = WindowCapture.image(of: window) { try? WindowCapture.png(image)?.write(to: URL(filePath: command[2])) }
                window.orderOut(nil)
            }
            return "ok"
        default: return "unknown command"
        }
    }
}
#endif
