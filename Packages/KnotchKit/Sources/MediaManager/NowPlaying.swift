import Foundation

public nonisolated struct NowPlaying: Equatable, Sendable {
    public var title = ""
    public var artist = ""
    public var album = ""
    public var bundleID = ""
    public var isPlaying = false
    public var rate = 1.0
    public var duration: Double = 0
    public var elapsed: Double = 0
    public var timestamp = Date.distantPast
    public var commands: Set<Int> = []

    /// Identifies the track; position and playback state do not count.
    public var trackKey: String { [bundleID, title, artist, album].joined(separator: "\u{1}") }

    public func position(at date: Date) -> Double {
        guard isPlaying, timestamp != .distantPast else { return elapsed }
        let value = elapsed + max(0, date.timeIntervalSince(timestamp)) * (rate == 0 ? 1 : rate)
        return duration > 0 ? min(value, duration) : value
    }

    public func supports(_ command: MediaCommand) -> Bool { commands.isEmpty || commands.contains(command.rawValue) }
    public var canSeek: Bool { duration > 1 && (commands.isEmpty || commands.contains(24)) }

    /// Built from the adapter's accumulated dictionary; `nil` when nothing is playing.
    public init?(payload: [String: Any]) {
        guard let title = payload["title"] as? String, !title.isEmpty else { return nil }
        self.title = title
        artist = payload["artist"] as? String ?? ""
        album = payload["album"] as? String ?? ""
        // Browsers play in helper processes; the visible app is the parent.
        bundleID = payload["parentApplicationBundleIdentifier"] as? String ?? payload["bundleIdentifier"] as? String ?? ""
        isPlaying = payload["playing"] as? Bool ?? false
        rate = (payload["playbackRate"] as? NSNumber)?.doubleValue ?? 1
        duration = (payload["duration"] as? NSNumber)?.doubleValue ?? 0
        elapsed = (payload["elapsedTime"] as? NSNumber)?.doubleValue ?? 0
        if let stamp = payload["timestamp"] as? String { timestamp = (try? Date(stamp, strategy: .iso8601)) ?? .now }
        commands = Set((payload["supportedCommands"] as? [[String: Any]] ?? []).compactMap {
            ($0["enabled"] as? Bool ?? true) ? $0["id"] as? Int : nil
        })
    }
}

public nonisolated enum MediaCommand: Int, Sendable { case play = 0, pause = 1, toggle = 2, next = 4, previous = 5 }

/// Applies full or partial (`diff`) updates from the stream.
public nonisolated struct PayloadAccumulator {
    public private(set) var payload: [String: Any] = [:]
    public init() {}

    public mutating func apply(line: Data) -> Bool {
        guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              object["type"] as? String == "data", let update = object["payload"] as? [String: Any] else { return false }
        if object["diff"] as? Bool == true {
            for (key, value) in update { payload[key] = value is NSNull ? nil : value }
        } else {
            payload = update.filter { !($0.value is NSNull) }
        }
        return true
    }
}
