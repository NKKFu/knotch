import SwiftUI
import KnotchCore
import WidgetSystem

/// Counting based on absolute dates: survives sleep and needs no background tick.
public nonisolated struct Countdown: Equatable, Sendable {
    public private(set) var end: Date?
    public private(set) var paused: TimeInterval?
    public let total: TimeInterval
    public init(seconds: TimeInterval, now: Date = .now) { total = seconds; end = now.addingTimeInterval(seconds) }
    public var isRunning: Bool { end != nil }
    public func remaining(at now: Date = .now) -> TimeInterval { paused ?? max(0, end?.timeIntervalSince(now) ?? 0) }
    public mutating func toggle(now: Date = .now) {
        if end != nil { paused = remaining(at: now); end = nil } else if let left = paused { end = now.addingTimeInterval(left); paused = nil }
    }
    public mutating func extend(_ seconds: TimeInterval) { if let e = end { end = e.addingTimeInterval(seconds) } else if let p = paused { paused = p + seconds } }
}

public nonisolated struct Stopwatch: Equatable, Sendable {
    public private(set) var startedAt: Date?
    public private(set) var accumulated: TimeInterval = 0
    public init() {}
    public var isRunning: Bool { startedAt != nil }
    public func elapsed(at now: Date = .now) -> TimeInterval { accumulated + (startedAt.map { now.timeIntervalSince($0) } ?? 0) }
    public mutating func toggle(now: Date = .now) { if startedAt != nil { accumulated = elapsed(at: now); startedAt = nil } else { startedAt = now } }
}

@Observable
public final class TimeWidget: NotchWidget {
    public enum Mode: String, CaseIterable { case timer = "Timer", stopwatch = "Stopwatch", pomodoro = "Pomodoro", clocks = "Clocks" }
    public enum Stage { case work, rest }
    public let id = WidgetID.time
    public var mode = Mode.timer
    public private(set) var timer: Countdown?
    public private(set) var stopwatch = Stopwatch()
    public private(set) var pomodoro: Countdown?
    public private(set) var stage = Stage.work
    public private(set) var rounds = 0
    @ObservationIgnored private var timerAlarm: Task<Void, Never>?
    @ObservationIgnored private var pomodoroAlarm: Task<Void, Never>?
    @ObservationIgnored public var playSound: ((String) -> Void)?
    private let state: NotchState
    let prefs: Preferences
    public init(state: NotchState, prefs: Preferences) { self.state = state; self.prefs = prefs }
    public func setEnabled(_ enabled: Bool) { if !enabled { cancelTimer(); stopPomodoro(); stopwatch = Stopwatch() } }

    public func startTimer(minutes: Double) { timer = Countdown(seconds: minutes * 60); armTimer(); Haptics.tap(.generic) }
    public func toggleTimer() { timer?.toggle(); armTimer() }
    public func extendTimer() { timer?.extend(60); armTimer() }
    public func cancelTimer() { timer = nil; timerAlarm?.cancel() }
    public func toggleStopwatch() { stopwatch.toggle(); Haptics.tap() }
    public func resetStopwatch() { stopwatch = Stopwatch() }
    public func togglePomodoro() {
        if pomodoro == nil { stage = .work; rounds = 0; pomodoro = Countdown(seconds: Double(prefs.pomodoroWork) * 60) } else { pomodoro?.toggle() }
        armPomodoro()
    }
    public func skipStage() { advance(announce: false) }
    public func stopPomodoro() { pomodoro = nil; rounds = 0; stage = .work; pomodoroAlarm?.cancel() }

    private func alarm(_ countdown: Countdown?, _ action: @escaping () -> Void) -> Task<Void, Never>? {
        guard let countdown, let end = countdown.end else { return nil }
        return Task {
            // The continuous clock keeps counting while the Mac sleeps.
            try? await Task.sleep(for: .seconds(end.timeIntervalSinceNow), tolerance: .milliseconds(50), clock: .continuous)
            if !Task.isCancelled { action() }
        }
    }
    private func armTimer() {
        timerAlarm?.cancel()
        timerAlarm = alarm(timer) { [weak self] in
            guard let self else { return }
            self.timer = nil
            self.announce("Time's up", "The timer finished.", "timer")
        }
    }
    private func armPomodoro() { pomodoroAlarm?.cancel(); pomodoroAlarm = alarm(pomodoro) { [weak self] in self?.advance(announce: true) } }
    private func advance(announce shouldAnnounce: Bool) {
        if stage == .work { rounds += 1; stage = .rest } else { stage = .work }
        let minutes = stage == .work ? prefs.pomodoroWork : rounds % 4 == 0 ? prefs.pomodoroBreak * 3 : prefs.pomodoroBreak
        pomodoro = Countdown(seconds: Double(minutes) * 60)
        armPomodoro()
        if shouldAnnounce { announce(stage == .work ? "Time to focus" : "Time for a break", "\(minutes) minutes", stage == .work ? "brain.head.profile" : "cup.and.saucer.fill") }
    }
    private func announce(_ title: String, _ detail: String, _ symbol: String) {
        if prefs.soundsEnabled { playSound?(prefs.soundDone) }
        state.post(NotchNotice(key: "time", style: .banner, symbol: symbol, tint: Theme.orange, title: title, detail: detail, duration: 8, widget: .time))
    }

