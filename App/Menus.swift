import AppKit

/// Optional menu bar icon.
final class MenuBarIcon {
    private var item: NSStatusItem?
    private weak var target: AppDelegate?
    init(target: AppDelegate) { self.target = target }

    func setVisible(_ on: Bool) {
        if !on { if let item { NSStatusBar.system.removeStatusItem(item) }; item = nil; return }
        guard item == nil else { return }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = Self.glyph
        item.button?.setAccessibilityLabel("Knotch")
        let menu = NSMenu()
        menu.addItem(Self.entry("Open or Close Knotch", #selector(AppDelegate.toggleNotch), "", target))
        menu.addItem(Self.entry("Settings…", #selector(AppDelegate.showSettings), ",", target))
        menu.addItem(.separator())
        menu.addItem(Self.entry("Quit Knotch", #selector(NSApplication.terminate(_:)), "q", NSApp))
        item.menu = menu
        self.item = item
    }
    static func entry(_ title: String, _ action: Selector, _ key: String, _ target: AnyObject?) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = target
        return item
    }

    /// Screen with the notch cut-out and the brand's orbit.
    private static let glyph: NSImage = {
        let image = NSImage(size: CGSize(width: 18, height: 18), flipped: true) { _ in
            NSColor.black.setStroke(); NSColor.black.setFill()
            let screen = NSBezierPath(roundedRect: CGRect(x: 1.75, y: 3.25, width: 14.5, height: 11.5), xRadius: 2.8, yRadius: 2.8)
            screen.lineWidth = 1.4
            screen.stroke()
            let notch = NSBezierPath()
            notch.move(to: CGPoint(x: 5, y: 3)); notch.line(to: CGPoint(x: 13, y: 3))
            notch.curve(to: CGPoint(x: 10.6, y: 8), controlPoint1: CGPoint(x: 12.3, y: 3.6), controlPoint2: CGPoint(x: 13, y: 8))
            notch.line(to: CGPoint(x: 7.4, y: 8))
            notch.curve(to: CGPoint(x: 5, y: 3), controlPoint1: CGPoint(x: 5, y: 8), controlPoint2: CGPoint(x: 5.7, y: 3.6))
            notch.fill()
            return true
        }
        image.isTemplate = true
        return image
    }()
}

/// The app stays out of the Dock, but text fields need the menu for ⌘C, ⌘V and ⌘W.
enum MainMenu {
    static func make(target: AppDelegate) -> NSMenu {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem(), menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            holder.submenu = menu
            main.addItem(holder)
        }
        func item(_ title: String, _ selector: String, _ key: String) -> NSMenuItem { NSMenuItem(title: title, action: Selector((selector)), keyEquivalent: key) }
        add("Knotch", [MenuBarIcon.entry("Settings…", #selector(AppDelegate.showSettings), ",", target), .separator(),
                      MenuBarIcon.entry("Quit Knotch", #selector(NSApplication.terminate(_:)), "q", NSApp)])
        add("Edit", [item("Undo", "undo:", "z"), item("Redo", "redo:", "Z"), .separator(), item("Cut", "cut:", "x"), item("Copy", "copy:", "c"),
                       item("Paste", "paste:", "v"), item("Select All", "selectAll:", "a")])
        add("Window", [item("Close", "performClose:", "w"), item("Minimize", "performMiniaturize:", "m")])
        return main
    }
}
