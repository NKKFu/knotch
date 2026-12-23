import AppKit
import SwiftUI
import KnotchCore
import AnimationEngine
import WidgetSystem

/// Keeps one surface per chosen screen and follows display, Space and full-screen changes.
public final class WindowManager {
    private let state: NotchState, registry: WidgetRegistry, prefs: Preferences
    private var controllers: [CGDirectDisplayID: ScreenController] = [:]
    private var tokens: [NSObjectProtocol] = []
    private var fullscreenCheck: Task<Void, Never>?
    public var onDrop: (([URL]) -> Bool)?
    public var openSettings: () -> Void = {}

    public init(state: NotchState, registry: WidgetRegistry, prefs: Preferences) {
        self.state = state; self.registry = registry; self.prefs = prefs
    }

    public func start() {
        rebuild()
        func observe(_ center: NotificationCenter, _ name: Notification.Name, _ action: @escaping @MainActor (WindowManager) -> Void) {
            tokens.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if let self { action(self) } }
            })
        }
        observe(.default, NSApplication.didChangeScreenParametersNotification) { $0.rebuild() }
        let workspace = NSWorkspace.shared.notificationCenter
        observe(workspace, NSWorkspace.activeSpaceDidChangeNotification) { $0.scheduleFullscreenCheck() }
        observe(workspace, NSWorkspace.didActivateApplicationNotification) { $0.scheduleFullscreenCheck() }
        prefs.onChange { [weak self] old, new in
            if old.display != new.display || old.showOnDisplaysWithoutNotch != new.showOnDisplaysWithoutNotch { self?.rebuild() }
        }
    }

    public func stop() {
        controllers.values.forEach { $0.tearDown() }
        controllers = [:]
    }

    /// Screen under the cursor, if it has a surface; otherwise the first available.
    public var preferredDisplay: CGDirectDisplayID? {
        let mouse = NSEvent.mouseLocation
        let under = NSScreen.screens.first { $0.frame.contains(mouse) }?.displayID
        if let under, controllers[under] != nil { return under }
        return controllers.keys.min()
    }

    public func toggle(_ widget: WidgetID? = nil) {
        if state.inputs.expanded, widget == nil || state.selection == widget { state.collapse(); return }
        guard let display = preferredDisplay else { return }
        state.expand(widget, on: display)
    }

    public static func screens(for target: DisplayTarget, includeWithoutNotch: Bool) -> [NSScreen] {
        let all = NSScreen.screens
        let picked: [NSScreen] = switch target {
        case .builtIn: all.filter(\.isBuiltIn)
        case .main: all.first.map { [$0] } ?? []
        case .all: all
        case .specific(let uuid): all.filter { $0.uuid == uuid }
        }
        // Lid closed or display unplugged: uses the main screen.
        let usable = picked.isEmpty ? Array(all.prefix(1)) : picked
        return usable.filter { includeWithoutNotch || $0.physicalNotch != nil }
    }

    private func rebuild() {
        let screens = Self.screens(for: prefs.display, includeWithoutNotch: prefs.showOnDisplaysWithoutNotch)
        let wanted = Set(screens.map(\.displayID))
        for (id, controller) in controllers where !wanted.contains(id) {
            controller.tearDown(); controllers[id] = nil
        }
        if let active = state.activeDisplay, state.isPinned, !wanted.contains(active) { state.collapse(force: true) }
        for screen in screens {
            if let existing = controllers[screen.displayID] {
                existing.update(screen: screen, fullscreen: Self.isFullscreen(screen))
            } else {
                let controller = ScreenController(screen: screen, state: state, registry: registry, prefs: prefs) { [weak self] in
                    self?.openSettings()
                }
                controller.onDrop = { [weak self] in self?.onDrop?($0) ?? false }
                controller.setFullscreen(Self.isFullscreen(screen))
                controllers[screen.displayID] = controller
            }
        }
    }

    private func scheduleFullscreenCheck() {
        fullscreenCheck?.cancel()
        fullscreenCheck = Task { [weak self] in
            // A Space transition takes about half a second; the second reading confirms the final state.
            for delay in [120, 650] {
                try? await Task.sleep(for: .milliseconds(delay))
                guard let self, !Task.isCancelled else { return }
                for screen in NSScreen.screens { self.controllers[screen.displayID]?.setFullscreen(Self.isFullscreen(screen)) }
            }
        }
    }

    /// Type of the visible space on each screen, according to the window server (4 = full screen).
    /// Private interface, resolved at run time: if it goes away, reading the windows takes over.
    static func spaceIsFullscreen(_ screen: NSScreen) -> Bool? {
        typealias Connection = @convention(c) () -> Int32
        typealias Spaces = @convention(c) (Int32) -> Unmanaged<CFArray>?
        let process = UnsafeMutableRawPointer(bitPattern: -2)
        guard let connection = dlsym(process, "CGSMainConnectionID"), let spaces = dlsym(process, "CGSCopyManagedDisplaySpaces"),
              let list = unsafeBitCast(spaces, to: Spaces.self)(unsafeBitCast(connection, to: Connection.self)())?.takeRetainedValue() as? [[String: Any]]
        else { return nil }
        // "Main" when the screens share the same spaces.
        let entry = list.first { $0["Display Identifier"] as? String == screen.uuid } ?? list.first { $0["Display Identifier"] as? String == "Main" }
        guard let type = (entry?["Current Space"] as? [String: Any])?["type"] as? Int else { return nil }
        return type == 4
    }

    /// It is full screen when an ordinary window covers the screen and the menu bar is absent.
    static func isFullscreen(_ screen: NSScreen) -> Bool {
        if let known = spaceIsFullscreen(screen) { return known }
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return false }
        let bounds = CGDisplayBounds(screen.displayID)
        var covered = false
        for window in list {
            guard let raw = window[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: raw),
                  bounds.intersects(rect), let layer = window[kCGWindowLayer as String] as? Int else { continue }
            if layer == Int(CGWindowLevelForKey(.mainMenuWindow)), rect.width >= bounds.width - 1,
               rect.minY >= bounds.minY - 1, window[kCGWindowOwnerName as String] as? String == "Window Server" { return false }
            if layer == 0, rect.width >= bounds.width - 1, rect.height >= bounds.height - screen.safeAreaInsets.top - 1 { covered = true }
        }
        return covered
    }

    // MARK: Diagnostics

    /// Shown by `status` and Copy diagnostics.
    public var diagnostics: [String: String] {
        Dictionary(uniqueKeysWithValues: controllers.map { ("display-\($0.key)", "\($0.value.phase.rawValue) \($0.value.panelFrame)" + $0.value.testDetail) })
    }

    #if DEBUG
    public func capture(to url: URL) -> Bool {
        guard let controller = controllers[state.activeDisplay ?? 0] ?? controllers.values.first,
              let image = controller.capture(),
              let data = WindowCapture.png(image) else { return false }
        return (try? data.write(to: url)) != nil
    }
    /// Real animation frames, with the window frame in the file name, for visual inspection.
    public func record(to folder: URL, seconds: Double) {
        guard let controller = controllers[state.activeDisplay ?? 0] ?? controllers.values.first else { return }
        Task {
            var frames: [(CGImage, CGRect, Double)] = []
            let start = CACurrentMediaTime()
            while CACurrentMediaTime() - start < seconds {
                if let image = controller.capture() { frames.append((image, controller.panelFrame, CACurrentMediaTime() - start)) }
                try? await Task.sleep(for: .milliseconds(8))
            }
            for (image, frame, time) in frames {
                try? WindowCapture.png(image)?.write(to: folder.appending(path: String(format: "%05d_%d_%d.png", Int(time * 1000), Int(frame.minX), Int(frame.maxY))))
            }
        }
    }
    /// For visual tests only: triggers the same path as the cursor.
    public func peek() -> Bool { controllers.values.forEach { $0.beginPeek() }; return controllers.values.allSatisfy(\.peeking) }
    #endif
}

