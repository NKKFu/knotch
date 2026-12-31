<p align="center">
  <img src="docs/images/knotch.svg" width="100%" alt="Knotch Desktop — Coding agents and desktop tools in one panel.">
</p>

<p align="center">
  <a href="https://github.com/NKKFu/knotch/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/NKKFu/knotch?color=8374e8&amp;style=flat-square"></a>
  <a href="https://github.com/NKKFu/knotch/actions/workflows/checks.yml"><img alt="Desktop checks" src="https://github.com/NKKFu/knotch/actions/workflows/checks.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-638dea?style=flat-square"></a>
</p>

<p align="center">
  <a href="#download">Download</a> · <a href="#first-launch">Quick start</a> · <a href="#customize-the-panel">Desktop tools</a> · <a href="#connect-agents">Agents</a> · <a href="#local-data">Privacy</a> · <a href="BENCHMARKS.md">Performance</a> · <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <strong>Track coding sessions, review approvals and run a focus timer from the top of your screen.</strong><br>
  macOS · Windows · Linux
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/home.png">
    <img src="docs/images/knotch.gif" width="900" alt="Hover to open Home, start a timer, switch to Agents, drag the center grip to float the strip, lock it and drag it back to the top to dock.">
  </picture>
  <br>
  <sub>Recorded on macOS from <code>main</code> with sample sessions and a simulated desktop.</sub>
</p>

<details>
<summary>View still images of Home, Agents and Appearance</summary>

**Home** combines up to four tools. Here, three coding sessions share the panel with system charts and a timer.

<p align="center"><img src="docs/images/home.png" width="680" alt="Home with Agents, System and Time"></p>

**Agents** shows the project, current step and elapsed time for each session.

<p align="center"><img src="docs/images/sessions.png" width="680" alt="Claude Code building design-system and Codex running tests in two projects"></p>

**Appearance** lets you change the accent, panel dimensions and motion. You can also choose separate colors for the closed strip and open panel.

<p align="center"><img src="docs/images/appearance.png" width="620" alt="Appearance settings for panel colors, size and shape"></p>

</details>

## Download

