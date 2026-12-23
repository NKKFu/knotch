import Testing
import Foundation
import CoreGraphics
@testable import KnotchCore
@testable import AnimationEngine
@testable import NotchWindow

@Suite struct CoreTests {
    @Test func phasePrecedence() {
        var i = PhaseInputs()
        #expect(i.phase == .idle)
        i.hasAmbient = true; #expect(i.phase == .compact)
        i.hasLive = true; #expect(i.phase == .liveActivity)
        i.hovering = true; #expect(i.phase == .hover)
        i.hasNotice = true; #expect(i.phase == .notification)
        i.expanded = true; #expect(i.phase == .expanded)
        i.dragging = true; #expect(i.phase == .dragTarget)
        i.dragging = false; i.expanded = false; i.suppressed = true
        #expect(i.phase == .notification)
        i.hasNotice = false; #expect(i.phase == .idle)
    }

    @Test func noticesQueueAndReplaceByKey() {
        let state = NotchState()
        state.post(NotchNotice(key: "a", style: .banner, symbol: "x", title: "A", duration: 60))
        state.post(NotchNotice(key: "b", style: .banner, symbol: "x", title: "B", duration: 60))
        #expect(state.notice?.key == "a")
        state.post(NotchNotice(key: "a", style: .banner, symbol: "x", title: "A2", duration: 60))
        #expect(state.notice?.title == "A2")
        state.post(NotchNotice(key: "volume", style: .indicator, symbol: "x", title: "Volume", duration: 60))
        #expect(state.notice?.key == "volume")
        state.dismissNotice(); #expect(state.notice?.key == "a")
        state.dismissNotice(); #expect(state.notice?.key == "b")
        state.dismissNotice(); #expect(state.notice == nil && !state.inputs.hasNotice)
    }

    @Test func visibilityFollowsExpansion() {
        let state = NotchState(); var seen: [WidgetID?] = []
        state.onSelectionVisible = { seen.append($0) }
        state.expand(.system); state.select(.shelf); state.collapse()
        #expect(seen.last == .some(nil) && seen.contains(.system) && seen.contains(.shelf))
    }

    @Test func preferencesTolerateBadFields() throws {
        let data = Data(#"{"expandedWidth":700,"hoverDelay":"text","motion":"missing","unknown":1,"clipboardLimit":25}"#.utf8)
        let p = Preferences.decodeTolerant(data), d = PreferencesData()
        #expect(p.expandedWidth == 700 && p.clipboardLimit == 25)
        #expect(p.hoverDelay == d.hoverDelay && p.motion == d.motion)
        #expect(Preferences.decodeTolerant(Data("junk".utf8)) == d)
    }

    @Test func preferencesPersist() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let first = Preferences(url: url)
        first.cornerRadius = 41; first.display = .specific("abc"); first.saveNow()
        let second = Preferences(url: url)
        #expect(second.cornerRadius == 41 && second.display == .specific("abc"))
        let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
        #expect(mode == 0o600)
    }

    @Test func safeDefaults() {
        let d = PreferencesData()
        #expect(!d.enabledWidgets.contains(.clipboard) && !d.enabledWidgets.contains(.terminal))
        #expect(!d.replaceSystemHUD && !d.realVisualizer && !d.indicators.contains(.bluetooth))
    }

    @Test(arguments: [0.55, 0.8, 1.0, 1.2]) func springStartsAndSettles(damping: Double) {
        let s = NotchSpring(response: 0.4, damping: damping)
        let start = s.evaluate(offset: 100, velocity: 0, at: 0)
        #expect(abs(start.offset - 100) < 1e-6)
        #expect(abs(s.evaluate(offset: 100, velocity: 0, at: 3).offset) < 0.1)
        // Velocity is the derivative of position: needed to interrupt without jerks.
        for t in [0.02, 0.1, 0.25] {
            let h = 1e-5, a = s.evaluate(offset: 100, velocity: 300, at: t - h).offset, b = s.evaluate(offset: 100, velocity: 300, at: t + h).offset
            #expect(abs((b - a) / (2 * h) - s.evaluate(offset: 100, velocity: 300, at: t).velocity) < 0.5)
        }
    }

    @Test func morphIsContinuousAndEndsExactly() {
        let a = NotchShape(width: 185, height: 32, top: 0, bottom: 9), b = NotchShape(width: 660, height: 232, top: 14, bottom: 30)
        let morph = ShapeMorph(from: a, to: b, spring: .opening(.natural, speed: 1))
        #expect(morph.state(at: 0).shape.width == 185)
        let frames = morph.frames()
        #expect(frames.count > 20)
        let end = frames.last!.boundingBoxOfPath
        #expect(abs(end.height - 232) < 0.6)
        // Interrupting midway preserves position and velocity.
        let mid = morph.state(at: 0.08), back = ShapeMorph(from: mid.shape, velocity: mid.velocity, to: a, spring: .closing(speed: 1))
        #expect(abs(back.state(at: 0).shape.width - mid.shape.width) < 1e-6)
        #expect(abs(back.state(at: 0).velocity[0] - mid.velocity[0]) < 1e-6)
    }

