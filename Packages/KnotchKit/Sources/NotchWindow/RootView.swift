import SwiftUI
import KnotchCore
import WidgetSystem

@Observable
public final class SurfaceContext {
    public var metrics: SurfaceMetrics
    /// Phase the content shows; follows the silhouette's one cycle behind.
    public var shown: NotchPhase = .idle
    public let display: CGDirectDisplayID
    /// Preview in Settings: does not change the global state.
    public let isPreview: Bool
    public init(metrics: SurfaceMetrics, display: CGDirectDisplayID, isPreview: Bool = false) {
        self.metrics = metrics; self.display = display; self.isPreview = isPreview
    }
}

public struct RootView: View {
    let state: NotchState, registry: WidgetRegistry, prefs: Preferences, context: SurfaceContext
    let phase: () -> NotchPhase
    let openSettings: () -> Void

    public init(state: NotchState, registry: WidgetRegistry, prefs: Preferences, context: SurfaceContext,
                phase: @escaping () -> NotchPhase, openSettings: @escaping () -> Void) {
        self.state = state; self.registry = registry; self.prefs = prefs; self.context = context
        self.phase = phase; self.openSettings = openSettings
    }

    public var body: some View {
        let phase = phase()
        ZStack(alignment: .top) {
            switch phase {
            case .idle:
                Color.clear
            case .hover, .compact, .liveActivity:
                CompactView(items: registry.compactItems, metrics: context.metrics)
                    .transition(content)
            case .notification:
                if let notice = state.notice {
                    NoticeView(notice: notice, metrics: context.metrics)
                        .id(notice.key)
                        .transition(content)
                }
            case .expanded, .dragTarget:
                ExpandedView(state: state, registry: registry, prefs: prefs, metrics: context.metrics, openSettings: openSettings)
                    .transition(content)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .animation(Motion.reduced ? .easeInOut(duration: 0.15) : .smooth(duration: 0.3 / max(0.25, prefs.animationSpeed)), value: phase)
        .environment(\.colorScheme, .dark)
        .tint(Color(hex: prefs.accentHex))
        .foregroundStyle(Theme.primary)
    }

    private var content: AnyTransition {
        if Motion.reduced { return .opacity }
        return .asymmetric(insertion: .modifier(active: Dissolve(amount: 1), identity: Dissolve(amount: 0)),
                           removal: .modifier(active: Dissolve(amount: 0.7), identity: Dissolve(amount: 0))
                            .animation(.easeOut(duration: 0.12)))
    }
}

/// Content emerges from the notch: blur, scale and opacity anchored at the top.
private struct Dissolve: ViewModifier {
    let amount: Double
    func body(content: Content) -> some View {
        content.blur(radius: 10 * amount).scaleEffect(1 - 0.08 * amount, anchor: .top).opacity(1 - amount)
    }
}

struct CompactView: View {
    let items: [CompactItem], metrics: SurfaceMetrics

    static func wing(_ items: [CompactItem]) -> CGFloat {
        guard let first = items.first else { return 0 }
        return first.wingWidth + (items.count > 1 ? 24 : 0)
    }

    var body: some View {
        let wing = Self.wing(items)
        if let first = items.first, metrics.compactBelow {
            HStack(spacing: 6) {
                first.leading
                if items.count > 1 { items[1].minimal.transition(.scale.combined(with: .opacity)) }
                Spacer(minLength: 4)
                first.trailing
            }
            .padding(.horizontal, 9)
            .frame(width: metrics.belowWidth, height: SurfaceMetrics.strip - 3)
            .font(.system(size: 11.5, weight: .semibold))
            .padding(.top, metrics.notch.height - 1)
        } else if let first = items.first {
            HStack(spacing: 0) {
                HStack(spacing: 6) {
                    first.leading
                    if items.count > 1 { items[1].minimal.transition(.scale.combined(with: .opacity)) }
                }
                .padding(.leading, 9)
                .frame(width: wing, alignment: .leading)
                Color.clear.frame(width: metrics.notch.width)
                first.trailing.padding(.trailing, 10).frame(width: wing, alignment: .trailing)
            }
            .frame(height: metrics.notch.height)
            .font(.system(size: 11.5, weight: .semibold))
        }
    }
}

struct NoticeView: View {
    let notice: NotchNotice, metrics: SurfaceMetrics

    var body: some View {
        switch notice.style {
        case .indicator:
            HStack(spacing: 0) {
                HStack(spacing: 7) {
                    Image(systemName: notice.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(notice.tint)
                        .contentTransition(.symbolEffect(.replace))
                    Text(notice.title).font(.system(size: 11.5, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
                }
                .padding(.leading, 11).padding(.trailing, 4)
                .frame(width: SurfaceMetrics.indicatorWing, alignment: .leading)
                Color.clear.frame(width: metrics.notch.width)
                Group {
                    if let level = notice.level {
                        LevelBar(level, tint: notice.tint)
                    } else if let detail = notice.detail {
                        Text(detail).font(.system(size: 11.5, weight: .medium)).foregroundStyle(Theme.secondary)
                            .monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
                    }
                }
                .padding(.trailing, 13).padding(.leading, 4)
                .frame(width: SurfaceMetrics.indicatorWing, alignment: .trailing)
            }
            .frame(height: metrics.notch.height + 2)
            .accessibilityElement(children: .combine)
        case .banner:
            HStack(spacing: 11) {
                if let image = notice.image {
                    Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
                        .frame(width: 32, height: 32).clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                } else {
                    Image(systemName: notice.symbol).font(.system(size: 14, weight: .bold)).foregroundStyle(notice.tint)
                        .frame(width: 30, height: 30).background(Circle().fill(notice.tint.opacity(0.18)))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(notice.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                    if let detail = notice.detail {
                        Text(detail).font(.system(size: 11.5)).foregroundStyle(Theme.secondary).lineLimit(1).truncationMode(.middle)
                    }
                }
                Spacer(minLength: 0)
                if notice.action != nil {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.tertiary)
                }
            }
            .padding(.horizontal, 16)
            .frame(width: max(SurfaceMetrics.bannerWidth, metrics.notch.width + 150), height: SurfaceMetrics.bannerHeight - 6)
            .padding(.top, metrics.notch.height)
            .accessibilityElement(children: .combine)
        }
    }
}

struct ExpandedView: View {
    let state: NotchState, registry: WidgetRegistry, prefs: Preferences, metrics: SurfaceMetrics
    let openSettings: () -> Void
    @Namespace private var tabs

    var body: some View {
        let shape = metrics.shape(for: .expanded, wing: 0, notice: nil, prefs: prefs.data, extraHeight: registry.widgets[state.selection]?.extraHeight ?? 0)
        let ids = registry.active
        let side = (shape.width - metrics.notch.width) / 2
        // The tabs go around the notch, half on each side.
        let capacity = min(max(1, Int((side - 22) / 32)), max(3, (ids.count + 1) / 2))
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                HStack(spacing: 2) { ForEach(ids.prefix(capacity)) { tab($0) } }
                    .padding(.leading, 14).frame(width: side, alignment: .leading)
                Color.clear.frame(width: metrics.notch.width)
                HStack(spacing: 2) {
                    ForEach(ids.dropFirst(capacity)) { tab($0) }
                    Spacer(minLength: 0)
                    IconButton("gearshape.fill", help: "Settings", size: 12, tint: Theme.secondary, action: openSettings)
                }
                .padding(.leading, 6).padding(.trailing, 14).frame(width: side)
            }
            .frame(height: max(metrics.notch.height, 30))
            .padding(.top, 3)

            ZStack {
                if let widget = registry.widgets[state.selection], ids.contains(state.selection) {
                    widget.makeView().id(state.selection)
                        .transition(Motion.reduced ? .opacity : .opacity.combined(with: .offset(y: 6)))
                } else {
                    EmptyHint("square.dashed", "No active widgets", "Turn on widgets in Settings.")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 16 + SurfaceMetrics.footer)
            .animation(.smooth(duration: 0.24), value: state.selection)
        }
        .frame(width: shape.width, height: shape.height, alignment: .top)
        .overlay(alignment: .bottom) { PinToggle(on: state.isPinned) { state.setPinned(!state.isPinned) }.padding(.bottom, 5) }
        .onAppear { if !ids.contains(state.selection), let first = ids.first { state.select(first) } }
    }

    private func tab(_ id: WidgetID) -> some View {
        TabButton(id: id, selected: state.selection == id, namespace: tabs) {
            Haptics.tap()
            state.select(id)
        }
    }
}

private struct TabButton: View {
    let id: WidgetID, selected: Bool, namespace: Namespace.ID, action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: id.symbol)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(selected ? Color.white : (hovering ? Theme.primary.opacity(0.8) : Theme.tertiary))
                .frame(width: 30, height: 23)
                .background {
                    if selected {
                        Capsule().fill(Theme.fillStrong).matchedGeometryEffect(id: "tab", in: namespace)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .animation(.spring(response: 0.3, dampingFraction: 0.82), value: selected)
        .help(id.title).accessibilityLabel(id.title).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Discreet switch at the base of the panel. While on, the panel only collapses after it is turned off.
private struct PinToggle: View {
    let on: Bool, action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button { Haptics.tap(.levelChange); action() } label: {
            HStack(spacing: 6) {
                Text("Keep open").font(.system(size: 10, weight: .medium))
                    .foregroundStyle(on || hovering ? Theme.primary : Theme.secondary)
                Capsule().fill(on ? Theme.green : .white.opacity(hovering ? 0.28 : 0.18))
                    .frame(width: 20, height: 12)
                    .overlay(alignment: on ? .trailing : .leading) { Circle().fill(.white).padding(1.5) }
            }
            .padding(.horizontal, 10).frame(height: 20).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .onHover { hovering = $0 }
        .animation(.smooth(duration: 0.18), value: on)
        .animation(.easeOut(duration: 0.12), value: hovering)
        .help(on ? "Click to let the panel collapse on its own again" : "The panel stays open until you click here again")
        .accessibilityLabel("Keep open").accessibilityValue(on ? "on" : "off").accessibilityAddTraits(.isToggle)
    }
}
