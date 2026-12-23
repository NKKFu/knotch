import SwiftUI
import AppKit
import QuickLookUI
import QuickLookThumbnailing
import UniformTypeIdentifiers
import KnotchCore
import WidgetSystem

public struct ShelfItem: Identifiable, Equatable {
    public let id: UUID
    public var url: URL
    let bookmark: Data?
    public let addedAt: Date
}

/// Keeps references only (bookmarks). Removing an item never touches the original file.
@Observable
public final class ShelfWidget: NSObject, NotchWidget {
    public let id = WidgetID.shelf
    public private(set) var items: [ShelfItem] = []
    public var selection: Set<UUID> = []
    @ObservationIgnored private let storage: URL?
    @ObservationIgnored fileprivate var preview: [URL] = []
    @ObservationIgnored private var closeObserver: NSObjectProtocol?
    @ObservationIgnored private var airDrop: NSSharingService?
    private let state: NotchState, prefs: Preferences

    private struct Saved: Codable { var id: UUID; var bookmark: Data; var addedAt: Date }

    public init(state: NotchState, prefs: Preferences, storage: URL?) {
        self.state = state; self.prefs = prefs; self.storage = storage
        super.init()
        load()
    }

    @discardableResult
    public func add(_ urls: [URL]) -> Bool {
        let known = Set(items.map { $0.url.standardizedFileURL.path })
        let new = urls.filter { $0.isFileURL && !known.contains($0.standardizedFileURL.path) && FileManager.default.fileExists(atPath: $0.path) }
            .map { ShelfItem(id: UUID(), url: $0, bookmark: try? $0.bookmarkData(options: .minimalBookmark), addedAt: .now) }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) { items.insert(contentsOf: new, at: 0) }
        save()
        return !urls.isEmpty
    }
    public func remove(_ ids: Set<UUID>) {
        withAnimation(.smooth(duration: 0.25)) { items.removeAll { ids.contains($0.id) } }
        selection.subtract(ids)
        save()
    }
    public func clear() { remove(Set(items.map(\.id))) }

    /// Target of group actions: the selection or, without one, everything.
    public var targets: [ShelfItem] { selection.isEmpty ? items : items.filter { selection.contains($0.id) } }

    public func setVisible(_ visible: Bool) {
        guard visible else { selection = []; return }
        // Deleted or moved files: follow the bookmark or drop the reference.
        var changed = false
        items = items.compactMap { item in
            if FileManager.default.fileExists(atPath: item.url.path) { return item }
            changed = true
            var stale = false
            guard let data = item.bookmark, let url = try? URL(resolvingBookmarkData: data, options: [.withoutUI, .withoutMounting], bookmarkDataIsStale: &stale),
                  FileManager.default.fileExists(atPath: url.path) else { return nil }
            var moved = item; moved.url = url; return moved
        }
        if prefs.shelfExpireHours > 0 {
            let limit = Date.now.addingTimeInterval(-Double(prefs.shelfExpireHours) * 3600), before = items.count
            items.removeAll { $0.addedAt < limit }
            changed = changed || items.count != before
        }
        if changed { save() }
    }

    // MARK: Actions

    public func copyPaths() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(targets.map(\.url.path).joined(separator: "\n"), forType: .string)
        Haptics.tap()
    }
    public func share() {
        guard let service = NSSharingService(named: .sendViaAirDrop) else { return }
        let urls = targets.map(\.url)
        guard service.canPerform(withItems: urls) else { return }
        airDrop = service // the service must outlive this call until its window opens
        state.collapse()
        service.perform(withItems: urls)
    }
    public func quickLook(_ item: ShelfItem? = nil) {
        guard let panel = QLPreviewPanel.shared() else { return }
        preview = (item.map { [$0] } ?? targets).map(\.url)
        guard !preview.isEmpty else { return }
        state.hold("quicklook", true)
        panel.dataSource = self
        panel.reloadData()
        panel.makeKeyAndOrderFront(nil)
        closeObserver.map(NotificationCenter.default.removeObserver)
        closeObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: panel, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.state.hold("quicklook", false) }
        }
    }
    func open(_ item: ShelfItem) { NSWorkspace.shared.open(item.url); state.collapse() }
    func reveal(_ item: ShelfItem) { NSWorkspace.shared.activateFileViewerSelecting([item.url]); state.collapse() }
    func dragging(_ on: Bool) { state.hold("drag", on) }

    // MARK: Persistence

    private func load() {
        guard prefs.shelfPersist, let storage, let data = try? Data(contentsOf: storage), let saved = try? JSONDecoder().decode([Saved].self, from: data) else { return }
        items = saved.compactMap { entry in
            var stale = false
            guard let url = try? URL(resolvingBookmarkData: entry.bookmark, options: [.withoutUI, .withoutMounting], bookmarkDataIsStale: &stale) else { return nil }
            return ShelfItem(id: entry.id, url: url, bookmark: entry.bookmark, addedAt: entry.addedAt)
        }
    }
    private func save() {
        guard let storage else { return }
        let saved = prefs.shelfPersist ? items.compactMap { i in i.bookmark.map { Saved(id: i.id, bookmark: $0, addedAt: i.addedAt) } } : []
        if let data = try? JSONEncoder().encode(saved) { SecureFile.write(data, to: storage) }
    }

    public func makeView() -> AnyView { AnyView(ShelfView(widget: self, state: state)) }
}

