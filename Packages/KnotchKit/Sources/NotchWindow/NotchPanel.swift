import AppKit
import SwiftUI
import Observation
import KnotchCore
import AnimationEngine
import WidgetSystem

/// Non-activating panel: takes clicks and, only when a text field needs it, the keyboard — without activating the app.
final class NotchPanel: NSPanel {
    var onCancel: (() -> Void)?

    init() {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isFloatingPanel = true
        becomesKeyOnlyIfNeeded = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        isMovable = false
        animationBehavior = .none
        level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        title = "Knotch"
    }
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
    override func cancelOperation(_ sender: Any?) { onCancel?() }
}

/// Cursor, click, gesture and drag events over the silhouette.
final class InteractiveSurface: NSView {
    let surface: SurfaceView
    /// Entry point, in screen coordinates.
    var onEnter: ((CGPoint) -> Void)?
    /// The cursor moving anywhere in the window, shadow included.
    var onMove: (() -> Void)?
    var onClick: (() -> Void)?
    var onSwipe: ((CGVector) -> Void)?
    var onDragEnter: (() -> Bool)?
    var onDragExit: (() -> Void)?
    var onDrop: (([URL]) -> Bool)?
    var contentIsInteractive = false
    var followsCursor = false
    var sensitivity: Double = 4 { didSet { needsLayout = true } }
    private var area: NSTrackingArea?
    private var moveArea: NSTrackingArea?
    private var swipe = CGVector.zero
    private var swipeFired = false

    init(surface: SurfaceView) {
        self.surface = surface
        super.init(frame: .zero)
        wantsLayer = true
        surface.autoresizingMask = [.width, .height]
        addSubview(surface)
        registerForDraggedTypes([.fileURL])
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        surface.frame = bounds
        refreshTracking()
    }

    func refreshTracking() {
        if let area { removeTrackingArea(area) }
        let w = surface.shape.width + 2 * sensitivity, h = max(2, surface.shape.height + sensitivity)
        let rect = NSRect(x: bounds.midX - w / 2, y: bounds.maxY - h, width: w, height: h)
        let next = NSTrackingArea(rect: rect, options: [.mouseEnteredAndExited, .activeAlways], owner: self)
        addTrackingArea(next)
        area = next
        if let moveArea { removeTrackingArea(moveArea); self.moveArea = nil }
        guard followsCursor else { return }
        let whole = NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeAlways], owner: self)
        addTrackingArea(whole)
        moveArea = whole
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = superview.map { convert(point, from: $0) } ?? point
        guard surface.contains(local, margin: contentIsInteractive ? 0 : sensitivity) else { return nil }
        guard contentIsInteractive else { return self }
        return surface.hitTest(local) ?? self
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseEntered(with event: NSEvent) { onEnter?(window?.convertPoint(toScreen: event.locationInWindow) ?? NSEvent.mouseLocation) }
    override func mouseMoved(with event: NSEvent) { onMove?() }
    override func mouseDown(with event: NSEvent) { if !contentIsInteractive { onClick?() } }

    override func scrollWheel(with event: NSEvent) {
        guard event.hasPreciseScrollingDeltas, event.momentumPhase.isEmpty else { return }
        if event.phase == .began { swipe = .zero; swipeFired = false }
        guard !swipeFired else { return } // one trigger per gesture
        let sign: Double = event.isDirectionInvertedFromDevice ? 1 : -1
        swipe.dx += event.scrollingDeltaX * sign
        swipe.dy += event.scrollingDeltaY * sign
        if hypot(swipe.dx, swipe.dy) > 34 {
            swipeFired = true
            onSwipe?(swipe)
        }
    }

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        // Drags that start on the shelf do not come back to it.
        guard sender.draggingSource == nil, onDragEnter?() == true else { return [] }
        return .copy
    }
    override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation { sender.draggingSource == nil ? .copy : [] }
    override func draggingExited(_ sender: (any NSDraggingInfo)?) { onDragExit?() }
    override func draggingEnded(_ sender: any NSDraggingInfo) { onDragExit?() }
    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        return !urls.isEmpty && onDrop?(urls) == true
    }
}

