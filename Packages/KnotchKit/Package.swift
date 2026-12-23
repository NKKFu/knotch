// swift-tools-version: 6.2
import PackageDescription

/// The whole interface runs on the main actor; heavy work leaves it explicitly through `nonisolated`/`@concurrent`.
let ui: [SwiftSetting] = [.defaultIsolation(MainActor.self), .swiftLanguageMode(.v6)]

func module(_ name: String, _ deps: [Target.Dependency] = [], linker: [LinkerSetting] = []) -> Target {
    .target(name: name, dependencies: deps, swiftSettings: ui, linkerSettings: linker)
}

let modules = [
    "KnotchCore", "AnimationEngine", "NotchWindow", "WidgetSystem", "MediaManager", "AgentManager",
    "Integrations", "SystemMonitor", "FileShelf", "ClipboardManager", "NotificationManager",
    "Productivity", "Settings",
]

let package = Package(
    name: "KnotchKit",
    platforms: [.macOS(.v15)],
    products: [.library(name: "KnotchKit", targets: modules)],
    targets: [
        module("KnotchCore"),
        module("AnimationEngine", ["KnotchCore"]),
        module("WidgetSystem", ["KnotchCore"]),
        module("NotchWindow", ["KnotchCore", "AnimationEngine", "WidgetSystem"]),
        module("MediaManager", ["KnotchCore", "WidgetSystem"]),
        module("AgentManager", ["KnotchCore", "WidgetSystem"]),
        module("Integrations", ["KnotchCore", "AgentManager"]),
        module("SystemMonitor", ["KnotchCore", "WidgetSystem"]),
        module("FileShelf", ["KnotchCore", "WidgetSystem"]),
        module("ClipboardManager", ["KnotchCore", "WidgetSystem"]),
        module("NotificationManager", ["KnotchCore", "WidgetSystem"]),
        module("Productivity", ["KnotchCore", "WidgetSystem"]),
        module("Settings", ["KnotchCore", "WidgetSystem", "NotchWindow", "AgentManager", "Integrations",
                            "ClipboardManager", "NotificationManager", "MediaManager", "SystemMonitor", "Productivity"]),
        .testTarget(name: "KnotchKitTests", dependencies: modules.map { .init(stringLiteral: $0) }, swiftSettings: ui),
    ]
)