    @Test func pathsKeepSameElementCount() {
        // Core Animation only interpolates masks with the same number of segments.
        func count(_ s: NotchShape) -> Int { var n = 0; s.path.applyWithBlock { _ in n += 1 }; return n }
        let metrics = SurfaceMetrics(notch: CGSize(width: 185, height: 32), hasPhysicalNotch: true), prefs = PreferencesData()
        let counts = Set(NotchPhase.allCases.map { count(metrics.shape(for: $0, wing: 60, notice: .banner, prefs: prefs)) })
        #expect(counts.count == 1)
    }

    @Test func idleMatchesPhysicalNotch() {
        let m = SurfaceMetrics(notch: CGSize(width: 185, height: 32), hasPhysicalNotch: true)
        let s = m.shape(for: .idle, wing: 0, notice: nil, prefs: PreferencesData())
        #expect(s.width == 185 && s.height == 32 && s.top == 0)
        let external = SurfaceMetrics(notch: CGSize(width: 176, height: 24), hasPhysicalNotch: false)
        #expect(external.shape(for: .idle, wing: 0, notice: nil, prefs: PreferencesData()).height == 0)
    }
}

@Suite struct PlacementTests {
    /// Below the notch, the width neither grows with the number of sessions nor reaches the neighboring icons.
    @Test func belowNeverWidensOverMenuBar() {
        var m = SurfaceMetrics(notch: CGSize(width: 185, height: 32), hasPhysicalNotch: true); m.compactBelow = true
        for wing in [0.0, 62, 145] {
            for phase in [NotchPhase.liveActivity, .compact, .hover] {
                #expect(m.shape(for: phase, wing: wing, notice: nil, prefs: PreferencesData()).width <= 185 + 30)
            }
        }
        m.compactBelow = false
        #expect(m.shape(for: .liveActivity, wing: 145, notice: nil, prefs: PreferencesData()).width == 475)
    }
}

@Suite struct PeekTests {
    /// [________] : only the ends hide; the whole bottom edge opens.
    @Test func onlyTheEndsHide() {
        func side(_ dx: Double, _ depth: Double, _ moveX: Double, _ moveY: Double) -> Bool {
            SurfaceMetrics.enteredFromSide(dx: dx, depth: depth, moveX: moveX, moveY: moveY, halfWidth: 200, bottom: 37)
        }
        #expect(side(-196, 15, 6, 0) && side(196, 15, -6, 0))          // moving along the bar
        #expect(side(-120, 12, 90, -2) && side(110, 20, -95, 3))       // fast, already far from the end
        for dx in [-190.0, -120, 0, 120, 190] { #expect(!side(dx, 34, 0, -5)) } // straight up, including under the sides
        #expect(!side(-150, 10, 12, -60) && !side(150, 33, -4, -9))    // diagonally up
        #expect(!side(201, 34, -6, -11) && !side(-201, 340, 20, 0))    // diagonal at the corner; panel still collapsing
        #expect(side(-199, 15, 0, 0) && !side(0, 36, 0, 0))            // no known movement: nearest edge
    }
    /// With a known previous position: from anywhere below the bar it opens, however slow or fast, and even while hover makes the shape taller.
    @Test func comingFromBelowNeverHides() {
        let m = SurfaceMetrics(notch: CGSize(width: 185, height: 32), hasPhysicalNotch: true)
        let resting = m.shape(for: .liveActivity, wing: 98, notice: nil, prefs: PreferencesData()), hover = m.shape(for: .hover, wing: 98, notice: nil, prefs: PreferencesData())
        #expect(hover.height > resting.height)
        // First point outside the resting shape, and every one that hover would swallow.
        for depth in stride(from: resting.height + SurfaceMetrics.reach, through: 900, by: 0.5) { #expect(!m.cameAlongBar(fromDepth: depth)) }
        for depth in stride(from: 0.0, through: 32, by: 1) { #expect(m.cameAlongBar(fromDepth: depth)) }
    }
    @Test func bandKeepsItHidden() {
        let m = SurfaceMetrics(notch: CGSize(width: 185, height: 32), hasPhysicalNotch: true)
        #expect(m.isBehindBand(depth: 10) && !m.isBehindBand(depth: 80))
    }
}
