import Foundation
import Darwin

// knotch-hook <tool> [--reply]
// Reads the hook JSON from stdin, sends a summary to Knotch over a local socket and, with --reply, prints the decision.
// Golden rule: any failure exits with code 0 and no decision, so the agent never gets stuck.
signal(SIGPIPE, SIG_IGN)
let arguments = CommandLine.arguments
guard arguments.count >= 2 else { exit(0) }
let provider = arguments[1], wantsReply = arguments.contains("--reply")
let started = Date().timeIntervalSince1970
// These tools expect a JSON object even when there is nothing to say.
func finish(_ output: String = "") -> Never {
    let text = output.isEmpty && ["antigravity", "cursor", "gemini"].contains(provider) ? "{}" : output
    FileHandle.standardOutput.write(Data(text.utf8))
    exit(0)
}

func connectSocket() -> Int32? {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return nil }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let path = Array((NSHomeDirectory() + "/.knotch/knotch.sock").utf8)
    guard path.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path) }
    var timeout = timeval(tv_sec: wantsReply ? 600 : 2, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    var sending = timeval(tv_sec: 2, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &sending, socklen_t(MemoryLayout<timeval>.size))
    let size = socklen_t(MemoryLayout<sockaddr_un>.size)
    let ok = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, size) } }
    guard ok == 0 else { close(fd); return nil }
    return fd
}

/// `watching`: the agent's process. If it dies while we wait, the request no longer exists.
func exchange(_ object: [String: Any], waiting: Bool, watching: Int? = nil) -> String? {
    guard var data = try? JSONSerialization.data(withJSONObject: object), let fd = connectSocket() else { return nil }
    defer { close(fd) }
    data.append(0x0A)
    let sent = data.withUnsafeBytes { raw -> Bool in
        var offset = 0
        while offset < raw.count {
            let n = write(fd, raw.baseAddress! + offset, raw.count - offset)
            if n <= 0 { return false }
            offset += n
        }
        return true
    }
    guard sent, waiting else { return "" }
    var output = Data(), chunk = [UInt8](repeating: 0, count: 4096)
    while true {
        if let watching {
            var ready = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let result = poll(&ready, 1, 1000)
            if result == 0 || (result < 0 && errno == EINTR) {
                if kill(pid_t(watching), 0) != 0, errno == ESRCH { return "" }
                continue
            }
        }
        let n = read(fd, &chunk, chunk.count)
        if n <= 0 { break }
        output.append(contentsOf: chunk[0..<n])
    }
    return String(decoding: output, as: UTF8.self)
}

// Local automation: knotch-hook ctl <command> [argument]
if provider == "ctl" {
    guard arguments.count >= 3 else { print("usage: knotch-hook ctl toggle|expand|collapse|status [widget]"); exit(0) }
    guard let answer = exchange(["ctl": Array(arguments.dropFirst(2))], waiting: true) else { print("Knotch is not running."); exit(1) }
    print(answer)
    exit(0)
}

let raw = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONSerialization.jsonObject(with: raw) as? [String: Any] else { finish() }

// Only the necessary fields get through. Prompts, model replies and tool output are left out.
let allowed: Set<String> = [
    "session_id", "conversation_id", "conversationId", "rootConversationId", "cwd", "workspacePaths", "workspace_roots",
    "hook_event_name", "hookEventName", "tool_name", "error_type", "notification_type", "source", "reason", "model", "model_id",
    "modelName", "terminationReason", "fullyIdle", "status", "agent_id", "permission_mode", "is_background_agent", "rate_limits",
    "context_window",
]
var payload = input.filter { allowed.contains($0.key) }
func short(_ value: Any?, _ limit: Int) -> String? { (value as? String).map { String($0.prefix(limit)) } }
for key in ["error", "error_message", "message", "error_details"] { if let text = short(input[key], 300) { payload[key] = text } }

func trimmed(_ value: Any?) -> [String: Any] {
    guard let dictionary = value as? [String: Any] else { return [:] }
    let useful: Set<String> = ["command", "cmd", "CommandLine", "description", "file_path", "notebook_path", "path", "Path", "pattern", "query", "url"]
    return dictionary.filter { useful.contains($0.key) }.compactMapValues { short($0, 400) }
}
if wantsReply {
    payload["tool_input"] = input["tool_input"] // in full: this is what the user is about to authorize
} else if input["tool_input"] != nil {
    payload["tool_input"] = trimmed(input["tool_input"])
}
if let call = input["toolCall"] as? [String: Any] { payload["toolCall"] = ["name": call["name"] ?? "", "args": trimmed(call["args"])] }
if let tasks = input["background_tasks"] as? [[String: Any]] { payload["background_types"] = tasks.compactMap { $0["type"] as? String } }

func processInfo(_ pid: Int32) -> proc_bsdinfo? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? info : nil
}
var ancestors: [Int] = [], agent: Int?, tty: String?, current = getppid()
while current > 1, ancestors.count < 16, let info = processInfo(current) {
    ancestors.append(Int(current))
    let name = withUnsafeBytes(of: info.pbi_comm) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    if agent == nil, !["sh", "bash", "zsh", "dash"].contains(name) { agent = Int(current) }
    if tty == nil, info.e_tdev != UInt32.max, let device = devname(dev_t(bitPattern: info.e_tdev), S_IFCHR) {
        let value = String(cString: device)
        if value != "??" { tty = "/dev/" + value }
    }
    current = Int32(bitPattern: info.pbi_ppid)
}
let environment = ProcessInfo.processInfo.environment.filter { ["TERM_PROGRAM", "ITERM_SESSION_ID", "__CFBundleIdentifier"].contains($0.key) }

var message: [String: Any] = ["v": 1, "provider": provider, "time": started, "reply": wantsReply, "ancestors": ancestors, "env": environment, "payload": payload]
if let agent { message["pid"] = agent }
if let tty { message["tty"] = tty }

if arguments.contains("--statusline") {
    _ = exchange(message, waiting: false)
    let model = (input["model"] as? [String: Any])?["display_name"] as? String ?? "Claude"
    let used = ((input["context_window"] as? [String: Any])?["used_percentage"] as? NSNumber)?.intValue
    print(used.map { "\(model) · context \($0)%" } ?? model)
    exit(0)
}
finish(exchange(message, waiting: wantsReply, watching: agent) ?? "")
