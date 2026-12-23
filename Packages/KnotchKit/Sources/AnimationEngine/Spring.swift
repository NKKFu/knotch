import Foundation
import KnotchCore

/// Damped spring solved analytically: exact position and velocity at any instant,
/// so an animation can be interrupted without a jump.
public nonisolated struct NotchSpring: Equatable, Sendable {
    public var response: Double
    public var damping: Double

    public init(response: Double, damping: Double) {
        self.response = max(0.05, response)
        self.damping = min(max(damping, 0.1), 1)
    }

    private var omega: Double { 2 * .pi / response }

    /// Offset from the target and velocity, given the initial state.
    public func evaluate(offset x0: Double, velocity v0: Double, at t: Double) -> (offset: Double, velocity: Double) {
        guard t > 0 else { return (x0, v0) }
        let w = omega
        if damping >= 0.9999 {
            let b = v0 + w * x0
            let e = exp(-w * t)
            return ((x0 + b * t) * e, (b - w * (x0 + b * t)) * e)
        }
        let wd = w * (1 - damping * damping).squareRoot()
        let decay = damping * w
        let b = (v0 + decay * x0) / wd
        let e = exp(-decay * t), c = cos(wd * t), s = sin(wd * t)
        let x = e * (x0 * c + b * s)
        return (x, -decay * x + e * wd * (b * c - x0 * s))
    }

    /// Time until the envelope drops below `epsilon` points.
    public func settling(offset: Double, velocity: Double, epsilon: Double = 0.1) -> Double {
        let amplitude = abs(offset) + abs(velocity) / omega
        guard amplitude > epsilon else { return 0 }
        let slack = damping >= 0.9999 ? 1.45 : 1.0
        return min(2.5, slack * log(amplitude / epsilon) / (damping * omega))
    }

    public static func opening(_ style: MotionStyle, speed: Double) -> NotchSpring {
        let s = max(0.25, speed)
        return switch style {
        case .calm: NotchSpring(response: 0.46 / s, damping: 1)
        case .natural: NotchSpring(response: 0.42 / s, damping: 0.8)
        case .lively: NotchSpring(response: 0.44 / s, damping: 0.66)
        }
    }

    /// No oscillation when closing: the shape has to land exactly on the physical notch.
    public static func closing(speed: Double) -> NotchSpring { NotchSpring(response: 0.36 / max(0.25, speed), damping: 1) }
}
