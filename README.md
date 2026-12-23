# Knotch Desktop

Knotch displays your AI coding sessions at the top of one screen. It fits around the camera housing on a MacBook and uses a small pill on other displays. The desktop app uses Electron, TypeScript and React on macOS, Windows and Linux.

Hover over the strip or click it to open the panel. Pin the panel to keep it open, or use the tray menu to open Settings. The icons show active sessions and tasks that finished while you were away. A yellow badge marks sessions that need an answer. On macOS you can approach along the menu bar to reach items behind the strip.

After 30 seconds without a session update, the compact progress rings hold still to save power. The color and elapsed time still indicate activity. New session activity restarts the animation. Waiting alerts continue to pulse unless reduced motion is enabled.

## Run from source

Use Node.js 22.13+ or 24 LTS with npm. Run these commands at the repository root.

```sh
npm ci
npm run dev
```

The first launch or build may download Electron. The macOS integration uses the prebuilt Koffi library. The app retains the existing Knotch Desktop application ID, preferences, history and hook location. If you used an earlier, separate Knotch app, disconnect its hooks and quit it before connecting this app. The two apps have separate settings. This edition focuses on the AI agent panel.

## Connect agents

Open **Settings → AI agents** and enable the providers you use. Local tracking can work without hooks. Review each proposed change before connecting hooks or the OpenCode plugin. For Codex, review the entries in the CLI with `/hooks`. Some tools require a new session after changing their settings.

| Tool | Local tracking | What connecting adds | Plan or usage data |
| --- | --- | --- | --- |
| Claude Code, Codex | Sessions and steps | Waiting and approvals | Plan limits |
| Antigravity | Sessions, steps and waiting | Faster step updates | Limits via the running app or `agy` |
| OpenCode 2.x | Sessions and steps | Waiting and approvals | Today's tokens and cost |
| Cursor | Requires hooks | Sessions and steps | Unavailable |
| Gemini CLI | Requires hooks | Sessions, steps and waiting | Unavailable |

**Approvals** apply to individual requests. Read the full action before choosing **Allow once**. If the app is unavailable, the request expires or you choose to answer in the tool, Knotch leaves the decision to the original tool. Automatic approval banners show the tool name. The full request is visible in the approval panel and may include sensitive data.

**Plan limits** may invoke `claude -p /usage`, `codex app-server` or `agy usage` using the tool's existing login. These commands can contact their services. For a running Antigravity instance, Knotch can query its local daemon using the port and token from that instance's metadata. You can disable plan limits in Settings. Provider formats and local interfaces can change.

## Local data

- Preferences and task history live in Electron's application data directory for Knotch Desktop. History holds at most 500 entries, with a default retention of 14 days. You can clear it in Settings.
- A background worker reads local session files and queries SQLite in read-only mode. Task metadata can contain project names and error messages. Redaction is best effort. Turn off command previews when sharing your screen.
- The hooks use `~/.knotch-desktop/bin` and a local Unix socket or Windows named pipe. Long Unix paths use a private directory under `/tmp`. Knotch backs up existing provider configuration files in its application data directory before changing them.
- The existing icon artwork and dependency notices are listed in [Third-party notices](THIRD_PARTY_NOTICES.md).

## Build and verify

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check, run tests and build production bundles |
| `npm run smoke` | Launch Electron with a temporary home and a synthetic Codex session on macOS or Linux with a display |
| `npm run bench` | Measure individual session updates, event batches, serialized patch sizes, strip calculations and detection of a newly created log |
| `npm run bench:open` | Measure panel opening after 60 seconds of inactivity in an isolated Electron profile |
| `npm run bench:idle -- 300 --verify` | On macOS, measure a five-minute pause, five reopens, CPU time and memory for the Electron process tree |
| `npm run pack:mac` | Build a locally signed DMG for the current Mac architecture |
| `npm run pack:win` | Build the Windows installer on Windows |
| `npm run pack:linux` | Build the AppImage on Linux |
| `npm run pack:win:zip` or `npm run pack:linux:tar` | Build portable x64 archives |

Packages go in `release/`. The default macOS build uses an ad hoc signature and has no Apple notarization. To test the packaged executable, run `node bench/smoke.mjs "/path/to/Knotch Desktop.app/Contents/MacOS/Knotch Desktop"`.

See [measurement results and reproduction steps](BENCHMARKS.md). The benchmark replays 100 bursts of 100 synthetic events across 64 sessions with 500 history entries. It reports medians after warm-up. JSON byte counts estimate payload size. The new-file measurement starts immediately after the watcher starts in an empty folder. It depends on the file system and scheduling. These measurements cover specific operations and do not represent total application speed.

The opening benchmark needs a display on macOS or Linux. Use `npm run bench:open -- 180 --hover --verify` to simulate approaching the panel after three minutes and verify the session list and approval visibility. Add `--large` to check scrolling and live updates across 64 sessions. This briefly opens a separate window with test data. It leaves the system cursor and your provider settings alone.

For ten minutes of inactivity on macOS, run `npm run bench:idle -- 600 --verify`. The sampler runs outside Electron. Add `--samples` to see individual readings, `--empty` to remove the four simulated sessions, `--glide` to model a longer approach, or `--direct` for a command without a mouse approach. The timed pauses take real wall-clock time.

## Platform notes

Knotch shows one display at a time. Session navigation depends on the host tool and OS. On macOS, selecting a terminal tab may trigger an Automation permission prompt. Linux uses X11 or XWayland and may need `xdotool` or `wmctrl` for window activation. Windows cannot determine the owning process from a Codex log alone.

For development, `KNOTCH_NOTCH=185x32` simulates a camera housing, `KNOTCH_PLAIN=1` selects fallback icons and `KNOTCH_DATA=<folder>` changes app data storage. Changing that folder alone leaves the hook channel and provider directories unchanged. `KNOTCH_CAPTURE=<existing folder>` runs a visual check and saves images of Knotch's windows. Use test data to avoid capturing private session information.

## License

Knotch Desktop is licensed under the [MIT License](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for the licenses and credits for dependencies and artwork.
