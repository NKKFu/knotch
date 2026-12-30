<p align="center">
  <img src="resources/icon.png" alt="" width="88">
</p>

<h1 align="center">Knotch Desktop</h1>

<p align="center">
  See which coding agent needs you, review a request and jump back to the right session.
</p>

<p align="center">
  <a href="https://github.com/NKKFu/knotch/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/NKKFu/knotch?color=39a66b"></a>
  <a href="https://github.com/NKKFu/knotch/actions/workflows/checks.yml"><img alt="Desktop checks" src="https://github.com/NKKFu/knotch/actions/workflows/checks.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#download">Download</a> · <a href="#connect-agents">Supported tools</a> · <a href="#automatic-updates">Updates</a> · <a href="BENCHMARKS.md">Performance</a> · <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/images/sessions.png" width="760" alt="Knotch showing three example Codex and Claude Code sessions, their projects, current commands and elapsed times">
</p>

Knotch sits at the top of one display, around the camera housing on a MacBook or in a small pill on other screens. Hover or click to see active projects, recent tasks and usage limits. A yellow badge points to a session waiting for you. Pin the panel to keep it in view.

## Download

| Platform | Install v0.4.10 | Portable download |
| --- | --- | --- |
| macOS · Apple Silicon | **[Download ARM64 DMG](https://github.com/NKKFu/knotch/releases/download/v0.4.10/Knotch-Desktop-0.4.10-mac-arm64.dmg)** | — |
| macOS · Intel | **[Download Intel DMG](https://github.com/NKKFu/knotch/releases/download/v0.4.10/Knotch-Desktop-0.4.10-mac-x64.dmg)** | — |
| Windows · x64 | **[Download installer](https://github.com/NKKFu/knotch/releases/download/v0.4.10/Knotch-Desktop-0.4.10-win-x64.exe)** | [ZIP](https://github.com/NKKFu/knotch/releases/download/v0.4.10/Knotch-Desktop-0.4.10-win-x64.zip) |
| Linux · x64 | **[Download AppImage](https://github.com/NKKFu/knotch/releases/download/v0.4.10/Knotch-Desktop-0.4.10-linux-x86_64.AppImage)** | [tar.gz](https://github.com/NKKFu/knotch/releases/download/v0.4.10/Knotch-Desktop-0.4.10-linux-x64.tar.gz) |

[All releases](https://github.com/NKKFu/knotch/releases) · [SHA-256 checksums](https://github.com/NKKFu/knotch/releases/download/v0.4.10/SHA256SUMS.txt)

- **macOS** — Open the DMG and drag Knotch Desktop to Applications. The Mac builds use ad hoc signatures without Apple notarization.
- **Windows** — Run the installer or extract the entire ZIP. The Windows builds are unsigned.
- **Linux** — Make the AppImage executable and keep it in a writable folder. Knotch uses X11 or XWayland and Chromium's sandbox.

Your OS may warn you or block launch. You can also [build from source](#run-from-source). **Upgrading a Mac from v0.2.0?** Choose **Open installer**, quit Knotch and drag the new app to Applications once. Sparkle handles subsequent releases. On v0.1.0, install the new version manually on all platforms. Existing settings and history carry over.

## First launch

1. Open **Settings** from the tray icon or the gear in the panel. On macOS the strip hides when idle. Approach the top edge from below to reveal it.
2. Choose **AI agents** and enable the providers you use. Start a coding session. Tools with local tracking appear as they write session data.
3. To answer requests from Knotch, review and connect the hook or plugin for a supported tool. You can always answer in the original tool.

With the panel open, drag the center grip to float Knotch anywhere on your displays. Drag the closed strip again to adjust its position. Drag the grip into the menu bar at the top center of the selected display. When the strip widens into the edge and takes on your accent color, release to dock. Click the grip to lock Knotch closed. You can still drag the locked strip. Click the padlock or center grip to reopen it. The padlock stays centered unless Knotch is docked around a physical camera cutout, where it moves to the right. Knotch remembers the position across restarts. Choose **Reset Knotch position** from the menu bar or tray to return it to the selected display. To start Knotch when you sign in, enable **Settings → General → Open at login**.

**Prefere português?** Em **Settings → General → Language**, escolha **Português (Brasil)**. A interface muda na hora. Para verificar a versão instalada, abra **Atualizações**.

### Reducing background work

In **Settings → General → Tabs**, turn on **Agents only** to keep local agent activity, hooks and approvals while suspending widgets, system indicators and remote discovery. Your tab choices and running timers return when you switch back. Knotch asks before stopping an active terminal command. The collapsed status rings settle after a few seconds. Locking or suspending the computer pauses cursor polling and optional background work.

### Additional subscriptions

In **Settings → AI agents**, enable the provider and **Plan limits**, then use **Additional accounts**. Give each account a short display name. For Codex and Claude, choose a trusted, already signed-in CLI configuration directory (the equivalent of `CODEX_HOME` or `CLAUDE_CONFIG_DIR`). The default profile is already included. Extra profiles supply limits only.

For Cursor, enter a user API key. For OpenCode Go, enter a Go API key. Knotch uses Electron secure storage and refuses to save keys without a supported encryption backend. Connecting removes matching entries from Knotch clipboard history. Cursor keys are exchanged for a token at `api2.cursor.sh`, and Go limits are read from `opencode.ai`. Removing a connection deletes its local record and cached readings without revoking the provider key.

Automatic checks run while the limits are visible. Knotch reuses readings for five minutes unless a quota resets or a login file changes. The refresh button checks immediately. Scroll across the cards for more accounts and hover for additional windows and reset times.

## Automatic updates

Packaged builds check this repository's latest stable GitHub release 45 seconds after launch and every six hours while running. The updater downloads supported packages in the background. Use **Settings → Updates** to check manually, retry a failed download or turn automatic checks off.

| Installation | When an update is ready |
| --- | --- |
| Windows installer or Linux AppImage | Choose **Restart and install** and confirm. Knotch waits for pending approvals to finish. |
| macOS · v0.3.0 and later | [Sparkle 2](https://sparkle-project.org/) verifies the update. Choose **Restart and install**, or quit Knotch normally to let the update finish. macOS may ask for permission. |
| Windows ZIP or Linux tar.gz | Open the release page from Settings and replace the extracted files yourself. |

The update request goes to GitHub without session data. On macOS, Knotch loads Sparkle only for a newer version. It checks a signed feed for your processor and verifies the DMG's Ed25519 signature before extraction. The publishing key is separate from Apple Developer ID. Windows and Linux check the download against the published release digest. The XML, YAML and block map files are for the updater.

<details>
<summary>View the Updates screen in Brazilian Portuguese</summary>
<p align="center"><img src="docs/images/updates-pt.png" width="660" alt="Atualizações automáticas ativadas, versão instalada 0.3.0 e controles para buscar atualizações ou ver versões"></p>
</details>

## Connect agents

Open **Settings → AI agents** and enable the providers you use. Local tracking can work without hooks. Review each proposed change before connecting hooks or the OpenCode plugin. For Codex, review the entries in the CLI with `/hooks`. Some tools require a new session after changing their settings.

| Tool | Local tracking | What connecting adds | Plan or usage data |
| --- | --- | --- | --- |
| Claude Code, Codex | Sessions and steps | Waiting and approvals | Plan limits |
| Antigravity | Sessions, steps and waiting | Faster step updates | Limits via the running app or `agy` |
| OpenCode 2.x | Sessions and steps | Waiting and approvals | Today's tokens and cost, plus optional OpenCode Go limits |
| Cursor | Requires hooks | Sessions and steps | Plan limits with a Cursor user API key |
| Gemini CLI | Requires hooks | Sessions, steps and waiting | Unavailable |

**Approvals** apply to individual requests. Read the full action before choosing **Allow once**. If the app is unavailable, the request expires or you choose to answer in the tool, Knotch leaves the decision to the original tool. Automatic approval banners show the tool name. The full request is visible in the approval panel and may include sensitive data.

**Plan limits** may invoke `claude -p /usage`, `codex app-server` or `agy usage` using the tool's existing login. These commands can contact their services. For a running Antigravity instance, Knotch can query its local daemon using the port and token from that instance's metadata. You can disable plan limits in Settings. Provider formats and local interfaces can change.

On Windows, Knotch can detect recent local Claude Code Desktop turns from Desktop's session index and local transcript. While the Knotch panel is open, it can also show an active Remote Control session if its Claude Desktop view and Environment section are visible. For this view, Knotch reads the session ID, title, and activity controls through Windows accessibility. Other remote sessions are outside this view.

On macOS, Knotch can show a Codex conversation that runs on another computer (remote control or SSH) once the ChatGPT/Codex app has opened it or sent it a message. Knotch reads the thread's host, title and folder from the app's local thread catalog, and its turn state from the app's log. It needs no extra permission, makes no network requests and does not read the conversation. A turn that is stopped or fails on the other computer may not reach the log: the row then changes to no recent signal after 20 minutes.

Knotch also shows Antigravity conversations that run in the cloud while the Antigravity app is open. It asks the app's local daemon, with the port and token from that instance's metadata, for the same conversation list the app shows, and uses each conversation's state, title and folder. The app refreshes that list with its own login: Knotch does not read the login or contact the service itself. Codex Cloud conversations are tracked on macOS from the same app log, while the ChatGPT/Codex app is open and connected to them; the title is the description saved by the app. The log does not say when one waits for your approval.

For Claude Code sessions in the cloud, Knotch asks the installed `claude` CLI for the account's session list, every minute, or every 20 seconds while one runs. If none was active in the last day, it asks less often, down to every five minutes, and again when the panel opens. The CLI contacts its service with its own login, which Knotch does not read; no message is sent and no model is called. Knotch uses each session's state, title and repository name. The request is internal to the CLI and can change between versions. You can turn it off in Settings. Remote Control sessions from other computers are not included.

## Local data

- Preferences and task history live in Electron's application data directory for Knotch Desktop. History holds at most 500 entries, with a default retention of 14 days. You can clear it in Settings.
- A background worker reads local session files and queries SQLite in read-only mode. Task metadata can contain project names and error messages. Redaction is best effort. Turn off command previews when sharing your screen.
- The hooks use `~/.knotch-desktop/bin` and a local Unix socket or Windows named pipe. Long Unix paths use a private directory under `/tmp`. Knotch backs up existing provider configuration files in its application data directory before changing them.
- The existing icon artwork and dependency notices are listed in [Third-party notices](THIRD_PARTY_NOTICES.md).

## Run from source

Knotch Desktop uses Electron, TypeScript and React. Use Node.js 22.13+ or 24 LTS with npm. Run these commands at the repository root.

```sh
npm ci
npm run dev
```

The first launch or build may download Electron. The macOS integration, and typing in the panel on Windows and Linux, use the prebuilt Koffi library. npm installs it for the current system only, so package each system on itself or install its `@koromix/koffi-*` package first. The app retains the existing Knotch Desktop application ID, preferences, history and hook location. If you used an earlier, separate Knotch app, disconnect its hooks and quit it before connecting this app. The two apps have separate settings.

## Build and verify

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check, run tests and build production bundles |
| `npm run smoke` | Launch Electron with a temporary home and a synthetic Codex session on a desktop with a display |
| `npm run test:desktop` | Switch languages, check the update UI and test IPC permissions in an isolated profile on macOS |
| `npm run bench` | Measure individual session updates, event batches, serialized patch sizes, strip calculations and detection of a newly created log |
| `npm run bench:open` | Measure panel opening after 60 seconds of inactivity in an isolated Electron profile |
| `npm run bench:idle -- 300 --verify` | On macOS, measure a five-minute pause, five reopens, CPU time and memory for the Electron process tree |
| `npm run pack:mac` | Build a DMG with Sparkle for the current Mac architecture using Xcode Command Line Tools |
| `npm run pack:win` | Build the Windows installer and ZIP |
| `npm run pack:linux` | Build the AppImage and tar.gz |
| `npm run pack:win:zip` or `npm run pack:linux:tar` | Build portable x64 archives |

Packages go in `release/`. If you run a packaged app there, set `KNOTCH_DIST` to a different folder before building. The Mac build fetches a pinned Sparkle archive, verifies its SHA-256 digest and compiles the Objective-C bridge. The default macOS build uses an ad hoc signature and has no Apple notarization. To test the packaged executable, run `node bench/smoke.mjs "/path/to/Knotch Desktop.app/Contents/MacOS/Knotch Desktop"`.

See [measurement results and reproduction steps](BENCHMARKS.md). The benchmark replays 100 bursts of 100 synthetic events across 64 sessions with 500 history entries. It reports medians after warm-up. JSON byte counts estimate payload size. The new-file measurement starts immediately after the watcher starts in an empty folder. It depends on the file system and scheduling. These measurements cover specific operations and do not represent total application speed.

The opening benchmark needs a display on macOS or Linux. Use `npm run bench:open -- 180 --hover --verify` to simulate approaching the panel after three minutes and verify the session list and approval visibility. Add `--large` to check scrolling and live updates across 64 sessions. This briefly opens a separate window with test data. It leaves the system cursor and your provider settings alone.

For ten minutes of inactivity on macOS, run `npm run bench:idle -- 600 --verify`. The sampler runs outside Electron. Add `--samples` to see individual readings, `--empty` to remove the four simulated sessions, `--glide` to model a longer approach, or `--direct` for a command without a mouse approach. The timed pauses take real wall-clock time.

## Platform notes

Active task rings spin continuously in the open panel and make one lap every eight seconds in the collapsed strip to save power. Waiting alerts pulse briefly. Both respect reduced motion. Approaching along the macOS menu bar lets you reach items behind the strip.

Knotch shows one display at a time. Session navigation depends on the host tool and OS. On macOS, selecting a terminal tab may trigger an Automation permission prompt. Linux uses X11 or XWayland and may need `xdotool` or `wmctrl` for window activation. Windows cannot determine the owning process from a Codex log alone.

For development, `KNOTCH_NOTCH=185x32` simulates a camera housing, `KNOTCH_PLAIN=1` selects fallback icons and `KNOTCH_DATA=<folder>` changes app data storage. Changing that folder alone leaves the hook channel and provider directories unchanged. `KNOTCH_CAPTURE=<existing folder>` runs a visual check and saves images of Knotch's windows. Use test data to avoid capturing private session information.

## Contribute

See [Contributing](CONTRIBUTING.md) for test fixtures, screenshots and the [release process](CONTRIBUTING.md#releasing). [Report a bug](https://github.com/NKKFu/knotch/issues/new/choose) or follow the [security policy](SECURITY.md) to report a vulnerability privately.

## License

Knotch Desktop is licensed under the [MIT License](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for the licenses and credits for dependencies and artwork.
