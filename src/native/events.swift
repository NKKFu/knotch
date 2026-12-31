// System notices, readings for the System tab and full screen for the Electron app.
// Reads one JSON command per line on stdin and writes one JSON event per line on stdout.
// Ported from the Swift app (NotificationManager and SystemMonitor).
import AppKit
import CoreAudio
import AudioToolbox
import CoreMediaIO
import IOBluetooth
import IOKit.ps

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    FileHandle.standardOutput.write(data + Data([0x0A]))
}


/// Access to Core Audio properties with event-based observation.
enum AudioHardware {
    static let system = AudioObjectID(kAudioObjectSystemObject)
    static func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }
    static func value<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, default initial: T) -> T? {
        var a = address(selector, scope), result = initial, size = UInt32(MemoryLayout<T>.size)
        return withUnsafeMutablePointer(to: &result) { AudioObjectGetPropertyData(object, &a, 0, nil, &size, $0) } == noErr ? result : nil
    }
    @discardableResult
    static func set<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope, _ value: T) -> Bool {
        var a = address(selector, scope), value = value
        return withUnsafePointer(to: &value) { AudioObjectSetPropertyData(object, &a, 0, nil, UInt32(MemoryLayout<T>.size), $0) } == noErr
    }
    static func defaultDevice(input: Bool) -> AudioObjectID? {
        value(system, input ? kAudioHardwarePropertyDefaultInputDevice : kAudioHardwarePropertyDefaultOutputDevice, default: AudioObjectID(0)).flatMap { $0 == 0 ? nil : $0 }
    }
    static func name(_ device: AudioObjectID) -> String? {
        var a = address(kAudioObjectPropertyName), size = UInt32(MemoryLayout<CFString?>.size)
        var name: Unmanaged<CFString>?
        return withUnsafeMutablePointer(to: &name) { AudioObjectGetPropertyData(device, &a, 0, nil, &size, $0) } == noErr ? name?.takeRetainedValue() as String? : nil
    }
    static func isBluetooth(_ device: AudioObjectID) -> Bool {
        let t = value(device, kAudioDevicePropertyTransportType, default: UInt32(0)) ?? 0
        return t == kAudioDeviceTransportTypeBluetooth || t == kAudioDeviceTransportTypeBluetoothLE
    }
    static func volume(_ device: AudioObjectID) -> Double? {
        value(device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, kAudioDevicePropertyScopeOutput, default: Float32(0)).map(Double.init)
    }
    static func setVolume(_ device: AudioObjectID, _ v: Double) {
        set(device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, kAudioDevicePropertyScopeOutput, Float32(min(1, max(0, v))))
    }
    static func isMuted(_ device: AudioObjectID) -> Bool { value(device, kAudioDevicePropertyMute, kAudioDevicePropertyScopeOutput, default: UInt32(0)) == 1 }
    static func setMuted(_ device: AudioObjectID, _ on: Bool) { set(device, kAudioDevicePropertyMute, kAudioDevicePropertyScopeOutput, UInt32(on ? 1 : 0)) }
}

/// An observer that removes itself when released.
final class AudioListener: @unchecked Sendable {
    private let object: AudioObjectID
    private var address: AudioObjectPropertyAddress
    private let block: AudioObjectPropertyListenerBlock
    init(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ handler: @escaping () -> Void) {
        self.object = object
        address = AudioHardware.address(selector, scope)
        block = { _, _ in handler() }
        AudioObjectAddPropertyListenerBlock(object, &address, .main, block)
    }
    deinit { AudioObjectRemovePropertyListenerBlock(object, &address, .main, block) }
}

/// Cameras in use by any app, through CoreMediaIO. Neither opens the camera nor needs permission.
final class CameraMonitor {
    private var listeners: [(CMIOObjectID, CMIOObjectPropertyListenerBlock)] = []
    private var devicesBlock: CMIOObjectPropertyListenerBlock?
    private let onChange: (Bool) -> Void
    private var running = false