extension ShelfWidget: @preconcurrency QLPreviewPanelDataSource {
    public func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int { preview.count }
    public func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> (any QLPreviewItem)! {
        preview.indices.contains(index) ? preview[index] as NSURL : nil
    }
}

struct ShelfView: View {
    let widget: ShelfWidget, state: NotchState

    var body: some View {
        let dropping = state.inputs.dragging
        VStack(spacing: 8) {
            if widget.items.isEmpty || dropping {
                VStack(spacing: 6) {
                    Image(systemName: dropping ? "arrow.down.to.line" : "tray").font(.system(size: 24, weight: .medium))
                        .foregroundStyle(dropping ? AnyShapeStyle(.tint) : AnyShapeStyle(Theme.tertiary))
                        .symbolEffect(.bounce, value: dropping)
                    Text(dropping ? "Drop to keep" : "Drag files to the notch").font(.system(size: 13, weight: .semibold))
                    Text("Only the reference stays here. The original does not move.").font(.system(size: 11.5)).foregroundStyle(Theme.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(dropping ? AnyShapeStyle(.tint) : AnyShapeStyle(.white.opacity(0.16)), style: StrokeStyle(lineWidth: 1.5, dash: [6, 5])))
            } else {
                HStack(spacing: 6) {
                    Text(widget.selection.isEmpty ? (widget.items.count == 1 ? "1 file" : "\(widget.items.count) files") : "\(widget.selection.count) selected")
                        .font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.secondary).contentTransition(.numericText())
                    Spacer()
                    PillButton("AirDrop", symbol: "dot.radiowaves.left.and.right") { widget.share() }
                    PillButton("Quick Look", symbol: "eye") { widget.quickLook() }
                    PillButton("Copy paths", symbol: "link") { widget.copyPaths() }
                    PillButton(widget.selection.isEmpty ? "Clear" : "Remove", symbol: "xmark") { widget.selection.isEmpty ? widget.clear() : widget.remove(widget.selection) }
                }
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 8) {
                        ForEach(widget.items) { item in
                            ShelfCell(widget: widget, item: item).transition(.scale(scale: 0.8).combined(with: .opacity))
                        }
                    }
                }
                .scrollIndicators(.never)
            }
        }
        .animation(.smooth(duration: 0.22), value: dropping)
    }
}

private struct ShelfCell: View {
    let widget: ShelfWidget, item: ShelfItem
    @State private var thumbnail: NSImage?
    @State private var hovering = false

