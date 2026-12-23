import Testing
import Foundation
import AppKit
import KnotchCore
import WidgetSystem
@testable import ClipboardManager
@testable import FileShelf
@testable import MediaManager
@testable import Productivity
@testable import SystemMonitor
@testable import NotchWindow
import AnimationEngine

@Suite struct WidgetTests {
    @Test func clipboardIgnoresSensitive() {
        #expect(ClipboardPolicy.isSensitive(["public.utf8-plain-text", "org.nspasteboard.ConcealedType"]))
        #expect(!ClipboardPolicy.isSensitive(["public.utf8-plain-text"]))
        #expect(ClipboardPolicy.kind(of: " https://apple.com/x ") == .link && ClipboardPolicy.kind(of: "see https://a.com") == .text && ClipboardPolicy.kind(of: "javascript:x") == .text)
    }
    @Test func clipboardPrunes() {
        let now = Date.now
        func item(_ days: Double, favorite: Bool = false) -> ClipItem { ClipItem(kind: .text, text: "\(days)", digest: "\(days)", date: now - days * 86400, favorite: favorite) }
        let kept = ClipboardPolicy.prune([item(0), item(1), item(2), item(30), item(99, favorite: true)], limit: 2, days: 7, now: now)
        #expect(kept.map(\.text) == ["0.0", "1.0", "99.0"])
        #expect(ClipboardPolicy.prune([item(400)], limit: 9, days: 0, now: now).count == 1)
    }
    /// Uses its own pasteboard and never touches the user's.
    @Test func clipboardCapturesCopiesAndPersists() throws {
        let board = NSPasteboard.withUniqueName(); defer { board.releaseGlobally() }
        let folder = FileManager.default.temporaryDirectory.appending(path: "knotch-\(UUID())"); defer { try? FileManager.default.removeItem(at: folder) }
        let prefs = Preferences(url: nil), clip = ClipboardWidget(state: NotchState(), prefs: prefs, folder: folder, board: board)
        clip.setEnabled(true); defer { clip.setEnabled(false) }
        func write(_ text: String, concealed: Bool = false) {
            board.clearContents(); board.setString(text, forType: .string)
            if concealed { board.setString("", forType: .init("org.nspasteboard.ConcealedType")) }
            clip.check()
        }
        write("one"); write("https://apple.com"); write("password", concealed: true); write("one")
        #expect(clip.items.map(\.text) == ["one", "https://apple.com"] && clip.items[1].kind == .link)
        clip.copy(clip.items[1]); #expect(board.string(forType: .string) == "https://apple.com")
        clip.check(); #expect(clip.items.count == 2)
        clip.toggleFavorite(clip.items[0]); clip.clear(); #expect(clip.items.count == 1)
        let again = ClipboardWidget(state: NotchState(), prefs: prefs, folder: folder, board: board)
        again.setEnabled(true); #expect(again.items.count == 1); again.setEnabled(false)
    }
    @Test(.timeLimit(.minutes(1))) func terminalRunsCommands() async throws {
        let prefs = Preferences(url: nil); prefs.terminalDirectory = "/tmp"
        let terminal = TerminalWidget(state: NotchState(), prefs: prefs)
        terminal.run("echo hello; exit 3")
        while terminal.running || terminal.output.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        #expect(terminal.output.contains("hello") && terminal.exitCode == 3)
    }
    @Test func clicksOutsideTheShapePassThrough() {
        let surface = SurfaceView(content: EmptyView()), root = InteractiveSurface(surface: surface)
        root.frame = CGRect(x: 0, y: 0, width: 400, height: 200); root.layoutSubtreeIfNeeded()
        surface.morph(to: NotchShape(width: 185, height: 32, top: 0, bottom: 9), spring: .closing(speed: 1), elevated: false, animated: false)
        #expect(root.hitTest(NSPoint(x: 200, y: 190)) === root)
        #expect(root.hitTest(NSPoint(x: 20, y: 190)) == nil && root.hitTest(NSPoint(x: 200, y: 60)) == nil)
    }
    @Test func citiesFollowTheLanguage() {
        #expect(ZoneName.city("Europe/London", locale: Locale(identifier: "en_US")) == "London" && ZoneName.city("GMT") == "GMT")
    }
    @Test func shelfNeverDeletesOriginals() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "knotch-\(UUID())"), file = dir.appending(path: "a.txt")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true); defer { try? FileManager.default.removeItem(at: dir) }
        try Data("oi".utf8).write(to: file)
        let shelf = ShelfWidget(state: NotchState(), prefs: Preferences(url: nil), storage: nil)
        #expect(shelf.add([file]) && shelf.items.count == 1)
        _ = shelf.add([file]); #expect(shelf.items.count == 1)
        shelf.clear()
        #expect(shelf.items.isEmpty && FileManager.default.fileExists(atPath: file.path))
    }
    @Test func meetingLinks() {
        #expect(MeetingLink.find(in: [nil, "Join: https://meet.google.com/abc-defg-hij now"])?.absoluteString == "https://meet.google.com/abc-defg-hij")
        #expect(MeetingLink.find(in: ["<https://us02web.zoom.us/j/123?pwd=x>"]).map(MeetingLink.service) == "Zoom")
        #expect(MeetingLink.find(in: ["https://teams.microsoft.com/l/meetup-join/19%3a"]).map(MeetingLink.service) == "Teams")
        #expect(MeetingLink.find(in: ["https://meet.google.com.scam.io/abc", "https://example.com"]) == nil)
    }
    @Test func countdown() {
        let now = Date.now; var c = Countdown(seconds: 60, now: now)
        #expect(c.remaining(at: now + 20) == 40 && c.remaining(at: now + 90) == 0)
        c.toggle(); #expect(!c.isRunning && c.remaining() > 0)
    }
    @Test func mediaDiffs() throws {
        var a = PayloadAccumulator()
        let first = a.apply(line: Data(#"{"type":"data","diff":false,"payload":{"title":"A","artist":"B","duration":100,"elapsedTime":10,"playing":true}}"#.utf8))
        let second = a.apply(line: Data(#"{"type":"data","diff":true,"payload":{"title":"C","artist":null}}"#.utf8))
        #expect(first && second)
        let now = try #require(NowPlaying(payload: a.payload))
        #expect(now.title == "C" && now.artist.isEmpty && now.duration == 100)
        let junk = a.apply(line: Data("junk".utf8))
        #expect(!junk && NowPlaying(payload: [:]) == nil)
        var p = now; p.isPlaying = true; p.elapsed = 95; p.timestamp = .now - 60; p.rate = 1
        #expect(p.position(at: .now) == 100)
    }
    @Test func registrySwitchesVisibility() {
        final class Spy: NotchWidget {
            let id: WidgetID; var log: [String] = []
            init(_ id: WidgetID) { self.id = id }
            func makeView() -> AnyViewType { .init(erasing: "") }
            func setEnabled(_ on: Bool) { log.append(on ? "on" : "off") }
            func setVisible(_ on: Bool) { log.append(on ? "show" : "hide") }
        }
        let prefs = Preferences(url: nil), registry = WidgetRegistry(prefs: prefs), spy = Spy(.system)
        registry.register(spy); registry.sync(); registry.setVisible(.system); registry.setVisible(nil)
        prefs.mutate { $0.enabledWidgets.remove(.system) }; registry.sync()
        #expect(spy.log == ["on", "show", "hide", "hide", "off"])
    }
    @Test func samplerReadsThisMac() async throws {
        let sampler = Sampler()
        _ = await sampler.sample(temperature: false, disk: true)
        try await Task.sleep(for: .milliseconds(300))
        let s = await sampler.sample(temperature: true, disk: true)
        let cpu = try #require(s.cpu)
        #expect((0...1).contains(cpu) && s.memoryUsed > 0 && s.memoryUsed < s.memoryTotal && (s.diskFree ?? 0) > 0)
    }
}
import SwiftUI
typealias AnyViewType = AnyView
extension AnyView { init(erasing text: String) { self.init(Text(text)) } }