    private static func address(_ selector: Int) -> CMIOObjectPropertyAddress {
        CMIOObjectPropertyAddress(mSelector: CMIOObjectPropertySelector(selector), mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
                                  mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
    }
    init(onChange: @escaping (Bool) -> Void) {
        self.onChange = onChange
        let block: CMIOObjectPropertyListenerBlock = { [weak self] _, _ in self?.rebuild() }
        devicesBlock = block
        var a = Self.address(kCMIOHardwarePropertyDevices)
        CMIOObjectAddPropertyListenerBlock(CMIOObjectID(kCMIOObjectSystemObject), &a, .main, block)
        rebuild()
    }
    func stop() {
        removeListeners()
        if let devicesBlock { var a = Self.address(kCMIOHardwarePropertyDevices); CMIOObjectRemovePropertyListenerBlock(CMIOObjectID(kCMIOObjectSystemObject), &a, .main, devicesBlock) }
        devicesBlock = nil
    }
    private func removeListeners() {
        for (device, block) in listeners { var a = Self.address(kCMIODevicePropertyDeviceIsRunningSomewhere); CMIOObjectRemovePropertyListenerBlock(device, &a, .main, block) }
        listeners = []
    }
    private static func devices() -> [CMIOObjectID] {
        var a = address(kCMIOHardwarePropertyDevices), size: UInt32 = 0, used: UInt32 = 0
        guard CMIOObjectGetPropertyDataSize(CMIOObjectID(kCMIOObjectSystemObject), &a, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [CMIOObjectID](repeating: 0, count: Int(size) / MemoryLayout<CMIOObjectID>.size)
        guard CMIOObjectGetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &a, 0, nil, size, &used, &ids) == noErr else { return [] }
        return ids
    }
    private func rebuild() {
        removeListeners()
        for device in Self.devices() {
            let block: CMIOObjectPropertyListenerBlock = { [weak self] _, _ in self?.evaluate() }
            var a = Self.address(kCMIODevicePropertyDeviceIsRunningSomewhere)
            CMIOObjectAddPropertyListenerBlock(device, &a, .main, block)
            listeners.append((device, block))
        }
        evaluate()
    }
    private func evaluate() {
        let now = listeners.contains { device, _ in
            var a = Self.address(kCMIODevicePropertyDeviceIsRunningSomewhere), value: UInt32 = 0, used: UInt32 = 0
            return CMIOObjectGetPropertyData(device, &a, 0, nil, 4, &used, &value) == noErr && value != 0
        }
        guard now != running else { return }
        running = now
        onChange(now)
    }
}

enum MediaKey: Int { case volumeUp = 0, volumeDown = 1, brightnessUp = 2, brightnessDown = 3, mute = 7 }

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
            let consumed = Unmanaged<MediaKeyTap>.fromOpaque(info).takeUnretainedValue().receive(type, event)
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
enum DisplayBrightness {
    private typealias Get = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
    private typealias Set = @convention(c) (CGDirectDisplayID, Float) -> Int32
    private static let library = dlopen("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices", RTLD_LAZY)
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
    /// Reports each new value, whoever sets it. Neither this nor reading needs a permission.
    static func observe(_ on: Bool) {
        typealias Callback = @convention(c) (CFNotificationCenter?, UnsafeMutableRawPointer?, CFString?, UnsafeRawPointer?, CFDictionary?) -> Void
        typealias Register = @convention(c) (CGDirectDisplayID, UnsafeMutableRawPointer?, Callback) -> Int32
        typealias Unregister = @convention(c) (CGDirectDisplayID, UnsafeMutableRawPointer?) -> Int32
        let target = on ? display : nil
        guard target != observed else { return }
        if let observed, let f = library.flatMap({ dlsym($0, "DisplayServicesUnregisterForBrightnessChangeNotifications") }) {
            _ = unsafeBitCast(f, to: Unregister.self)(observed, token)
        }
        observed = nil
        guard let target, let f = library.flatMap({ dlsym($0, "DisplayServicesRegisterForBrightnessChangeNotifications") }) else { return }
        if unsafeBitCast(f, to: Register.self)(target, token, { _, _, _, _, _ in DispatchQueue.main.async { center.brightnessChanged() } }) == 0 { observed = target }
    }
    private static var observed: CGDirectDisplayID?
    private static let token = UnsafeMutableRawPointer(bitPattern: 1)
    static func write(_ value: Double) -> Bool {
        guard let display, let setter else { return false }
        return setter(display, Float(min(1, max(0, value)))) == 0
    }
}

/// Apple Silicon thermal sensors through IOHIDEventSystem. Undocumented API: if missing, the metric is left out.
final class ThermalReader {
    private typealias Create = @convention(c) (CFAllocator?) -> Unmanaged<AnyObject>?
    private typealias Match = @convention(c) (AnyObject, CFDictionary) -> Int32
    private typealias Services = @convention(c) (AnyObject) -> Unmanaged<CFArray>?
    private typealias Property = @convention(c) (AnyObject, CFString) -> Unmanaged<AnyObject>?
    private typealias Event = @convention(c) (AnyObject, Int64, Int32, Int64) -> Unmanaged<AnyObject>?
    private typealias Value = @convention(c) (AnyObject, Int32) -> Double

