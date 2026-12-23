import SwiftUI
import AppKit
import KnotchCore

public enum Theme {
    public static let primary = Color.white
    public static let secondary = Color.white.opacity(0.62)
    public static let tertiary = Color.white.opacity(0.4)
    public static let fill = Color.white.opacity(0.08)
    public static let fillStrong = Color.white.opacity(0.16)
    public static let blue = Color(red: 0.36, green: 0.61, blue: 1)
    public static let purple = Color(red: 0.70, green: 0.48, blue: 1)
    public static let yellow = Color(red: 1, green: 0.79, blue: 0.24)
    public static let green = Color(red: 0.29, green: 0.86, blue: 0.51)
    public static let red = Color(red: 1, green: 0.38, blue: 0.36)
    public static let orange = Color(red: 1, green: 0.62, blue: 0.27)
    public static let radius: CGFloat = 12
}

public extension Color {
    init(hex: String) {
        let value = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x7C9CFF
        self.init(red: Double(value >> 16 & 255) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
    }
    var hex: String {
        let c = NSColor(self).usingColorSpace(.sRGB) ?? .white
        return String(format: "#%02X%02X%02X", Int((c.redComponent * 255).rounded()),
                      Int((c.greenComponent * 255).rounded()), Int((c.blueComponent * 255).rounded()))
    }
}

/// Round button that responds to hover and press.
public struct IconButton: View {
    let symbol: String, help: String, size: CGFloat, weight: Font.Weight, tint: Color, filled: Bool
    let action: () -> Void
    @State private var hovering = false

    public init(_ symbol: String, help: String, size: CGFloat = 13, weight: Font.Weight = .semibold,
                tint: Color = .white, filled: Bool = false, action: @escaping () -> Void) {
        self.symbol = symbol; self.help = help; self.size = size; self.weight = weight
        self.tint = tint; self.filled = filled; self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size, weight: weight))
                .foregroundStyle(tint)
                .contentTransition(.symbolEffect(.replace.downUp))
                .frame(width: size * 2.1, height: size * 2.1)
                .background(Circle().fill(.white.opacity(hovering ? 0.16 : (filled ? 0.09 : 0))))
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle())
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.14), value: hovering)
        .help(help)
        .accessibilityLabel(help)
    }
}

public struct PressStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.88 : 1)
            .opacity(configuration.isPressed ? 0.75 : 1)
            .animation(.spring(response: 0.22, dampingFraction: 0.7), value: configuration.isPressed)
    }
}

public struct PillButton: View {
    let title: String, symbol: String?, tint: Color, prominent: Bool
    let action: () -> Void
    @State private var hovering = false

    public init(_ title: String, symbol: String? = nil, tint: Color = .white, prominent: Bool = false, action: @escaping () -> Void) {
        self.title = title; self.symbol = symbol; self.tint = tint; self.prominent = prominent; self.action = action
    }

    public var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let symbol { Image(systemName: symbol).font(.system(size: 10, weight: .bold)) }
                Text(title).font(.system(size: 11.5, weight: .semibold)).lineLimit(1)
            }
            .foregroundStyle(prominent ? Color.black : tint)
            .padding(.horizontal, 11).frame(height: 25)
            .background(Capsule().fill(prominent ? AnyShapeStyle(tint.opacity(hovering ? 1 : 0.9))
                                                 : AnyShapeStyle(Color.white.opacity(hovering ? 0.18 : 0.1))))
            .contentShape(Capsule())
        }
        .buttonStyle(PressStyle())
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.14), value: hovering)
        .fixedSize()
    }
}

/// Mini chart drawn in a single Canvas pass.
public struct Sparkline: View {
    let values: [Double], tint: Color, capacity: Int, ceiling: Double?
    public init(_ values: [Double], tint: Color, capacity: Int = 40, ceiling: Double? = nil) {
        self.values = values; self.tint = tint; self.capacity = capacity; self.ceiling = ceiling
    }
    public var body: some View {
        Canvas { context, size in
            guard values.count > 1 else { return }
            let top = max(ceiling ?? (values.max() ?? 1) * 1.15, 0.0001)
            let step = size.width / CGFloat(capacity - 1)
            let start = size.width - step * CGFloat(values.count - 1)
            let points = values.enumerated().map {
                CGPoint(x: start + CGFloat($0.offset) * step,
                        y: size.height - 1.5 - (size.height - 3) * CGFloat(min(1, max(0, $0.element / top))))
            }
            var line = Path()
            line.move(to: points[0])
            for i in 1..<points.count {
                let a = points[i - 1], b = points[i], mid = (a.x + b.x) / 2
                line.addCurve(to: b, control1: CGPoint(x: mid, y: a.y), control2: CGPoint(x: mid, y: b.y))
            }
            var area = line
            area.addLine(to: CGPoint(x: size.width, y: size.height))
            area.addLine(to: CGPoint(x: points[0].x, y: size.height))
            area.closeSubpath()
            context.fill(area, with: .linearGradient(Gradient(colors: [tint.opacity(0.32), tint.opacity(0)]),
                                                     startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height)))
            context.stroke(line, with: .color(tint), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
        }
        .accessibilityHidden(true)
    }
}

public struct Gauge: View {
    let value: Double, tint: Color, line: CGFloat
    public init(_ value: Double, tint: Color, line: CGFloat = 3) { self.value = value; self.tint = tint; self.line = line }
    public var body: some View {
        ZStack {
            Circle().stroke(.white.opacity(0.14), lineWidth: line)
            Circle().trim(from: 0, to: min(1, max(0.001, value)))
                .stroke(tint, style: StrokeStyle(lineWidth: line, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .padding(line / 2)
        .animation(.smooth(duration: 0.5), value: value)
    }
}

/// Level bar for the volume and brightness indicators.
public struct LevelBar: View {
    let value: Double, tint: Color
    public init(_ value: Double, tint: Color = .white) { self.value = value; self.tint = tint }
    public var body: some View {
        GeometryReader { geo in
            Capsule().fill(.white.opacity(0.18))
                .overlay(alignment: .leading) {
                    Capsule().fill(tint).frame(width: max(value > 0.001 ? geo.size.height : 0, geo.size.width * min(1, value)))
                }
        }
        .frame(height: 5)
        .animation(.smooth(duration: 0.16), value: value)
    }
}

public struct EmptyHint: View {
    let symbol: String, title: String, detail: String, button: PillButton?
    public init(_ symbol: String, _ title: String, _ detail: String, button: PillButton? = nil) {
        self.symbol = symbol; self.title = title; self.detail = detail; self.button = button
    }
    public var body: some View {
        VStack(spacing: 5) {
            Image(systemName: symbol).font(.system(size: 22, weight: .regular)).foregroundStyle(Theme.tertiary)
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.primary)
            Text(detail).font(.system(size: 11.5)).foregroundStyle(Theme.secondary)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            if let button { button.padding(.top, 9) }
        }
        .frame(maxWidth: 380).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

public struct Tile<Content: View>: View {
    let content: Content
    public init(@ViewBuilder content: () -> Content) { self.content = content() }
    public var body: some View {
        content.background(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(Theme.fill))
    }
}

public enum Haptics {
    public static var enabled = true
    public static func tap(_ pattern: NSHapticFeedbackManager.FeedbackPattern = .alignment) {
        guard enabled else { return }
        NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
    }
}

public enum Motion {
    public static var reduced: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
}
