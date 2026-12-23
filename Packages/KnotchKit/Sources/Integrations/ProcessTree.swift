import Foundation
import Darwin
import AgentManager

public nonisolated enum ProcessTree {
    static func info(_ pid: Int32) -> proc_bsdinfo? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? info : nil
    }
    public static func ancestors(of pid: Int32) -> [Int32] {
        var result: [Int32] = [], current = pid
        while current > 1, result.count < 16, let info = info(current) {
            result.append(current)
            current = Int32(bitPattern: info.pbi_ppid)
        }
        return result
    }
    public static func tty(of pid: Int32) -> String? {
        guard let info = info(pid), info.e_tdev != UInt32.max, let name = devname(dev_t(bitPattern: info.e_tdev), S_IFCHR) else { return nil }
        let value = String(cString: name)
        return value == "??" ? nil : "/dev/" + value
    }
    /// Tools with a process open right now, by executable path.
    public static func runningProviders() -> Set<AgentProvider> {
        var pids = [Int32](repeating: 0, count: 8192), found: Set<AgentProvider> = []
        let count = Int(proc_listallpids(&pids, Int32(pids.count * MemoryLayout<Int32>.size)))
        var buffer = [CChar](repeating: 0, count: 4096)
        for pid in pids.prefix(max(0, count)) where pid > 0 {
            let length = Int(proc_pidpath(pid, &buffer, UInt32(buffer.count)))
            guard length > 0 else { continue }
            if let provider = provider(ofExecutable: String(decoding: buffer.prefix(length).map { UInt8(bitPattern: $0) }, as: UTF8.self)) { found.insert(provider) }
        }
        return found
    }
    static func provider(ofExecutable path: String) -> AgentProvider? {
        let name = path.split(separator: "/").last.map(String.init) ?? ""
        if name == "claude" || path.contains("/claude/versions/") { return .claude }
        if name == "codex" || path.contains("/Codex.app/Contents/MacOS/") || path.contains("/.codex/packages/") { return .codex }
        if name == "agy" || path.contains("/Antigravity.app/Contents/MacOS/") { return .antigravity }
        if name == "opencode" || name == "opencode-cli" || path.contains("/OpenCode.app/Contents/MacOS/") { return .opencode }
        if name == "cursor-agent" || path.contains("/Cursor.app/Contents/MacOS/") { return .cursor }
        return nil
    }
    /// Does this process still have the file open? Looks only at its descriptors, so it is cheap.
    static func holds(_ pid: Int32, _ path: String) -> Bool {
        let size = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
        guard size > 0 else { return false }
        var list = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(size) / MemoryLayout<proc_fdinfo>.stride + 16)
        let used = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, &list, Int32(list.count * MemoryLayout<proc_fdinfo>.stride))
        guard used > 0 else { return false }
        for entry in list.prefix(Int(used) / MemoryLayout<proc_fdinfo>.stride) where entry.proc_fdtype == UInt32(PROX_FDTYPE_VNODE) {
            var info = vnode_fdinfowithpath()
            guard proc_pidfdinfo(pid, entry.proc_fd, PROC_PIDFDVNODEPATHINFO, &info, Int32(MemoryLayout<vnode_fdinfowithpath>.size)) > 0 else { continue }
            if withUnsafeBytes(of: &info.pvip.vip_path, { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }) == path { return true }
        }
        return false
    }
    /// The user's processes that have the file open. Reads only the system table, not the file.
    static func holders(of path: String) -> [Int32] {
        var pids = [Int32](repeating: 0, count: 64)
        let bytes = proc_listpidspath(UInt32(PROC_ALL_PIDS), 0, path, 0, &pids, Int32(pids.count * MemoryLayout<Int32>.size))
        return bytes > 0 ? pids.prefix(Int(bytes) / MemoryLayout<Int32>.size).filter { $0 > 0 && $0 != getpid() } : []
    }
}

/// Owner of each file. Searching every process takes hundreds of milliseconds,
/// so the last owner is checked first and an absence is trusted for two seconds.
nonisolated final class FileOwners {
    private var known: [String: Int32] = [:]
    private var absent: [String: Date] = [:]
    private(set) var searches = 0

    func owner(of path: String, fresh: Bool = false) -> Int32? {
        if let pid = known[path] {
            if ProcessTree.holds(pid, path) { return pid }
            known[path] = nil
        }
        if !fresh, let since = absent[path], since.timeIntervalSinceNow > -2 { return nil }
        searches += 1
        let pid = ProcessTree.holders(of: path).first
        known[path] = pid
        absent[path] = pid == nil ? .now : nil
        return pid
    }
}