    private var client: AnyObject?
    private var sensors: [AnyObject] = []
    private var copyEvent: Event?
    private var floatValue: Value?
    private var prepared = false

    private func prepare() {
        prepared = true
        guard let library = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_LAZY) else { return }
        func load<T>(_ name: String, _ type: T.Type) -> T? { dlsym(library, name).map { unsafeBitCast($0, to: type) } }
        guard let create = load("IOHIDEventSystemClientCreate", Create.self), let match = load("IOHIDEventSystemClientSetMatching", Match.self),
              let services = load("IOHIDEventSystemClientCopyServices", Services.self), let property = load("IOHIDServiceClientCopyProperty", Property.self),
              let system = create(kCFAllocatorDefault)?.takeRetainedValue() else { return }
        copyEvent = load("IOHIDServiceClientCopyEvent", Event.self)
        floatValue = load("IOHIDEventGetFloatValue", Value.self)
        client = system
        _ = match(system, ["PrimaryUsagePage": 0xff00, "PrimaryUsage": 5] as CFDictionary)
        let all = services(system)?.takeRetainedValue() as? [AnyObject] ?? []
        // Chip sensors: "PMU tdie*" and equivalents.
        sensors = all.filter {
            let name = property($0, "Product" as CFString)?.takeRetainedValue() as? String ?? ""
            return name.contains("tdie") || name.contains("SOC MTR") || name.contains("pACC") || name.contains("eACC")
        }
    }

    func read() -> Double? {
        if !prepared { prepare() }
        guard let copyEvent, let floatValue, !sensors.isEmpty else { return nil }
        let type: Int64 = 15 // kIOHIDEventTypeTemperature
        let values = sensors.compactMap { copyEvent($0, type, 0, 0)?.takeRetainedValue() }.map { floatValue($0, Int32(type << 16)) }.filter { $0 > 5 && $0 < 130 }
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }
}

final class IndicatorCenter: NSObject {
    var indicators: Set<String> = []
    var replaceHUD = false
    var lowBattery = 20
    private var listeners: [String: [AudioListener]] = [:]
    private var tap: MediaKeyTap?
    private var camera: CameraMonitor?
    private var powerSource: CFRunLoopSource?
    private var bluetooth: IOBluetoothUserNotification?
    private var disconnects: [IOBluetoothUserNotification] = []
    private var capsTimer: Timer?
    private var capsOn = false
    private var power: (plugged: Bool, level: Int)?
    private var warnedAt: Int?
    private var outputDevice: AudioObjectID?
    private var micRunning = false
    private var heard: (volume: Double, muted: Bool)?
    private var brightness: [(at: Date, value: Double)] = []
    private var brightnessShownAt = Date.distantPast
    private var startedAt = Date()

    private func post(_ key: String, _ symbol: String, _ tint: String = "white", _ title: String, detail: String? = nil, level: Double? = nil, duration: Double? = nil) {
        // Observers fire when created; the initial state is not news.
        guard Date().timeIntervalSince(startedAt) > 1.5 else { return }
        var event: [String: Any] = ["type": "notice", "symbol": symbol, "key": key, "tint": tint, "title": title, "duration": duration ?? 2.2]
        if let detail { event["detail"] = detail }
        if let level { event["level"] = level }
        emit(event)
    }

