import AppKit
import SwiftUI
import CoreAudio
import AudioToolbox
import IOBluetooth
import IOKit.ps
import KnotchCore
import WidgetSystem

/// System indicators. Each one turns its own observer on and off; nothing is polled at rest.
@Observable
public final class IndicatorCenter: NSObject {
    /// `false` when replacing the macOS indicator was requested but the permission is missing.
    public private(set) var replacingHUD = false
    @ObservationIgnored private var listeners: [String: [AudioListener]] = [:]
    @ObservationIgnored private var tap: MediaKeyTap?
    @ObservationIgnored private var camera: CameraMonitor?
    @ObservationIgnored private var powerSource: CFRunLoopSource?
    @ObservationIgnored private var bluetooth: IOBluetoothUserNotification?
    @ObservationIgnored private var disconnects: [IOBluetoothUserNotification] = []
    @ObservationIgnored private var capsMonitors: [Any] = []
    @ObservationIgnored private var capsOn = NSEvent.modifierFlags.contains(.capsLock)
    @ObservationIgnored private var power: (plugged: Bool, level: Int)?
    @ObservationIgnored private var warnedAt: Int?
    @ObservationIgnored private var outputDevice: AudioObjectID?
    @ObservationIgnored private var micRunning = false
    @ObservationIgnored private var startedAt = Date.distantFuture
    private let state: NotchState, prefs: Preferences

    public init(state: NotchState, prefs: Preferences) {
        self.state = state; self.prefs = prefs
        super.init()
        prefs.onChange { [weak self] old, new in
            if old.indicators != new.indicators || old.replaceSystemHUD != new.replaceSystemHUD { self?.sync() }
        }
    }