/// One surface per screen.
final class ScreenController {
    let display: CGDirectDisplayID
    private let state: NotchState, registry: WidgetRegistry, prefs: Preferences
    private let context: SurfaceContext
    private let panel = NotchPanel()
    private let surface: SurfaceView
    private let root: InteractiveSurface
    private var screenFrame: CGRect
    private var isFullscreen = false { didSet { if oldValue != isFullscreen { apply() } } }
    private var active = true
    private var watch: Task<Void, Never>?
    private var clickMonitor: Any?
    private var moveMonitor: Any?
    /// Panel or notice with a shadow: the window is larger than the drawing.
    private var elevated = false
    /// Hidden at the cursor's request, to reach what is behind.
    private(set) var peeking = false
    private var peekTask: Task<Void, Never>?
    private var sidesHide = false { didSet { if oldValue != sidesHide { recordTrail(sidesHide) } } }
    /// Last cursor position outside Knotch: tells for sure which edge it came through, even on a fast throw.
    private var lastOutside: CGPoint?
    private var trailMonitors: [Any] = []
    private var bodyHidden = false
    private var applied: (NotchShape, NotchPhase)?
    /// Opened from the keyboard, it only collapses after the cursor has been over the surface.
    private var cursorHasEntered = false
    var onDrop: (([URL]) -> Bool)?

    init(screen: NSScreen, state: NotchState, registry: WidgetRegistry, prefs: Preferences, openSettings: @escaping () -> Void) {
        display = screen.displayID
        self.state = state; self.registry = registry; self.prefs = prefs
        screenFrame = screen.frame
        context = SurfaceContext(metrics: SurfaceMetrics(screen: screen), display: display)
        surface = SurfaceView(content: RootView(state: state, registry: registry, prefs: prefs, context: context,
                                                phase: { [context] in context.shown }, openSettings: openSettings))
        root = InteractiveSurface(surface: surface)
        panel.contentView = root
        panel.onCancel = { [weak self] in self?.state.collapse() }
        bind()
        apply(animated: false)
        observe()
        panel.orderFrontRegardless()
    }

    func tearDown() {
        active = false
        watch?.cancel(); peekTask?.cancel()
        removeClickMonitor(); followCursor(false); recordTrail(false)
        panel.orderOut(nil)
        panel.contentView = nil
        panel.close()
    }

    func update(screen: NSScreen, fullscreen: Bool) {
        screenFrame = screen.frame
        var metrics = SurfaceMetrics(screen: screen)
        metrics.compactBelow = context.metrics.compactBelow
        if metrics != context.metrics { context.metrics = metrics }
        isFullscreen = fullscreen
        apply(animated: false)
    }

    func setFullscreen(_ on: Bool) { isFullscreen = on }

    /// Local phase: expansion and hover belong to the active screen only.
    var phase: NotchPhase {
        var inputs = state.inputs
        if state.activeDisplay != display { inputs.expanded = false; inputs.hovering = false; inputs.dragging = false }
        inputs.hasLive = registry.compactItems.contains { $0.kind == .live }
        inputs.hasAmbient = !registry.compactItems.isEmpty
        if isFullscreen { inputs.suppressed = true; if prefs.inFullscreen == .normal { inputs.suppressed = false } }
        if isFullscreen, prefs.inFullscreen == .hidden { inputs.hasNotice = false }
        return inputs.phase
    }

    private func extraHeight(_ phase: NotchPhase) -> Double {
        phase == .expanded ? registry.widgets[state.selection]?.extraHeight ?? 0 : 0
    }

    private func observe() {
        guard active else { return }
        withObservationTracking {
            _ = phase; _ = state.notice?.style; _ = prefs.data; _ = context.metrics; _ = registry.compactItems.count
            _ = CompactView.wing(registry.compactItems)
            _ = state.notice?.tint; _ = extraHeight(phase); _ = state.isPinned
        } onChange: { [weak self] in
            Task { @MainActor in self?.apply(); self?.observe() }
        }
    }