    func sync() {
        startedAt = Date()
        let on = indicators
        if replaceHUD {
            if tap == nil {
                tap = MediaKeyTap { [weak self] in self?.handle($0, fine: $1) ?? false }
                emit(["type": "hud", "allowed": tap != nil])
            }
        } else { tap?.stop(); tap = nil }
        let watchesOutput = on.contains("audioDevice") || on.contains("volume") || on.contains("bluetooth")
        if watchesOutput, listeners["output"] == nil {
            outputDevice = AudioHardware.defaultDevice(input: false)
            listeners["output"] = [AudioListener(AudioHardware.system, kAudioHardwarePropertyDefaultOutputDevice) { [weak self] in self?.outputChanged() }]
        } else if !watchesOutput { listeners["output"] = nil }
        watchVolume()
        watchBrightness()
        if on.contains("microphone") {
            if listeners["input"] == nil {
                listeners["input"] = [AudioListener(AudioHardware.system, kAudioHardwarePropertyDefaultInputDevice) { [weak self] in self?.watchMicrophone() }]
                watchMicrophone()
            }
        } else { listeners["input"] = nil; listeners["mic"] = nil }
        if on.contains("camera") {
            if camera == nil { camera = CameraMonitor { [weak self] in self?.post("camera", $0 ? "video.fill" : "video.slash.fill", $0 ? "green" : "white", "Camera", detail: $0 ? "in use" : "off") } }
        } else { camera?.stop(); camera = nil }
        if on.contains("charger") || on.contains("lowBattery") { startPower() }
        else if let powerSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), powerSource, .defaultMode); self.powerSource = nil }
        if on.contains("capsLock") {
            if capsTimer == nil {
                capsOn = CGEventSource.flagsState(.combinedSessionState).contains(.maskAlphaShift)
                capsTimer = Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { [weak self] _ in
                    self?.capsChanged(CGEventSource.flagsState(.combinedSessionState).contains(.maskAlphaShift))
                }
                capsTimer?.tolerance = 0.1 // Lets macOS join it to other wakeups.
            }
        } else { capsTimer?.invalidate(); capsTimer = nil }
        // Registering the observer makes macOS ask for permission, so only when turned on.
        if on.contains("bluetooth") { if bluetooth == nil { bluetooth = IOBluetoothDevice.register(forConnectNotifications: self, selector: #selector(deviceConnected(_:device:))) } }
        else { stopBluetooth() }
    }

    // MARK: Volume and brightness

    private func handle(_ key: MediaKey, fine: Bool) -> Bool {
        let step = fine ? 1.0 / 64 : 1.0 / 16
        switch key {
        case .volumeUp, .volumeDown, .mute:
            guard indicators.contains("volume"), let device = AudioHardware.defaultDevice(input: false), let current = AudioHardware.volume(device) else { return false }
            if key == .mute { AudioHardware.setMuted(device, !AudioHardware.isMuted(device)) }
            else {
                if AudioHardware.isMuted(device) { AudioHardware.setMuted(device, false) }
                AudioHardware.setVolume(device, ((current + (key == .volumeUp ? step : -step)) / step).rounded() * step)
            }
            showVolume()
            return true
        case .brightnessUp, .brightnessDown:
            guard indicators.contains("brightness"), let current = DisplayBrightness.read() else { return false }
            let next = min(1, max(0, ((current + (key == .brightnessUp ? step : -step)) / step).rounded() * step))
            guard DisplayBrightness.write(next) else { return false }
            showBrightness(next)
            return true
        }
    }
    private func watchVolume() {
        guard indicators.contains("volume"), let device = AudioHardware.defaultDevice(input: false) else { listeners["volume"] = nil; return }
        listeners["volume"] = [
            AudioListener(device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, kAudioDevicePropertyScopeOutput) { [weak self] in self?.volumeChanged(device) },
            AudioListener(device, kAudioDevicePropertyMute, kAudioDevicePropertyScopeOutput) { [weak self] in self?.volumeChanged(device) },
        ]
        heard = AudioHardware.volume(device).map { ($0, AudioHardware.isMuted(device)) }
    }
    /// Core Audio reports each change more than once.
    private func volumeChanged(_ device: AudioObjectID) {
        guard let volume = AudioHardware.volume(device) else { return }
        let muted = AudioHardware.isMuted(device)
        if let heard, abs(heard.volume - volume) < 0.001, heard.muted == muted { return }
        heard = (volume, muted)
        showVolume()
    }
    /// With the keys taken, their handler already shows it.
    func watchBrightness() {
        let on = indicators.contains("brightness") && tap == nil
        DisplayBrightness.observe(on)
        brightness = on ? DisplayBrightness.read().map { [(Date.distantPast, $0)] } ?? [] : []
    }
    /// The keys and Control Center move it at once; the automatic adjustment to the light in the room is slow and is not news.
    func brightnessChanged() {
        guard let value = DisplayBrightness.read() else { return }
        let now = Date()
        // What it was a moment ago: the last value from before then.
        if let settled = brightness.lastIndex(where: { now.timeIntervalSince($0.at) > 0.4 }) { brightness.removeFirst(settled) }
        let before = brightness.first?.value ?? value
        brightness.append((now, value))
        guard abs(value - before) >= 0.03 || now.timeIntervalSince(brightnessShownAt) < 0.6 else { return }
        brightnessShownAt = now
        showBrightness(value)
    }
    private func showBrightness(_ value: Double) {
        post("brightness", value < 0.34 ? "sun.min.fill" : "sun.max.fill", "yellow", "Brightness", level: value, duration: 1.4)
    }
    private func showVolume() {
        guard let device = AudioHardware.defaultDevice(input: false), let volume = AudioHardware.volume(device) else { return }
        let muted = AudioHardware.isMuted(device) || volume < 0.001
        post("volume", muted ? "speaker.slash.fill" : volume < 0.34 ? "speaker.wave.1.fill" : volume < 0.67 ? "speaker.wave.2.fill" : "speaker.wave.3.fill",
             title(muted), level: muted ? 0 : volume)
    }
    private func title(_ muted: Bool) -> String { muted ? "Muted" : "Volume" }
    private func post(_ key: String, _ symbol: String, _ title: String, level: Double) { post(key, symbol, "white", title, level: level, duration: 1.4) }

    // MARK: Audio

    private func outputChanged() {
        guard let device = AudioHardware.defaultDevice(input: false), device != outputDevice else { return }
        outputDevice = device
        watchVolume()
        guard let name = AudioHardware.name(device) else { return }
        if AudioHardware.isBluetooth(device) {
            guard indicators.contains("audioDevice") || indicators.contains("bluetooth") else { return }
            post("audio", Self.symbol(for: name), "blue", name, detail: "connected", duration: 3)
            DispatchQueue.global().async { [weak self] in
                guard let battery = Self.battery(of: name) else { return }
                DispatchQueue.main.async { self?.post("audio", Self.symbol(for: name), "blue", name, detail: battery, duration: 3) }
            }
        } else if indicators.contains("audioDevice") {
            post("audio", "hifispeaker.fill", "white", "Output", detail: name)
        }
    }
    static func symbol(for name: String) -> String {
        let n = name.lowercased()
        if n.contains("airpods max") { return "airpods.max" }
        if n.contains("airpods pro") { return "airpods.pro" }
        if n.contains("airpods") { return "airpods" }
        if n.contains("buds") { return "earbuds" }
        if n.contains("beats") { return "beats.headphones" }
        return "headphones"
    }
    /// Charge reported by macOS itself. Runs once per connection.
    private static func battery(of name: String) -> String? {
        let p = Process(), pipe = Pipe()
        p.executableURL = URL(filePath: "/usr/sbin/system_profiler")
        p.arguments = ["SPBluetoothDataType", "-json", "-timeout", "5"]
        p.standardOutput = pipe; p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let section = (root["SPBluetoothDataType"] as? [[String: Any]])?.first,
              let connected = section["device_connected"] as? [[String: Any]] else { return nil }
        for case let device in connected { if let info = device[name] as? [String: Any] {
            let parts = ["device_batteryLevelMain", "device_batteryLevelLeft", "device_batteryLevelRight"].compactMap { info[$0] as? String }
            return parts.isEmpty ? nil : Array(Set(parts)).sorted().joined(separator: " / ")
        } }
        return nil
    }

    private func watchMicrophone() {
        guard let device = AudioHardware.defaultDevice(input: true) else { listeners["mic"] = nil; return }
        listeners["mic"] = [AudioListener(device, kAudioDevicePropertyDeviceIsRunningSomewhere) { [weak self] in self?.microphoneChanged(device) }]
        microphoneChanged(device)
    }
    private func microphoneChanged(_ device: AudioObjectID) {
        let on = AudioHardware.value(device, kAudioDevicePropertyDeviceIsRunningSomewhere, default: UInt32(0)) == 1
        guard on != micRunning else { return }
        micRunning = on
        post("mic", on ? "mic.fill" : "mic.slash.fill", on ? "orange" : "white", "Microphone", detail: on ? "in use" : "off")
    }

    // MARK: Power

    private func startPower() {
        guard powerSource == nil else { return }
        let callback: IOPowerSourceCallbackType = { info in
            guard let info else { return }
            Unmanaged<IndicatorCenter>.fromOpaque(info).takeUnretainedValue().powerChanged()
        }
        guard let source = IOPSNotificationCreateRunLoopSource(callback, Unmanaged.passUnretained(self).toOpaque())?.takeRetainedValue() else { return }
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
        powerSource = source
        powerChanged()
    }
    private func powerChanged() {
        guard let blob = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(), let list = IOPSCopyPowerSourcesList(blob)?.takeRetainedValue() as? [CFTypeRef],
              let d = list.lazy.compactMap({ IOPSGetPowerSourceDescription(blob, $0)?.takeUnretainedValue() as? [String: Any] }).first(where: { $0[kIOPSTypeKey] as? String == kIOPSInternalBatteryType }),
              let current = d[kIOPSCurrentCapacityKey] as? Int, let maximum = d[kIOPSMaxCapacityKey] as? Int, maximum > 0 else { return }
        let plugged = d[kIOPSPowerSourceStateKey] as? String == kIOPSACPowerValue, level = current * 100 / maximum
        defer { power = (plugged, level) }
        if let old = power, old.plugged != plugged, indicators.contains("charger") {
            let watts = (IOPSCopyExternalPowerAdapterDetails()?.takeRetainedValue() as? [String: Any])?[kIOPSPowerAdapterWattsKey] as? Int
            post("power", plugged ? "bolt.fill" : "battery.75percent", plugged ? "green" : "white", plugged ? "Charger" : "Battery",
                 detail: plugged ? [watts.map { "\($0) W" }, "\(level)%"].compactMap { $0 }.joined(separator: " · ") : "\(level)%", duration: 3)
        }
        if plugged { warnedAt = nil } else if indicators.contains("lowBattery"), level <= lowBattery, warnedAt.map({ level <= $0 - 5 }) ?? true {
            // One notice when crossing the threshold and another for every 5% less.
            warnedAt = level
            post("battery", "battery.25percent", "red", "Battery", detail: "\(level)%", duration: 5)
        }
    }

    private func capsChanged(_ on: Bool) {
        guard on != capsOn else { return }
        capsOn = on
        post("caps", on ? "capslock.fill" : "capslock", on ? "green" : "white", "Caps Lock", detail: on ? "on" : "off", duration: 1.3)
    }

    // MARK: Bluetooth

    @objc private func deviceConnected(_ notification: IOBluetoothUserNotification, device: IOBluetoothDevice) {
        if let n = device.register(forDisconnectNotification: self, selector: #selector(deviceDisconnected(_:device:))) { disconnects.append(n) }
        // Headphones are announced by the audio output change, with their charge.
        guard device.deviceClassMajor != kBluetoothDeviceClassMajorAudio else { return }
        post("bluetooth", "dot.radiowaves.left.and.right", "blue", device.name ?? "Bluetooth", detail: "connected", duration: 2.6)
    }
    @objc private func deviceDisconnected(_ notification: IOBluetoothUserNotification, device: IOBluetoothDevice) {
        notification.unregister()
        disconnects.removeAll { $0 === notification }
        post("bluetooth", "dot.radiowaves.left.and.right", "white", device.name ?? "Bluetooth", detail: "disconnected")
    }
    private func stopBluetooth() { bluetooth?.unregister(); bluetooth = nil; disconnects.forEach { $0.unregister() }; disconnects = [] }
}

let center = IndicatorCenter()
let thermal = ThermalReader()
var watchFullscreen = false

/// One reading of everything the System tab shows, without starting a program for each.
enum SystemReader {
    static let queue = DispatchQueue(label: "system", qos: .utility)

    /// Same math as Activity Monitor: app memory + wired + compressed.
    static func memory() -> UInt64? {
        var stats = vm_statistics64(), count = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size), page = vm_size_t()
        let host = mach_host_self()
        defer { mach_port_deallocate(mach_task_self_, host) }
        let read = withUnsafeMutablePointer(to: &stats) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics64(host, HOST_VM_INFO64, $0, &count) } }
        guard read == KERN_SUCCESS, host_page_size(host, &page) == KERN_SUCCESS else { return nil }
        let used = Int64(stats.internal_page_count) - Int64(stats.purgeable_count) + Int64(stats.wire_count) + Int64(stats.compressor_page_count)
        return used > 0 ? UInt64(used) * UInt64(page) : nil
    }
    /// Bytes received and sent by physical interfaces; tunnels would count the same traffic twice.
    static func network() -> (received: UInt64, sent: UInt64)? {
        var name: [Int32] = [CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, 0], size = 0
        guard sysctl(&name, 6, nil, &size, nil, 0) == 0 else { return nil }
        size += 4096 // An interface may appear between the two calls.
        var buffer = [UInt8](repeating: 0, count: size)
        guard sysctl(&name, 6, &buffer, &size, nil, 0) == 0 else { return nil }
        var received: UInt64 = 0, sent: UInt64 = 0
        buffer.withUnsafeBytes { bytes in
            var at = 0
            while at + MemoryLayout<if_msghdr>.size <= size {
                let length = Int(bytes.loadUnaligned(fromByteOffset: at, as: UInt16.self))
                guard length > 0 else { break }
                if bytes[at + 3] == UInt8(RTM_IFINFO2), at + MemoryLayout<if_msghdr2>.size <= size {
                    let message = bytes.loadUnaligned(fromByteOffset: at, as: if_msghdr2.self)
                    var label = [CChar](repeating: 0, count: Int(IF_NAMESIZE))
                    if if_indextoname(UInt32(message.ifm_index), &label) != nil, String(cString: label).range(of: "^en[0-9]+$", options: .regularExpression) != nil {
                        received += message.ifm_data.ifi_ibytes; sent += message.ifm_data.ifi_obytes
                    }
                }
                at += length
            }
        }
        return (received, sent)
    }
    static func battery() -> [String: Any]? {
        guard let blob = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(), let list = IOPSCopyPowerSourcesList(blob)?.takeRetainedValue() as? [CFTypeRef],
              let d = list.lazy.compactMap({ IOPSGetPowerSourceDescription(blob, $0)?.takeUnretainedValue() as? [String: Any] }).first(where: { $0[kIOPSTypeKey] as? String == kIOPSInternalBatteryType }),
              let current = d[kIOPSCurrentCapacityKey] as? Int, let maximum = d[kIOPSMaxCapacityKey] as? Int, maximum > 0 else { return nil }
        let plugged = d[kIOPSPowerSourceStateKey] as? String == kIOPSACPowerValue, charging = d[kIOPSIsChargingKey] as? Bool ?? false
        var found: [String: Any] = ["level": Double(current) / Double(maximum), "plugged": plugged, "charging": charging]
        if let left = d[plugged ? kIOPSTimeToFullChargeKey : kIOPSTimeToEmptyKey] as? Int, left > 0 { found["remaining"] = String(format: "%d:%02d", left / 60, left % 60) }
        if plugged, let watts = (IOPSCopyExternalPowerAdapterDetails()?.takeRetainedValue() as? [String: Any])?[kIOPSPowerAdapterWattsKey] as? Int, watts > 0 { found["watts"] = watts }
        return found
    }
    static func graphics() -> Double? {
        var services = io_iterator_t()
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &services) == KERN_SUCCESS else { return nil }
        defer { IOObjectRelease(services) }
        while case let service = IOIteratorNext(services), service != 0 {
            defer { IOObjectRelease(service) }
            let stats = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? [String: Any]
            if let used = stats?["Device Utilization %"] as? Int { return Double(used) / 100 }
        }
        return nil
    }
    static func sample() -> [String: Any] {
        var found: [String: Any] = ["type": "sample"]
        if let used = memory() { found["memoryUsed"] = used }
        if let (received, sent) = network() { found["received"] = received; found["sent"] = sent }
        if let state = battery() { found["battery"] = state }
        if let used = graphics() { found["gpu"] = used }
        if let value = thermal.read() { found["temperature"] = value }
        return found
    }
}

