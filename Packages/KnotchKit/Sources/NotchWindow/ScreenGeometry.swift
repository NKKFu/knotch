import AppKit
import KnotchCore
import AnimationEngine

public extension NSScreen {
    var displayID: CGDirectDisplayID {
        (deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
    }
    var uuid: String? {
        guard let ref = CGDisplayCreateUUIDFromDisplayID(displayID)?.takeRetainedValue() else { return nil }
        return CFUUIDCreateString(nil, ref) as String
    }
    var isBuiltIn: Bool { CGDisplayIsBuiltin(displayID) != 0 }

    /// Size of the physical notch, or `nil` on screens without one.
    var physicalNotch: CGSize? {
        guard safeAreaInsets.top > 0, let left = auxiliaryTopLeftArea, let right = auxiliaryTopRightArea else { return nil }
        return CGSize(width: right.minX - left.maxX, height: safeAreaInsets.top)
    }
}

/// Turns state and preferences into the silhouette of each phase.
public nonisolated struct SurfaceMetrics: Equatable, Sendable {
    public var notch: CGSize
    public var hasPhysicalNotch: Bool
    /// Activity sits in a strip under the notch, without covering the menu bar's menus and icons.
    public var compactBelow = false

    public init(notch: CGSize, hasPhysicalNotch: Bool) { self.notch = notch; self.hasPhysicalNotch = hasPhysicalNotch }

    @MainActor public init(screen: NSScreen) {
        if let physical = screen.physicalNotch {
            self.init(notch: physical, hasPhysicalNotch: true)
        } else {
            let bar = max(24, screen.frame.maxY - screen.visibleFrame.maxY)
            self.init(notch: CGSize(width: 176, height: min(bar, 32)), hasPhysicalNotch: false)
        }
    }

    /// Strip for the "Keep open" switch, below the content.
    public static let footer: Double = 12
    public static let strip: Double = 26
    /// Slightly wider than the notch: it does not reach the neighboring icons.
    public var belowWidth: Double { notch.width + 20 }
    /// Minimum reach of the gestures below the notch. `depth` is the cursor's distance from the top of the screen.
    public static let reach: Double = 5
    /// The cursor's last position outside Knotch settles it: only someone already at the menu bar's height came through an end.
    /// The limit is the bar and not the shape, which grows during hover and would reach points just below it.
    public func cameAlongBar(fromDepth: Double) -> Bool { fromDepth <= notch.height + 1 }
    /// Without that position: did the cursor come in through one of the ends, along the menu bar? Traces the path back from
    /// the cursor's heading and finds which edge it crossed first. Negative `moveY` is upward.
    public static func enteredFromSide(dx: Double, depth: Double, moveX: Double, moveY: Double, halfWidth: Double, bottom: Double) -> Bool {
        // Outside the bar's height, or moving up more than sideways: it came from below.
        if depth > bottom + 2 { return false }
        if moveY < 0, -moveY > abs(moveX) { return false }
        let up = max(0, bottom - depth)
        if moveX == 0, moveY == 0 { return max(0, halfWidth - abs(dx)) < up }
        let side = moveX == 0 ? Double.infinity : max(0, moveX > 0 ? dx + halfWidth : halfWidth - dx) / abs(moveX)
        let below = moveY < 0 ? up / -moveY : .infinity
        return side < below
    }
    /// While the cursor is in this band, Knotch stays hidden.
    public func isBehindBand(depth: Double) -> Bool { depth <= notch.height + 14 }
    public static let bannerHeight: Double = 52
    public static let bannerWidth: Double = 372
    public static let indicatorWing: Double = 92

    public func shape(for phase: NotchPhase, wing: Double, notice: NotchNotice.Style?, prefs: PreferencesData, extraHeight: Double = 0) -> NotchShape {
        let w = notch.width, h = notch.height
        switch phase {
        case .idle:
            // Without a physical notch, an invisible 2 pt strip keeps the edge sensitive to the cursor.
            if !hasPhysicalNotch && prefs.hideWhenIdle { return NotchShape(width: w, height: 0, top: 0, bottom: 0) }
            return NotchShape(width: w, height: h, top: hasPhysicalNotch ? 0 : 5, bottom: 9)
        case .hover where compactBelow:
            return NotchShape(width: belowWidth + 6, height: h + (wing > 0 ? Self.strip : 0) + 4, top: 6, bottom: 14)
        case .hover:
            return NotchShape(width: max(w, w + 2 * wing) + 16, height: h + 5, top: 7, bottom: 13)
        case .compact, .liveActivity:
            if compactBelow { return NotchShape(width: belowWidth, height: h + Self.strip, top: 6, bottom: 13) }
            return NotchShape(width: w + 2 * wing, height: h, top: 6, bottom: 12)
        case .notification:
            if notice == .banner {
                return NotchShape(width: max(Self.bannerWidth, w + 150), height: h + Self.bannerHeight, top: 10, bottom: 24)
            }
            return NotchShape(width: w + 2 * Self.indicatorWing, height: h + 2, top: 6, bottom: 13)
        case .expanded, .dragTarget:
            return NotchShape(width: max(prefs.expandedWidth, w + 260), height: max(prefs.expandedHeight, h + 150) + extraHeight + Self.footer,
                              top: prefs.topRadius, bottom: prefs.cornerRadius)
        }
    }
}
