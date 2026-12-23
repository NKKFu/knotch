// Reads the next events and reminders for the Calendar tab as JSON, then exits.
// Arguments: "reminders" includes them; "quiet" never asks for a permission; "complete <id>" marks a reminder done.
import EventKit
import AppKit

func finish(_ status: String, _ events: [[String: Any]] = [], _ reminders: [[String: Any]] = []) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: ["status": status, "events": events, "reminders": reminders])
    FileHandle.standardOutput.write(data)
    exit(0)
}

let store = EKEventStore()
let arguments = Array(CommandLine.arguments.dropFirst())
let quiet = arguments.contains("quiet")
let wantsReminders = arguments.contains("reminders")

if arguments.first == "complete", arguments.count > 1 {
    guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess,
          let item = store.calendarItem(withIdentifier: arguments[1]) as? EKReminder else { exit(1) }
    item.isCompleted = true
    do { try store.save(item, commit: true); exit(0) } catch { exit(1) }
}

func readEvents() -> [[String: Any]] {
    let now = Date()
    let until = Calendar.current.date(byAdding: .day, value: 2, to: Calendar.current.startOfDay(for: now))!
    let found = store.events(matching: store.predicateForEvents(withStart: now, end: until, calendars: nil))
        .filter { $0.status != .canceled }.sorted { $0.startDate < $1.startDate }.prefix(20)
    let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    let meetings = ["zoom.us", "meet.google.com", "teams.microsoft.com", "teams.live.com", "webex.com", "facetime.apple.com"]
    return found.map { event in
        var item: [String: Any] = [
            "title": event.title ?? "", "start": event.startDate.timeIntervalSince1970 * 1000,
            "end": event.endDate.timeIntervalSince1970 * 1000, "allDay": event.isAllDay, "color": "#7C9CFF",
        ]
        if let c = event.calendar.color.usingColorSpace(.sRGB) {
            item["color"] = String(format: "#%02X%02X%02X", Int(c.redComponent * 255), Int(c.greenComponent * 255), Int(c.blueComponent * 255))
        }
        let text = [event.url?.absoluteString, event.location, event.notes].compactMap { $0 }.joined(separator: " ")
        let link = detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap(\.url)
            .first { url in url.scheme == "https" && meetings.contains { url.host() == $0 || url.host()?.hasSuffix("." + $0) == true } }
        if let link { item["link"] = link.absoluteString }
        return item
    }
}

/// Unfinished reminders due until the end of today.
func reminders(_ events: [[String: Any]]) {
    let end = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date()))
    store.fetchReminders(matching: store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: end, calendars: nil)) { found in
        let list = (found ?? []).sorted { ($0.dueDateComponents?.date ?? .distantFuture) < ($1.dueDateComponents?.date ?? .distantFuture) }.prefix(12)
        finish("ready", events, list.map { reminder in
            var item: [String: Any] = ["id": reminder.calendarItemIdentifier, "title": reminder.title ?? ""]
            if let due = reminder.dueDateComponents?.date { item["due"] = due.timeIntervalSince1970 * 1000 }
            return item
        })
    }
}

func answer(_ granted: Bool) {
    guard granted else { finish("denied") }
    let events = readEvents()
    guard wantsReminders else { finish("ready", events) }
    if EKEventStore.authorizationStatus(for: .reminder) == .fullAccess { reminders(events) }
    else if quiet { finish("ready", events) }
    else { store.requestFullAccessToReminders { granted, _ in if granted { store.reset(); reminders(events) } else { finish("ready", events) } } }
}

if quiet {
    let status = EKEventStore.authorizationStatus(for: .event)
    if status == .notDetermined { finish("loading") }
    answer(status == .fullAccess)
} else {
    store.requestFullAccessToEvents { granted, _ in answer(granted) }
}
RunLoop.main.run()
