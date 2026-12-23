import SwiftUI
import AppKit
import EventKit
import KnotchCore
import WidgetSystem

public nonisolated enum MeetingLink {
    /// First known video call link in the event's fields.
    public static func find(in fields: [String?]) -> URL? {
        let pattern = /https:\/\/(?:meet\.google\.com\/[a-z0-9\-?=&_\/]+|[a-z0-9\-.]*zoom\.us\/(?:j|my|w|s)\/[^\s<>"')]+|teams\.(?:microsoft|live)\.com\/[^\s<>"')]+|[a-z0-9\-.]*webex\.com\/[^\s<>"')]+)/.ignoresCase()
        for case let text? in fields { if let match = text.firstMatch(of: pattern) { return URL(string: String(match.output)) } }
        return nil
    }
    public static func service(_ url: URL) -> String {
        let host = url.host() ?? ""
        if host.hasSuffix("google.com") { return "Meet" }
        if host.hasSuffix("zoom.us") { return "Zoom" }
        if host.contains("teams") { return "Teams" }
        return "Webex"
    }
}

@Observable
public final class CalendarWidget: NotchWidget {
    public struct Event: Identifiable, Equatable {
        public let id: String, title: String, start: Date, end: Date, isAllDay: Bool, color: Color, link: URL?
    }
    public struct Reminder: Identifiable, Equatable { public let id: String, title: String, due: Date? }

    public let id = WidgetID.calendar
    public private(set) var events: [Event] = []
    public private(set) var reminders: [Reminder] = []
    public private(set) var access = EKEventStore.authorizationStatus(for: .event)
    public private(set) var reminderAccess = EKEventStore.authorizationStatus(for: .reminder)
    /// Upcoming meeting shown on the sides.
    private var upcoming: Event?
    @ObservationIgnored private var store = EKEventStore()
    @ObservationIgnored private var observer: NSObjectProtocol?
    @ObservationIgnored private var schedule: Task<Void, Never>?
    @ObservationIgnored private var announced: Set<String> = []
    private let state: NotchState, prefs: Preferences

    public init(state: NotchState, prefs: Preferences) { self.state = state; self.prefs = prefs }

    public func setEnabled(_ enabled: Bool) {
        observer.map(NotificationCenter.default.removeObserver); observer = nil
        schedule?.cancel()
        guard enabled else { events = []; reminders = []; upcoming = nil; return }
        observer = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reload() }
        }
        reload()
    }
    public func setVisible(_ visible: Bool) { if visible { reload() } }

    public func requestAccess() {
        if access == .denied || reminderAccess == .denied {
            NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")!)
            return
        }
        Task {
            _ = try? await store.requestFullAccessToEvents()
            if prefs.calendarReminders { _ = try? await store.requestFullAccessToReminders() }
            store = EKEventStore() // the old instance cannot see newly granted data
            reload()
        }
    }

    private func reload() {
        access = EKEventStore.authorizationStatus(for: .event)
        reminderAccess = EKEventStore.authorizationStatus(for: .reminder)
        if access == .fullAccess {
            let end = Calendar.current.date(byAdding: .day, value: 2, to: Calendar.current.startOfDay(for: .now)) ?? .now
            let found = store.events(matching: store.predicateForEvents(withStart: .now, end: end, calendars: nil))
            events = found.filter { $0.status != .canceled }.sorted { $0.startDate < $1.startDate }.prefix(20).map {
                Event(id: ($0.eventIdentifier ?? $0.title ?? "") + "\($0.startDate.timeIntervalSince1970)", title: $0.title ?? "Untitled", start: $0.startDate, end: $0.endDate,
                      isAllDay: $0.isAllDay, color: Color(cgColor: $0.calendar.cgColor), link: MeetingLink.find(in: [$0.url?.absoluteString, $0.location, $0.notes]))
            }
        } else { events = [] }
        if prefs.calendarReminders, reminderAccess == .fullAccess { Task { reminders = await loadReminders() } } else { reminders = [] }
        plan()
    }
    private func loadReminders() async -> [Reminder] {
        let end = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: .now))
        let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: end, calendars: nil)
        return await withCheckedContinuation { continuation in
            store.fetchReminders(matching: predicate) { found in
                let list = (found ?? []).map { ($0.calendarItemIdentifier, $0.title ?? "", $0.dueDateComponents?.date) }
                Task { @MainActor in
                    continuation.resume(returning: list.sorted { ($0.2 ?? .distantFuture) < ($1.2 ?? .distantFuture) }.prefix(12).map { Reminder(id: $0.0, title: $0.1, due: $0.2) })
                }
            }
        }
    }
    public func complete(_ reminder: Reminder) {
        guard let item = store.calendarItem(withIdentifier: reminder.id) as? EKReminder else { return }
        item.isCompleted = true
        do { try store.save(item, commit: true); Haptics.tap(.generic); withAnimation { reminders.removeAll { $0.id == reminder.id } } } catch {
            state.post(NotchNotice(key: "reminder", style: .banner, symbol: "exclamationmark", tint: Theme.red, title: "The reminder was not completed", detail: error.localizedDescription, duration: 4))
        }
    }

    /// A single alarm for the next relevant moment, instead of checking every minute.
    private func plan() {
        schedule?.cancel()
        let lead = Double(prefs.meetingLeadMinutes) * 60, now = Date.now
        let timed = events.filter { !$0.isAllDay }
        upcoming = lead > 0 ? timed.first { $0.start.addingTimeInterval(-lead) <= now && $0.start.addingTimeInterval(120) > now } : nil
        if let upcoming, upcoming.start > now, announced.insert(upcoming.id).inserted {
            let link = upcoming.link
            state.post(NotchNotice(key: "meeting", style: .banner, symbol: link == nil ? "calendar" : "video.fill", tint: Theme.blue, title: upcoming.title,
                                   detail: "Starts at \(upcoming.start.formatted(date: .omitted, time: .shortened))" + (link.map { ". Click to join on \(MeetingLink.service($0))" } ?? ""),
                                   duration: 8, widget: .calendar, action: link.map { url in { NSWorkspace.shared.open(url) } }))
        }
        let instants = timed.flatMap { [$0.start.addingTimeInterval(-lead), $0.start.addingTimeInterval(120), $0.end] } + [Calendar.current.startOfDay(for: now.addingTimeInterval(86400))]
        guard let next = instants.filter({ $0 > now }).min() else { return }
        schedule = Task { [weak self] in
            try? await Task.sleep(for: .seconds(next.timeIntervalSinceNow + 0.5), tolerance: .seconds(2))
            if !Task.isCancelled { self?.reload() }
        }
    }

    public var compactItem: CompactItem? {
        guard let upcoming else { return nil }
        return CompactItem(id: .calendar, kind: .live, priority: 70, wingWidth: 62,
                           leading: Image(systemName: "video.fill").font(.system(size: 12)).foregroundStyle(Theme.blue),
                           trailing: CountdownText(date: upcoming.start),
                           minimal: Image(systemName: "calendar").font(.system(size: 12)).foregroundStyle(Theme.blue))
    }
    public func makeView() -> AnyView { AnyView(CalendarView(widget: self)) }
}

