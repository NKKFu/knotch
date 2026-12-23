import SwiftUI
import AppKit
import KnotchCore
import WidgetSystem

@Observable
public final class AgentsWidget: NotchWidget {
    public var showHistory = false
    public let id = WidgetID.agents
    public let store: AgentStore
    /// Finished but not seen yet: they stay beside the working ones until you open the tab, or for 10 minutes.
    private var unseen: Set<String> = []
    @ObservationIgnored private var unseenTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored public var openTool: ((AgentProvider) -> Void)?
    @ObservationIgnored public var focus: ((AgentSession) -> Void)?
    @ObservationIgnored public var openSettings: (() -> Void)?
    @ObservationIgnored public var onVisible: ((Bool) -> Void)?
    @ObservationIgnored public var refreshUsage: (() -> Void)?
    public var isFetchingUsage: () -> Bool = { false }
    @ObservationIgnored public var onEnabled: ((Bool) -> Void)?
    @ObservationIgnored public var playSound: ((String) -> Void)?
    private let state: NotchState, prefs: Preferences

    public init(state: NotchState, prefs: Preferences, store: AgentStore) {
        self.state = state; self.prefs = prefs; self.store = store
        store.onTransition = { [weak self] in self?.transition($0, from: $1) }
        store.onRequest = { [weak self] in self?.requested($0) }
    }

    public func setEnabled(_ enabled: Bool) { onEnabled?(enabled) }
    public func setVisible(_ visible: Bool) {
        if visible { store.sweepNow() } else { forget(unseen) } // seen: they leave the sides when the panel closes
        onVisible?(visible)
    }

    public func open(_ provider: AgentProvider) {
        openTool?(provider)
        state.collapse()
    }
    public func open(_ session: AgentSession) {
        focus?(session)
        state.collapse()
    }
    /// Global shortcut: goes straight to whoever is waiting for an answer.
    public func focusWaiting() {
        if !store.pending.isEmpty { state.expand(.agents); return }
        if let session = store.active.first(where: { $0.status == .waiting }) { open(session) }
    }

    private func transition(_ session: AgentSession, from old: AgentStatus) {
        let where_ = [session.project, session.title].compactMap { $0 }.joined(separator: " · ")
        switch session.status {
        case .waiting:
            guard prefs.agentNotifyWaiting else { return }
            // Requests that can be approved arrive through `requested`, with their full content.
            guard !store.pending.contains(where: { $0.request.sessionID == session.sessionID }) else { return }
            notify(session, "\(session.provider.title) is waiting for you", session.activity ?? where_, prefs.soundWaiting, seconds: 6)
        case .done:
            keep(session)
            guard old.isActive, prefs.agentNotifyDone, (session.elapsed() ?? 0) >= prefs.agentMinimumDuration else { return }
            notify(session, "\(session.provider.title) finished", "\(where_) · \(Format.elapsed(session.elapsed() ?? 0))", prefs.soundDone, seconds: 4)
        case .error:
            keep(session)
            guard prefs.agentNotifyError else { return }
            notify(session, "\(session.provider.title) hit an error", [session.project, session.activity].compactMap { $0 }.joined(separator: " · "),
                   prefs.soundError, seconds: 7)
        default:
            forget([session.id])
            if old == .waiting { state.dismissNotice(key: "agent-" + session.id) }
        }
    }

    private func requested(_ request: PermissionRequest) {
        guard let session = store.sessions[request.provider.rawValue + ":" + request.sessionID], prefs.agentNotifyWaiting else { return }
        notify(session, "\(request.provider.title) asks for permission", "\(request.tool): \(request.detail.prefix(120))", prefs.soundWaiting, seconds: 9, showCard: true)
    }

    private func notify(_ session: AgentSession, _ title: String, _ detail: String, _ sound: String, seconds: Double, showCard: Bool = false) {
        if prefs.soundsEnabled { playSound?(sound) }
        guard !(state.inputs.expanded && state.selection == .agents) else { return }
        state.post(NotchNotice(key: "agent-" + session.id, style: .banner, symbol: session.status.symbol, tint: session.status.color,
                               title: title, detail: detail, duration: seconds, widget: .agents) { [weak self] in
            guard let self else { return }
            if showCard { self.state.expand(.agents) } else { self.open(session) }
        })
    }

    private func keep(_ session: AgentSession) {
        unseen.insert(session.id)
        unseenTasks[session.id]?.cancel()
        unseenTasks[session.id] = Task { try? await Task.sleep(for: .seconds(600)); if !Task.isCancelled { forget([session.id]) } }
    }
    private func forget(_ ids: Set<String>) {
        for id in ids { unseenTasks.removeValue(forKey: id)?.cancel() }
        if !unseen.isDisjoint(with: ids) { unseen.subtract(ids) }
    }

