import SwiftUI
import AppKit
import KnotchCore
import WidgetSystem

@Observable
public final class MusicWidget: NotchWidget {
    public let id = WidgetID.music
    public private(set) var now: NowPlaying?
    public private(set) var artwork: NSImage?
    public private(set) var tint: Color = .white
    public private(set) var available = true
    public private(set) var spectrumDenied = false
    /// Short pauses do not collapse the notch.
    private var lingering = false
    private var spectrumRunning = false

    @ObservationIgnored private var bridge: MediaRemoteBridge?
    @ObservationIgnored private let spectrum = AudioSpectrum()
    @ObservationIgnored private var artworkHash = 0
    @ObservationIgnored private var lingerTask: Task<Void, Never>?
    @ObservationIgnored private var peekTask: Task<Void, Never>?
    @ObservationIgnored private var enabled = false
    private let state: NotchState, prefs: Preferences

    public init(state: NotchState, prefs: Preferences) {
        self.state = state; self.prefs = prefs
        bridge = MediaRemoteBridge(onUpdate: { [weak self] update in
            Task { @MainActor in self?.receive(update) }
        }, onAvailability: { [weak self] ok in
            Task { @MainActor in if self?.available != ok { self?.available = ok } }
        })
        available = bridge != nil
        prefs.onChange { [weak self] old, new in if old.realVisualizer != new.realVisualizer { self?.updateSpectrum() } }
    }

    public func setEnabled(_ on: Bool) {
        enabled = on
        if on { bridge?.start() } else { bridge?.stop(); now = nil; artwork = nil; artworkHash = 0; updateSpectrum() }
    }
    public func shutdown() { spectrum.stop(); bridge?.stopAndWait() }

    // MARK: Updates

    private func receive(_ update: MediaRemoteBridge.Update) {
        guard enabled else { return }
        let previous = now
        if now != update.playing { withAnimation(.smooth(duration: 0.3)) { now = update.playing } }
        if let data = update.artwork {
            if data.hashValue != artworkHash {
                artworkHash = data.hashValue
                let token = artworkHash
                Task {
                    let decoded = await Self.decode(data)
                    guard token == artworkHash, let decoded else { return }
                    withAnimation(.smooth(duration: 0.4)) {
                        artwork = NSImage(cgImage: decoded.image, size: NSSize(width: decoded.image.width, height: decoded.image.height))
                        tint = Color(.sRGB, red: decoded.color.red, green: decoded.color.green, blue: decoded.color.blue)
                    }
                }
            }
        } else if previous?.trackKey != now?.trackKey {
            artworkHash = 0
            withAnimation(.smooth) { artwork = nil; tint = .white }
        }
        if let previous, let now, previous.trackKey != now.trackKey, now.isPlaying { schedulePeek() }
        if previous?.isPlaying == true, now?.isPlaying != true {
            lingering = true
            lingerTask?.cancel()
            lingerTask = Task { try? await Task.sleep(for: .seconds(6)); if !Task.isCancelled { lingering = false } }
        }
        updateSpectrum()
    }

    @concurrent private nonisolated static func decode(_ data: Data) async -> Artwork? { Artwork.decode(data) }

    /// Waits for the new artwork before announcing the track.
    private func schedulePeek() {
        guard prefs.musicTrackPeek else { return }
        peekTask?.cancel()
        peekTask = Task {
            try? await Task.sleep(for: .milliseconds(450))
            guard !Task.isCancelled, let now, now.isPlaying, !state.inputs.expanded else { return }
            state.post(NotchNotice(key: "music", style: .banner, symbol: "music.note", tint: accent, title: now.title,
                                   detail: now.artist.isEmpty ? sourceName : now.artist, image: artwork,
                                   duration: prefs.noticeDuration + 0.4, widget: .music))
        }
    }

