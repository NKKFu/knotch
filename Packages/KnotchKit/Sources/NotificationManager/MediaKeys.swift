import AppKit
import CoreGraphics

nonisolated enum MediaKey: Int { case volumeUp = 0, volumeDown = 1, brightnessUp = 2, brightnessDown = 3, mute = 7 }

/// Intercepts the volume and brightness keys so that only Knotch's indicator appears.
/// Needs Accessibility; without the permission the keys go to macOS untouched.
final class MediaKeyTap {
    private var port: CFMachPort?
    private var source: CFRunLoopSource?
    /// Returns `true` if the key was handled.
    private let handler: (MediaKey, _ fine: Bool) -> Bool

    init?(handler: @escaping (MediaKey, Bool) -> Bool) {
        self.handler = handler
        guard AXIsProcessTrusted() else { return nil }
        let callback: CGEventTapCallBack = { _, type, event, info in
            guard let info else { return Unmanaged.passUnretained(event) }
            let consumed = MainActor.assumeIsolated { Unmanaged<MediaKeyTap>.fromOpaque(info).takeUnretainedValue().receive(type, event) }
            return consumed ? nil : Unmanaged.passUnretained(event)
        }
        guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                           eventsOfInterest: 1 << 14, callback: callback, userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return nil }
        self.port = port
        source = CFMachPortCreateRunLoopSource(nil, port, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
    }
    func stop() {
        if let port { CGEvent.tapEnable(tap: port, enable: false); CFMachPortInvalidate(port) }
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        port = nil; source = nil
    }
    private func receive(_ type: CGEventType, _ event: CGEvent) -> Bool {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let port { CGEvent.tapEnable(tap: port, enable: true) }
            return false
        }
        guard let e = NSEvent(cgEvent: event), e.type == .systemDefined, e.subtype.rawValue == 8, let key = MediaKey(rawValue: (e.data1 & 0xFFFF0000) >> 16) else { return false }
        let down = (e.data1 & 0xFF00) >> 8 == 0x0A
        // Option alone opens System Settings, as in macOS.
        if e.modifierFlags.contains(.option), !e.modifierFlags.contains(.shift) { return false }
        return down ? handler(key, e.modifierFlags.contains(.shift) && e.modifierFlags.contains(.option)) : true
    }
}

/// Built-in display brightness through DisplayServices (undocumented). If absent, the feature turns itself off.
nonisolated enum DisplayBrightness {
    private typealias Get = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
    private typealias Set = @convention(c) (CGDirectDisplayID, Float) -> Int32
    nonisolated(unsafe) private static let library = dlopen("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices", RTLD_LAZY)
    private static let getter = library.flatMap { dlsym($0, "DisplayServicesGetBrightness") }.map { unsafeBitCast($0, to: Get.self) }
    private static let setter = library.flatMap { dlsym($0, "DisplayServicesSetBrightness") }.map { unsafeBitCast($0, to: Set.self) }

    static var display: CGDirectDisplayID? {
        var ids = [CGDirectDisplayID](repeating: 0, count: 8), count: UInt32 = 0
        CGGetActiveDisplayList(8, &ids, &count)
        return ids.prefix(Int(count)).first { CGDisplayIsBuiltin($0) != 0 }
    }
    static func read() -> Double? {
        guard let display, let getter else { return nil }
        var value: Float = 0
        return getter(display, &value) == 0 ? Double(value) : nil
    }
    static func write(_ value: Double) -> Bool {
        guard let display, let setter else { return false }
        return setter(display, Float(min(1, max(0, value)))) == 0
    }
}
