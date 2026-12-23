import Foundation
import CoreAudio
import AudioToolbox
import Accelerate
import os
import KnotchCore

/// Real spectrum of the audio output through a Core Audio process tap (macOS 14.4+).
/// Exists only while music is playing and the user has turned it on; audio is never recorded.
nonisolated final class AudioSpectrum: @unchecked Sendable {
    static let bandCount = 6
    private static let size = 1024
    private let levels = OSAllocatedUnfairLock(initialState: [Float](repeating: 0, count: bandCount))
    private let control = DispatchQueue(label: "app.knotch.spectrum.control")
    private let io = DispatchQueue(label: "app.knotch.spectrum.io", qos: .userInteractive)
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var device = AudioObjectID(kAudioObjectUnknown)
    private var proc: AudioDeviceIOProcID?
    // Used only on `io`.
    private var ring = [Float](repeating: 0, count: size)
    private var window = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized, count: size, isHalfWindow: false)
    private let fft = vDSP.FFT(log2n: 10, radix: .radix2, ofType: DSPSplitComplex.self)
    private var filled = 0

    var bands: [Float] { levels.withLock { $0 } }

    func start(completion: @escaping @Sendable (Bool) -> Void) {
        control.async { [self] in
            if proc != nil { completion(true); return }
            let ok = open()
            if !ok { close() }
            completion(ok)
        }
    }

    func stop() {
        control.async { [self] in close(); levels.withLock { $0 = [Float](repeating: 0, count: Self.bandCount) } }
    }

    private func open() -> Bool {
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        description.isPrivate = true
        description.muteBehavior = .unmuted
        guard AudioHardwareCreateProcessTap(description, &tap) == noErr else { return false }
        let settings: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Knotch Spectrum",
            kAudioAggregateDeviceUIDKey: "app.knotch.spectrum.\(UUID().uuidString)",
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString]],
        ]
        guard AudioHardwareCreateAggregateDevice(settings as CFDictionary, &device) == noErr else { return false }
        let status = AudioDeviceCreateIOProcIDWithBlock(&proc, device, io) { [weak self] _, input, _, _, _ in
            self?.process(input)
        }
        guard status == noErr, let proc else { return false }
        return AudioDeviceStart(device, proc) == noErr
    }

    private func close() {
        if let proc { AudioDeviceStop(device, proc); AudioDeviceDestroyIOProcID(device, proc) }
        proc = nil
        if device != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(device); device = AudioObjectID(kAudioObjectUnknown) }
        if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap); tap = AudioObjectID(kAudioObjectUnknown) }
    }

    private func process(_ list: UnsafePointer<AudioBufferList>) {
        let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: list))
        guard let first = buffers.first, let raw = first.mData else { return }
        let channels = max(1, Int(first.mNumberChannels))
        let frames = Int(first.mDataByteSize) / MemoryLayout<Float>.size / channels
        let samples = raw.assumingMemoryBound(to: Float.self)
        for i in 0..<frames {
            ring[filled] = samples[i * channels]
            filled += 1
            if filled == Self.size { analyze(); filled = 0 }
        }
    }

    private func analyze() {
        guard let fft else { return }
        let half = Self.size / 2
        let windowed = vDSP.multiply(ring, window)
        var real = [Float](repeating: 0, count: half), imaginary = real, magnitude = real
        real.withUnsafeMutableBufferPointer { r in
            imaginary.withUnsafeMutableBufferPointer { i in
                var split = DSPSplitComplex(realp: r.baseAddress!, imagp: i.baseAddress!)
                windowed.withUnsafeBytes { vDSP_ctoz($0.bindMemory(to: DSPComplex.self).baseAddress!, 2, &split, 1, vDSP_Length(half)) }
                fft.forward(input: split, output: &split)
                vDSP.absolute(split, result: &magnitude)
            }
        }
        // Logarithmic bands from ~60 Hz to ~12 kHz.
        let edges = [1, 4, 9, 20, 48, 110, 260]
        var next = [Float](repeating: 0, count: Self.bandCount)
        for b in 0..<Self.bandCount {
            let mean = vDSP.mean(magnitude[edges[b]..<edges[b + 1]]) / Float(half)
            let decibels = 20 * log10(max(mean, 1e-7)) + Float(b) * 3.5
            next[b] = min(1, max(0, (decibels + 66) / 48))
        }
        let result = next
        levels.withLock { old in
            for i in result.indices { old[i] = result[i] > old[i] ? old[i] * 0.3 + result[i] * 0.7 : old[i] * 0.8 + result[i] * 0.2 }
        }
    }
}
