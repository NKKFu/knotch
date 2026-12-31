# Changelog

## [0.4.17](https://github.com/NKKFu/knotch/releases/tag/v0.4.17) — 2026-12-31

- The time beside a limit bar is always the time until the reset. A yellow time that showed how long the limit would last at your pace used to take its place. That forecast is now only in the card's tooltip.
- Limit bars are green, then yellow when less than 40% is left and red at 20% or less. Your pace no longer changes the color.
- Choose both values in **Settings → AI agents → Tracking**.
- A limit with nothing left shows a dim red bar instead of a gray one.

## [0.4.16](https://github.com/NKKFu/knotch/releases/tag/v0.4.16) — 2026-12-31

- Knotch stays where you let it go. It could show up in another place for one frame when you released it, docked it or grabbed it again.
- Docking is cleaner: the corners stay round until the edge, nothing hangs below the strip, and the landing starts once Knotch arrives.
- When you drag the open panel away, its content fades instead of vanishing at once.
- Dragging and docking need much less graphics work, and moving the pointer near Knotch does less in the background.
- Knotch opens and closes faster. On macOS, it prepares its graphics while you are not using it, so the first openings after an update do not freeze.
- After you leave a full-screen app, clicks beside Knotch work right away, without moving the pointer first.
- Pressing Esc during a drag returns Knotch straight to where it was. **Restore all settings** also brings it back to the top.

## [0.4.15](https://github.com/NKKFu/knotch/releases/tag/v0.4.15) — 2026-12-30

- Knotch does less in the background. On macOS, the Clipboard, System and Calendar tabs no longer start other programs over and over, and agent checks slow down when nothing changes.
- The Mac app is smaller, without the updater that only Windows and Linux use.
- Settings has six panes: General, Tabs & notices, AI agents, Appearance, Keyboard and Updates.
- Limit bars stay readable with many accounts or monthly limits, and limit notices show the reset time first.
- Home has a compact layout for narrow panels. Calendar shows when it is loading, has no access or needs to be connected.
- Clearing the clipboard history asks for a second click and keeps your favorites.
- Text, switches and buttons have more contrast on light, dark and colored notches.
- Cloud conversations stay in the list after sleep or a reconnection, without repeated notices.
- The panel no longer closes under a still pointer when its content shrinks. Dates stay right after a time zone or daylight saving change.

## [0.4.14](https://github.com/NKKFu/knotch/releases/tag/v0.4.14) — 2026-12-30

- A yellow time on a card shows how long a plan limit will last at the current pace, if it runs out before the reset.
- Knotch tells you once when a limit reaches 90% and once when it is used up, naming the account if you have more than one. Codex reports this while it works. While Claude Code works, Knotch asks its CLI every 15 minutes. The other tools do so when Knotch reads their limits.
- When a limit check fails, the card marks the last reading as old and shows its time.
- Codex cards include limits of specific models, credits and saved resets.
- Claude Code cloud checks slow down after half an hour without activity instead of a day, and failed limit checks wait longer each time. Cursor and OpenCode Go checks respect the pause the provider asks for.

## [0.4.13](https://github.com/NKKFu/knotch/releases/tag/v0.4.13) — 2026-12-30

- On Windows, Knotch keeps responding to clicks after the display turns off or the session is locked. Previously, it could ignore every click until restarted.

## [0.4.12](https://github.com/NKKFu/knotch/releases/tag/v0.4.12) — 2026-12-30

- Knotch realigns its clickable area with the window after waking or changing displays, even when the pointer stays still.
- If the computer sleeps during a resize, Knotch ends the resize so you can click the handle again.

## [0.4.11](https://github.com/NKKFu/knotch/releases/tag/v0.4.11) — 2026-12-30

- Drag Knotch anywhere on your displays, dock it at the top center, or lock it closed while keeping it movable. Knotch remembers its position across restarts.
- Customize the appearance of Knotch in Settings.
- Knotch reuses rendering work while dragging, pauses settled animations, and prepares the panel when the pointer approaches.

## [0.4.10](https://github.com/NKKFu/knotch/releases/tag/v0.4.10) — 2026-12-29