/// Interactive preview in Settings: the same surface and the same real content, on an isolated stage.
public struct SurfacePreview: NSViewRepresentable {
    let state: NotchState, registry: WidgetRegistry, prefs: Preferences, phase: NotchPhase

    public init(state: NotchState, registry: WidgetRegistry, prefs: Preferences, phase: NotchPhase) {
        self.state = state; self.registry = registry; self.prefs = prefs; self.phase = phase
    }

    @Observable public final class Model { var phase: NotchPhase = .idle }

    public final class Coordinator {
        let model = Model()
        var surface: SurfaceView?
        let surfaceContext = SurfaceContext(metrics: SurfaceMetrics(notch: CGSize(width: 185, height: 32), hasPhysicalNotch: true), display: 0, isPreview: true)
    }
    public func makeCoordinator() -> Coordinator { Coordinator() }

    public func makeNSView(context: Context) -> NSView {
        let coordinator = context.coordinator, model = coordinator.model
        let surface = SurfaceView(content: RootView(
            state: state, registry: registry, prefs: prefs,
            context: coordinator.surfaceContext,
            phase: { model.phase }, openSettings: {}))
        coordinator.surface = surface
        surface.setEdge(color: NSColor.white.withAlphaComponent(0.1), animated: false)
        return surface
    }

    public func updateNSView(_ view: NSView, context: Context) {
        guard let surface = context.coordinator.surface else { return }
        let growing = phase == .expanded
        context.coordinator.model.phase = phase
        let below = prefs.activityPlacement == .below, surfaceContext = context.coordinator.surfaceContext
        if surfaceContext.metrics.compactBelow != below { surfaceContext.metrics.compactBelow = below }
        let shape = surfaceContext.metrics.shape(for: phase, wing: phase == .idle ? 0 : CompactView.wing(registry.compactItems),
                                                      notice: nil, prefs: prefs.data)
        guard shape != surface.shape else { return }
        surface.morph(to: shape, spring: growing ? .opening(prefs.motion, speed: prefs.animationSpeed) : .closing(speed: prefs.animationSpeed),
                      elevated: growing, animated: !Motion.reduced)
    }
}
