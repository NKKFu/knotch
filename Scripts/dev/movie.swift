import AppKit
import AVFoundation
// Turns the frames from `ctl record` into a video and a strip. Usage: movie <folder> <out.mp4> <strip.png> t1 t2 …(ms)
let a = CommandLine.arguments, folder = URL(filePath: a[1])
let frames = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "png" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    .map { url -> (Int, Int, Int, URL) in let p = url.deletingPathExtension().lastPathComponent.split(separator: "_").map { Int($0)! }; return (p[0], p[1], p[2], url) }
let W = 1720, H = 620, screenWidth = 1728
func render(_ f: (Int, Int, Int, URL), into c: CGContext) {
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    let g = CGGradient(colorsSpace: space, colors: [CGColor(srgbRed: 0.16, green: 0.25, blue: 0.45, alpha: 1), CGColor(srgbRed: 0.36, green: 0.52, blue: 0.75, alpha: 1), CGColor(srgbRed: 0.86, green: 0.64, blue: 0.55, alpha: 1)] as CFArray, locations: [0, 0.5, 1])!
    c.drawLinearGradient(g, start: CGPoint(x: 0, y: H), end: CGPoint(x: W, y: 0), options: [])
    c.setFillColor(CGColor(gray: 0, alpha: 0.22)); c.fill(CGRect(x: 0, y: H - 66, width: W, height: 66))
    guard let s = CGImageSourceCreateWithURL(f.3 as CFURL, nil), let i = CGImageSourceCreateImageAtIndex(s, 0, nil) else { return }
    let x = (f.1 - (screenWidth - W / 2) / 2) * 2
    c.draw(i, in: CGRect(x: x, y: H - i.height, width: i.width, height: i.height))
}
let times = a.dropFirst(4).compactMap { Int($0) }, columns = 4, rows = (times.count + 3) / 4
let strip = CGContext(data: nil, width: columns * W / 2, height: rows * H / 2, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
for (n, t) in times.enumerated() {
    guard let f = frames.last(where: { $0.0 <= t }) else { continue }
    strip.saveGState(); strip.translateBy(x: CGFloat(n % columns * W / 2), y: CGFloat((rows - 1 - n / columns) * H / 2)); strip.scaleBy(x: 0.5, y: 0.5); strip.clip(to: CGRect(x: 0, y: 0, width: W - 4, height: H - 4))
    render(f, into: strip); strip.restoreGState()
}
try NSBitmapImageRep(cgImage: strip.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(filePath: a[3]))
let out = URL(filePath: a[2]); try? FileManager.default.removeItem(at: out)
let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
for f in frames {
    while !input.isReadyForMoreMediaData { usleep(1000) }
    var b: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &b); CVPixelBufferLockBaseAddress(b!, [])
    let c = CGContext(data: CVPixelBufferGetBaseAddress(b!), width: W, height: H, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(b!), space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    render(f, into: c); CVPixelBufferUnlockBaseAddress(b!, []); adaptor.append(b!, withPresentationTime: CMTime(value: CMTimeValue(f.0), timescale: 1000))
}
input.markAsFinished(); let sem = DispatchSemaphore(value: 0); writer.finishWriting { sem.signal() }; sem.wait()
