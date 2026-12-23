import Foundation
import Darwin
import IOKit
import IOKit.ps

public nonisolated struct SystemSample: Sendable, Equatable {
    public var cpu: Double?
    public var gpu: Double?
    public var memoryUsed: UInt64 = 0
    public var memoryTotal: UInt64 = ProcessInfo.processInfo.physicalMemory
    public var temperature: Double?
    public var download: Double?
    public var upload: Double?
    public var diskFree: Int64?
    public var diskTotal: Int64?
    public var memoryFraction: Double { Double(memoryUsed) / Double(max(1, memoryTotal)) }
    public init() {}
}

public nonisolated struct BatteryInfo: Sendable, Equatable {
    public var level: Double
    public var isCharging: Bool
    public var isPluggedIn: Bool
    /// Minutes until empty or full; absent while macOS is still calculating.
    public var minutes: Int?
    /// Net battery power, in watts. Positive while charging.
    public var watts: Double?
    public var adapterWatts: Int?

    public static func read() -> BatteryInfo? {
        guard let blob = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let list = IOPSCopyPowerSourcesList(blob)?.takeRetainedValue() as? [CFTypeRef] else { return nil }
        for source in list {
            guard let d = IOPSGetPowerSourceDescription(blob, source)?.takeUnretainedValue() as? [String: Any],
                  d[kIOPSTypeKey] as? String == kIOPSInternalBatteryType,
                  let current = d[kIOPSCurrentCapacityKey] as? Int, let maximum = d[kIOPSMaxCapacityKey] as? Int, maximum > 0 else { continue }
            let charging = d[kIOPSIsChargingKey] as? Bool ?? false
            let plugged = d[kIOPSPowerSourceStateKey] as? String == kIOPSACPowerValue
            let minutes = d[charging ? kIOPSTimeToFullChargeKey : kIOPSTimeToEmptyKey] as? Int
            var info = BatteryInfo(level: Double(current) / Double(maximum), isCharging: charging, isPluggedIn: plugged,
                                   minutes: minutes.flatMap { $0 > 0 && (charging || !plugged) ? $0 : nil }, watts: nil, adapterWatts: nil)
            if plugged, let adapter = IOPSCopyExternalPowerAdapterDetails()?.takeRetainedValue() as? [String: Any] {
                info.adapterWatts = (adapter[kIOPSPowerAdapterWattsKey] as? Int).flatMap { $0 > 0 ? $0 : nil }
            }
            info.watts = batteryWatts()
            return info
        }
        return nil
    }

    private static func batteryWatts() -> Double? {
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSmartBattery"))
        guard service != 0 else { return nil }
        defer { IOObjectRelease(service) }
        func number(_ key: String) -> Int64? {
            (IORegistryEntryCreateCFProperty(service, key as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber)?.int64Value
        }
        guard let millivolts = number("Voltage"), let milliamps = number("Amperage") else { return nil }
        let watts = Double(millivolts) * Double(milliamps) / 1_000_000
        return abs(watts) < 200 && abs(watts) > 0.05 ? watts : nil
    }
}

/// System readings. Isolated in an actor so they never occupy the main thread.
actor Sampler {
    private var lastCPU: (busy: UInt64, total: UInt64)?
    private var lastNetwork: (received: UInt64, sent: UInt64, time: Double)?
    private let thermal = ThermalReader()

    func sample(temperature: Bool, disk: Bool) -> SystemSample {
        var s = SystemSample()
        s.cpu = cpu()
        s.gpu = gpu()
        s.memoryUsed = memory()
        if temperature { s.temperature = thermal.read() }
        if let (down, up) = network() { s.download = down; s.upload = up }
        if disk, let values = try? URL(filePath: "/").resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeTotalCapacityKey]) {
            s.diskFree = values.volumeAvailableCapacityForImportantUsage
            s.diskTotal = values.volumeTotalCapacity.map(Int64.init)
        }
        return s
    }

    /// Drops the previous reference: after a pause, the interval's average would not represent now.
    func reset() { lastCPU = nil; lastNetwork = nil }

    private func cpu() -> Double? {
        var info = host_cpu_load_info()
        var count = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, $0, &count) }
        }
        guard result == KERN_SUCCESS else { return nil }
        let t = info.cpu_ticks
        let busy = UInt64(t.0) + UInt64(t.1) + UInt64(t.3), total = busy + UInt64(t.2)
        defer { lastCPU = (busy, total) }
        guard let last = lastCPU, total > last.total, busy >= last.busy else { return nil }
        return Double(busy - last.busy) / Double(total - last.total)
    }

    private func gpu() -> Double? {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &iterator) == KERN_SUCCESS else { return nil }
        defer { IOObjectRelease(iterator) }
        var best: Double?
        while case let service = IOIteratorNext(iterator), service != 0 {
            defer { IOObjectRelease(service) }
            if let stats = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? [String: Any],
               let value = stats["Device Utilization %"] as? NSNumber { best = max(best ?? 0, value.doubleValue / 100) }
        }
        return best
    }

    /// Same math as Activity Monitor: app memory + wired + compressed.
    private func memory() -> UInt64 {
        var stats = vm_statistics64()
        var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &stats) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count) }
        }
        guard result == KERN_SUCCESS else { return 0 }
        let app = UInt64(stats.internal_page_count) - min(UInt64(stats.internal_page_count), UInt64(stats.purgeable_count))
        return (app + UInt64(stats.wire_count) + UInt64(stats.compressor_page_count)) * UInt64(getpagesize())
    }

    private func network() -> (Double, Double)? {
        var mib: [Int32] = [CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, 0]
        var length = 0
        guard sysctl(&mib, 6, nil, &length, nil, 0) == 0 else { return nil }
        var buffer = [UInt8](repeating: 0, count: length)
        guard sysctl(&mib, 6, &buffer, &length, nil, 0) == 0 else { return nil }
        var received: UInt64 = 0, sent: UInt64 = 0
        buffer.withUnsafeBytes { raw in
            var offset = 0
            while offset + MemoryLayout<if_msghdr>.size <= length {
                let header = raw.loadUnaligned(fromByteOffset: offset, as: if_msghdr.self)
                guard header.ifm_msglen > 0 else { break }
                if Int32(header.ifm_type) == RTM_IFINFO2, offset + MemoryLayout<if_msghdr2>.size <= length {
                    let m = raw.loadUnaligned(fromByteOffset: offset, as: if_msghdr2.self)
                    // Physical interfaces only: tunnels (VPN) would count the same traffic twice.
                    if Int32(m.ifm_data.ifi_type) == IFT_ETHER, m.ifm_flags & IFF_LOOPBACK == 0 { received += m.ifm_data.ifi_ibytes; sent += m.ifm_data.ifi_obytes }
                }
                offset += Int(header.ifm_msglen)
            }
        }
        let now = ProcessInfo.processInfo.systemUptime
        defer { lastNetwork = (received, sent, now) }
        guard let last = lastNetwork, now > last.time, received >= last.received, sent >= last.sent else { return nil }
        let dt = now - last.time
        return (Double(received - last.received) / dt, Double(sent - last.sent) / dt)
    }
}

/// Apple Silicon thermal sensors through IOHIDEventSystem. Undocumented API: if missing, the metric is left out.
nonisolated final class ThermalReader {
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