    var body: some View {
        let selected = widget.selection.contains(item.id)
        VStack(spacing: 6) {
            Image(nsImage: thumbnail ?? NSWorkspace.shared.icon(forFile: item.url.path)).resizable().aspectRatio(contentMode: .fit)
                .frame(width: 66, height: 66)
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            Text(item.url.lastPathComponent).font(.system(size: 11, weight: .medium)).lineLimit(2).multilineTextAlignment(.center)
                .truncationMode(.middle).frame(width: 90, height: 28, alignment: .top)
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(.white.opacity(selected ? 0.2 : hovering ? 0.12 : 0.06)))
        .overlay { DragSource(widget: widget, item: item) }
        .overlay(alignment: .topTrailing) {
            if hovering {
                IconButton("xmark.circle.fill", help: "Remove from the shelf", size: 13, tint: .white) { widget.remove([item.id]) }.offset(x: 4, y: -4)
            }
        }
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
        .help(item.url.path)
        .accessibilityLabel(item.url.lastPathComponent)
        .task(id: item.url) {
            let request = QLThumbnailGenerator.Request(fileAt: item.url, size: CGSize(width: 66, height: 66), scale: 2, representationTypes: .thumbnail)
            if let result = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { thumbnail = result.nsImage }
        }
    }
}

/// Native multi-file dragging, click to select, double-click to open, and a context menu.
private struct DragSource: NSViewRepresentable {
    let widget: ShelfWidget, item: ShelfItem
    func makeNSView(context: Context) -> SourceView { SourceView() }
    func updateNSView(_ view: SourceView, context: Context) { view.widget = widget; view.item = item }

    final class SourceView: NSView, NSDraggingSource {
        var widget: ShelfWidget?
        var item: ShelfItem?
        private var origin: NSPoint?

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func mouseDown(with event: NSEvent) {
            origin = event.locationInWindow
            if event.clickCount == 2, let item { widget?.open(item) }
        }
        override func mouseUp(with event: NSEvent) {
            guard origin != nil, event.clickCount == 1, let widget, let item else { return }
            if widget.selection.contains(item.id) { widget.selection.remove(item.id) } else { widget.selection.insert(item.id) }
            origin = nil
        }
        override func mouseDragged(with event: NSEvent) {
            guard let start = origin, let widget, let item else { return }
            guard hypot(event.locationInWindow.x - start.x, event.locationInWindow.y - start.y) > 4 else { return }
            origin = nil
            let group = widget.selection.contains(item.id) ? widget.targets : [item]
            let dragged = group.enumerated().map { index, entry in
                let d = NSDraggingItem(pasteboardWriter: entry.url as NSURL)
                d.setDraggingFrame(bounds.insetBy(dx: 18, dy: 18).offsetBy(dx: Double(index) * 5, dy: Double(-index) * 5), contents: NSWorkspace.shared.icon(forFile: entry.url.path))
                return d
            }
            widget.dragging(true)
            beginDraggingSession(with: dragged, event: event, source: self)
        }
        override func menu(for event: NSEvent) -> NSMenu? {
            let menu = NSMenu()
            for (title, action) in [("Open", #selector(openItem)), ("Show in Finder", #selector(revealItem)), ("Quick Look", #selector(lookItem)), ("Remove from the shelf", #selector(removeItem))] {
                menu.addItem(withTitle: title, action: action, keyEquivalent: "").target = self
            }
            return menu
        }
        @objc private func openItem() { if let item { widget?.open(item) } }
        @objc private func revealItem() { if let item { widget?.reveal(item) } }
        @objc private func lookItem() { if let item { widget?.quickLook(item) } }
        @objc private func removeItem() { if let item { widget?.remove([item.id]) } }

        /// Outside the app only copy, never move: the original stays where it is.
        func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { context == .outsideApplication ? [.copy, .link, .generic] : [] }
        func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) { widget?.dragging(false) }
    }
}
