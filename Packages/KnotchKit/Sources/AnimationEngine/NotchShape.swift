import CoreGraphics

/// Geometric parameters of the silhouette, in points.
public nonisolated struct NotchShape: Equatable, Sendable {
    public var width: Double
    public var height: Double
    /// Radius of the inverted top curves that join the shape to the edge of the screen.
    public var top: Double
    public var bottom: Double

    public init(width: Double, height: Double, top: Double, bottom: Double) {
        self.width = width; self.height = height; self.top = top; self.bottom = bottom
    }

    public var vector: [Double] { [width, height, top, bottom] }
    public init(vector v: [Double]) { self.init(width: v[0], height: v[1], top: v[2], bottom: v[3]) }

    /// Origin at the center of the top edge, y negative going down (unflipped AppKit coordinates).
    /// The number of segments is constant so that path interpolation is always valid.
    public var path: CGPath {
        let h = max(0, height), half = max(0, width / 2)
        let t = max(0, min(top, h / 2))
        // 1.52866 is the extent of a continuous corner: beyond it the sides cannot hold the curve.
        let reach = 1.528665
        let r = max(0, min(bottom, (h - t) / reach, half / reach))
        let k = 0.5523
        let path = CGMutablePath()
        path.move(to: CGPoint(x: -half - t, y: 0))
        path.addCurve(to: CGPoint(x: -half, y: -t),
                      control1: CGPoint(x: -half - t + t * k, y: 0),
                      control2: CGPoint(x: -half, y: -t + t * k))
        // Continuous corner: `u` along the base, `v` along the side, measured from the vertex.
        func p(_ side: Double, _ u: Double, _ v: Double) -> CGPoint {
            CGPoint(x: side * (half - u * r), y: -h + v * r)
        }
        path.addLine(to: p(-1, 0, reach))
        path.addCurve(to: p(-1, 0.074911, 0.631494), control1: p(-1, 0, 1.088493), control2: p(-1, 0, 0.868407))
        path.addCurve(to: p(-1, 0.631494, 0.074911), control1: p(-1, 0.169060, 0.372824), control2: p(-1, 0.372824, 0.169060))
        path.addCurve(to: p(-1, reach, 0), control1: p(-1, 0.868407, 0), control2: p(-1, 1.088493, 0))
        path.addLine(to: p(1, reach, 0))
        path.addCurve(to: p(1, 0.631494, 0.074911), control1: p(1, 1.088493, 0), control2: p(1, 0.868407, 0))
        path.addCurve(to: p(1, 0.074911, 0.631494), control1: p(1, 0.372824, 0.169060), control2: p(1, 0.169060, 0.372824))
        path.addCurve(to: p(1, 0, reach), control1: p(1, 0, 0.868407), control2: p(1, 0, 1.088493))
        path.addLine(to: CGPoint(x: half, y: -t))
        path.addCurve(to: CGPoint(x: half + t, y: 0),
                      control1: CGPoint(x: half, y: -t + t * k),
                      control2: CGPoint(x: half + t - t * k, y: 0))
        path.closeSubpath()
        return path
    }
}

/// Transition between two shapes, continuous in position and velocity for every parameter.
public nonisolated struct ShapeMorph: Sendable {
    public let from: NotchShape
    public let to: NotchShape
    public let velocity: [Double]
    public let spring: NotchSpring
    public let duration: Double

    public init(from: NotchShape, velocity: [Double] = [0, 0, 0, 0], to: NotchShape, spring: NotchSpring) {
        self.from = from; self.to = to; self.velocity = velocity; self.spring = spring
        duration = zip(zip(from.vector, to.vector), velocity)
            .map { spring.settling(offset: $0.0 - $0.1, velocity: $1) }.max() ?? 0
    }

    public func state(at time: Double) -> (shape: NotchShape, velocity: [Double]) {
        guard time < duration else { return (to, [0, 0, 0, 0]) }
        var values: [Double] = [], speeds: [Double] = []
        for i in 0..<4 {
            let s = spring.evaluate(offset: from.vector[i] - to.vector[i], velocity: velocity[i], at: time)
            values.append(to.vector[i] + s.offset); speeds.append(s.velocity)
        }
        return (NotchShape(vector: values), speeds)
    }

    /// Frames for the render server, at 120 Hz.
    public func frames(rate: Double = 120) -> [CGPath] {
        let count = max(2, Int((duration * rate).rounded(.up)) + 1)
        return (0..<count).map { i in
            i == count - 1 ? to.path : state(at: duration * Double(i) / Double(count - 1)).shape.path
        }
    }
}