    public var compactItem: CompactItem? {
        if let pomodoro { return item(pomodoro, stage == .work ? "brain.head.profile" : "cup.and.saucer.fill", stage == .work ? Theme.orange : Theme.green) }
        if let timer { return item(timer, "timer", Theme.orange) }
        guard stopwatch.isRunning else { return nil }
        return CompactItem(id: .time, kind: .live, priority: 40, wingWidth: 66, leading: glyph("stopwatch", Theme.orange),
                           trailing: Ticker(running: true) { [stopwatch] in Format.clock(stopwatch.elapsed(at: $0)) }.foregroundStyle(Theme.orange), minimal: glyph("stopwatch", Theme.orange))
    }
    private func item(_ c: Countdown, _ symbol: String, _ tint: Color) -> CompactItem {
        CompactItem(id: .time, kind: .live, priority: 50, wingWidth: 66, leading: glyph(symbol, tint),
                    trailing: Ticker(running: c.isRunning) { Format.clock(c.remaining(at: $0).rounded(.up)) }.foregroundStyle(tint.opacity(c.isRunning ? 1 : 0.5)), minimal: glyph(symbol, tint))
    }
    private func glyph(_ symbol: String, _ tint: Color) -> some View { Image(systemName: symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(tint) }
    public func makeView() -> AnyView { AnyView(TimeView(widget: self)) }
}

struct Ticker: View {
    let running: Bool, text: (Date) -> String
    var body: some View {
        TimelineView(.periodic(from: .now, by: running ? 1 : 3600)) { Text(text($0.date)).monospacedDigit().fixedSize() }
    }
}

struct TimeView: View {
    let widget: TimeWidget
    @State private var custom = 15.0
    var body: some View {
        @Bindable var widget = widget
        VStack(spacing: 10) {
            HStack(spacing: 2) {
                ForEach(TimeWidget.Mode.allCases, id: \.self) { m in
                    Button(m.rawValue) { widget.mode = m }.buttonStyle(.plain).font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(widget.mode == m ? Theme.primary : Theme.tertiary).padding(.horizontal, 10).frame(height: 21)
                        .background(Capsule().fill(widget.mode == m ? Theme.fillStrong : .clear))
                }
                Spacer()
            }
            Group {
                switch widget.mode {
                case .timer: timer
                case .stopwatch: stopwatch
                case .pomodoro: pomodoro
                case .clocks: clocks
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .animation(.smooth(duration: 0.2), value: widget.mode)
    }
    private func big(running: Bool, _ text: @escaping (Date) -> String) -> some View { Ticker(running: running, text: text).font(.system(size: 52, weight: .medium)) }

    @ViewBuilder private var timer: some View {
        if let t = widget.timer {
            HStack(spacing: 24) {
                big(running: t.isRunning) { Format.clock(t.remaining(at: $0).rounded(.up)) }
                HStack(spacing: 8) {
                    IconButton(t.isRunning ? "pause.fill" : "play.fill", help: t.isRunning ? "Pause" : "Resume", size: 18, filled: true) { widget.toggleTimer() }
                    PillButton("+1 min") { widget.extendTimer() }
                    IconButton("xmark", help: "Cancel", size: 13, tint: Theme.secondary, filled: true) { widget.cancelTimer() }
                }
            }
        } else {
            VStack(spacing: 14) {
                HStack(spacing: 8) { ForEach([1, 5, 10, 25, 45, 60], id: \.self) { m in PillButton("\(m) min") { widget.startTimer(minutes: Double(m)) } } }
                HStack(spacing: 12) {
                    Slider(value: Binding { custom } set: { custom = $0.rounded() }, in: 1...180).controlSize(.small).frame(width: 220)
                    Text("\(Int(custom)) min").font(.system(size: 13, weight: .semibold)).monospacedDigit().frame(width: 60, alignment: .leading)
                    PillButton("Start", symbol: "play.fill", tint: Theme.orange, prominent: true) { widget.startTimer(minutes: custom) }
                }
            }
        }
    }
    private var stopwatch: some View {
        let s = widget.stopwatch
        return HStack(spacing: 24) {
            big(running: s.isRunning) { Format.clock(s.elapsed(at: $0)) }
            HStack(spacing: 8) {
                IconButton(s.isRunning ? "pause.fill" : "play.fill", help: s.isRunning ? "Pause" : "Start", size: 18, filled: true) { widget.toggleStopwatch() }
                if s.elapsed() > 0 { IconButton("arrow.counterclockwise", help: "Reset", size: 13, tint: Theme.secondary, filled: true) { widget.resetStopwatch() } }
            }
        }
    }
    private var pomodoro: some View {
        HStack(spacing: 26) {
            VStack(alignment: .leading, spacing: 0) {
                Text(widget.pomodoro == nil ? "\(widget.prefs.pomodoroWork) min focus" : widget.stage == .work ? "Focus" : "Break").font(.system(size: 12, weight: .semibold)).foregroundStyle(widget.stage == .work ? Theme.orange : Theme.green)
                if let p = widget.pomodoro { big(running: p.isRunning) { Format.clock(p.remaining(at: $0).rounded(.up)) } }
                else { Text(Format.clock(Double(widget.prefs.pomodoroWork) * 60)).font(.system(size: 52, weight: .medium)).monospacedDigit().foregroundStyle(Theme.tertiary) }
                HStack(spacing: 5) { ForEach(0..<4, id: \.self) { i in Capsule().fill(i < (widget.rounds > 0 && widget.rounds % 4 == 0 ? 4 : widget.rounds % 4) ? Theme.orange : Theme.fillStrong).frame(width: 22, height: 4) } }
            }
            HStack(spacing: 8) {
                IconButton(widget.pomodoro?.isRunning == true ? "pause.fill" : "play.fill", help: widget.pomodoro?.isRunning == true ? "Pause" : "Start", size: 18, filled: true) { widget.togglePomodoro() }
                if widget.pomodoro != nil {
                    IconButton("forward.end.fill", help: "Skip stage", size: 13, tint: Theme.secondary, filled: true) { widget.skipStage() }
                    IconButton("xmark", help: "End", size: 13, tint: Theme.secondary, filled: true) { widget.stopPomodoro() }
                }
            }
        }
    }
    private var clocks: some View {
        let zones = widget.prefs.timeZones.compactMap(TimeZone.init(identifier:)).prefix(5)
        return TimelineView(.everyMinute) { t in
            HStack(spacing: 8) {
                ForEach(Array(zones), id: \.identifier) { zone in
                    Tile {
                        VStack(spacing: 4) {
                            Text(ZoneName.city(zone.identifier)).font(.system(size: 11.5, weight: .medium)).foregroundStyle(Theme.secondary).lineLimit(1).minimumScaleFactor(0.8)
                            Text(t.date.formatted(Date.FormatStyle(timeZone: zone).hour().minute())).font(.system(size: 22, weight: .semibold)).monospacedDigit()
                            Text(ZoneName.offset(zone, at: t.date)).font(.system(size: 11)).foregroundStyle(Theme.tertiary)
                        }
                        .padding(.horizontal, 6).frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
            .padding(.vertical, 14)
        }
    }
}

public nonisolated enum ZoneName {
    /// City name in the app's language; zones without a city (GMT) show their own identifier.
    public static func city(_ id: String, locale: Locale = .current) -> String {
        if id.contains("/"), let zone = TimeZone(identifier: id) {
            var style = Date.FormatStyle(locale: locale).timeZone(.exemplarLocation)
            style.timeZone = zone
            return style.format(.now)
        }
        return (id.split(separator: "/").last.map(String.init) ?? id).replacingOccurrences(of: "_", with: " ")
    }
    public static func offset(_ zone: TimeZone, at date: Date, from local: TimeZone = .current) -> String {
        let minutes = (zone.secondsFromGMT(for: date) - local.secondsFromGMT(for: date)) / 60
        if minutes == 0 { return "same time" }
        let h = abs(minutes) / 60, m = abs(minutes) % 60
        return (minutes > 0 ? "+" : "−") + "\(h)h" + (m > 0 ? String(format: "%02d", m) : "")
    }
}
