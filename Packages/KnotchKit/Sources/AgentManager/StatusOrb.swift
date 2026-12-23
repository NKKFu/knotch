import SwiftUI
import AppKit
import WidgetSystem

public extension AgentStatus {
    var color: Color {
        switch self {
        case .idle: Color.white.opacity(0.35)
        case .working: Theme.blue
        case .processing: Theme.purple
        case .waiting: Theme.yellow
        case .done: Theme.green
        case .error: Theme.red
        }
    }
}

/// The tool's icon with an outline that shows its state. Core Animation runs the whole animation:
/// no cost on the main thread.
public struct StatusOrb: NSViewRepresentable {
    let status: AgentStatus, provider: AgentProvider, size: CGFloat
    public init(_ status: AgentStatus, provider: AgentProvider, size: CGFloat = 18) {
        self.status = status; self.provider = provider; self.size = size
    }
    public func makeNSView(context: Context) -> OrbView { OrbView(size: size) }
    public func updateNSView(_ view: OrbView, context: Context) { view.update(status, provider: provider) }
    public func sizeThatFits(_ proposal: ProposedViewSize, nsView: OrbView, context: Context) -> CGSize? { CGSize(width: size, height: size) }

    public final class OrbView: NSView {
        private let track = CAShapeLayer(), comet = CAShapeLayer(), icon = CALayer(), text = CATextLayer(), badge = CAShapeLayer(), mark = CAShapeLayer()
        private let length: CGFloat
        private var badgeSide: CGFloat = 0
        private var status: AgentStatus?, provider: AgentProvider?

        init(size: CGFloat) {
            let line = max(1.5, size * 0.07), gap = max(1, size * 0.05)
            let box = CGRect(x: 0, y: 0, width: size, height: size)
            let outer = box.insetBy(dx: line / 2, dy: line / 2), radius = outer.width * 0.29
            // Outline length, so the stroke travels exactly one lap.
            length = 4 * (outer.width - 2 * radius) + 2 * .pi * radius
            super.init(frame: box)
            wantsLayer = true
            let path = CGPath(roundedRect: outer, cornerWidth: radius, cornerHeight: radius, transform: nil)
            for ring in [track, comet] {
                ring.frame = box; ring.path = path; ring.fillColor = nil; ring.lineWidth = line; ring.lineCap = .round
            }
            icon.frame = box.insetBy(dx: line + gap, dy: line + gap)
            icon.contentsGravity = .resizeAspect
            icon.minificationFilter = .trilinear
            text.frame = CGRect(x: 0, y: size * 0.21, width: size, height: size * 0.6)
            text.alignmentMode = .center
            text.contentsScale = 2
            text.font = NSFont.systemFont(ofSize: size * 0.46, weight: .bold)
            text.fontSize = size * 0.46
            text.foregroundColor = NSColor.white.cgColor
            // Corner badge: ✓ finished, ✕ error, ! waiting for you. State never depends on color alone.
            let d = max(9, size * 0.42), disc = CGRect(x: size - d + 1.5, y: -1.5, width: d, height: d)
            badge.frame = disc; badge.path = CGPath(ellipseIn: CGRect(x: 0, y: 0, width: d, height: d), transform: nil)
            badge.strokeColor = .black; badge.lineWidth = 1.5
            mark.frame = badge.bounds; mark.fillColor = nil; mark.strokeColor = .black
            mark.lineWidth = d * 0.15; mark.lineCap = .round; mark.lineJoin = .round
            badge.addSublayer(mark); badge.opacity = 0; badgeSide = d
            layer?.masksToBounds = false
            for l in [track, icon, text, comet, badge] { layer?.addSublayer(l) }
            setAccessibilityElement(false)
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func update(_ new: AgentStatus, provider owner: AgentProvider) {
            if owner != provider {
                provider = owner
                let image = AgentIcon.image(owner)
                CATransaction.begin(); CATransaction.setDisableActions(true)
                icon.contents = image
                text.string = image == nil ? owner.monogram : nil
                CATransaction.commit()
            }
            guard new != status else { return }
            status = new
            let color = NSColor(new.color).cgColor, moving = new == .working || new == .processing
            CATransaction.begin()
            CATransaction.setAnimationDuration(0.35)
            track.strokeColor = new == .idle ? .clear : color.copy(alpha: moving ? 0.28 : 1)
            comet.strokeColor = color
            comet.opacity = moving ? 1 : 0
            icon.opacity = new == .idle ? 0.6 : 1
            let dash = length * (new == .working ? 0.3 : 0.5)
            comet.lineDashPattern = [NSNumber(value: dash), NSNumber(value: length - dash)]
            badge.opacity = [.done, .error, .waiting].contains(new) ? 1 : 0
            badge.fillColor = color
            let d = badgeSide, path = CGMutablePath()
            if new == .waiting {
                path.move(to: CGPoint(x: d * 0.5, y: d * 0.76)); path.addLine(to: CGPoint(x: d * 0.5, y: d * 0.46))
                path.move(to: CGPoint(x: d * 0.5, y: d * 0.26)); path.addLine(to: CGPoint(x: d * 0.5, y: d * 0.255))
            } else if new == .error {
                path.move(to: CGPoint(x: d * 0.33, y: d * 0.33)); path.addLine(to: CGPoint(x: d * 0.67, y: d * 0.67))
                path.move(to: CGPoint(x: d * 0.33, y: d * 0.67)); path.addLine(to: CGPoint(x: d * 0.67, y: d * 0.33))
            } else {
                path.addLines(between: [CGPoint(x: d * 0.28, y: d * 0.5), CGPoint(x: d * 0.44, y: d * 0.34), CGPoint(x: d * 0.73, y: d * 0.67)])
            }
            mark.path = path
            CATransaction.commit()
            restart()
        }

        /// AppKit drops animations when the view leaves its window; they are rebuilt when it returns.
        override public func viewDidMoveToWindow() { super.viewDidMoveToWindow(); if window != nil { restart() } }

        private func restart() {
            comet.removeAnimation(forKey: "run"); track.removeAnimation(forKey: "pulse")
            guard let status, !Motion.reduced else { return }
            if status == .working || status == .processing {
                let run = CABasicAnimation(keyPath: "lineDashPhase")
                run.fromValue = 0; run.toValue = -length
                run.duration = status == .working ? 1.3 : 2.2
                run.repeatCount = .infinity
                run.preferredFrameRateRange = CAFrameRateRange(minimum: 24, maximum: 60, preferred: 30)
                comet.add(run, forKey: "run")
            } else if status == .waiting {
                let pulse = CABasicAnimation(keyPath: "opacity")
                pulse.fromValue = 1; pulse.toValue = 0.3
                pulse.duration = 0.8; pulse.autoreverses = true; pulse.repeatCount = .infinity
                pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                pulse.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 24)
                track.add(pulse, forKey: "pulse")
            }
        }
    }
}
