import AppKit
import SwiftUI
import QuartzCore
import KnotchCore
import AnimationEngine

/// The notch surface: a black container clipped by a mask animated on the render server.
/// Frames are computed in advance, so the main thread takes no part in the animation.
public final class SurfaceView: NSView {
    private let shadowHost = NSView()
    private let container = NSView()
    private let shade = CAShapeLayer()
    private let mask = CAShapeLayer()
    private let edge = CAShapeLayer()
    private let edgeHost = NSView()
    private let hosting: NSView

    private var morph: ShapeMorph?
    private var morphStart: CFTimeInterval = 0
    public private(set) var shape = NotchShape(width: 0, height: 0, top: 0, bottom: 0)
    private var completion: (() -> Void)?
    private var generation = 0

    public init(content: some View) {
        let host = NSHostingView(rootView: AnyView(content))
        host.sizingOptions = []
        host.safeAreaRegions = []
        hosting = host
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = false
        for view in [shadowHost, container, edgeHost] {
            view.wantsLayer = true
            view.autoresizingMask = [.width, .height]
            addSubview(view)
        }
        shade.fillColor = NSColor.black.cgColor
        shade.shadowColor = NSColor.black.cgColor
        shade.shadowOffset = CGSize(width: 0, height: -6)
        shade.shadowRadius = 14
        shade.shadowOpacity = 0
        shadowHost.layer?.addSublayer(shade)
        container.layer?.backgroundColor = NSColor.black.cgColor
        container.layer?.mask = mask
        hosting.autoresizingMask = [.width, .height]
        container.addSubview(hosting)
        edge.fillColor = nil
        edge.lineWidth = 1
        edge.opacity = 0
        edgeHost.layer?.addSublayer(edge)
        edgeHost.setAccessibilityElement(false)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    public override var acceptsFirstResponder: Bool { true }
    public override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    public override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for view in [shadowHost, container, edgeHost] { view.frame = bounds }
        hosting.frame = container.bounds
        let anchor = CGPoint(x: bounds.midX, y: bounds.maxY)
        for layer in [shade, mask] { layer.position = anchor }
        // One point up: the top stroke stays off screen and only the visible outline appears.
        edge.position = CGPoint(x: anchor.x, y: anchor.y + 1)
        CATransaction.commit()
    }

    public override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        let scale = window?.backingScaleFactor ?? 2
        for layer in [shade, mask, edge] { layer.contentsScale = scale }
    }

    /// Only the silhouette is clickable.
    public override func hitTest(_ point: NSPoint) -> NSView? {
        let local = superview.map { convert(point, from: $0) } ?? point
        guard contains(local) else { return nil }
        return container.hitTest(local) ?? self
    }

    public func contains(_ point: NSPoint, margin: Double = 0) -> Bool {
        let dx = abs(point.x - bounds.midX), dy = bounds.maxY - point.y
        return dx <= shape.width / 2 + margin && dy <= shape.height + margin && dy >= -2
    }

    /// Hides the silhouette and the content.
    public func setBodyHidden(_ hidden: Bool, duration: Double) {
        NSAnimationContext.runAnimationGroup {
            $0.duration = duration
            for view in [shadowHost, container, edgeHost] { view.animator().alphaValue = hidden ? 0 : 1 }
        }
    }
    public func setEdge(color: NSColor?, animated: Bool) {
        CATransaction.begin()
        CATransaction.setAnimationDuration(animated ? 0.45 : 0)
        if let color { edge.strokeColor = color.cgColor }
        edge.opacity = color == nil ? 0 : 1
        CATransaction.commit()
    }

    /// Animates to `target`, inheriting position and velocity from any animation in progress.
    public func morph(to target: NotchShape, spring: NotchSpring, elevated: Bool, animated: Bool, completion: (() -> Void)? = nil) {
        let now = CACurrentMediaTime()
        let current = morph?.state(at: now - morphStart) ?? (shape: shape, velocity: [0, 0, 0, 0])
        generation += 1
        self.completion = completion
        shape = target

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let path = target.path
        mask.path = path; shade.path = path; edge.path = path
        shade.shadowPath = path
        shade.shadowOpacity = elevated ? 0.5 : 0

        let next = ShapeMorph(from: current.shape, velocity: current.velocity, to: target, spring: spring)
        guard animated, next.duration > 0.02 else {
            for layer in [mask, shade, edge] { layer.removeAllAnimations() }
            morph = nil
            CATransaction.commit()
            finish(generation)
            return
        }
        morph = next
        morphStart = now
        let frames = next.frames()
        func animation(_ key: String) -> CAKeyframeAnimation {
            let a = CAKeyframeAnimation(keyPath: key)
            a.values = frames
            a.duration = next.duration
            a.calculationMode = .linear
            a.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            return a
        }
        for layer in [mask, shade, edge] { layer.add(animation("path"), forKey: "path") }
        shade.add(animation("shadowPath"), forKey: "shadowPath")
        let fade = CABasicAnimation(keyPath: "shadowOpacity")
        fade.fromValue = shade.presentation()?.shadowOpacity ?? (elevated ? 0 : 0.5)
        fade.duration = min(0.25, next.duration)
        shade.add(fade, forKey: "shadowOpacity")
        CATransaction.commit()

        let token = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + next.duration + 0.02) { [weak self] in self?.finish(token) }
    }

    private func finish(_ token: Int) {
        guard token == generation else { return }
        morph = nil
        let done = completion
        completion = nil
        done?()
    }
}
