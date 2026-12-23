import SwiftUI
import Observation

/// Knotch's seven visual states.
public nonisolated enum NotchPhase: String, CaseIterable, Sendable {
    case idle, compact, liveActivity, hover, notification, expanded, dragTarget
}

/// Information shown on the sides of the notch while it is collapsed.
public struct CompactItem: Identifiable {
    public enum Kind: Sendable { case ambient, live }
    public let id: WidgetID
    public let kind: Kind
    public let priority: Int
    public let wingWidth: CGFloat
    public let leading: AnyView
    public let trailing: AnyView
    /// Minimal version, used when another item takes the sides.
    public let minimal: AnyView

    public init(id: WidgetID, kind: Kind, priority: Int, wingWidth: CGFloat,
                leading: some View, trailing: some View, minimal: some View) {
        self.id = id; self.kind = kind; self.priority = priority; self.wingWidth = wingWidth
        self.leading = AnyView(leading); self.trailing = AnyView(trailing); self.minimal = AnyView(minimal)
    }
}

/// Temporary notice: system indicator (one line) or banner (two lines).
public struct NotchNotice: Identifiable {
    public nonisolated enum Style: Sendable { case indicator, banner }
    public let id = UUID()
    /// Notices with the same key update in place instead of queueing.
    public let key: String
    public var style: Style
    public var symbol: String
    public var tint: Color
    public var title: String
    public var detail: String?
    public var level: Double?
    /// Image in place of the symbol (album cover, app icon).
    public var image: NSImage?
    public var duration: Double
    public var widget: WidgetID?
    public var action: (() -> Void)?

    public init(key: String, style: Style, symbol: String, tint: Color = .white, title: String, detail: String? = nil,
                level: Double? = nil, image: NSImage? = nil, duration: Double = 2.2, widget: WidgetID? = nil, action: (() -> Void)? = nil) {
        self.key = key; self.style = style; self.symbol = symbol; self.tint = tint; self.title = title
        self.detail = detail; self.level = level; self.image = image; self.duration = duration; self.widget = widget; self.action = action
    }
}

public nonisolated struct PhaseInputs: Equatable, Sendable {
    public var expanded = false
    public var hovering = false
    public var dragging = false
    public var hasNotice = false
    public var hasLive = false
    public var hasAmbient = false
    public var suppressed = false
    public init() {}

    /// The single precedence rule between states. Pure function, covered by tests.
    public var phase: NotchPhase {
        if dragging { return .dragTarget }
        if expanded { return .expanded }
        if suppressed { return hasNotice ? .notification : .idle }
        if hasNotice { return .notification }
        if hovering { return .hover }
        if hasLive { return .liveActivity }
        if hasAmbient { return .compact }
        return .idle
    }
}

/// Source of truth for the interface. Modules publish notices and items; the window only observes.
@Observable
public final class NotchState {
    public private(set) var inputs = PhaseInputs()
    public var phase: NotchPhase { inputs.phase }
    public var selection: WidgetID = .music
    public private(set) var notice: NotchNotice?
    /// Screen where the expansion happened; the others stay collapsed.
    public private(set) var activeDisplay: CGDirectDisplayID?
    /// Text editing, menus and ongoing drags prevent automatic collapse.
    @ObservationIgnored public private(set) var holds: Set<String> = []

    /// Kept open by the panel's switch: nothing collapses it until it is clicked again.
    public private(set) var isPinned = false

    @ObservationIgnored private var queue: [NotchNotice] = []
    @ObservationIgnored private var noticeTask: Task<Void, Never>?
    @ObservationIgnored public var onSelectionVisible: ((WidgetID?) -> Void)?

    public init() {}

    public func update(_ change: (inout PhaseInputs) -> Void) {
        var next = inputs
        change(&next)
        guard next != inputs else { return }
        let wasOpen = inputs.expanded || inputs.dragging
        inputs = next
        if wasOpen != (next.expanded || next.dragging) { publishVisibility() }
    }

    public func expand(_ widget: WidgetID? = nil, on display: CGDirectDisplayID? = nil) {
        if let display { activeDisplay = display }
        if let widget { select(widget) }
        update { $0.expanded = true }
    }

    public func setPinned(_ on: Bool) { isPinned = on && inputs.expanded }

    /// `force` only when the panel's screen goes away.
    public func collapse(force: Bool = false) {
        if force { isPinned = false }
        guard !isPinned else { update { $0.dragging = false }; return }
        holds.removeAll()
        update { $0.expanded = false; $0.hovering = false; $0.dragging = false }
    }

    public func beginDrag(on display: CGDirectDisplayID) {
        activeDisplay = display
        select(.shelf)
        update { $0.dragging = true }
    }

    public func endDrag(keepOpen: Bool) {
        update { $0.dragging = false; $0.expanded = keepOpen || isPinned }
    }

    public func setHover(_ on: Bool, display: CGDirectDisplayID) {
        if on { activeDisplay = display }
        update { $0.hovering = on }
    }

    public func select(_ widget: WidgetID) {
        guard selection != widget else { return }
        selection = widget
        publishVisibility()
    }

    private func publishVisibility() {
        onSelectionVisible?(inputs.expanded || inputs.dragging ? selection : nil)
    }

    public func hold(_ reason: String, _ on: Bool) {
        if on { holds.insert(reason) } else { holds.remove(reason) }
    }

    // MARK: Notices

    public func post(_ new: NotchNotice) {
        if notice?.key == new.key {
            withAnimation(.smooth(duration: 0.18)) { notice = new }
            scheduleDismiss(after: new.duration)
            return
        }
        if let index = queue.firstIndex(where: { $0.key == new.key }) {
            queue[index] = new
            return
        }
        // Indicators answer a physical action: they jump the queue.
        if notice == nil || new.style == .indicator {
            if let current = notice, current.style == .banner { queue.insert(current, at: 0) }
            present(new)
        } else {
            queue.append(new)
            if queue.count > 6 { queue.removeFirst(queue.count - 6) }
        }
    }

    public func dismissNotice(key: String? = nil) {
        if let key {
            queue.removeAll { $0.key == key }
            guard notice?.key == key else { return }
        }
        noticeTask?.cancel()
        if queue.isEmpty {
            withAnimation(.smooth(duration: 0.22)) { notice = nil }
            update { $0.hasNotice = false }
        } else {
            present(queue.removeFirst())
        }
    }

    private func present(_ new: NotchNotice) {
        withAnimation(.smooth(duration: 0.25)) { notice = new }
        update { $0.hasNotice = true }
        scheduleDismiss(after: new.duration)
    }

    private func scheduleDismiss(after seconds: Double) {
        noticeTask?.cancel()
        noticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.dismissNotice()
        }
    }
}