    /// The sides fit more; the strip below the notch has a fixed width.
    var maximumIcons: Int { prefs.activityPlacement == .below ? 4 : 8 }
    /// Sessions on the sides: whoever needs you or is working comes first; the on-screen order is fixed,
    /// so each icon changes state without moving.
    var strip: [AgentSession] {
        relevant.prefix(maximumIcons).sorted { $0.id < $1.id }
    }
    private var relevant: [AgentSession] {
        // Whoever is waiting for you or has finished must not hide behind "+N".
        let all = store.ordered.filter { $0.status.isActive || unseen.contains($0.id) }
        let news = all.filter { $0.status == .waiting || !$0.status.isActive }
        return news + all.filter { $0.status != .waiting && $0.status.isActive }
    }

    public var compactItem: CompactItem? {
        guard prefs.agentCompact else { return nil }
        let active = store.active, shown = strip
        guard let lead = active.first ?? shown.first else { return nil }
        let waiting = active.filter { $0.status == .waiting }.count
        let finished = store.sessions.values.filter { unseen.contains($0.id) && !$0.status.isActive }.count
        let hidden = relevant.count - shown.count
        let icons = CGFloat(shown.count) * 22 + CGFloat(shown.count - 1) * 5 + (hidden > 0 ? 26 : 0)
        return CompactItem(id: .agents, kind: .live, priority: waiting > 0 ? 100 : active.isEmpty ? 45 : 60, wingWidth: max(62, icons + 18),
                           leading: HStack(spacing: 5) {
                               ForEach(shown) { StatusOrb($0.status, provider: $0.provider, size: 22) }
                               if hidden > 0 { Text("+\(hidden)").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.secondary).fixedSize() }
                           },
                           trailing: CompactTrailing(session: lead, active: active.count, waiting: waiting, finished: finished),
                           minimal: StatusOrb(lead.status, provider: lead.provider, size: 20))
    }

    /// Tool cards do not take space from sessions: the panel grows to fit up to three.
    public var extraHeight: Double {
        guard !showHistory, store.pending.isEmpty, !store.tools.isEmpty else { return 0 }
        return switch store.sessions.count { case 0, 1: 0; case 2: 22; default: 70 }
    }
    public func makeView() -> AnyView { AnyView(AgentsView(widget: self, store: store, prefs: prefs)) }
}

extension AgentStatus {
    var symbol: String {
        switch self {
        case .waiting: "hand.raised.fill"
        case .done: "checkmark"
        case .error: "exclamationmark"
        default: "sparkles"
        }
    }
}

private struct CompactTrailing: View {
    let session: AgentSession, active: Int, waiting: Int, finished: Int
    var body: some View {
        Group {
            if waiting > 0 {
                Text(waiting == 1 ? "Your turn" : "\(waiting) waiting").foregroundStyle(Theme.yellow)
            } else if active == 0, finished <= 1, session.status == .done {
                Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.green)
            } else if active == 0, finished <= 1, session.status == .error {
                Image(systemName: "exclamationmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.red)
            } else if finished > 0 {
                // Some finished, others are still going.
                HStack(spacing: 3) {
                    Image(systemName: "checkmark").font(.system(size: 9, weight: .heavy))
                    Text("\(finished) of \(active + finished)")
                }.foregroundStyle(Theme.green)
            } else if active > 1 {
                Text("\(active) active").foregroundStyle(session.status.color)
            } else if let start = session.turnStartedAt {
                ElapsedText(start: start).foregroundStyle(session.status.color)
            }
        }
        .font(.system(size: 11.5, weight: .semibold)).monospacedDigit().lineLimit(1).fixedSize()
    }
}

struct ElapsedText: View {
    let start: Date
    var body: some View {
        TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: 0), by: 1)) { Text(Format.clock($0.date.timeIntervalSince(start))) }
    }
}

struct AgentsView: View {
    let widget: AgentsWidget, store: AgentStore, prefs: Preferences
    private var showHistory: Bool { widget.showHistory }