    private func apply(animated: Bool = true) {
        guard active else { return }
        // In full screen there is no menu bar to protect; without a physical notch, the strip would float.
        let below = prefs.activityPlacement == .below && !isFullscreen && context.metrics.hasPhysicalNotch
        if context.metrics.compactBelow != below { context.metrics.compactBelow = below }
        let phase = phase
        let shape = context.metrics.shape(for: phase, wing: CompactView.wing(registry.compactItems),
                                          notice: state.notice?.style, prefs: prefs.data,
                                          extraHeight: extraHeight(phase))
        let open = phase == .expanded || phase == .dragTarget
        root.contentIsInteractive = open
        sidesHide = prefs.peekBehind && !below && context.metrics.hasPhysicalNotch && !registry.compactItems.isEmpty
            && [.compact, .liveActivity, .hover].contains(phase)
        root.sensitivity = sidesHide ? max(prefs.hoverMargin, SurfaceMetrics.reach) : prefs.hoverMargin
        if open { endPeek() }
        updateEdge(phase)
        if open { installClickMonitor(); startWatch() } else { removeClickMonitor() }
        updateVisibility()

        let target = frame(for: shape, elevated: open || phase == .notification)
        defer { followCursor(open || phase == .notification) }
        if let applied, applied.0 == shape, applied.1 == phase, panel.frame == target { return }
        defer { show(phase, deferred: animated && !Motion.reduced) }
        let growing = applied.map { shape.width >= $0.0.width && shape.height >= $0.0.height } ?? true
        applied = (shape, phase)

        let useMotion = animated && !Motion.reduced
        // The window covers origin and destination during the animation and shrinks at the end:
        // at rest it takes only the notch and does not intercept clicks around it.
        let transit = useMotion ? panel.frame.union(target) : target
        if panel.frame != transit { panel.setFrame(transit, display: false); root.layoutSubtreeIfNeeded() }
        let spring = growing ? NotchSpring.opening(prefs.motion, speed: prefs.animationSpeed) : .closing(speed: prefs.animationSpeed)
        surface.morph(to: shape, spring: spring, elevated: open || (phase == .notification && state.notice?.style == .banner),
                      animated: useMotion) { [weak self] in
            guard let self, self.active else { return }
            if self.panel.frame != target { self.panel.setFrame(target, display: false) }
            self.root.needsLayout = true
        }
        root.refreshTracking()
    }

