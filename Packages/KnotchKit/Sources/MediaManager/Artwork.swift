import AppKit
import ImageIO

nonisolated struct Artwork: @unchecked Sendable {
    let image: CGImage
    /// Dominant color, adjusted to be readable on black.
    let color: (red: Double, green: Double, blue: Double)

    /// Scales the artwork down and extracts the color. Run it off the main thread.
    static func decode(_ data: Data) -> Artwork? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 320,
                                        kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return Artwork(image: image, color: dominant(image))
    }

    static func dominant(_ image: CGImage) -> (red: Double, green: Double, blue: Double) {
        let side = 32
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let drawn = pixels.withUnsafeMutableBytes { raw -> Bool in
            guard let context = CGContext(data: raw.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        guard drawn else { return (1, 1, 1) }
        // Hue histogram weighted by saturation and brightness: vivid colors beat neutral areas.
        var bins = [(weight: Double, r: Double, g: Double, b: Double)](repeating: (0, 0, 0, 0), count: 24)
        for i in stride(from: 0, to: pixels.count, by: 4) {
            let r = Double(pixels[i]) / 255, g = Double(pixels[i + 1]) / 255, b = Double(pixels[i + 2]) / 255
            let high = max(r, g, b), delta = high - min(r, g, b)
            guard high > 0.12, delta > 0.06 else { continue }
            var hue = high == r ? (g - b) / delta : high == g ? 2 + (b - r) / delta : 4 + (r - g) / delta
            if hue < 0 { hue += 6 }
            let weight = pow(delta / high, 1.4) * high
            let bin = min(23, Int(hue * 4))
            bins[bin].weight += weight; bins[bin].r += r * weight; bins[bin].g += g * weight; bins[bin].b += b * weight
        }
        guard let best = bins.max(by: { $0.weight < $1.weight }), best.weight > 3 else { return (0.92, 0.92, 0.94) }
        var (r, g, b) = (best.r / best.weight, best.g / best.weight, best.b / best.weight)
        let luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
        if luminance < 0.5 {
            let mix = (0.5 - luminance) / (1 - luminance)
            r += (1 - r) * mix; g += (1 - g) * mix; b += (1 - b) * mix
        }
        return (r, g, b)
    }
}
