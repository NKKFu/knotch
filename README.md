# Knotch

Knotch turns the MacBook notch into a small, live panel: music, AI coding agents, system stats, files, calendar and timers. It is a native macOS app written in Swift 6 with SwiftUI, AppKit and Core Animation. It has no account, no server and no telemetry.

![A permission request from an agent, with example data](Docs/images/permission.png)

## Contents

- [What it does](#what-it-does)
- [Requirements](#requirements)
- [Install](#install)
- [Everyday use](#everyday-use)
- [AI agents](#ai-agents)
- [Privacy](#privacy)
- [Scripting](#scripting)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## What it does

| Tab | What you get |
| --- | --- |
| Music | Artwork, controls and position for anything that appears in Now Playing |
| Agents | Running sessions, current step, plan limits and time until each limit resets |
| System | CPU, memory, GPU, temperature, network, battery and disk |
| Files | A shelf for files you drop on the notch; the originals never move |
| Calendar | Upcoming events, reminders and a button to join video calls |
| Time | Timer, stopwatch, Pomodoro and world clocks |
| Clipboard | Searchable history, off by default |
| Shortcuts | Apps, links, folders and Apple Shortcuts, plus an optional compact terminal |

While the panel is closed, the sides of the notch show what is active: the current track, a timer, or one icon per agent session.

## Requirements

- macOS 15 or later
- Apple Silicon
- Xcode 26 or later, to build it (the package uses Swift tools 6.2)

A physical notch is optional. Knotch can also run on other displays (Settings > General).

## Install

There is no prebuilt download yet, so you build it yourself:

```bash
git clone https://github.com/NKKFu/knotch.git
cd knotch
Scripts/dmg.sh
```

The script creates `dist/Knotch-<version>.dmg`. Open it and drag Knotch to Applications.

The app is not notarized by Apple. It opens normally on the Mac that built it. On another Mac, macOS blocks the first launch: go to System Settings > Privacy & Security and choose **Open Anyway**.

**Coming from Notch 1.5.0 or earlier?** This is the same app with a new name. Quit Notch first. On its first launch, Knotch moves your settings and history to the new folder. macOS treats it as a new app, so grant any permissions and turn on "Open at login" again. If you had connected agents, click **Update…** for each one in Settings > AI Agents. The Antigravity and OpenCode entries from before the rename have to be disconnected in the old version first.

## Everyday use

| To | Do this |
| --- | --- |
| Open the panel | Move the cursor onto the notch from below, click it, or swipe down on it with two fingers |
| Change tabs | Click a tab icon or swipe sideways |
| Close the panel | Move the cursor away or swipe up |
| Keep it open | Turn on **Keep open** at the bottom of the panel |
| Reach menus and icons behind Knotch | Move along the menu bar into its left or right end |
| Store a file | Drag it to the notch |
| Open the settings | Click the gear in the panel or the menu bar icon |

After you enter from an end, Knotch stays hidden while you use the menu bar and returns about a second after the cursor leaves it. You can turn this off, or move the activity below the notch, in Settings > General.

## AI agents

Claude Code, Codex, Antigravity and OpenCode show up without any setup. Knotch reads their local logs to show the current step, and asks each tool's own command for the plan limits.

- Every session gets its own icon beside the notch, up to eight. The rest are counted in **+N**.
- A yellow **!** means the session is waiting for you. A **✓** means it finished; it stays until you open the tab, or for 10 minutes.
- Cards show how much of each limit is left and the time until it resets, such as `2h14m`.
- Clicking a card or a session opens the matching app.

To approve or deny permission requests from the notch, connect the hooks in **Settings > AI Agents**. This works with Claude Code, Codex and OpenCode. Knotch shows exactly what it will write, saves a copy of the file and only then changes it. Disconnecting removes only Knotch's own entries. Nothing is ever approved without your click.

[Limitations](Docs/LIMITATIONS.md#agents) lists what each tool supports, including Cursor and Gemini CLI.

## Privacy

- Knotch itself makes no internet connections. To show plan limits, it runs the official command of each tool, and that tool may contact its own service. You can turn this off in Settings > AI Agents.
- It never reads credentials. Conversation text in the logs is discarded, and anything that looks like a secret is hidden in commands.
- Settings and history stay in `~/Library/Application Support/Knotch`, readable only by your user.
- Permissions such as Calendar, Accessibility or Bluetooth are requested only when you turn on a feature that needs them.

## Scripting

```bash
~/.knotch/bin/knotch-hook ctl expand agents
```

| Command | Effect |
| --- | --- |
| `toggle [widget]` | Opens or closes the panel |
| `expand [widget]` | Opens the panel, optionally on a tab |
| `collapse` | Closes the panel |
| `status` | Prints the version and current state |

The helper is copied to that path when you connect your first agent. Before that, use the one inside the app: `Knotch.app/Contents/MacOS/knotch-hook`.

## Development

| Command | What it does |
| --- | --- |
| `Scripts/test.sh` | Builds and runs the tests |
| `Scripts/check.sh` | Builds the package and prints only the diagnostics |
| `Scripts/build.sh Debug` | Builds the app into `build/Debug` |
| `Scripts/dmg.sh` | Creates `dist/Knotch.app` and the `.dmg` |
| `Scripts/measure.sh PID 30 idle` | Measures CPU, wakeups and memory of a running copy |

Test automation, such as window captures and simulated actions, exists only in Debug builds and needs `KNOTCH_DIAGNOSTICS=1`. Release builds do not contain it.

You can also open `Knotch.xcodeproj` in Xcode. The scripts sign with your local development certificate, or ad hoc if you have none.

- [Architecture](Docs/ARCHITECTURE.md): modules, main decisions, and how to add a widget or an agent
- [Limitations](Docs/LIMITATIONS.md): what macOS and each tool do not allow
- [Measurements and tests](Docs/MEASUREMENTS.md): performance numbers and what was not tested
- [Changelog](CHANGELOG.md)

## Troubleshooting

| Problem | What to try |
| --- | --- |
| Knotch covers a menu bar icon | Enter from the left or right end to hide it, or set the activity to **Below the notch** in Settings > General |
| An agent does not appear | Check that the tool is installed and running; Cursor and Gemini CLI need the hooks for session details |
| No approval requests from Codex | Open the Codex CLI, type `/hooks` and trust Knotch's entries |
| "Media unavailable" | Restart Knotch. If it continues, a macOS update may have closed the interface it relies on |
| Two volume indicators | Turn on **Replace the macOS indicators** in Settings > Notifications, which needs Accessibility |

For a bug report, copy the details from Settings > Advanced > **Copy diagnostics**.

## License

No license has been chosen for Knotch yet, so all rights are reserved by default. It includes mediaremote-adapter under the BSD 3-Clause license; see [Third-party notices](THIRD_PARTY_NOTICES.md).