    /// Only while there is a panel or notice: switches who gets the click as the cursor enters and leaves the drawing.
    /// The monitor sees the cursor over other apps; the tracking area, over our window.
    private func followCursor(_ on: Bool) {
        elevated = on
        if root.followsCursor != on { root.followsCursor = on; root.refreshTracking() }
        if on, moveMonitor == nil {
            moveMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] _ in
                MainActor.assumeIsolated { self?.updateVisibility() }
            }
        } else if !on, let monitor = moveMonitor { NSEvent.removeMonitor(monitor); moveMonitor = nil }
        updateVisibility()
    }

    private func updateVisibility() {
        let hidden = isFullscreen && prefs.inFullscreen == .hidden
        panel.alphaValue = hidden ? 0 : 1
        // In the shadow and the transparent corners, the click belongs to the app behind.
        let pressed = NSEvent.pressedMouseButtons != 0 && !panel.ignoresMouseEvents // a drag that started here stays here
        let ignores = hidden || peeking || (elevated && !pressed && !cursorInside(margin: 0))
        if panel.ignoresMouseEvents != ignores { panel.ignoresMouseEvents = ignores }
        guard bodyHidden != peeking else { return }
        bodyHidden = peeking
        surface.setBodyHidden(peeking, duration: Motion.reduced ? 0 : peeking ? 0.1 : 0.22)
    }

    func beginPeek() {
        guard !peeking else { return }
        peeking = true
        state.setHover(false, display: display)
        updateVisibility()
        peekTask = Task { [weak self] in
            let clock = ContinuousClock()
            var awaySince: ContinuousClock.Instant?
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(80))
                guard let self, self.active, !Task.isCancelled else { return }
                let p = NSEvent.mouseLocation
                let near = self.screenFrame.insetBy(dx: 0, dy: -1).contains(p) && self.context.metrics.isBehindBand(depth: self.screenFrame.maxY - p.y)
                if near || NSEvent.pressedMouseButtons != 0 { awaySince = nil; continue }
                let since = awaySince ?? clock.now
                awaySince = since
                if clock.now - since >= .milliseconds(900) { self.endPeek(); return }
            }
        }
    }
    func endPeek() {
        guard peeking else { return }
        peeking = false
        peekTask?.cancel(); peekTask = nil
        updateVisibility()
        root.refreshTracking()
    }

    /// Building the content takes a few frames. The silhouette is handed to the window server first,
    /// which animates it on its own while SwiftUI works.
    private func show(_ phase: NotchPhase, deferred: Bool) {
        guard context.shown != phase else { return }
        guard deferred else { context.shown = phase; return }
        CATransaction.flush()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.active, let latest = self.applied?.1, self.context.shown != latest else { return }
            self.context.shown = latest
        }
    }

    private func frame(for shape: NotchShape, elevated: Bool) -> CGRect {
        // Collapsed, the window extends past the drawing only as far as the sensitive margin needs.
        let reach = min(8, root.sensitivity + 1)
        let side = shape.top + (elevated ? 46 : reach), below: Double = elevated ? 46 : reach
        let width = (shape.width + 2 * side).rounded(.up), height = max(4, (shape.height + below).rounded(.up))
        return CGRect(x: (screenFrame.midX - width / 2).rounded(), y: screenFrame.maxY - height, width: width, height: height)
    }

    private func updateEdge(_ phase: NotchPhase) {
        guard prefs.edgeGlow, phase != .idle else { surface.setEdge(color: nil, animated: true); return }
        let color: NSColor
        switch phase {
        case .notification where state.notice?.style == .banner:
            color = NSColor(state.notice?.tint ?? .white).withAlphaComponent(0.45)
        case .expanded, .dragTarget:
            color = NSColor.white.withAlphaComponent(phase == .dragTarget ? 0.35 : 0.10)
        default:
            color = .clear
        }
        surface.setEdge(color: color, animated: true)
    }

    // MARK: Interaction

    private func bind() {
        root.onMove = { [weak self] in self?.updateVisibility() }
        root.onEnter = { [weak self] in self?.cursorEntered(at: $0) }
        root.onClick = { [weak self] in
            guard let self else { return }
            Haptics.tap(.levelChange)
            if let notice = self.state.notice {
                let action = notice.action
                self.state.dismissNotice(key: notice.key)
                if let action { action() } else { self.state.expand(notice.widget, on: self.display) }
            } else {
                self.state.expand(self.registry.compactItems.first?.id, on: self.display)
            }
        }
        root.onSwipe = { [weak self] delta in
            guard let self else { return }
            let open = self.phase == .expanded
            if abs(delta.dy) > abs(delta.dx) {
                if delta.dy > 0, !open { Haptics.tap(.levelChange); self.state.expand(on: self.display) }
                if delta.dy < 0, open { self.state.collapse() }
            } else if open {
                let ids = self.registry.active
                guard let i = ids.firstIndex(of: self.state.selection) else { return }
                let next = i + (delta.dx < 0 ? 1 : -1)
                if ids.indices.contains(next) { Haptics.tap(); self.state.select(ids[next]) }
            }
        }
        root.onDragEnter = { [weak self] in
            guard let self, self.registry.active.contains(.shelf) else { return false }
            Haptics.tap(.levelChange)
            self.state.beginDrag(on: self.display)
            return true
        }
        root.onDragExit = { [weak self] in
            guard let self, self.state.inputs.dragging else { return }
            Task {
                try? await Task.sleep(for: .milliseconds(180))
                if self.state.inputs.dragging, !self.cursorInside(margin: 0) { self.state.endDrag(keepOpen: false) }
            }
        }
        root.onDrop = { [weak self] urls in
            guard let self else { return false }
            let ok = self.onDrop?(urls) ?? false
            if ok { Haptics.tap(.generic) }
            self.state.endDrag(keepOpen: ok)
            return ok
        }
    }

    private func cursorInside(margin: Double) -> Bool {
        let p = NSEvent.mouseLocation
        let shape = applied?.0 ?? surface.shape
        return abs(p.x - screenFrame.midX) <= shape.width / 2 + margin && screenFrame.maxY - p.y <= max(shape.height, 2) + margin
            && p.y <= screenFrame.maxY + 1
    }

    #if DEBUG
    /// Latest decisions, for the visual tests.
    private var entries: [String] = []
    private func note(_ text: @autoclosure () -> String) { entries = entries.suffix(7) + [text()] }
    var testDetail: String { (peeking ? " hidden" : "") + (entries.isEmpty ? "" : " entries: " + entries.joined(separator: " | ")) }
    #else
    private func note(_ text: @autoclosure () -> String) {}
    var testDetail: String { "" }
    #endif

    /// Keeps a single point per movement; with the cursor still, it costs nothing.
    private func recordTrail(_ on: Bool) {
        guard on == trailMonitors.isEmpty else { return }
        guard on else { trailMonitors.forEach(NSEvent.removeMonitor); trailMonitors = []; lastOutside = nil; return }
        let record: () -> Void = { [weak self] in
            guard let self, !self.cursorInside(margin: self.root.sensitivity) else { return }
            self.lastOutside = NSEvent.mouseLocation
        }
        // Over other apps and over our own Settings window.
        trailMonitors = [NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved) { _ in MainActor.assumeIsolated(record) },
                         NSEvent.addLocalMonitorForEvents(matching: .mouseMoved) { event in MainActor.assumeIsolated(record); return event }].compactMap { $0 }
    }

    private func cursorEntered(at start: CGPoint) {
        // While hidden, the system may still report entries (the area is rebuilt on every update): none count.
        guard !peeking else { note("ignored"); return }
        guard sidesHide, !state.inputs.expanded, NSEvent.pressedMouseButtons == 0 else { cursorEntered(); return }
        // Hover changes the shape and the system reports the entry again: the first decision stands.
        if state.inputs.hovering, state.activeDisplay == display { note("already inside"); cursorEntered(); return }
        if let from = lastOutside {
            decided(context.metrics.cameAlongBar(fromDepth: screenFrame.maxY - from.y), start, from: from)
            return
        }
        // Without an earlier position (app just opened), the heading over the next 20 ms decides.
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(20))
            guard let self, self.active, !self.peeking else { return }
            let shape = self.applied?.0 ?? self.surface.shape, reach = self.root.sensitivity, now = NSEvent.mouseLocation
            self.decided(SurfaceMetrics.enteredFromSide(dx: start.x - self.screenFrame.midX, depth: self.screenFrame.maxY - start.y,
                                                        moveX: now.x - start.x, moveY: start.y - now.y,
                                                        halfWidth: shape.width / 2 + reach, bottom: shape.height + reach), start, from: start)
        }
    }
    private func decided(_ side: Bool, _ start: CGPoint, from: CGPoint) {
        note("from \(Int(from.x - screenFrame.midX)),\(Int(screenFrame.maxY - from.y)) at \(Int(start.x - screenFrame.midX)),\(Int(screenFrame.maxY - start.y)) \(side ? "end" : "below")")
        if side { beginPeek() } else if cursorInside(margin: root.sensitivity) { cursorEntered() }
    }

    private func cursorEntered() {
        guard !peeking else { return }
        guard !state.isPinned, !state.inputs.expanded || state.activeDisplay != display else { return }
        guard !(isFullscreen && prefs.inFullscreen != .normal) else { return }
        guard NSEvent.pressedMouseButtons == 0 else { return }
        if !state.inputs.hovering { Haptics.tap() }
        state.setHover(true, display: display)
        startWatch()
    }

    /// Follows the cursor only during hover or with the panel open; there is no polling at rest.
    private func startWatch() {
        guard watch == nil, !state.isPinned else { return }
        cursorHasEntered = cursorInside(margin: prefs.hoverMargin + 8)
        watch = Task { [weak self] in
            var insideSince: ContinuousClock.Instant?, outsideSince: ContinuousClock.Instant?
            let clock = ContinuousClock()
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(40))
                guard let self, self.active, !Task.isCancelled else { return }
                let inputs = self.state.inputs
                // While pinned there is nothing to follow; `apply` resumes it on release.
                guard !self.state.isPinned, self.state.activeDisplay == self.display, inputs.expanded || inputs.hovering || inputs.dragging else { break }
                let now = clock.now
                if self.cursorInside(margin: self.prefs.hoverMargin + (inputs.expanded ? 8 : 0)) {
                    self.cursorHasEntered = true
                    outsideSince = nil
                    let since = insideSince ?? now
                    insideSince = since
                    if !inputs.expanded, !inputs.dragging, self.prefs.trigger == .hover, NSEvent.pressedMouseButtons == 0,
                       now - since >= .seconds(self.prefs.hoverDelay) {
                        self.state.expand(self.preferredWidget, on: self.display)
                    }
                } else {
                    insideSince = nil
                    if !inputs.expanded, !inputs.dragging { self.state.setHover(false, display: self.display); break }
                    guard self.cursorHasEntered, self.state.holds.isEmpty, !inputs.dragging,
                          NSEvent.pressedMouseButtons == 0 else { outsideSince = nil; continue }
                    let since = outsideSince ?? now
                    outsideSince = since
                    if now - since >= .seconds(self.prefs.collapseDelay) { self.state.collapse(); break }
                }
            }
            self?.watch = nil
        }
    }

    /// On opening, shows what is happening now; without activity, keeps the last tab.
    private var preferredWidget: WidgetID? { registry.compactItems.first { $0.kind == .live }?.id }

    private func installClickMonitor() {
        guard clickMonitor == nil else { return }
        clickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.cursorInside(margin: 0), !self.state.holds.contains("drag") else { return }
                self.state.collapse()
            }
        }
    }
    private func removeClickMonitor() {
        if let clickMonitor { NSEvent.removeMonitor(clickMonitor) }
        clickMonitor = nil
    }

    var panelFrame: CGRect { panel.frame }
    #if DEBUG
    func capture() -> CGImage? { WindowCapture.image(of: panel) }
    #endif
}

#if DEBUG
/// Captures only the app's own windows; does not need Screen Recording permission.
public enum WindowCapture {
    public static func image(of window: NSWindow) -> CGImage? {
        typealias Capture = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return nil }
        return unsafeBitCast(symbol, to: Capture.self)(.null, CGWindowListOption.optionIncludingWindow.rawValue, UInt32(window.windowNumber),
                                                       CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
    }
    public static func png(_ image: CGImage) -> Data? { NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) }
}
#endif
