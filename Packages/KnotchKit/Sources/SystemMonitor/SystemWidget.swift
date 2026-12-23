import SwiftUI
import IOKit.ps
import KnotchCore
import WidgetSystem

@Observable
public final class SystemWidget: NotchWidget {
    public let id = WidgetID.system
    public private(set) var sample = SystemSample()
    public private(set) var battery: BatteryInfo?
    private(set) var cpuHistory: [Double] = []
    private(set) var gpuHistory: [Double] = []
    private(set) var memoryHistory: [Double] = []
    private(set) var downHistory: [Double] = []
    private(set) var upHistory: [Double] = []
    @ObservationIgnored private let sampler = Sampler()
    @ObservationIgnored private var loop: Task<Void, Never>?
    private let prefs: Preferences

    public init(prefs: Preferences) { self.prefs = prefs }

    /// Samples only while the tab is visible.
    public func setVisible(_ visible: Bool) {
        loop?.cancel()
        loop = nil
        guard visible else { return }
        loop = Task { [weak self] in
            await self?.sampler.reset()
            var tick = 0
            while !Task.isCancelled {
                guard let self else { return }
                let metrics = self.prefs.metrics
                var next = await self.sampler.sample(temperature: metrics.contains(.temperature), disk: metrics.contains(.disk) && tick % 15 == 0)
                guard !Task.isCancelled else { return }
                if next.diskFree == nil { next.diskFree = self.sample.diskFree; next.diskTotal = self.sample.diskTotal }
                self.record(next)
                if tick % 5 == 0 { self.battery = BatteryInfo.read() }
                // The first reading only sets the reference; the second follows right away.
                try? await Task.sleep(for: .seconds(tick == 0 ? 0.35 : self.prefs.monitorInterval))
                tick += 1
            }
        }
    }

    private func record(_ next: SystemSample) {
        sample = next
        func push(_ list: inout [Double], _ value: Double?) {
            guard let value else { return }
            list.append(value)
            if list.count > 40 { list.removeFirst(list.count - 40) }
        }
        push(&cpuHistory, next.cpu); push(&gpuHistory, next.gpu); push(&memoryHistory, next.memoryFraction)
        push(&downHistory, next.download); push(&upHistory, next.upload)
    }
    public func makeView() -> AnyView { AnyView(SystemView(widget: self, prefs: prefs)) }
}

struct SystemView: View {
    let widget: SystemWidget, prefs: Preferences

    var body: some View {
        let metrics = prefs.metrics, s = widget.sample
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                if metrics.contains(.cpu) { chart("CPU", percent(s.cpu), widget.cpuHistory, Theme.blue, ceiling: 1, detail: metrics.contains(.temperature) ? s.temperature.map { String(format: "%.0f °C", locale: .current, $0) } : nil) }
                if metrics.contains(.gpu) { chart("GPU", percent(s.gpu), widget.gpuHistory, Theme.purple, ceiling: 1) }
                if metrics.contains(.memory) {
                    chart("Memory", percent(s.memoryUsed > 0 ? s.memoryFraction : nil), widget.memoryHistory, Theme.green, ceiling: 1,
                          detail: s.memoryUsed > 0 ? String(format: "%.0f of %.0f GB", locale: .current, Double(s.memoryUsed) / 1_073_741_824, Double(s.memoryTotal) / 1_073_741_824) : nil)
                }
            }
            HStack(spacing: 8) {
                if metrics.contains(.network) {
                    Tile {
                        HStack(spacing: 12) {
                            traffic("arrow.down", s.download, widget.downHistory, Theme.blue)
                            traffic("arrow.up", s.upload, widget.upHistory, Theme.orange)
                        }
                        .padding(.horizontal, 12)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                    .layoutPriority(1)
                }
                if metrics.contains(.battery), let battery = widget.battery { info(batterySymbol(battery), "\(Int((battery.level * 100).rounded()))%", batteryDetail(battery), battery.isPluggedIn ? Theme.green : battery.level < 0.2 ? Theme.red : .white) }
                if metrics.contains(.disk), let free = s.diskFree { info("internaldrive", Format.bytes(free), "free on disk", .white) }
            }
            .frame(height: 58)
        }
    }

    private func percent(_ value: Double?) -> String { value.map { "\(Int(($0 * 100).rounded()))%" } ?? "–" }

    private func chart(_ title: String, _ value: String, _ history: [Double], _ tint: Color, ceiling: Double?, detail: String? = nil) -> some View {
        Tile {
            ZStack(alignment: .topLeading) {
                Sparkline(history, tint: tint, ceiling: ceiling).padding(.top, 38)
                VStack(alignment: .leading, spacing: 0) {
                    HStack {
                        Text(title).font(.system(size: 11.5, weight: .medium)).foregroundStyle(Theme.secondary)
                        Spacer()
                        if let detail { Text(detail).font(.system(size: 11)).foregroundStyle(Theme.tertiary) }
                    }
                    Text(value).font(.system(size: 21, weight: .semibold))
                }
                .monospacedDigit().lineLimit(1).padding(.horizontal, 12).padding(.top, 9)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func traffic(_ symbol: String, _ value: Double?, _ history: [Double], _ tint: Color) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 11, weight: .bold)).foregroundStyle(tint)
            VStack(alignment: .leading, spacing: 2) {
                Text(value.map(Format.rate) ?? "–").font(.system(size: 12.5, weight: .semibold)).monospacedDigit().lineLimit(1)
                Sparkline(history, tint: tint).frame(height: 18)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func info(_ symbol: String, _ value: String, _ detail: String, _ tint: Color) -> some View {
        Tile {
            HStack(spacing: 9) {
                Image(systemName: symbol).font(.system(size: 16, weight: .medium)).foregroundStyle(tint).frame(width: 24)
                VStack(alignment: .leading, spacing: 1) {
                    Text(value).font(.system(size: 13, weight: .semibold)).monospacedDigit()
                    Text(detail).font(.system(size: 11)).foregroundStyle(Theme.secondary)
                }
                .lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 12).frame(maxHeight: .infinity)
        }
        .accessibilityElement(children: .combine)
    }

    private func batterySymbol(_ b: BatteryInfo) -> String {
        if b.isPluggedIn { return "battery.100percent.bolt" }
        return switch b.level { case ..<0.13: "battery.0percent"; case ..<0.38: "battery.25percent"; case ..<0.63: "battery.50percent"; case ..<0.88: "battery.75percent"; default: "battery.100percent" }
    }
    private func batteryDetail(_ b: BatteryInfo) -> String {
        let time = b.minutes.map { "\($0 / 60)h \(String(format: "%02d", locale: .current, $0 % 60))m" }
        if b.isCharging { return [b.watts.map { String(format: "%.0f W", locale: .current, $0) }, time.map { "full in \($0)" }].compactMap { $0 }.joined(separator: ", ").ifEmpty("charging") }
        if b.isPluggedIn { return b.adapterWatts.map { "plugged in, \($0) W" } ?? "plugged in" }
        return time.map { "\($0) left" } ?? "calculating time"
    }
}

private extension String { func ifEmpty(_ other: String) -> String { isEmpty ? other : self } }