    var body: some View {
        VStack(spacing: 8) {
            header
            if let item = store.pending.first {
                PermissionCard(item: item, more: store.pending.count - 1, store: store)
                    .id(item.id).transition(.opacity.combined(with: .scale(scale: 0.97)))
            } else if showHistory { history } else {
                if !store.tools.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(store.tools) { tool in ToolCard(tool: tool, windows: store.usage[tool.provider] ?? [], note: store.usageNotes[tool.provider] ?? [], remaining: prefs.agentUsageRemaining) { widget.open(tool.provider) } }
                    }
                }
                sessions
            }
        }
        .animation(.smooth(duration: 0.25), value: store.pending.first?.id)
        .animation(.smooth(duration: 0.2), value: showHistory)
    }

    private var header: some View {
        HStack(spacing: 10) {
            HStack(spacing: 2) {
                segment("Sessions", on: !showHistory) { widget.showHistory = false }
                segment("History", on: showHistory) { widget.showHistory = true }
            }
            Spacer()
            if prefs.agentUsage {
                if widget.isFetchingUsage() { ProgressView().controlSize(.mini) }
                else { IconButton("arrow.clockwise", help: "Refresh limits", size: 10, tint: Theme.tertiary) { widget.refreshUsage?() } }
            }
        }
        .frame(height: 22)
    }

    private func segment(_ title: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(.plain)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(on ? Theme.primary : Theme.tertiary)
            .padding(.horizontal, 9).frame(height: 21)
            .background(Capsule().fill(on ? Theme.fillStrong : .clear))
    }

    @ViewBuilder private var sessions: some View {
        let list = store.ordered
        if list.isEmpty {
            EmptyHint("sparkles", "No agents running", "Claude Code and Codex sessions show up here on their own. Connect the hooks to see every step.",
                      button: PillButton("Connect agents", symbol: "link") { widget.openSettings?() })
        } else {
            ScrollView {
                LazyVStack(spacing: 4) {
                    ForEach(list) { session in
                        SessionRow(session: session, showActivity: prefs.agentShowCommands) { widget.open(session) } remove: { store.remove(session) }
                    }
                }
            }
            .scrollIndicators(.never)
        }
    }

    @ViewBuilder private var history: some View {
        if store.history.isEmpty {
            EmptyHint("clock.arrow.circlepath", "No history yet", "Finished tasks are kept on this Mac only.")
        } else {
            ScrollView {
                LazyVStack(spacing: 3) {
                    ForEach(store.history) { entry in
                        HStack(spacing: 9) {
                            AgentIconView(entry.provider, size: 16)
                            Circle().fill(entry.outcome.color).frame(width: 6, height: 6)
                            Text(entry.project).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                            Text(entry.message ?? entry.provider.title).font(.system(size: 11.5)).foregroundStyle(Theme.secondary).lineLimit(1)
                            Spacer()
                            Text(Format.elapsed(entry.endedAt.timeIntervalSince(entry.startedAt))).foregroundStyle(Theme.secondary)
                            Text(entry.endedAt, format: Calendar.current.isDateInToday(entry.endedAt) ? .dateTime.hour().minute() : .dateTime.day().month().hour().minute())
                                .foregroundStyle(Theme.tertiary)
                        }
                        .font(.system(size: 11.5)).monospacedDigit().padding(.horizontal, 10).frame(height: 27)
                    }
                }
            }
            .scrollIndicators(.never)
        }
    }
}

/// A tool: whether it is open and how much of the plan is used.
private struct ToolCard: View {
    let tool: AgentStore.Tool, windows: [UsageWindow], note: [String], remaining: Bool, open: () -> Void
    @State private var hovering = false

    /// One line per window; when there are model families, the most used one counts.
    private var lines: [UsageWindow] {
        let valid = windows.filter { ($0.resetsAt ?? .distantFuture) > .now }
        return Dictionary(grouping: valid, by: \.label).values.compactMap { $0.max { $0.usedPercent < $1.usedPercent } }
            .sorted { $0.label < $1.label }.prefix(2).map { $0 }
    }
    var body: some View {
        Button(action: open) { card }.buttonStyle(PressStyle()).onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
            .accessibilityHint("Opens \(tool.provider.title)")
    }
    private var card: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                AgentIconView(tool.provider, size: 15).opacity(tool.isRunning ? 1 : 0.45)
                Text(tool.provider.title).font(.system(size: 11, weight: .semibold)).lineLimit(1)
                    .foregroundStyle(tool.isRunning ? Theme.primary : Theme.secondary)
                Spacer(minLength: 0)
                if hovering { Image(systemName: "arrow.up.forward").font(.system(size: 8, weight: .bold)) }
                else if tool.isRunning { Circle().fill(Theme.green).frame(width: 5, height: 5) }
            }
            ForEach(lines) { line in
                HStack(spacing: 5) {
                    Text(line.label == "Weekly" ? "7 d" : line.label.replacingOccurrences(of: " hours", with: " h")).frame(width: 20, alignment: .leading)
                    LevelBar(Double(line.percent(remaining: remaining)) / 100, tint: tint(line.usedPercent))
                    TimelineView(.periodic(from: .now, by: 30)) { clock in
                        Text(line.untilReset(from: clock.date) ?? "").lineLimit(1).fixedSize().frame(width: 42, alignment: .trailing)
                    }
                    Text("\(line.percent(remaining: remaining))%").foregroundStyle(Theme.primary).lineLimit(1).fixedSize().frame(width: 28, alignment: .trailing)
                }
            }
            if lines.isEmpty { ForEach(note.isEmpty ? [tool.isRunning ? "Open" : "Closed"] : note, id: \.self) { Text($0).lineLimit(1) } }
            Spacer(minLength: 0)
        }
        .font(.system(size: 10, weight: .medium)).monospacedDigit().foregroundStyle(Theme.secondary)
        .padding(.horizontal, 9).padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading).frame(height: 58, alignment: .top)
        .background(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(hovering ? Theme.fillStrong : Theme.fill))
        .contentShape(Rectangle())
        .help(windows.isEmpty ? tool.provider.title : windows.map { w in
            [w.group, w.label].compactMap { $0 }.joined(separator: " · ") + ": \(w.percent(remaining: true))% left, \(w.percent(remaining: false))% used"
                + (w.resetsAt.map { ", resets \($0.formatted(date: .abbreviated, time: .shortened))" } ?? "")
        }.joined(separator: "\n") + "\nClick to open")
        .accessibilityElement(children: .combine)
    }
    private func tint(_ used: Double) -> Color { used >= 90 ? Theme.red : used >= 70 ? Theme.yellow : Theme.green }
}