[What’s new in v0.4.16](docs/releases/0.4.16.md) · [All releases](https://github.com/NKKFu/knotch/releases) · [SHA-256 checksums](https://github.com/NKKFu/knotch/releases/download/v0.4.16/SHA256SUMS.txt)

| Platform | Installer · v0.4.16 | Portable download |
| --- | --- | --- |
| macOS · Apple Silicon | **[ARM64 DMG](https://github.com/NKKFu/knotch/releases/download/v0.4.16/Knotch-Desktop-0.4.16-mac-arm64.dmg)** | — |
| macOS · Intel | **[Intel DMG](https://github.com/NKKFu/knotch/releases/download/v0.4.16/Knotch-Desktop-0.4.16-mac-x64.dmg)** | — |
| Windows · x64 | **[EXE installer](https://github.com/NKKFu/knotch/releases/download/v0.4.16/Knotch-Desktop-0.4.16-win-x64.exe)** | [ZIP](https://github.com/NKKFu/knotch/releases/download/v0.4.16/Knotch-Desktop-0.4.16-win-x64.zip) |
| Linux · x64 | **[AppImage](https://github.com/NKKFu/knotch/releases/download/v0.4.16/Knotch-Desktop-0.4.16-linux-x86_64.AppImage)** | [tar.gz](https://github.com/NKKFu/knotch/releases/download/v0.4.16/Knotch-Desktop-0.4.16-linux-x64.tar.gz) |

- **macOS** — Open the DMG and drag Knotch Desktop to Applications. The Mac builds use ad hoc signatures without Apple notarization.
- **Windows** — Run the installer or extract the entire ZIP. The Windows builds are unsigned.
- **Linux** — Make the AppImage executable and keep it in a writable folder. Knotch uses X11 or XWayland and Chromium's sandbox.

macOS and Windows may warn you or block launch. You can also [build from source](#run-from-source).

<details>
<summary>Upgrading from v0.1.0 or v0.2.0</summary>

**macOS v0.2.0** — Choose **Open installer**, quit Knotch and drag the new app to Applications once. Sparkle handles subsequent releases. On v0.1.0, install the new version manually on all platforms. Existing settings and history carry over.

</details>

## First launch

1. **Open the panel.** Hover over the camera cutout on a MacBook or the strip on other screens. You can also click to open it. On macOS, approach the top edge from below to reveal the hidden strip.
2. **Set up Home.** Choose **Customize** to add tools. Turn on **Keep open** to pin the panel while you work.
3. **Start a coding session.** Open **Settings → AI agents** from the gear or tray and enable your tools. Cursor and Gemini CLI need [hooks](#connect-agents). Start a session in your coding tool, then select its row in Knotch to switch back on [supported setups](#platform-notes).

**Prefere português?** Em **Settings → General → Language**, escolha **Português (Brasil)**. A interface muda na hora.

## Customize the panel

On **Home**, choose **Customize** to combine up to four tools. Drag a tool to move it or drag its bottom edge to resize it. Choose which tools appear under **Settings → Tabs & notices**.

| Tool | What you can do |
| --- | --- |
| [Agents](#connect-agents) | See which project needs you, review requests and check plan limits across accounts. |
| System | Watch CPU, memory and network activity during a build. |
| Time | Start a timer, run a Pomodoro session, use the stopwatch or compare world clocks. |
| Files | Drop files on the shelf to pick them up later. |
| Shortcuts | Open apps, folders and links. |
| Clipboard | Search seven days of copied text stored on this computer. Off by default. |
| Terminal | Run a command from the panel. Off by default. |
| Music · macOS | Switch playback sources. For background play and pause, enable Accessibility for Knotch and add Now Playing to the menu bar. |
| Calendar · macOS | Check upcoming meetings and reminders. |

### Move and dock the panel

The gestures shown in the demo are available starting in v0.4.11.

1. **Undock.** Open the panel and drag the center grip. The panel folds into a strip that follows you across displays.
2. **Reopen or lock.** Click the floating strip to expand it. Click the open panel’s grip to lock it closed. You can still drag it while locked.
3. **Dock.** Drag the strip to the top center of your selected display. Release when it widens and meets the edge. Click the padlock to unlock it.

Knotch remembers its position. Choose **Reset Knotch position** from the menu bar or tray to bring it back. In **Settings → Appearance**, choose an accent color or enable **Use a different color when open**.

### General settings

- **Agents only** — In **Settings → Tabs & notices**, pause widgets, system indicators and cloud discovery while keeping local sessions, hooks and approvals. Knotch asks before stopping a terminal command. Your tab choices and timers return when you switch back.
- **Open at login** — Enable this in **Settings → General** to start Knotch when you sign in.

## Connect agents

For Claude Code, Codex, Antigravity and OpenCode, you can start with local tracking. To add hooks or the OpenCode plugin, review the proposed changes in **Settings → AI agents**. For Codex, also review the entries with `/hooks` in the CLI. Some tools need a new session to pick up changes.

| Tool | Without hooks or plugin | What connecting adds | Usage |
| --- | --- | --- | --- |
| Claude Code | Sessions and steps | Waiting and approvals | Plan limits |
| Codex | Sessions and steps | Waiting and approvals | Plan limits |
| Antigravity | Sessions, steps and waiting | Faster step updates | Limits via the app or `agy` |
| OpenCode 2.x | Sessions and steps | Waiting and approvals | Daily tokens and cost, optional Go limits |
| Cursor | — | Sessions and steps | Plan limits with a user API key |
| Gemini CLI | — | Sessions, steps and waiting | — |

**Before you approve**, read the full action. **Allow once** applies only to that request. If Knotch is unavailable or the request expires, answer in the original tool. You can also choose to answer there at any time.

Automatic banners show the tool name. The full request can contain sensitive information, so check what you’re sharing before opening the approval panel.

<details>
<summary>Plan limits and additional accounts</summary>

**Plan limits** may invoke `claude -p /usage`, `codex app-server` or `agy usage` using the tool's existing login. These commands can contact their services. For a running Antigravity instance, Knotch can query its local daemon using the port and token from that instance's metadata. You can disable plan limits in Settings. Provider formats and local interfaces can change.

In **Settings → AI agents**, enable the provider and **Plan limits**, then use **Additional accounts**. Give each account a short display name. For Codex and Claude, choose a trusted, already signed-in CLI configuration directory (the equivalent of `CODEX_HOME` or `CLAUDE_CONFIG_DIR`). The default profile is already included. Extra profiles supply limits only.

For Cursor, enter a user API key. For OpenCode Go, enter a Go API key. Knotch uses Electron secure storage and refuses to save keys without a supported encryption backend. Connecting removes matching entries from Knotch clipboard history. Cursor keys are exchanged for a token at `api2.cursor.sh`, and Go limits are read from `opencode.ai`. Removing a connection deletes its local record and cached readings without revoking the provider key.

Automatic checks run while the limits are visible, and for Claude Code also while it works if limit notices are on. Knotch reuses readings for five minutes unless a quota resets or a login file changes. After repeated failures it waits up to half an hour, and it respects the pause a provider asks for. If a check fails, the card keeps the last reading with a ⚠ and its time. The refresh button checks immediately. Scroll across the cards for more accounts and hover for additional windows, reset times, Codex credits and saved resets.

The bar turns yellow when less than 40% of a limit is left and red at 20% or less. Change both values in **Settings → AI agents → Tracking**. The time beside the bar is the time until the reset. When the average pace would use up the limit before then, hover over the card to see how long it will last. The forecast starts after the first fifteenth of the window. Knotch also tells you at 90% and when a limit is reached. Codex reports this in its session logs while it works. While a Claude Code session works, Knotch asks the `claude` CLI every 15 minutes, even with the panel closed. For the other tools and additional accounts, the notice comes when Knotch reads their limits. Turn it off in **Settings → AI agents → Notices**.

</details>

<details>
<summary>Remote and cloud sessions</summary>

- **Claude Code Desktop on Windows.** Knotch reads the local session index and transcript for recent turns. With the panel open, it can also show an active Remote Control session when the session view and Environment section are visible. It uses Windows accessibility to read the session ID, title and activity controls.
- **Codex on macOS.** Open a remote or SSH conversation in the ChatGPT/Codex app or send it a message there. Knotch reads the host, title and folder from the local catalog and turn status from the app log. It needs no extra permission or network request and does not read the conversation. If the log misses a stop or failure, the row shows no recent signal after 20 minutes.
- **Codex Cloud on macOS.** Keep the ChatGPT/Codex app open and connected. Knotch uses the same log and the saved description. The log does not indicate pending approvals.
- **Antigravity Cloud.** While the app is open, Knotch uses the port and token in its local metadata to ask its daemon for conversation states, titles and folders. Antigravity handles authentication and refreshes the list.
- **Claude Code on the web.** The installed `claude` CLI contacts its service using its own login. Knotch reads session states, titles and repository names. It sends no message and calls no model. This excludes Remote Control sessions from other computers. You can turn discovery off in Settings.

Knotch checks Claude cloud sessions every minute, or every 20 seconds while one runs. After half an hour without activity, checks slow to once every five minutes and run again when the panel opens. The CLI’s internal interface may change.

</details>

## Local data

- Preferences and task history live in Electron's application data directory for Knotch Desktop. History holds at most 500 entries, with a default retention of 14 days. You can clear it in Settings.
- A background worker reads local session files and queries SQLite in read-only mode. Task metadata can contain project names and error messages. Redaction is best effort. Turn off command previews when sharing your screen.
- The hooks use `~/.knotch-desktop/bin` and a local Unix socket or Windows named pipe. Long Unix paths use a private directory under `/tmp`. Knotch backs up existing provider configuration files in its application data directory before changing them.
- Plan limits and cloud discovery can contact provider services through your tools or configured accounts. Expand the [agent details](#connect-agents) above for each data source.

## Automatic updates

Packaged builds check this repository's latest stable GitHub release 45 seconds after launch and every six hours while running. The updater downloads supported packages in the background. Use **Settings → Updates** to check manually, retry a failed download or turn automatic checks off.

| Installation | When an update is ready |
| --- | --- |
| Windows installer or Linux AppImage | Choose **Restart and install** and confirm. Knotch waits for pending approvals to finish. |
| macOS · v0.3.0 and later | [Sparkle 2](https://sparkle-project.org/) verifies the update. Choose **Restart and install**, or quit Knotch normally to let the update finish. macOS may ask for permission. |
| Windows ZIP or Linux tar.gz | Open the release page from Settings and replace the extracted files yourself. |

<details>
<summary>How Knotch verifies updates</summary>

The update request goes to GitHub without session data. On macOS, Knotch loads Sparkle only for a newer version. It checks a signed feed for your processor and verifies the DMG's Ed25519 signature before extraction. The publishing key is separate from Apple Developer ID. Windows and Linux check the download against the published release digest. The XML, YAML and block map files are for the updater.

</details>

## Platform notes

Knotch appears on one display at a time. Session navigation depends on the host tool and OS. On macOS, selecting a terminal tab may trigger an Automation permission prompt. Linux uses X11 or XWayland and may need `xdotool` or `wmctrl` for window activation. Windows cannot determine the owning process from a Codex log alone. T3 Code sessions open their associated thread.

Approach along the macOS menu bar to reach items behind the strip. Activity rings and waiting alerts respect reduced motion. Locking or suspending the computer pauses cursor polling and optional background work.

## Run from source

Knotch Desktop uses Electron, TypeScript and React. Use Node.js 22.13+ or 24 LTS with npm. Run these commands at the repository root.

```sh
npm ci
npm run dev
```

The first launch or build may download Electron. If you used an earlier, separate Knotch app, disconnect its hooks and quit it before connecting this app. The two apps have separate settings.

## Build and verify

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check, run tests and build production bundles |
| `npm run test:overlay` | Test hover, resizing, pinning and click-through with a simulated display |
| `npm run test:panel` | After building, test reopening, scrolling and approval privacy in Electron |
| `npm run smoke` | Launch Electron with a temporary home and a synthetic Codex session on a desktop with a display |
| `npm run test:desktop` | Switch languages, check the update UI and test IPC permissions in an isolated profile on macOS |
| `npm run bench` | Measure individual session updates, event batches, serialized patch sizes, strip calculations and detection of a newly created log |
| `npm run bench:open` | Measure panel opening after 60 seconds of inactivity in an isolated Electron profile |
| `npm run bench:idle -- 300 --verify` | On macOS, measure a five-minute pause, five reopens, CPU time and memory for the Electron process tree |
| `npm run pack:mac` | Build a DMG with Sparkle for the current Mac architecture using Xcode Command Line Tools |
| `npm run pack:win` | Build the Windows installer and ZIP |
| `npm run pack:linux` | Build the AppImage and tar.gz |
| `npm run pack:win:zip` or `npm run pack:linux:tar` | Build portable x64 archives |

<details>
<summary>Packaging and native dependencies</summary>

Knotch uses the prebuilt Koffi library for macOS integration and for text input on Windows and Linux. npm installs it for the current system only, so package each system on itself or install its `@koromix/koffi-*` package first.

Packages go in `release/`. If you run a packaged app there, set `KNOTCH_DIST` to a different folder before building. The Mac build fetches a pinned Sparkle archive, verifies its SHA-256 digest and compiles the Objective-C bridge. The default macOS build uses an ad hoc signature and has no Apple notarization. To test the packaged executable, run `node bench/smoke.mjs "/path/to/Knotch Desktop.app/Contents/MacOS/Knotch Desktop"`.

</details>

See [performance results and reproduction steps](BENCHMARKS.md).

<details>
<summary>Benchmark options and limitations</summary>

The benchmark replays 100 bursts of 100 synthetic events across 64 sessions with 500 history entries. It reports medians after warm-up. JSON byte counts estimate payload size. The new-file measurement starts immediately after the watcher starts in an empty folder. It depends on the file system and scheduling. These measurements cover specific operations and do not represent total application speed.

The opening benchmark needs a display on macOS or Linux. Use `npm run bench:open -- 180 --hover --verify` to simulate approaching the panel after three minutes and verify the session list and approval visibility. Add `--large` to check scrolling and live updates across 64 sessions. This briefly opens a separate window with test data. It leaves the system cursor and your provider settings alone.

For ten minutes of inactivity on macOS, run `npm run bench:idle -- 600 --verify`. The sampler runs outside Electron. Add `--samples` to see individual readings, `--empty` to remove the four simulated sessions, `--glide` to model a longer approach, or `--direct` for a command without a mouse approach. The timed pauses take real wall-clock time.

</details>

<details>
<summary>Development flags and screenshots</summary>

For development, `KNOTCH_NOTCH=185x32` simulates a camera housing, `KNOTCH_PLAIN=1` selects fallback icons and `KNOTCH_DATA=<folder>` changes app data storage. Changing that folder alone leaves the hook channel and provider directories unchanged. `KNOTCH_CAPTURE=<existing folder>` runs a visual check and saves images of Knotch's windows. Use test data to avoid capturing private session information.

</details>

## Contribute

See [Contributing](CONTRIBUTING.md) for test fixtures, screenshots and the [release process](CONTRIBUTING.md#releasing). [Report a bug](https://github.com/NKKFu/knotch/issues/new/choose) or follow the [security policy](SECURITY.md) to report a vulnerability privately.

## License

Knotch Desktop is licensed under the [MIT License](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for the licenses and credits for dependencies and artwork.