/// A window of another app covering a whole screen, menu bar included.
/// Type of the visible space on each screen, according to the window server (4 = full screen). Private interface,
/// resolved at run time: if it goes away, reading the windows takes over.
func spaceIsFullscreen() -> Bool? {
    typealias Connection = @convention(c) () -> Int32
    typealias Spaces = @convention(c) (Int32) -> Unmanaged<CFArray>?
    let process = UnsafeMutableRawPointer(bitPattern: -2)
    guard let connection = dlsym(process, "CGSMainConnectionID"), let spaces = dlsym(process, "CGSCopyManagedDisplaySpaces"),
          let list = unsafeBitCast(spaces, to: Spaces.self)(unsafeBitCast(connection, to: Connection.self)())?.takeRetainedValue() as? [[String: Any]]
    else { return nil }
    // Only the screen with the notch counts; "Main" when the screens share the same spaces.
    let screen = NSScreen.screens.first { $0.safeAreaInsets.top > 0 } ?? NSScreen.screens.first
    let number = screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
    let uuid = number.flatMap { CGDisplayCreateUUIDFromDisplayID($0)?.takeRetainedValue() }.map { CFUUIDCreateString(nil, $0) as String }
    let entry = list.first { $0["Display Identifier"] as? String == uuid } ?? list.first { $0["Display Identifier"] as? String == "Main" }
    guard let type = (entry?["Current Space"] as? [String: Any])?["type"] as? Int else { return nil }
    return type == 4
}

