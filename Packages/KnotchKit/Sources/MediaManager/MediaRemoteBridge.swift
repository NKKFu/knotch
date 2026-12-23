import Foundation
import AppKit
import KnotchCore

/// Reads the system's "Now Playing" through mediaremote-adapter (BSD-3), the only route that covers
/// Apple Music, Spotify and browsers since macOS 15.4 closed MediaRemote to third parties.
/// The stream is event driven: the helper process only writes when something changes.
nonisolated final class MediaRemoteBridge: @unchecked Sendable {
    struct Update: Sendable { let playing: NowPlaying?; let artwork: Data? }

    private let script: URL, framework: URL
    private let queue = DispatchQueue(label: "app.knotch.media", qos: .userInitiated)
    // Accessed only on `queue`.
    private var process: Process?
    private var buffer = Data()
    private var accumulator = PayloadAccumulator()
    private var running = false
    private var failures = 0
    private let onUpdate: @Sendable (Update) -> Void
    private let onAvailability: @Sendable (Bool) -> Void

    init?(onUpdate: @escaping @Sendable (Update) -> Void, onAvailability: @escaping @Sendable (Bool) -> Void) {
        guard let script = Bundle.main.url(forResource: "mediaremote-adapter", withExtension: "pl"),
              let framework = Bundle.main.privateFrameworksURL?.appending(path: "MediaRemoteAdapter.framework"),
              FileManager.default.fileExists(atPath: framework.path) else { return nil }
        self.script = script; self.framework = framework
        self.onUpdate = onUpdate; self.onAvailability = onAvailability
    }

    func start() {
        queue.async { [self] in
            guard !running else { return }
            running = true; failures = 0
            launch()
        }
    }

    func stop() {
        queue.async { [self] in
            running = false
            process?.terminate()
            process = nil
        }
    }

    /// Synchronous shutdown when the app quits, so the helper is not orphaned.
    func stopAndWait() {
        queue.sync { running = false; process?.terminate(); process = nil }
    }

    private func makeProcess(_ arguments: [String]) -> Process {
        let p = Process()
        p.executableURL = URL(filePath: "/usr/bin/perl")
        p.arguments = [script.path, framework.path] + arguments
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        return p
    }

    private func launch() {
        guard running else { return }
        buffer.removeAll(); accumulator = PayloadAccumulator()
        let p = makeProcess(["stream", "--debounce=50"])
        let pipe = Pipe()
        p.standardOutput = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            guard let self else { return }
            queue.async { self.consume(data) }
        }
        p.terminationHandler = { [weak self] ended in
            guard let self else { return }
            queue.async { self.ended(ended) }
        }
        do { try p.run(); process = p } catch {
            Log.media.error("The media adapter did not start: \(error.localizedDescription)")
            onAvailability(false)
        }
    }

    private func ended(_ p: Process) {
        guard running, process === p else { return }
        process = nil
        failures += 1
        guard failures <= 6 else { onAvailability(false); return }
        queue.asyncAfter(deadline: .now() + min(30, pow(2, Double(failures)))) { [weak self] in self?.launch() }
    }

    private func consume(_ data: Data) {
        buffer.append(data)
        var changed = false
        while let newline = buffer.firstIndex(of: 0x0A) {
            changed = accumulator.apply(line: Data(buffer[buffer.startIndex..<newline])) || changed
            buffer.removeSubrange(buffer.startIndex...newline)
        }
        guard changed else { return }
        failures = 0
        onAvailability(true)
        let payload = accumulator.payload
        let art = (payload["artworkData"] as? String).flatMap { Data(base64Encoded: $0, options: .ignoreUnknownCharacters) }
        onUpdate(Update(playing: NowPlaying(payload: payload), artwork: art))
    }

    func send(_ command: MediaCommand) { run(["send", String(command.rawValue)]) }
    func seek(_ seconds: Double) { run(["seek", String(Int(seconds * 1_000_000))]) }

    private func run(_ arguments: [String]) {
        queue.async { [self] in
            let p = makeProcess(arguments)
            p.standardOutput = FileHandle.nullDevice
            do { try p.run() } catch { Log.media.error("Media command failed: \(error.localizedDescription)") }
        }
    }
}
