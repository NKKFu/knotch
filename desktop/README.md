# Knotch Desktop

Knotch's AI features on macOS, Windows and Linux, written in TypeScript with Electron and React. It needs neither Xcode nor compiling anything native; on macOS it uses `koffi`, a prebuilt library, to keep the notch in place when the desktop is shown. The Swift app in the rest of this repository is separate and unchanged.

## What it does

- Shows Claude Code, Codex, Antigravity, OpenCode, Cursor and Gemini CLI sessions beside the notch, or in a small pill at the top of screens without one
- Opens on hover with every session, its current step, elapsed time and context used
- Shows how much of each plan limit is left and when it resets
- Lets you allow or deny permission requests, once you connect the hooks in Settings > AI agents
- Tells you when an agent finishes, fails or needs you, with sounds you choose, and keeps a history
- On macOS, steps aside when you move along the menu bar into either end, and returns about a second after you leave it
- Goes to the agent waiting for an answer with a keyboard shortcut

The ring around each icon shows its state: purple while thinking, blue while using a tool, and yellow when the reply is over but a command or subagent it started is still running. A steady yellow ring with a **!** means the agent is waiting for you.

| Tool | Without setup | With its hooks or plugin | Usage |
| --- | --- | --- | --- |
| Claude Code, Codex | Sessions and steps | Waiting and approvals | Plan limits |
| Antigravity | Sessions, steps and waiting | More immediate steps | Plan limits, while its app is open or with its `agy` command |
| OpenCode 2.x | Sessions and steps | Waiting and approvals | Tokens and cost today |
| Cursor | Nothing | Sessions and steps | Not published |
| Gemini CLI | Nothing | Sessions, steps and waiting | Not published |

## Run it

You need Node.js 22.12 or later.

```bash
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm test` | Runs the tests |
| `npm run typecheck` | Checks the types |
| `npm run pack:mac` | Creates a `.dmg` in `release/` |
| `npm run pack:win` | Creates the Windows installer; run it on Windows |
| `npm run pack:linux` | Creates an AppImage; run it on Linux |
| `npm run pack:win:zip`, `npm run pack:linux:tar` | Portable versions, which can also be built on a Mac |

## How it works

- **Look.** Sizes, colors and movements follow the Swift app, without delays and with quicker springs. On macOS, tool icons come from the installed apps and symbols from the system, both read while running; other systems show the tools' marks, from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT), and matching symbols. `KNOTCH_PLAIN=1` shows those on a Mac.
- **Motion.** The silhouette is made of pieces that only move and scale. Every frame is computed in advance and played by the graphics card, so a busy computer does not make it stutter.
- **Position.** macOS gives the exact notch size to its own scripting tool, `osascript`. The window never changes size: it lets clicks through except where Knotch is drawn.
- **Sessions.** Read from the tools' local logs in `~/.claude`, `~/.codex` and `~/.gemini`, from OpenCode's session tables, and from the state of the latest steps in Antigravity's database. Only the tool name and its target are used, with secrets hidden.
- **Approvals.** The hooks run a small script on Knotch's own Electron, which talks to the app over a Unix socket, or a named pipe on Windows. If Knotch is closed, the agent asks as usual.
- **Limits.** Asked to each tool's own command (`claude -p /usage`, `codex app-server`, `agy usage`), with the tool's own login. Antigravity's open app is asked directly, through its local server: Knotch reads the port and key the app leaves in `~/.gemini/antigravity/daemon`, uses the key only for that request on this computer and does not keep it. This is not a documented interface, so an update of Antigravity may stop it. No account credentials are read.

## Limits of this version

- Hiding or changing behavior over full-screen apps is not available, and Knotch shows on one display at a time.
- Only the AI features are here. The Swift app's music, system, files, calendar, clipboard, shortcuts and terminal tabs, and its system indicators, are not.
- There is no trackpad feedback, which Electron does not offer.
- Clicking a session opens its chat when it runs in the Claude or ChatGPT app. On macOS it selects the exact tab in Terminal and iTerm, after macOS asks for permission once, and the project's window in VS Code, Cursor, Antigravity and Zed. Elsewhere it brings the app forward. On Linux this needs `xdotool` or `wmctrl`. On Windows, sessions known only from Codex logs cannot be opened.
- On Linux it runs through XWayland, because Wayland does not let apps place their own windows.
- If the Swift app is also connected, both receive every request. Disconnect one of them.

## Development

`KNOTCH_NOTCH=185x32` simulates a notch on any screen. `KNOTCH_DATA=<folder>` keeps settings apart. `KNOTCH_CAPTURE=<folder>` saves pictures of Knotch's own windows, walks a pretend cursor into it from each side, and prints how smoothly the panel opens.
