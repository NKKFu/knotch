import SwiftUI
import AppKit

/// Each tool's icon, read from the app installed on this Mac. No logo ships with Knotch;
/// without the app installed, a monogram is shown.
public enum AgentIcon {
    private static var cache: [AgentProvider: CGImage?] = [:]

    private static func bundles(_ provider: AgentProvider) -> [String] {
        switch provider {
        case .claude: ["com.anthropic.claudefordesktop"]
        case .codex: ["com.openai.codex"]
        case .antigravity: ["com.google.antigravity", "com.google.antigravity-ide"]
        case .opencode: ["ai.opencode.desktop"]
        case .cursor: ["com.todesktop.230313mzl4w4u92"]
        case .gemini: []
        }
    }
    public static func image(_ provider: AgentProvider) -> CGImage? {
        if let hit = cache[provider] { return hit }
        let app = bundles(provider).lazy.compactMap { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }.first
        let image = app.flatMap { url -> CGImage? in
            // The OpenAI app uses the ChatGPT icon and keeps the Codex one separately.
            let own = provider == .codex ? NSImage(contentsOf: url.appending(path: "Contents/Resources/icon-codex-dark-color.png")) : nil
            return crop(own ?? NSWorkspace.shared.icon(forFile: url.path))
        }
        cache[provider] = .some(image)
        return image
    }
    /// Trims the standard transparent margin of macOS icons (100 of 1024 points per side).
    private static func crop(_ icon: NSImage) -> CGImage? {
        let side = 128, scale = CGFloat(side) * 1024 / 824
        guard let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        let margin = (scale - CGFloat(side)) / 2
        icon.draw(in: CGRect(x: -margin, y: -margin, width: scale, height: scale))
        return context.makeImage()
    }
}

public struct AgentIconView: View {
    let provider: AgentProvider, size: CGFloat
    public init(_ provider: AgentProvider, size: CGFloat) { self.provider = provider; self.size = size }
    public var body: some View {
        if let image = AgentIcon.image(provider) {
            Image(decorative: image, scale: 1).resizable().interpolation(.high).frame(width: size, height: size)
        } else {
            Text(provider.monogram).font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(.white)
                .frame(width: size, height: size).background(RoundedRectangle(cornerRadius: size * 0.23, style: .continuous).fill(.white.opacity(0.16)))
        }
    }
}
