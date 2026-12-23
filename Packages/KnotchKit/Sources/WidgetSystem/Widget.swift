import SwiftUI
import KnotchCore

/// A widget's contract. To create one, implement the protocol and register it in `WidgetRegistry`.
public protocol NotchWidget: AnyObject {
    var id: WidgetID { get }
    /// Collapsed content, or `nil` when nothing is relevant. It should read observable state only.
    var compactItem: CompactItem? { get }
    func makeView() -> AnyView
    /// Height beyond the configured one, when the content asks for it. The panel animates to it.
    var extraHeight: Double { get }
    /// Turned on or off in Settings: start and stop observers.
    func setEnabled(_ enabled: Bool)
    /// The tab became visible or hidden: sample data only while visible.
    func setVisible(_ visible: Bool)
}

public extension NotchWidget {
    var compactItem: CompactItem? { nil }
    var extraHeight: Double { 0 }
    func setEnabled(_ enabled: Bool) {}
    func setVisible(_ visible: Bool) {}
}

@Observable
public final class WidgetRegistry {
    public private(set) var widgets: [WidgetID: any NotchWidget] = [:]
    @ObservationIgnored private var enabled: Set<WidgetID> = []
    @ObservationIgnored private var visible: WidgetID?
    private let prefs: Preferences

    public init(prefs: Preferences) { self.prefs = prefs }

    public func register(_ widget: any NotchWidget) { widgets[widget.id] = widget }

    /// Active widgets, in the user's order.
    public var active: [WidgetID] {
        prefs.widgetOrder.filter { prefs.enabledWidgets.contains($0) && widgets[$0] != nil }
    }

    public var compactItems: [CompactItem] {
        active.compactMap { widgets[$0]?.compactItem }.sorted { $0.priority > $1.priority }
    }

    public func sync() {
        let now = Set(active)
        for id in enabled.subtracting(now) { widgets[id]?.setVisible(false); widgets[id]?.setEnabled(false) }
        for id in now.subtracting(enabled) { widgets[id]?.setEnabled(true) }
        enabled = now
    }

    public func setVisible(_ id: WidgetID?) {
        guard visible != id else { return }
        if let visible { widgets[visible]?.setVisible(false) }
        visible = id
        if let id, enabled.contains(id) { widgets[id]?.setVisible(true) }
    }
}