- With macOS Accessibility permission and Now Playing in the menu bar, play or pause the selected source without bringing its app forward.
- The music source list shows which app receives the Mac’s media keys. Opening Spotify from Knotch uses the normal macOS app launcher.
- Hover can open the notch while a track banner is animating.
- T3 Code sessions open their associated thread.
- Text fields in the panel accept keyboard input on Windows and Linux.

## [0.4.9](https://github.com/NKKFu/knotch/releases/tag/v0.4.9) — 2026-12-29

- Agents Only keeps the panel focused on coding sessions and stops unused widgets.
- Track usage for multiple subscriptions and refresh limits from the panel.
- More accurate running, waiting and finished states for agent threads.
- Active rings spin continuously in the open panel and once every eight seconds in the strip to reduce CPU use.

## [0.4.8](https://github.com/NKKFu/knotch/releases/tag/v0.4.8) — 2026-12-29

- Uses about a third less memory. The panel gives back what it used five seconds after it closes, opening and closing leave less behind, and agent logs are read a line at a time.
- Fewer wakeups at rest: the log readers share one beat, the cursor is looked at half as often while it moves far from Knotch, and clocks stop while nothing is counting. On Linux, a cursor that rests far away is also looked at half as often.
- The rings of agents that started at different moments now move at the same ones, so several cost less.
- Covers and app icons in Music travel to the panel once, not on every play, pause or skip.
- Without a Claude Code cloud session in the last day, the `claude` CLI is asked for the list every five minutes instead of every minute, and at once when the panel opens.
- On Windows and Linux, Knotch no longer downloads a spelling dictionary from Google at launch.

## [0.4.7](https://github.com/NKKFu/knotch/releases/tag/v0.4.7) — 2026-12-26

- Volume and brightness notices now show without replacing the macOS indicator, so they need no permission. Both could be turned on in Settings but did nothing unless Knotch also took the keys.
- System notices, such as volume and brightness, also show while the panel is open, in the line at its bottom.
- Changing the brightness right after the volume shows it at once, instead of waiting for the volume notice to end.

## [0.4.6](https://github.com/NKKFu/knotch/releases/tag/v0.4.6) — 2026-12-26

- New Home tab: up to four tools in one place, each with the whole of its own tab, such as agents, music and the calendar. The panel grows to fit. "Customize" adds and removes them right where they are: drag one to move it, or its bottom to give it its own height. It is the first tab, and Knotch starts on it; turn it off in Settings.
- Apps show their own icon again in Shortcuts and Files on recent versions of macOS.
- The Music tab now lists every app with media on macOS, such as Spotify next to a browser. Pick one to see it. Spotify, Music and the app that gets the media keys play, pause, skip and seek from Knotch; another one opens with a click, since macOS does not take commands for it.
- Starting, resuming and pausing media now show a short notice at once, not only a new track, and the play buttons answer on the click.
- Play, pause and skip no longer get lost now and then: Knotch waits for macOS to take the command.

## [0.4.5](https://github.com/NKKFu/knotch/releases/tag/v0.4.5) — 2026-12-26

- Stopping a Codex conversation that runs in the cloud or on another computer now ends it in Knotch too. The app's log was read for replies that end, not for ones you stop.
- A command that was running when you stop a local Codex reply no longer marks the next reply as still running.
- Agents beside the notch, sessions, files, clips, reminders and shortcuts now slide to their place and fade in and out. Tabs, notices, summaries, status rings, covers and buttons cross into the next one instead of switching at once.

## [0.4.4](https://github.com/NKKFu/knotch/releases/tag/v0.4.4) — 2026-12-26

- Made every notice a single line where the activity sits, without the card, its shadow and colored edge, and kept agents visible while any of them shows.
- Claude Code cloud sessions now open in the Claude app, or on the web without it; Antigravity cloud conversations bring its app forward.
- Codex conversations stay active while a command they left running goes on.
- Antigravity conversations on this computer stay active while something they started is still running, while the app or CLI is open.

## [0.4.3](https://github.com/NKKFu/knotch/releases/tag/v0.4.3) — 2026-12-26

- Made the new track notice a single line beside the notch, and kept running agents visible while it shows.
- Added tracking of Antigravity conversations that run in the cloud, while the Antigravity app is open.
- Added tracking on macOS of Codex Cloud conversations, while the ChatGPT/Codex app is open.
- Added tracking of Claude Code sessions in the cloud through the Claude Code CLI, with a setting to turn it off.

