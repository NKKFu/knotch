import AppKit
// Draws Knotch's icon. Usage: swift icon.swift <folder.iconset>
let out = URL(filePath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
func color(_ hex: Int, _ a: CGFloat = 1) -> CGColor { CGColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: a) }
func gradient(_ stops: [(CGColor, CGFloat)]) -> CGGradient { CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: stops.map(\.0) as CFArray, locations: stops.map(\.1))! }
func draw(_ px: Int) -> Data {
    let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let s = CGFloat(px) / 1024
    c.scaleBy(x: s, y: s)
    let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
    let body = CGPath(roundedRect: tile, cornerWidth: 186, cornerHeight: 186, transform: nil)
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -12 * s), blur: 28 * s, color: color(0, 0.35)); c.addPath(body); c.setFillColor(color(0x1B2550)); c.fillPath()
    c.restoreGState()
    c.addPath(body); c.clip()
    c.drawLinearGradient(gradient([(color(0x8FA8FF), 0), (color(0x5B5FE8), 0.5), (color(0x2A1E72), 1)]), start: CGPoint(x: 512, y: 924), end: CGPoint(x: 512, y: 100), options: [])
    c.drawRadialGradient(gradient([(color(0xFFB59E, 0.85), 0), (color(0xFF7FB0, 0.3), 0.5), (color(0xFF7FB0, 0), 1)]), startCenter: CGPoint(x: 512, y: 90), startRadius: 0, endCenter: CGPoint(x: 512, y: 90), endRadius: 560, options: [])
    // Silhouette: inverted top curves, the app's signature.
    let l: CGFloat = 252, r: CGFloat = 772, top: CGFloat = 924, bottom: CGFloat = 560, inv: CGFloat = 64, rad: CGFloat = 132
    let p = CGMutablePath()
    p.move(to: CGPoint(x: l - inv, y: top))
    p.addQuadCurve(to: CGPoint(x: l, y: top - inv), control: CGPoint(x: l, y: top))
    p.addLine(to: CGPoint(x: l, y: bottom + rad))
    p.addCurve(to: CGPoint(x: l + rad, y: bottom), control1: CGPoint(x: l, y: bottom + rad * 0.36), control2: CGPoint(x: l + rad * 0.36, y: bottom))
    p.addLine(to: CGPoint(x: r - rad, y: bottom))
    p.addCurve(to: CGPoint(x: r, y: bottom + rad), control1: CGPoint(x: r - rad * 0.36, y: bottom), control2: CGPoint(x: r, y: bottom + rad * 0.36))
    p.addLine(to: CGPoint(x: r, y: top - inv))
    p.addQuadCurve(to: CGPoint(x: r + inv, y: top), control: CGPoint(x: r, y: top))
    p.closeSubpath()
    c.saveGState(); c.setShadow(offset: CGSize(width: 0, height: -18 * s), blur: 50 * s, color: color(0x0B0730, 0.55)); c.addPath(p); c.setFillColor(color(0)); c.fillPath(); c.restoreGState()
    // State orbit and wave.
    let orb = CGPoint(x: 372, y: 706)
    c.setLineWidth(20); c.setLineCap(.round); c.setStrokeColor(color(0x7C9CFF)); c.addArc(center: orb, radius: 52, startAngle: -0.4, endAngle: 3.9, clockwise: false); c.strokePath()
    c.setFillColor(color(0xFFFFFF)); c.fillEllipse(in: CGRect(x: orb.x - 19, y: orb.y - 19, width: 38, height: 38))
    for (i, h) in [46.0, 104, 70, 118, 56].enumerated() {
        let bar = CGRect(x: 548 + CGFloat(i) * 34, y: 706 - h / 2, width: 18, height: h)
        c.addPath(CGPath(roundedRect: bar, cornerWidth: 9, cornerHeight: 9, transform: nil)); c.setFillColor(color(0xFFB59E)); c.fillPath()
    }
    return NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!
}
for size in [16, 32, 128, 256, 512] {
    try draw(size).write(to: out.appending(path: "icon_\(size)x\(size).png"))
    try draw(size * 2).write(to: out.appending(path: "icon_\(size)x\(size)@2x.png"))
}