    public func start() { startedAt = .now; sync() }
    public func stop() {
        tap?.stop(); tap = nil; camera?.stop(); camera = nil; listeners = [:]
        capsMonitors.forEach(NSEvent.removeMonitor); capsMonitors = []
        if let powerSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), powerSource, .defaultMode) }
        powerSource = nil
        stopBluetooth()
    }

    private func post(_ key: String, _ symbol: String, _ tint: Color = .white, _ title: String, detail: String? = nil, level: Double? = nil, duration: Double? = nil) {
        // Observers fire when created; the initial state is not news.
        guard Date.now.timeIntervalSince(startedAt) > 1.5 else { return }
        state.post(NotchNotice(key: key, style: .indicator, symbol: symbol, tint: tint, title: title, detail: detail, level: level, duration: duration ?? prefs.noticeDuration))
    }

    /// Also called when the app becomes active again, to notice a permission that was just granted.
    public func sync() {
        let on = prefs.indicators
        // Volume and brightness
        if prefs.replaceSystemHUD {
            if tap == nil { tap = MediaKeyTap { [weak self] in self?.handle($0, fine: $1) ?? false } }
        } else { tap?.stop(); tap = nil }
        replacingHUD = tap != nil
        let watchesOutput = on.contains(.audioDevice) || (tap != nil && on.contains(.volume)) || on.contains(.bluetooth)
        if watchesOutput, listeners["output"] == nil {
            outputDevice = AudioHardware.defaultDevice(input: false)
            listeners["output"] = [AudioListener(AudioHardware.system, kAudioHardwarePropertyDefaultOutputDevice) { [weak self] in self?.outputChanged() }]
        } else if !watchesOutput { listeners["output"] = nil }
        watchVolume()
        // Microphone
        if on.contains(.microphone) {
            if listeners["input"] == nil {
                listeners["input"] = [AudioListener(AudioHardware.system, kAudioHardwarePropertyDefaultInputDevice) { [weak self] in self?.watchMicrophone() }]
                watchMicrophone()
            }
        } else { listeners["input"] = nil; listeners["mic"] = nil }
        // Camera
        if on.contains(.camera) { if camera == nil { camera = CameraMonitor { [weak self] in self?.post("camera", $0 ? "video.fill" : "video.slash.fill", $0 ? Theme.green : .white, "Camera", detail: $0 ? "in use" : "off") } } }
        else { camera?.stop(); camera = nil }
        // Power
        if on.contains(.charger) || on.contains(.lowBattery) { startPower() }
        else if let powerSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), powerSource, .defaultMode); self.powerSource = nil }
        // Caps Lock
        if on.contains(.capsLock) {
            if capsMonitors.isEmpty {
                let check: (NSEvent) -> Void = { [weak self] event in self?.capsChanged(event.modifierFlags.contains(.capsLock)) }
                if let m = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: check) { capsMonitors.append(m) }
                if let m = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged, handler: { check($0); return $0 }) { capsMonitors.append(m) }
            }
        } else { capsMonitors.forEach(NSEvent.removeMonitor); capsMonitors = [] }
        // Bluetooth: registering the observer makes macOS ask for permission, so only when turned on.
        if on.contains(.bluetooth) { if bluetooth == nil { bluetooth = IOBluetoothDevice.register(forConnectNotifications: self, selector: #selector(deviceConnected(_:device:))) } }
        else { stopBluetooth() }
    }

    // MARK: Volume and brightness

    private func handle(_ key: MediaKey, fine: Bool) -> Bool {
        let step = fine ? 1.0 / 64 : 1.0 / 16
        switch key {
        case .volumeUp, .volumeDown, .mute:
            guard prefs.indicators.contains(.volume), let device = AudioHardware.defaultDevice(input: false), let current = AudioHardware.volume(device) else { return false }
            if key == .mute { AudioHardware.setMuted(device, !AudioHardware.isMuted(device)) }
            else {
                if AudioHardware.isMuted(device) { AudioHardware.setMuted(device, false) }
                AudioHardware.setVolume(device, ((current + (key == .volumeUp ? step : -step)) / step).rounded() * step)
            }
            showVolume()
            return true
        case .brightnessUp, .brightnessDown:
            guard prefs.indicators.contains(.brightness), let current = DisplayBrightness.read() else { return false }
            let next = min(1, max(0, ((current + (key == .brightnessUp ? step : -step)) / step).rounded() * step))
            guard DisplayBrightness.write(next) else { return false }
            post("brightness", next < 0.34 ? "sun.min.fill" : "sun.max.fill", Theme.yellow, "Brightness", level: next, duration: 1.4)
            return true
        }
    }
    private func watchVolume() {
        guard tap != nil, prefs.indicators.contains(.volume), let device = AudioHardware.defaultDevice(input: false) else { listeners["volume"] = nil; return }
        listeners["volume"] = [
            AudioListener(device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, kAudioDevicePropertyScopeOutput) { [weak self] in self?.showVolume() },
            AudioListener(device, kAudioDevicePropertyMute, kAudioDevicePropertyScopeOutput) { [weak self] in self?.showVolume() },
        ]
    }
    private func showVolume() {
        guard let device = AudioHardware.defaultDevice(input: false), let volume = AudioHardware.volume(device) else { return }
        let muted = AudioHardware.isMuted(device) || volume < 0.001
        post("volume", muted ? "speaker.slash.fill" : volume < 0.34 ? "speaker.wave.1.fill" : volume < 0.67 ? "speaker.wave.2.fill" : "speaker.wave.3.fill",
             title(muted), level: muted ? 0 : volume)
    }
    private func title(_ muted: Bool) -> String { muted ? "Muted" : "Volume" }
    private func post(_ key: String, _ symbol: String, _ title: String, level: Double) { post(key, symbol, .white, title, level: level, duration: 1.4) }

    // MARK: Audio

    private func outputChanged() {
        guard let device = AudioHardware.defaultDevice(input: false), device != outputDevice else { return }
        outputDevice = device
        watchVolume()
        guard let name = AudioHardware.name(device) else { return }
        if AudioHardware.isBluetooth(device) {
            guard prefs.indicators.contains(.audioDevice) || prefs.indicators.contains(.bluetooth) else { return }
            post("audio", Self.symbol(for: name), Theme.blue, name, detail: "connected", duration: 3)
            Task {
                guard let battery = await Self.battery(of: name) else { return }
                post("audio", Self.symbol(for: name), Theme.blue, name, detail: battery, duration: 3)
            }
        } else if prefs.indicators.contains(.audioDevice) {
            post("audio", "hifispeaker.fill", .white, "Output", detail: name)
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
    @concurrent nonisolated private static func battery(of name: String) async -> String? {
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
        post("mic", on ? "mic.fill" : "mic.slash.fill", on ? Theme.orange : .white, "Microphone", detail: on ? "in use" : "off")
    }

    // MARK: Power

    private func startPower() {
        guard powerSource == nil else { return }
        let callback: IOPowerSourceCallbackType = { info in
            guard let info else { return }
            MainActor.assumeIsolated { Unmanaged<IndicatorCenter>.fromOpaque(info).takeUnretainedValue().powerChanged() }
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
        if let old = power, old.plugged != plugged, prefs.indicators.contains(.charger) {
            let watts = (IOPSCopyExternalPowerAdapterDetails()?.takeRetainedValue() as? [String: Any])?[kIOPSPowerAdapterWattsKey] as? Int
            post("power", plugged ? "bolt.fill" : "battery.75percent", plugged ? Theme.green : .white, plugged ? "Charger" : "Battery",
                 detail: plugged ? [watts.map { "\($0) W" }, "\(level)%"].compactMap { $0 }.joined(separator: " · ") : "\(level)%", duration: 3)
        }
        if plugged { warnedAt = nil } else if prefs.indicators.contains(.lowBattery), level <= prefs.lowBatteryThreshold, warnedAt.map({ level <= $0 - 5 }) ?? true {
            // One notice when crossing the threshold and another for every 5% less.
            warnedAt = level
            post("battery", "battery.25percent", Theme.red, "Battery", detail: "\(level)%", duration: 5)
        }
    }

    private func capsChanged(_ on: Bool) {
        guard on != capsOn else { return }
        capsOn = on
        post("caps", on ? "capslock.fill" : "capslock", on ? Theme.green : .white, "Caps Lock", detail: on ? "on" : "off", duration: 1.3)
    }

    // MARK: Bluetooth

    @objc private func deviceConnected(_ notification: IOBluetoothUserNotification, device: IOBluetoothDevice) {
        if let n = device.register(forDisconnectNotification: self, selector: #selector(deviceDisconnected(_:device:))) { disconnects.append(n) }
        // Headphones are announced by the audio output change, with their charge.
        guard device.deviceClassMajor != kBluetoothDeviceClassMajorAudio else { return }
        post("bluetooth", "dot.radiowaves.left.and.right", Theme.blue, device.name ?? "Bluetooth", detail: "connected", duration: 2.6)
    }
    @objc private func deviceDisconnected(_ notification: IOBluetoothUserNotification, device: IOBluetoothDevice) {
        notification.unregister()
        disconnects.removeAll { $0 === notification }
        post("bluetooth", "dot.radiowaves.left.and.right", .white, device.name ?? "Bluetooth", detail: "disconnected")
    }
    private func stopBluetooth() { bluetooth?.unregister(); bluetooth = nil; disconnects.forEach { $0.unregister() }; disconnects = [] }
}

public enum SoundLibrary {
    public static let names: [String] = ((try? FileManager.default.contentsOfDirectory(atPath: "/System/Library/Sounds")) ?? [])
        .filter { $0.hasSuffix(".aiff") }.map { String($0.dropLast(5)) }.sorted()
    private static var playing: NSSound?
    /// "" means no sound.
    public static func play(_ name: String) {
        guard !name.isEmpty, let sound = NSSound(named: name)?.copy() as? NSSound else { return }
        playing = sound
        sound.play()
    }
}
