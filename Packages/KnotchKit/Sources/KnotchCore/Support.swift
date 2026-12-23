import Foundation
import os

public nonisolated enum Log {
    public static let app = Logger(subsystem: "app.knotch.Knotch", category: "app")
    public static let agents = Logger(subsystem: "app.knotch.Knotch", category: "agents")
    public static let media = Logger(subsystem: "app.knotch.Knotch", category: "media")
    public static let window = Logger(subsystem: "app.knotch.Knotch", category: "window")
}

public nonisolated enum Paths {
    /// Up to 1.5.0 the app was called Notch: settings and history move to the new folder once.
    private static let adoptOldFolder: Void = {
        let fm = FileManager.default, base = URL.applicationSupportDirectory
        let old = base.appending(path: "Notch"), new = base.appending(path: "Knotch")
        guard fm.fileExists(atPath: old.appending(path: "preferences.json").path), !fm.fileExists(atPath: new.path) else { return }
        try? fm.moveItem(at: old, to: new)
    }()
    public static var support: URL {
        let url = URL.applicationSupportDirectory.appending(path: "Knotch", directoryHint: .isDirectory)
        _ = adoptOldFolder
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        return url
    }
    /// No spaces in the path: agent hooks are run by `sh -c`.
    public static var runtime: URL { URL.homeDirectory.appending(path: ".knotch", directoryHint: .isDirectory) }
    public static var socket: URL { runtime.appending(path: "knotch.sock") }
    public static var helper: URL { runtime.appending(path: "bin/knotch-hook") }
}

public nonisolated enum SecureFile {
    /// Atomic write, readable only by the user.
    @discardableResult
    public static func write(_ data: Data, to url: URL) -> Bool {
        do {
            try data.write(to: url, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            return true
        } catch {
            Log.app.error("Could not write \(url.lastPathComponent, privacy: .public): \(error.localizedDescription)")
            return false
        }
    }
}

public nonisolated enum Format {
    /// 42s, 3m 05s, 1h 12m
    public static func elapsed(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        if s < 60 { return "\(s)s" }
        if s < 3600 { return String(format: "%dm %02ds", s / 60, s % 60) }
        return String(format: "%dh %02dm", s / 3600, s % 3600 / 60)
    }
    /// 3:05, 1:02:03
    public static func clock(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds.rounded(.down)))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s % 3600 / 60, s % 60)
                         : String(format: "%d:%02d", s / 60, s % 60)
    }
    public static func rate(_ bytesPerSecond: Double) -> String {
        let units = ["B/s", "KB/s", "MB/s", "GB/s"]
        var value = max(0, bytesPerSecond), index = 0
        while value >= 1000, index < units.count - 1 { value /= 1000; index += 1 }
        return String(format: value < 10 && index > 0 ? "%.1f %@" : "%.0f %@", locale: .current, value, units[index])
    }
    public static func bytes(_ count: Int64) -> String {
        let gigabytes = Double(count) / 1_000_000_000
        if gigabytes >= 1000 { return String(format: "%.1f TB", locale: .current, gigabytes / 1000) }
        return gigabytes >= 10 ? "\(Int(gigabytes)) GB" : ByteCountFormatter.string(fromByteCount: count, countStyle: .file)
    }
}
