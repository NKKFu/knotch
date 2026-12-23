import Foundation
import CoreAudio
import AudioToolbox
import CoreMediaIO

/// Access to Core Audio properties with event-based observation.
nonisolated enum AudioHardware {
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
nonisolated final class AudioListener: @unchecked Sendable {
    private let object: AudioObjectID
    private var address: AudioObjectPropertyAddress
    private let block: AudioObjectPropertyListenerBlock
    init(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ handler: @escaping @MainActor () -> Void) {
        self.object = object
        address = AudioHardware.address(selector, scope)
        block = { _, _ in MainActor.assumeIsolated { handler() } }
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
        let block: CMIOObjectPropertyListenerBlock = { [weak self] _, _ in MainActor.assumeIsolated { self?.rebuild() } }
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
            let block: CMIOObjectPropertyListenerBlock = { [weak self] _, _ in MainActor.assumeIsolated { self?.evaluate() } }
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