    private func updateSpectrum() {
        let wanted = enabled && prefs.realVisualizer && now?.isPlaying == true
        guard wanted != spectrumRunning else { return }
        spectrumRunning = wanted
        if wanted {
            spectrum.start { [weak self] ok in Task { @MainActor in self?.spectrumDenied = !ok; if !ok { self?.spectrumRunning = false } } }
        } else { spectrum.stop() }
    }

    // MARK: Commands

    public func toggle() {
        guard var next = now else { return }
        Haptics.tap()
        next.elapsed = next.position(at: .now); next.timestamp = .now; next.isPlaying.toggle()
        now = next // immediate feedback; the stream confirms it right after
        bridge?.send(.toggle)
    }
    public func skip(_ command: MediaCommand) { Haptics.tap(); bridge?.send(command) }
    public func seek(to seconds: Double) {
        guard var next = now else { return }
        next.elapsed = seconds; next.timestamp = .now
        now = next
        bridge?.seek(seconds)
    }
    public func openSource() {
        guard let bundle = now?.bundleID, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { return }
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
        state.collapse()
    }

    // MARK: Presentation

    public var accent: Color { prefs.artworkTint ? tint : Color(hex: prefs.accentHex) }
    var sourceName: String {
        guard let id = now?.bundleID, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { return "" }
        return FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "")
    }
    var liveBands: AudioSpectrum? { spectrumRunning ? spectrum : nil }

    public var compactItem: CompactItem? {
        guard prefs.musicCompact, let now, now.isPlaying || lingering else { return nil }
        return CompactItem(id: .music, kind: .ambient, priority: 10, wingWidth: 40,
                           leading: ArtworkView(widget: self, size: 21, radius: 6),
                           trailing: VisualizerView(widget: self, height: 14, bars: 4),
                           minimal: ArtworkView(widget: self, size: 18, radius: 9))
    }
    public func makeView() -> AnyView { AnyView(MusicView(widget: self)) }
}

struct ArtworkView: View {
    let widget: MusicWidget, size: CGFloat, radius: CGFloat
    /// Video thumbnails are shown whole; album covers stay square.
    var allowsWide = false
    private var frame: CGSize {
        guard allowsWide, let art = widget.artwork, art.size.width > art.size.height * 1.25 else { return CGSize(width: size, height: size) }
        let ratio = min(16.0 / 9, art.size.width / art.size.height)
        return CGSize(width: size * 0.82 * ratio, height: size * 0.82)
    }
    var body: some View {
        ZStack {
            if let art = widget.artwork {
                Image(nsImage: art).resizable().aspectRatio(contentMode: .fill)
                    .id(ObjectIdentifier(art))
                    .transition(Motion.reduced ? .opacity : .asymmetric(
                        insertion: .opacity.combined(with: .scale(scale: 1.12)), removal: .opacity.combined(with: .scale(scale: 0.9))))
            } else {
                Theme.fillStrong.overlay(Image(systemName: "music.note").font(.system(size: size * 0.4, weight: .semibold))
                    .foregroundStyle(Theme.secondary))
            }
        }
        .frame(width: frame.width, height: frame.height)
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .accessibilityHidden(true)
    }
}

/// Bars of the real spectrum. Without audio permission it shows a static symbol, never an invented spectrum.
struct VisualizerView: View {
    let widget: MusicWidget, height: CGFloat, bars: Int
    var body: some View {
        if let spectrum = widget.liveBands {
            TimelineView(.animation(minimumInterval: 1 / 30)) { _ in
                let bands = spectrum.bands
                HStack(alignment: .center, spacing: 2) {
                    ForEach(0..<bars, id: \.self) { i in
                        Capsule().fill(widget.accent).frame(width: 2.5, height: max(2.5, height * CGFloat(bands[min(i, bands.count - 1)])))
                    }
                }
                .frame(height: height)
            }
        } else {
            Image(systemName: widget.now?.isPlaying == true ? "waveform" : "pause.fill")
                .font(.system(size: height * 0.9, weight: .semibold)).foregroundStyle(widget.accent)
                .contentTransition(.symbolEffect(.replace))
        }
    }
}