## [0.4.2](https://github.com/NKKFu/knotch/releases/tag/v0.4.2) — 2026-12-23

- Added tracking on macOS of Codex conversations running on another computer, once the ChatGPT/Codex app has opened them.

## 0.4.1 — not published, included in 0.4.2

- Added tracking of recent Claude Code Desktop turns on Windows and of the visible Remote Control session while the panel is open.
- Plan limits now say when the Claude Code CLI is signed out or missing.

## [0.4.0](https://github.com/NKKFu/knotch/releases/tag/v0.4.0) — 2026-12-23

- Added the Music, System, Files, Calendar, Time, Clipboard, Shortcuts and Terminal tabs.
- Added system notices on macOS, music and meetings beside the notch, and reminders.
- Added global shortcuts and appearance and behavior settings.
- Matched the native opening animation and let the panel be resized.

## [0.3.0](https://github.com/NKKFu/knotch/releases/tag/v0.3.0) — 2026-12-23

- Added Sparkle 2 updates on macOS. Install the DMG once when moving from v0.2.0. Later versions can install on restart or when quitting normally.
- Signed each architecture's feed and DMG with the Knotch release key. The updater checks the feed, bundle identifier, version, filename and archive signature before extraction.
- Kept automatic checks on the existing schedule and deferred loading the native updater until a newer version is available. Pending approvals block a requested restart.
- Added isolated Mac tests that reject altered feeds and archives, install a valid update and verify the relaunched version.

## [0.2.0](https://github.com/NKKFu/knotch/releases/tag/v0.2.0) — 2026-12-23

- Added background checks and downloads for stable GitHub releases, a manual update screen, progress, retry and confirmation before restart. An unanswered approval keeps the installer on hold.
- Added restart-to-install support for the Windows installer and Linux AppImage. Mac users can open a verified DMG. Portable archives link to the release.
- Added Brazilian Portuguese to the session panel, settings, tray and notifications. Switch languages in General without restarting.
- Added Windows, Linux and Mac checks, performance regression thresholds and a release workflow with package smoke tests and update metadata.
- Reduced the icon file size, added screenshots and documented downloads, contributions and private security reporting.

- Added the MIT license to the repository and desktop packages.

## [0.1.0](https://github.com/NKKFu/knotch/releases/tag/v0.1.0) — 2026-12-23

- Prepare the panel on pointer approach after inactivity. A fast opening can skip the extra layout work. The panel stays invisible until opened and a missed approach releases the temporary work after 450 ms.
- Reduced idle cursor queries on systems with working mouse forwarding and used smaller animation strips for compact icons.
- Stopped spinning compact progress rings after 30 seconds without session updates. New activity restarts motion and waiting requests keep their pulse.
- Added a macOS benchmark for five- and ten-minute pauses with process-tree CPU and memory measurements.
- Reduced traffic between Electron processes by sending only changed rows when the session list stays in order. Repeated usage and metadata readings no longer refresh the interface.
- Limited session rendering to the visible area and nearby rows. The collapsed strip skips updates when its icons, counts and timer are unchanged.
- Handled pointer exits immediately on macOS and Windows and grouped simultaneous Codex log ownership queries.
- Reduced the delay when reopening after inactivity. The panel can reuse its hidden session list and idle animations. Approval cards stay unmounted while closed.
- Added mouse movement handling alongside the cursor timer on macOS and Windows.
- Deferred provider maintenance until the panel stays open and reused recent usage data for automatic refreshes. Manual refresh still queries the providers.
- Consolidated the project into one Electron app. Build, test and packaging commands now run at the repository root.
- Preserved Knotch Desktop settings, history and hook locations. Previous editions remain in the Git history.
- Moved passive log reading and SQLite queries to a worker. Added file notifications for new Codex sessions and batched event and interface updates.
- Reduced repeated layout, animation, timer and history rendering work.
- Fixed session ordering, simultaneous approvals, late responses, history retention, and Antigravity status updates after an answer.
- Kept full approval inputs out of automatic banners and restricted Settings updates to the data it uses.
- Protected unrelated hook configurations, added a channel for long home paths and improved shutdown cleanup.
- Added regression tests, a synthetic workload benchmark and an isolated Electron smoke test.
