# Measurements and tests

Taken on an Apple Silicon MacBook Pro with the Release build. Other programs were using the CPU and GPU during the measurements. CPU is the processor time used by the app divided by the elapsed time; memory is `phys_footprint`.

Unless a row names a version, the numbers come from versions before 1.4 and were not measured again.

| Goal | Result | Status |
| --- | --- | --- |
| Idle CPU below 0.5% | 0.00% over 40 s, with no agents active and the app copied from the DMG | Met in this scenario |
| Idle memory below 80 MB | 18 MB after opening, 41 MB after 75 tab changes | Met |
| No leaks | 0 leaks in `leaks`; 39 MB after 175 and after 350 tab changes | Met in these runs |
| 120 Hz animation | The app asks for 120 Hz, but some frames are late | Partial |
| Minimal battery use | Energy use over several hours was not measured | Not proven |

## Other scenarios

| Scenario | CPU | Memory |
| --- | --- | --- |
| One active agent, stopwatch on the side | 0.31% | 19 MB |
| Several active agents on the side | 0.05% | 21 MB |
| Collapsed, ten sessions open and one working (1.4.1, 50 s) | 0.65% | 24 MB |
| Collapsed, with the cursor in use (1.5.0, 50 s) | 2.45% | 30 MB |
| System tab open | 1.71% | 33 MB |
| Agents tab open, four sessions | 1.11% | 27 MB |
| Music or Time tab open | 0.51% | 64 to 67 MB |

The helper process that reads media uses another 7 MB and 0% CPU at rest. Agent hook response time: median 35 ms, p95 52 ms.

## Smoothness

Hitches instrument in Instruments, with four openings and four closings of the panel in about 4 s per recording.

| | Recordings | Total delay | Longest delay |
| --- | --- | --- | --- |
| Before the change | 2 | 158 and 279 ms | 33 and 92 ms |
| After | 3 | 154, 75 and 117 ms | 33, 25 and 17 ms |

The change hands the silhouette's animation to the system before building the content. Recordings vary a lot and the machine was busy, so the gain is an indication, not an exact figure.

## What was tested

- 58 automated tests: states, animation, cursor entry, adapters, configuration editing, clipboard, shelf, time and limits.
- Claude Code, Codex and OpenCode, with a separate configuration folder and a simulated local model: activity, completion and approval from the notch.
- Installing and removing hooks: Claude Code's configuration returns to its original content.
- Passive reading, without hooks, of Claude Code, Codex and Antigravity sessions, and of OpenCode with a simulated local model.
- Plan limits returned by the official commands of Claude Code, Codex and Antigravity.
- Media, system, shelf and terminal in use; clipboard with sample items.
- The front app does not change when the panel opens or when a request appears.
- Clicks around the open panel: the system was asked which window would receive a click at each point (1.5.0).
- Hiding from the ends with a real cursor, including the repeated entry report from macOS (1.5.0).

## What was not tested

- Swiping, dragging files and haptic feedback with a real mouse or trackpad.
- A fast throw of the real cursor; only automated tests cover it.
- Calendar and reminders with permission granted.
- Audio spectrum, AirDrop, Bluetooth, volume and brightness indicators.
- External display and opening at login.
- Tab selection in Terminal and iTerm.
- Antigravity hooks in real use; only installing and removing them was checked. Cursor and Gemini CLI are covered by automated tests only.
