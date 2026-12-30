// Use the system's own per-source Now Playing controls for background players.
import AppKit
import ApplicationServices

struct Request: Decodable {
    enum Action: String, Decodable { case play, pause, next }
    let title: String
    let artist: String
    let action: Action
}

func attribute<T>(_ element: AXUIElement, _ key: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value as? T
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    attribute(element, kAXChildrenAttribute) ?? []
}

func application(_ bundle: String) -> AXUIElement? {
    guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first?.processIdentifier else { return nil }
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 0.2)
    return element
}

func findExtra(_ element: AXUIElement, depth: Int) -> AXUIElement? {
    guard depth >= 0 else { return nil }
    let identifier: String? = attribute(element, kAXIdentifierAttribute)
    if identifier == "com.apple.menuextra.now-playing" { return element }
    let role: String? = attribute(element, kAXRoleAttribute)
    if depth < 7 && role == kAXApplicationRole { return nil }
    if role == kAXMenuRole || role == kAXMenuItemRole { return nil }
    return children(element).lazy.compactMap { findExtra($0, depth: depth - 1) }.first
}

func menuExtra(_ center: AXUIElement) -> AXUIElement? {
    for app in [application("com.apple.MenuBarAgent"), center, application("com.apple.systemuiserver")].compactMap({ $0 }) {
        if let menu: AXUIElement = attribute(app, "AXExtrasMenuBar"), let item = findExtra(menu, depth: 3) { return item }
        if let item = findExtra(app, depth: 7) { return item }
    }
    return nil
}

struct MediaRow {
    let label: String
    let buttons: [AXUIElement]
}

func mediaRows(_ element: AXUIElement, depth: Int = 6) -> [MediaRow] {
    guard depth > 0 else { return [] }
    let items = children(element)
    let buttons = items.filter { (attribute($0, kAXRoleAttribute) as String?) == kAXButtonRole }
    let ids = buttons.compactMap { attribute($0, kAXIdentifierAttribute) as String? }
    if ids.contains("play.fill") || ids.contains("pause.fill"),
       let label = items.first(where: { (attribute($0, kAXRoleAttribute) as String?) == kAXStaticTextRole }),
       let name: String = attribute(label, kAXValueAttribute) {
        return [MediaRow(label: name.precomposedStringWithCanonicalMapping, buttons: buttons)]
    }
    return items.flatMap { mediaRows($0, depth: depth - 1) }
}

func matches(_ row: MediaRow, request: Request) -> Bool {
    let title = request.title.precomposedStringWithCanonicalMapping
    if row.label == title { return request.artist.isEmpty }
    let prefix = title + ", "
    guard row.label.hasPrefix(prefix) else { return false }
    if request.artist.isEmpty { return true }
    let artist = request.artist.precomposedStringWithCanonicalMapping
    let detail = row.label.dropFirst(prefix.count)
    return detail == artist || [" – ", " — ", " - "].contains { detail.hasPrefix(artist + $0) }
}

func windows(_ center: AXUIElement) -> [AXUIElement] {
    attribute(center, kAXWindowsAttribute) ?? []
}

func press(_ element: AXUIElement) -> Bool {
    AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
}

func send(_ request: Request, center: AXUIElement) -> Bool {
    var panel = windows(center).first
    var openedByKnotch: AXUIElement?
    if panel == nil {
        guard let extra = menuExtra(center), press(extra) else { return false }
        openedByKnotch = extra
        let deadline = ProcessInfo.processInfo.systemUptime + 0.65
        repeat {
            Thread.sleep(forTimeInterval: 0.025)
            panel = windows(center).first
        } while panel == nil && ProcessInfo.processInfo.systemUptime < deadline
    }
    guard let panel else { return false }
    defer {
        // Keep a popover the user opened. Close ours only while the same panel is still on screen.
        if let extra = openedByKnotch, windows(center).contains(where: { CFEqual($0, panel) }) { _ = press(extra) }
    }
    var rows = mediaRows(panel)
    if openedByKnotch != nil {
        let deadline = ProcessInfo.processInfo.systemUptime + 0.35
        while rows.isEmpty && ProcessInfo.processInfo.systemUptime < deadline {
            Thread.sleep(forTimeInterval: 0.025)
            rows = mediaRows(panel)
        }
    }
    let matching = rows.filter { matches($0, request: request) }
    guard matching.count == 1, let row = matching.first else { return false }
    let identifier = request.action == .next ? "forward.fill" : request.action.rawValue + ".fill"
    guard let button = row.buttons.first(where: { (attribute($0, kAXIdentifierAttribute) as String?) == identifier }) else {
        // The source can reach the requested state while the popover is opening.
        let opposite = request.action == .play ? "pause.fill" : "play.fill"
        return request.action != .next && row.buttons.contains { (attribute($0, kAXIdentifierAttribute) as String?) == opposite }
    }
    return (attribute(button, kAXEnabledAttribute) as Bool?) != false && press(button)
}

guard AXIsProcessTrusted(), let center = application("com.apple.controlcenter") else { exit(3) }
if CommandLine.arguments.dropFirst().first == "available" { exit(menuExtra(center) == nil ? 3 : 0) }
guard let line = readLine(), let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)),
      !request.title.isEmpty else { exit(2) }
exit(send(request, center: center) ? 0 : 3)