private struct SessionRow: View {
    let session: AgentSession, showActivity: Bool
    let open: () -> Void, remove: () -> Void
    @State private var hovering = false

    private var subtitle: String {
        if let activity = session.activity, showActivity || session.status == .error || session.status == .waiting { return activity }
        if session.status.isActive { return session.status.title }
        return session.displayPath ?? session.provider.title
    }

    var body: some View {
        Button(action: open) {
            HStack(spacing: 11) {
                StatusOrb(session.status, provider: session.provider, size: 30)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(session.title ?? session.project).font(.system(size: 13, weight: .semibold)).lineLimit(1).layoutPriority(1)
                        if session.title != nil { Text(session.project).font(.system(size: 12)).foregroundStyle(Theme.secondary).lineLimit(1) }
                    }
                    Text(subtitle).font(.system(size: 11.5)).lineLimit(1).truncationMode(.middle)
                        .foregroundStyle(session.status == .waiting || session.status == .error ? session.status.color : Theme.secondary)
                }
                Spacer(minLength: 8)
                if hovering {
                    if !session.status.isActive { IconButton("xmark", help: "Remove from the list", size: 9, tint: Theme.secondary, action: remove) }
                    Image(systemName: "arrow.up.forward").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.secondary)
                } else {
                    VStack(alignment: .trailing, spacing: 1) {
                        Group {
                            if session.status.isActive, let start = session.turnStartedAt { ElapsedText(start: start) }
                            else { Text(session.status.title) }
                        }
                        .font(.system(size: 11.5, weight: .semibold)).foregroundStyle(session.status == .idle ? Theme.tertiary : session.status.color)
                        if let context = session.contextPercent {
                            Text("context \(Int(context.rounded()))%").font(.system(size: 10.5)).foregroundStyle(Theme.tertiary)
                        }
                    }
                    .monospacedDigit()
                }
            }
            .padding(.horizontal, 10).frame(height: 44)
            .background(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(.white.opacity(hovering ? 0.12 : 0.06)))
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
        .help("\(session.provider.title)\n\(session.displayPath ?? "")\nClick to open the window")
        .accessibilityElement(children: .combine)
    }
}

/// Permission request. Shows the whole command; nothing is approved without a click.
private struct PermissionCard: View {
    let item: AgentStore.Pending, more: Int, store: AgentStore
    var body: some View {
        let r = item.request
        let session = store.sessions[r.provider.rawValue + ":" + r.sessionID]
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                StatusOrb(.waiting, provider: r.provider, size: 24)
                Text("\(r.tool) in \(session?.project ?? r.provider.title)").font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                if let reason = r.reason { Text(reason).font(.system(size: 11.5)).foregroundStyle(Theme.secondary).lineLimit(1) }
                Spacer()
                if more > 0 { Text("+\(more) queued").font(.system(size: 11, weight: .medium)).foregroundStyle(Theme.yellow) }
                Text(timerInterval: r.receivedAt...max(r.deadline, r.receivedAt.addingTimeInterval(1)), countsDown: true)
                    .font(.system(size: 11)).monospacedDigit().foregroundStyle(Theme.tertiary)
                    .help("After that, the question goes back to \(r.provider.title)")
            }
            ScrollView {
                Text(r.detail).font(.system(size: 11.5, design: .monospaced)).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(9)
            }
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.fill))
            HStack(spacing: 8) {
                PillButton("Answer in \(r.provider.title)") { store.decide(r.id, .defer_) }
                Spacer()
                PillButton("Deny", tint: Theme.red) { store.decide(r.id, .deny) }
                PillButton("Allow once", tint: Theme.green, prominent: true) { store.decide(r.id, .allow) }
            }
        }
    }
}