func checkFullscreen() {
    guard watchFullscreen else { return }
    if let known = spaceIsFullscreen() { emit(["type": "fullscreen", "on": known]); return }
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return }
    let screens = NSScreen.screens.map { $0.frame.size }
    let on = windows.contains { window in
        guard window[kCGWindowLayer as String] as? Int == 0, let b = window[kCGWindowBounds as String] as? [String: Double] else { return false }
        return screens.contains { abs($0.width - (b["Width"] ?? 0)) < 1 && abs($0.height - (b["Height"] ?? 0)) < 1 }
    }
    emit(["type": "fullscreen", "on": on])
}

func handle(_ command: [String: Any]) {
    if let id = command["sample"] {
        // Away from the notices, which a slow sensor would hold up.
        SystemReader.queue.async { var found = SystemReader.sample(); found["id"] = id; let answer = found; DispatchQueue.main.async { emit(answer) } }
        return
    }
    center.indicators = Set(command["indicators"] as? [String] ?? [])
    center.replaceHUD = command["replaceHUD"] as? Bool ?? false
    center.lowBattery = command["lowBattery"] as? Int ?? 20
    watchFullscreen = command["fullscreen"] as? Bool ?? false
    center.sync()
    checkFullscreen()
}

// One-off modes, for what does not need the process to stay.
let arguments = Array(CommandLine.arguments.dropFirst())
let app = NSApplication.shared
if arguments.first == "airdrop" {
    app.setActivationPolicy(.accessory)
    final class Sharing: NSObject, NSSharingServiceDelegate {
        func sharingService(_ service: NSSharingService, didShareItems items: [Any]) { exit(0) }
        func sharingService(_ service: NSSharingService, didFailToShareItems items: [Any], error: Error) { exit(1) }
    }
    let delegate = Sharing()
    guard let service = NSSharingService(named: .sendViaAirDrop) else { exit(1) }
    service.delegate = delegate
    app.activate(ignoringOtherApps: true)
    service.perform(withItems: arguments.dropFirst().map { URL(fileURLWithPath: $0) })
    Timer.scheduledTimer(withTimeInterval: 600, repeats: false) { _ in exit(0) }
    app.run()
}
app.setActivationPolicy(.prohibited)
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { _ in
    // The new space's windows are listed once its animation ends.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { checkFullscreen() }
}
NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { _ in center.watchBrightness() }
Thread.detachNewThread {
    while let line = readLine() {
        guard let data = line.data(using: .utf8), let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        DispatchQueue.main.async { handle(command) }
    }
    exit(0) // The app is gone.
}
app.run()