private struct CountdownText: View {
    let date: Date
    var body: some View {
        TimelineView(.periodic(from: date, by: 1)) { t in
            Text(date > t.date ? Format.clock(date.timeIntervalSince(t.date)) : "now").monospacedDigit().foregroundStyle(Theme.blue).fixedSize()
        }
    }
}

struct CalendarView: View {
    let widget: CalendarWidget
    var body: some View {
        if widget.access != .fullAccess {
            EmptyHint("calendar", "Connect your calendar", "Knotch reads events straight from the Calendar app, on this Mac.",
                      button: PillButton(widget.access == .denied ? "Open System Settings" : "Allow access", tint: .white, prominent: true) { widget.requestAccess() })
        } else {
            HStack(alignment: .top, spacing: 16) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(Date.now, format: .dateTime.weekday(.wide)).font(.system(size: 12, weight: .semibold)).foregroundStyle(.tint)
                    Text(Date.now, format: .dateTime.day()).font(.system(size: 40, weight: .semibold)).monospacedDigit()
                    Text(Date.now, format: .dateTime.month(.wide)).font(.system(size: 12)).foregroundStyle(Theme.secondary)
                }
                .frame(width: 104, alignment: .leading)
                if widget.events.isEmpty && widget.reminders.isEmpty {
                    EmptyHint("checkmark.circle", "Nothing scheduled", "You are free until tomorrow.")
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(widget.events) { event in EventRow(event: event) }
                            ForEach(widget.reminders) { r in
                                HStack(spacing: 9) {
                                    IconButton("circle", help: "Complete", size: 13, weight: .regular, tint: Theme.orange) { widget.complete(r) }
                                    Text(r.title).font(.system(size: 12.5, weight: .medium)).lineLimit(1)
                                    Spacer()
                                    if let due = r.due { Text(due, format: .dateTime.day().month()).font(.system(size: 11)).foregroundStyle(due < .now ? Theme.red : Theme.tertiary) }
                                }
                                .frame(height: 30)
                            }
                        }
                    }
                    .scrollIndicators(.never)
                }
            }
        }
    }
}

private struct EventRow: View {
    let event: CalendarWidget.Event
    var body: some View {
        HStack(spacing: 10) {
            Capsule().fill(event.color).frame(width: 3, height: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(event.title).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                Text(when).font(.system(size: 11)).foregroundStyle(Theme.secondary).monospacedDigit()
            }
            Spacer(minLength: 8)
            if let link = event.link { PillButton("Join \(MeetingLink.service(link))", symbol: "video.fill", tint: Theme.blue, prominent: event.start.timeIntervalSinceNow < 600) { NSWorkspace.shared.open(link) } }
        }
        .padding(.horizontal, 8).frame(height: 40)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.fill))
    }
    private var when: String {
        let day = Calendar.current.isDateInToday(event.start) || event.start < .now ? "" : "Tomorrow, "
        if event.isAllDay { return day + "all day" }
        return day + "\(event.start.formatted(date: .omitted, time: .shortened)) – \(event.end.formatted(date: .omitted, time: .shortened))"
    }
}
