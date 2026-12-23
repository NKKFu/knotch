import Foundation
import CoreServices

/// FSEvents with the changed paths. The kernel tells us; there is no periodic scan.
nonisolated final class DirectoryWatcher: @unchecked Sendable {
    private var stream: FSEventStreamRef?
    private let handler: @Sendable ([String]) -> Void
    private let queue: DispatchQueue

    init?(paths: [String], latency: Double, queue: DispatchQueue, handler: @escaping @Sendable ([String]) -> Void) {
        self.handler = handler; self.queue = queue
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        let callback: FSEventStreamCallback = { _, info, _, paths, _, _ in
            guard let info else { return }
            let list = Unmanaged<CFArray>.fromOpaque(paths).takeUnretainedValue() as? [String] ?? []
            Unmanaged<DirectoryWatcher>.fromOpaque(info).takeUnretainedValue().handler(list)
        }
        let flags = kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagUseCFTypes | kFSEventStreamCreateFlagNoDefer
        guard let stream = FSEventStreamCreate(nil, callback, &context, paths as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow),
                                               latency, FSEventStreamCreateFlags(flags)) else { return nil }
        FSEventStreamSetDispatchQueue(stream, queue)
        FSEventStreamStart(stream)
        self.stream = stream
    }
    func stop() {
        guard let stream else { return }
        FSEventStreamStop(stream); FSEventStreamInvalidate(stream); FSEventStreamRelease(stream)
        self.stream = nil
    }
    deinit { stop() }
}

/// Writes to specific files. FSEvents only reports a file once it is closed, and Codex keeps its logs open.
nonisolated final class FileWatcher: @unchecked Sendable {
    private var sources: [String: any DispatchSourceFileSystemObject] = [:]
    private var pending: Set<String> = []
    private let queue: DispatchQueue, handler: @Sendable (String) -> Void

    init(queue: DispatchQueue, handler: @escaping @Sendable (String) -> Void) { self.queue = queue; self.handler = handler }

    /// Call on `queue`. One descriptor per file, which does not keep it from being moved or deleted.
    func watch(_ path: String) {
        guard sources[path] == nil else { return }
        let descriptor = open(path, O_EVTONLY | O_CLOEXEC)
        guard descriptor >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: [.write, .extend, .delete, .rename], queue: queue)
        source.setEventHandler { [weak self, weak source] in
            guard let self, let source else { return }
            if !source.data.isDisjoint(with: [.delete, .rename]) { self.unwatch(path); return }
            // Bursts of lines become a single read.
            guard self.pending.insert(path).inserted else { return }
            self.queue.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self, self.pending.remove(path) != nil, self.sources[path] != nil else { return }
                self.handler(path)
            }
        }
        source.setCancelHandler { close(descriptor) }
        sources[path] = source
        source.resume()
    }
    func unwatch(_ path: String) { sources.removeValue(forKey: path)?.cancel(); pending.remove(path) }
    func stop() { sources.values.forEach { $0.cancel() }; sources = [:]; pending = [] }
    deinit { stop() }
}

nonisolated extension URL {
    /// Path as FSEvents reports it. `resolvingSymlinksInPath` strips "/private" and would break the comparison.
    var realLocation: URL {
        guard let real = realpath(path, nil) else { return self }
        defer { free(real) }
        return URL(filePath: String(cString: real))
    }
}