struct MusicView: View {
    let widget: MusicWidget
    var body: some View {
        if let now = widget.now {
            HStack(spacing: 20) {
                Button(action: widget.openSource) {
                    ArtworkView(widget: widget, size: 138, radius: 16, allowsWide: true)
                        .shadow(color: widget.accent.opacity(0.28), radius: 18)
                }
                .buttonStyle(PressStyle()).help("Open \(widget.sourceName)")
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(now.title).font(.system(size: 17, weight: .semibold)).lineLimit(1)
                            Text(now.artist.isEmpty ? widget.sourceName : now.artist)
                                .font(.system(size: 13)).foregroundStyle(Theme.secondary).lineLimit(1)
                        }
                        .id(now.trackKey)
                        .transition(Motion.reduced ? .opacity : .asymmetric(insertion: .opacity.combined(with: .offset(x: 14)),
                                                                            removal: .opacity.combined(with: .offset(x: -14))))
                        Spacer(minLength: 10)
                        VisualizerView(widget: widget, height: 20, bars: 6).padding(.top, 3)
                    }
                    Spacer(minLength: 8)
                    Scrubber(widget: widget)
                    Spacer(minLength: 6)
                    HStack(spacing: 18) {
                        Spacer()
                        IconButton("backward.fill", help: "Previous", size: 17) { widget.skip(.previous) }
                            .disabled(!now.supports(.previous)).opacity(now.supports(.previous) ? 1 : 0.3)
                        IconButton(now.isPlaying ? "pause.fill" : "play.fill", help: now.isPlaying ? "Pause" : "Play", size: 22) { widget.toggle() }
                        IconButton("forward.fill", help: "Next", size: 17) { widget.skip(.next) }
                            .disabled(!now.supports(.next)).opacity(now.supports(.next) ? 1 : 0.3)
                        Spacer()
                    }
                }
                .padding(.vertical, 4)
            }
        } else if widget.available {
            EmptyHint("music.note", "Nothing playing", "Play something in Spotify, Apple Music or your browser.")
        } else {
            EmptyHint("exclamationmark.triangle", "Media unavailable", "macOS refused access to what is playing. Restart Knotch to try again.")
        }
    }
}

struct Scrubber: View {
    let widget: MusicWidget
    @State private var dragging: Double?
    @State private var hovering = false

    var body: some View {
        if let now = widget.now {
            // One frame per second is enough: the bar interpolates between readings.
            TimelineView(.periodic(from: .now, by: now.isPlaying ? 1 : 3600)) { timeline in
                let position = dragging ?? now.position(at: timeline.date)
                let fraction = now.duration > 0 ? min(1, position / now.duration) : 0
                VStack(spacing: 4) {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(.white.opacity(0.18))
                            Capsule().fill(widget.accent).frame(width: max(0, geo.size.width * fraction))
                                .animation(dragging == nil ? .linear(duration: 1) : nil, value: fraction)
                        }
                        .frame(height: hovering || dragging != nil ? 8 : 5)
                        .frame(maxHeight: .infinity)
                        .contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 0)
                            .onChanged { dragging = min(1, max(0, $0.location.x / geo.size.width)) * now.duration }
                            .onEnded { _ in if let dragging { widget.seek(to: dragging) }; dragging = nil },
                                 isEnabled: now.canSeek)
                    }
                    .frame(height: 14)
                    .onHover { hovering = $0 && now.canSeek }
                    .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hovering)
                    HStack {
                        Text(Format.clock(position))
                        Spacer()
                        Text(now.duration > 0 ? "-" + Format.clock(now.duration - position) : "Live")
                    }
                    .font(.system(size: 10.5, weight: .medium)).monospacedDigit().foregroundStyle(Theme.tertiary)
                }
                .accessibilityElement().accessibilityLabel("Progress").accessibilityValue(Format.clock(position))
            }
        }
    }
}
