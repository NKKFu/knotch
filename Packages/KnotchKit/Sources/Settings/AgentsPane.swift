import SwiftUI
import AppKit
import KnotchCore
import WidgetSystem
import AgentManager
import Integrations

struct AgentsPane: View {
    let model: SettingsModel
    @State private var consent: AgentProvider?
    @State private var problem: String?

    var body: some View {
        let _ = model.hub.revision
        Form {
            if let error = model.hub.serverError { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
            Section {
                ForEach(model.hub.adapters, id: \.provider) { adapter in
                    AdapterRow(model: model, adapter: adapter) { consent = adapter.provider } remove: { attempt { try model.hub.uninstall(adapter.provider) } }
                }
            } header: { Text("Tools") } footer: {
                Text("Knotch never changes an agent's configuration without your confirmation, does not read credentials and approves nothing on its own.").foregroundStyle(.secondary)
            }
            Section("Tracking") {
                Toggle("Detect sessions without any setup", isOn: model.bind(\.agentPassive))
                Toggle("Check usage limits when the tab opens", isOn: model.bind(\.agentUsage))
                Picker("Limits show", selection: model.bind(\.agentUsageRemaining)) { Text("What is left").tag(true); Text("What I have used").tag(false) }
                    .disabled(!model.prefs.agentUsage)
                Note("Reads the local logs of Claude Code and Codex: state, folder and limits. Conversation text is discarded.")
                Toggle("Show agents beside the notch", isOn: model.bind(\.agentCompact))
                Toggle("Show commands and files in use", isOn: model.bind(\.agentShowCommands))
                Picker("Keep history for", selection: model.bind(\.agentHistoryDays)) { Text("1 day").tag(1); Text("7 days").tag(7); Text("14 days").tag(14); Text("30 days").tag(30) }
                Button("Clear history") { model.hub.store.clearHistory() }.disabled(model.hub.store.history.isEmpty)
            }
            Section("Notices") {
                Toggle("When a task finishes", isOn: model.bind(\.agentNotifyDone))
                ValueSlider("Only if it took longer than", value: model.bind(\.agentMinimumDuration), in: 0...120, step: 5) { "\(Int($0)) s" }.disabled(!model.prefs.agentNotifyDone)
                Toggle("When an agent is waiting for me", isOn: model.bind(\.agentNotifyWaiting))
                Toggle("When an error happens", isOn: model.bind(\.agentNotifyError))
                Note("Sounds are in Notifications.")
            }
            Section("Permissions") {
                Toggle("Answer permission requests from Knotch", isOn: model.bind(\.agentApprovals))
                ValueSlider("Wait for my answer for", value: model.bind(\.agentApprovalTimeout), in: 15...300, step: 15) { "\(Int($0)) s" }.disabled(!model.prefs.agentApprovals)
                Note("Available in Claude Code, Codex and OpenCode, with the hooks connected. If you do not answer in that time, the question appears in the tool as usual.")
            }
        }
        .sheet(item: $consent) { provider in
            if let adapter = model.hub.adapter(provider) {
                ConsentSheet(adapter: adapter) { attempt { try model.hub.install(provider) } }
            }
        }
        .alert("Could not finish", isPresented: Binding { problem != nil } set: { if !$0 { problem = nil } }) {} message: { Text(problem ?? "") }
    }
    private func attempt(_ action: () throws -> Void) { do { try action() } catch { problem = error.localizedDescription } }
}

private struct AdapterRow: View {
    let model: SettingsModel, adapter: any AgentAdapter
    let connect: () -> Void, remove: () -> Void
    var body: some View {
        let state = adapter.installState, enabled = model.prefs.agentProviders.contains(adapter.provider.rawValue)
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 10) {
                AgentIconView(adapter.provider, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text(adapter.provider.title).fontWeight(.medium)
                    Text(label(state)).font(.callout).foregroundStyle(color(state))
                }
                Spacer()
                switch state {
                case .notInstalled: Button("Connect…", action: connect).disabled(!enabled)
                case .outdated: Button("Update…", action: connect); Button("Disconnect", action: remove)
                case .installed: Button("Disconnect", action: remove)
                case .toolMissing, .blocked: EmptyView()
                }
                Toggle(adapter.provider.title, isOn: model.contains(\.agentProviders, adapter.provider.rawValue)).labelsHidden().toggleStyle(.switch).controlSize(.small).disabled(state == .toolMissing)
            }
            if state != .toolMissing {
                HStack(spacing: 12) {
                    feature("Activity", adapter.capabilities.liveActivity); feature("Waiting", adapter.capabilities.waiting)
                    feature("Approval", adapter.capabilities.approvals); feature("Usage", adapter.capabilities.usage)
                }
                Note(adapter.capabilities.note)
            }
        }
        .padding(.vertical, 3)
    }
    private func feature(_ name: String, _ on: Bool) -> some View {
        Label(name, systemImage: on ? "checkmark" : "minus").font(.callout).foregroundStyle(on ? .primary : .tertiary).accessibilityLabel("\(name): \(on ? "available" : "unavailable")")
    }
    private func label(_ s: InstallState) -> String {
        switch s {
        case .toolMissing: "Not found on this Mac"
        case .notInstalled: model.prefs.agentPassive && ![.cursor, .gemini].contains(adapter.provider) ? "Tracking through local logs" : "Hooks not connected"
        case .installed: "Connected"
        case .outdated: "Hooks from another version of Knotch"
        case .blocked(let why): why
        }
    }
    private func color(_ s: InstallState) -> Color { switch s { case .installed: .green; case .outdated, .blocked: .orange; default: .secondary } }
}

/// Shows exactly what will be written before any change.
private struct ConsentSheet: View {
    let adapter: any AgentAdapter, confirm: () -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let plan = adapter.plan()
        VStack(alignment: .leading, spacing: 12) {
            Text("Connect \(adapter.provider.title)").font(.title2.bold())
            Text("Knotch will add the content below to \((plan.file.path as NSString).abbreviatingWithTildeInPath). What is already in the file stays the same, and a copy of it is saved first.")
                .fixedSize(horizontal: false, vertical: true)
            ScrollView { Text(plan.addition).font(.system(size: 11, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(10) }
                .frame(height: 250).background(RoundedRectangle(cornerRadius: 8).fill(.quaternary.opacity(0.5)))
            if let note = plan.afterNote { Label(note, systemImage: "info.circle").font(.callout).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Connect") { dismiss(); confirm() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(20).frame(width: 580)
    }
}
