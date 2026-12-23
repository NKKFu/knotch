import SwiftUI
import AppKit
import AVFoundation
import EventKit
import Carbon.HIToolbox
import KnotchCore
import WidgetSystem

struct ShortcutsPane: View {
    let model: SettingsModel
    @State private var editing: LauncherItem?
    @State private var zone = ""
    var body: some View {
        Form {
            Section("Global shortcuts") {
                ForEach(HotkeyAction.allCases) { action in
                    LabeledContent {
                        HotkeyField(combo: Binding { model.prefs.hotkeys[action.rawValue] } set: { new in model.prefs.mutate { $0.hotkeys[action.rawValue] = new } })
                    } label: {
                        Text(action.title)
                        if model.hotkeyFailures().contains(action.rawValue) { Text("Already used by another app").foregroundStyle(.orange) }
                    }
                }
            }
            Section {
                ForEach(model.prefs.launchers) { item in
                    LabeledContent {
                        Button("Edit") { editing = item }
                        Button("Remove", role: .destructive) { model.prefs.mutate { $0.launchers.removeAll { $0.id == item.id } } }
                    } label: { Text(item.title); Text("\(item.kind.title): \(item.target)").lineLimit(1) }
                }
                Button("Add shortcut…") { editing = LauncherItem(title: "", kind: .app, target: "") }
            } header: { Text("Shortcuts tab") }
            Section("Time and calendar") {
                Stepper("\(model.prefs.pomodoroWork) minutes of focus", value: model.bind(\.pomodoroWork), in: 5...90, step: 5)
                Stepper("\(model.prefs.pomodoroBreak) minutes of break", value: model.bind(\.pomodoroBreak), in: 1...30)
                Stepper(model.prefs.meetingLeadMinutes == 0 ? "No meeting notices" : "Notify \(model.prefs.meetingLeadMinutes) minutes before a meeting", value: model.bind(\.meetingLeadMinutes), in: 0...30)
                Toggle("Show reminders in the calendar", isOn: model.bind(\.calendarReminders))
            }
            Section {
                ForEach(model.prefs.timeZones, id: \.self) { id in
                    LabeledContent(id.replacingOccurrences(of: "_", with: " ")) { Button("Remove") { model.prefs.mutate { $0.timeZones.removeAll { $0 == id } } } }
                }
                Picker("Add time zone", selection: Binding { zone } set: { id in
                    if !id.isEmpty { model.prefs.mutate { if !$0.timeZones.contains(id) { $0.timeZones.append(id) } } }
                }) {
                    Text("Choose…").tag("")
                    ForEach(TimeZone.knownTimeZoneIdentifiers, id: \.self) { Text($0.replacingOccurrences(of: "_", with: " ")).tag($0) }
                }
                .disabled(model.prefs.timeZones.count >= 5)
            } header: { Text("Clocks") } footer: { Text("Up to five cities.").foregroundStyle(.secondary) }
            Section("Compact terminal") {
                Toggle("Show Terminal tab", isOn: model.contains(\.enabledWidgets, .terminal))
                LabeledContent("Starting folder") { Text(model.prefs.terminalDirectory).foregroundStyle(.secondary); Button("Choose…") { pick(folders: true, apps: false) { model.prefs.terminalDirectory = ($0.path as NSString).abbreviatingWithTildeInPath } } }
            }
        }
        .sheet(item: $editing) { item in
            LauncherEditor(item: item) { saved in model.prefs.mutate { data in
                if let i = data.launchers.firstIndex(where: { $0.id == saved.id }) { data.launchers[i] = saved } else { data.launchers.append(saved) }
            } }
        }
    }
}

private struct LauncherEditor: View {
    @State var item: LauncherItem
    let save: (LauncherItem) -> Void
    @Environment(\.dismiss) private var dismiss
    private var valid: Bool {
        guard !item.title.trimmingCharacters(in: .whitespaces).isEmpty, !item.target.isEmpty else { return false }
        return item.kind != .url || URL(string: item.target)?.scheme != nil
    }
    var body: some View {
        VStack(spacing: 0) {
            Form {
                Picker("Type", selection: $item.kind) { ForEach(LauncherItem.Kind.allCases, id: \.self) { Text($0.title).tag($0) } }.onChange(of: item.kind) { item.target = "" }
                switch item.kind {
                case .app, .folder:
                    LabeledContent("Target") {
                        Text(item.target.isEmpty ? "None" : (item.target as NSString).lastPathComponent).foregroundStyle(.secondary)
                        Button("Choose…") { pick(folders: item.kind == .folder, apps: item.kind == .app) { url in
                            item.target = url.path
                            if item.title.isEmpty { item.title = FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "") }
                        } }
                    }
                case .url: TextField("Link", text: $item.target, prompt: Text("https://"))
                case .shortcut: TextField("Shortcut name", text: $item.target, prompt: Text("Same as in the Shortcuts app"))
                }
                TextField("Name", text: $item.title)
            }
            .formStyle(.grouped)
            HStack { Spacer(); Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction); Button("Save") { save(item); dismiss() }.keyboardShortcut(.defaultAction).disabled(!valid) }.padding([.horizontal, .bottom], 20)
        }
        .frame(width: 440, height: 270)
    }
}

