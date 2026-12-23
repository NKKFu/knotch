import Foundation
import Darwin
import os
import KnotchCore
import AgentManager

/// Local server on a Unix socket only the user can reach. There is no network port.
public nonisolated final class HookServer: @unchecked Sendable {
    /// A connection waiting for an answer. It can be answered only once.
    public final class Reply: @unchecked Sendable {
        private let lock = OSAllocatedUnfairLock<Int32>(initialState: -1)
        fileprivate init(fd: Int32) { lock.withLock { $0 = fd } }
        fileprivate var onFinish: (@Sendable () -> Void)?
        public func send(_ text: String) {
            let fd = lock.withLock { value in defer { value = -1 }; return value }
            guard fd >= 0 else { return }
            var bytes = Array(text.utf8)[...]
            while !bytes.isEmpty {
                let n = bytes.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
                if n > 0 { bytes = bytes.dropFirst(n) } else if errno != EINTR { break }
            }
            if let onFinish { onFinish() } else { close(fd) }
        }
        fileprivate func abandon() -> Bool { lock.withLock { value in defer { value = -1 }; return value >= 0 } }
        deinit { send("") }
    }
    public struct Message: @unchecked Sendable {
        public let object: [String: Any]
        public let reply: Reply
    }

    private let path: String
    private let queue = DispatchQueue(label: "app.knotch.hooks", qos: .userInitiated)
    private var listener: DispatchSourceRead?
    private var fd: Int32 = -1
    private let onMessage: @Sendable (Message, _ onHangup: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) -> Void

    /// `onHangup` sets what to do if the other side gives up before the answer.
    public init(path: String, onMessage: @escaping @Sendable (Message, @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) -> Void) {
        self.path = path; self.onMessage = onMessage
    }

    public func start() throws {
        let directory = URL(filePath: path).deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(directory.path, 0o700)
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw POSIXError(.EIO) }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { throw POSIXError(.ENAMETOOLONG) }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
        unlink(path)
        let size = socklen_t(MemoryLayout<sockaddr_un>.size)
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) } }
        guard bound == 0, chmod(path, 0o600) == 0, listen(fd, 64) == 0 else {
            close(fd); fd = -1
            throw POSIXError(.init(rawValue: errno) ?? .EIO)
        }
        _ = fcntl(fd, F_SETFL, O_NONBLOCK)
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
        source.setEventHandler { [weak self] in self?.accept() }
        source.resume()
        listener = source
    }

    public func stop() {
        listener?.cancel(); listener = nil
        if fd >= 0 { close(fd); unlink(path); fd = -1 }
    }

    private func accept() {
        while true {
            let client = Darwin.accept(fd, nil, nil)
            guard client >= 0 else { return }
            var uid: uid_t = 0, gid: gid_t = 0
            guard getpeereid(client, &uid, &gid) == 0, uid == getuid() else { close(client); continue }
            var on: Int32 = 1
            setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
            _ = fcntl(client, F_SETFD, FD_CLOEXEC)
            _ = fcntl(client, F_SETFL, O_NONBLOCK)
            read(client)
        }
    }

    private final class Connection: @unchecked Sendable { var buffer = Data(); var reply: Reply?; var hangup: (@Sendable () -> Void)? }

    private func read(_ client: Int32) {
        let connection = Connection()
        let source = DispatchSource.makeReadSource(fileDescriptor: client, queue: queue)
        source.setCancelHandler { close(client) }
        source.setEventHandler { [self] in
            var chunk = [UInt8](repeating: 0, count: 65536)
            let n = Darwin.read(client, &chunk, chunk.count)
            if n < 0, errno == EAGAIN || errno == EINTR { return }
            if n <= 0 {
                if connection.reply?.abandon() == true { connection.hangup?() }
                source.cancel()
                return
            }
            guard connection.reply == nil else { return }
            connection.buffer.append(contentsOf: chunk[0..<n])
            guard connection.buffer.count < 4_000_000 else { source.cancel(); return }
            guard let newline = connection.buffer.firstIndex(of: 0x0A) else { return }
            guard let object = try? JSONSerialization.jsonObject(with: connection.buffer[..<newline]) as? [String: Any] else { source.cancel(); return }
            connection.buffer = Data()
            let reply = Reply(fd: client)
            reply.onFinish = { [queue] in queue.async { source.cancel() } }
            connection.reply = reply
            onMessage(Message(object: object, reply: reply)) { action in self.queue.async { connection.hangup = action } }
        }
        source.resume()
    }
}