/// Records a key combination.
struct HotkeyField: View {
    @Binding var combo: KeyCombo?
    @State private var monitor: Any?
    var body: some View {
        HStack(spacing: 6) {
            Button(monitor != nil ? "Type the shortcut…" : combo?.label ?? "Set") { monitor == nil ? start() : stop() }.frame(minWidth: 110)
            if combo != nil { Button("Remove shortcut", systemImage: "xmark.circle.fill") { combo = nil }.labelStyle(.iconOnly).buttonStyle(.borderless) }
        }
        .onDisappear(perform: stop)
    }
    private func start() {
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == UInt16(kVK_Escape) { stop(); return nil }
            let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
            // Shift alone, or no modifier, would capture ordinary typing.
            guard !flags.subtracting(.shift).isEmpty else { NSSound.beep(); return nil }
            combo = Self.make(event, flags)
            stop()
            return nil
        }
    }
    private func stop() { if let monitor { NSEvent.removeMonitor(monitor) }; monitor = nil }
    static func make(_ event: NSEvent, _ flags: NSEvent.ModifierFlags) -> KeyCombo {
        var carbon = 0, label = ""
        if flags.contains(.control) { carbon |= controlKey; label += "⌃" }
        if flags.contains(.option) { carbon |= optionKey; label += "⌥" }
        if flags.contains(.shift) { carbon |= shiftKey; label += "⇧" }
        if flags.contains(.command) { carbon |= cmdKey; label += "⌘" }
        let special: [Int: String] = [kVK_Space: "Space", kVK_Return: "↩", kVK_Tab: "⇥", kVK_LeftArrow: "←", kVK_RightArrow: "→", kVK_UpArrow: "↑", kVK_DownArrow: "↓", kVK_Delete: "⌫",
                                      kVK_F1: "F1", kVK_F2: "F2", kVK_F3: "F3", kVK_F4: "F4", kVK_F5: "F5", kVK_F6: "F6", kVK_F7: "F7", kVK_F8: "F8", kVK_F9: "F9", kVK_F10: "F10", kVK_F11: "F11", kVK_F12: "F12"]
        label += special[Int(event.keyCode)] ?? (event.characters(byApplyingModifiers: []) ?? "?").uppercased()
        return KeyCombo(keyCode: UInt32(event.keyCode), modifiers: UInt32(carbon), label: label)
    }
}

struct PrivacyPane: View {
    let model: SettingsModel
    @State private var tick = 0
    var body: some View {
        let _ = tick
        Form {
            Section {
                Note("Knotch has no account, server, telemetry or automatic updates, and makes no internet connections. Everything stays in ~/Library/Application Support/Knotch and ~/.knotch.")
            }
            Section("Permissions") {
                permission("Calendar", EKEventStore.authorizationStatus(for: .event) == .fullAccess, "Events and meetings in the Calendar tab", "Privacy_Calendars")
                permission("Reminders", EKEventStore.authorizationStatus(for: .reminder) == .fullAccess, "Today's reminders in the Calendar tab", "Privacy_Reminders")
                permission("Accessibility", AXIsProcessTrusted(), "Only to replace the volume and brightness indicators", "Privacy_Accessibility")
                LabeledContent { Button("Open") { openPrivacy("Privacy_AudioCapture") } } label: { Text("System audio"); Text("Only for the real music visualizer") }
                LabeledContent { Button("Open") { openPrivacy("Privacy_Bluetooth") } } label: { Text("Bluetooth"); Text("Only to announce other devices") }
                LabeledContent { Button("Open") { openPrivacy("Privacy_Automation") } } label: { Text("Automation"); Text("Only to open the right tab in Terminal or iTerm") }
                Button("Refresh status") { tick += 1 }
            }
            Section("Local data") {
                Button("Show data in Finder") { NSWorkspace.shared.activateFileViewerSelecting([Paths.support]) }
                Button("Clear agent history") { model.hub.store.clearHistory() }.disabled(model.hub.store.history.isEmpty)
            }
        }
    }
    private func permission(_ title: String, _ granted: Bool, _ why: String, _ anchor: String) -> some View {
        LabeledContent {
            Text(granted ? "Allowed" : "Not allowed").foregroundStyle(granted ? .green : .secondary)
            Button("Open") { openPrivacy(anchor) }
        } label: { Text(title); Text(why) }
    }
}

struct AdvancedPane: View {
    let model: SettingsModel
    @State private var confirmReset = false
    @State private var copied = false
    var body: some View {
        Form {
            Section("Diagnostics") {
                Text(model.diagnostics()).font(.system(size: 11, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                Button(copied ? "Copied" : "Copy diagnostics") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(model.diagnostics(), forType: .string); copied = true }
            }
            Section("Automation") {
                Note("Control Knotch from scripts with ~/.knotch/bin/knotch-hook ctl toggle, expand, collapse or status.")
            }
            Section {
                Button("Restore all settings…", role: .destructive) { confirmReset = true }
                    .confirmationDialog("Restore the factory settings?", isPresented: $confirmReset) { Button("Restore", role: .destructive) { model.prefs.reset() } } message: { Text("Shortcuts, time zones and appearance go back to the defaults. Connected hooks, history and files do not change.") }
            }
            Section("About") {
                LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "–")
                Note("Includes mediaremote-adapter, by Jonas van den Berg and contributors, under the BSD 3-Clause license.")
            }
        }
    }
}
