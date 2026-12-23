# Architecture

The app target (`App/`) only creates the modules and connects them. The logic lives in the `Packages/KnotchKit` package, with one target per module.

| Module | Responsibility |
| --- | --- |
| KnotchCore | Preferences, state, notices and the single precedence rule between the seven visual states |
| AnimationEngine | Analytic spring and notch silhouette, as frames computed for 120 Hz |
| NotchWindow | Non-activating panel per screen, cursor, gestures, dragging and full screen |
| WidgetSystem | `NotchWidget` protocol, registry, order and visual components |
| MediaManager | Now Playing, artwork, dominant color and audio spectrum |
| AgentManager | Model, event reducer, history and interface for the agents |
| Integrations | One adapter per tool, the local server and safe configuration editing |
| SystemMonitor, FileShelf, ClipboardManager, Productivity | Widgets |
| NotificationManager | System indicators and sounds |
| Settings | Settings window |

`Helper/` is `knotch-hook`, the program the agents' hooks call. `Vendor/` holds mediaremote-adapter, unmodified.

In names, "Knotch" is the product and "Notch" is the hardware: `NotchWindow` and `NotchShape` deal with the physical notch.

## How an agent event reaches the screen

1. **Source.** Either a hook runs `knotch-hook`, which sends a summary over a Unix socket, or an adapter notices a change in the tool's local logs.
2. **Adapter.** The tool's own format becomes an `AgentEvent`, the vocabulary shared by all tools.
3. **Reducer.** `AgentStore` applies the event to its session. An older event never reverts a newer state, and a session with hooks ignores the state read from logs.
4. **Interface.** The widget publishes a compact item or a notice to `NotchState`, and each screen's window decides which phase to show.

For a permission request, the hook's connection stays open until you answer.

## Decisions

- **Animation.** The silhouette is a Core Animation mask. The whole curve is computed in advance and handed to the window server, so the app does no work per frame. Interrupting it midway preserves position and velocity.
- **At rest.** No loop runs while the panel is closed. Tracking areas and event monitors report the cursor, FSEvents reports sessions, and the media stream only writes when something changes. There are two exceptions: the clipboard, when turned on, because macOS does not announce its changes, and a cleanup once a minute while there are agent sessions.
- **Focus.** The panel is a non-activating `NSPanel`. It takes the keyboard only when you click a text field.
- **Clicks.** The open panel's window is larger than its drawing, to fit the shadow. Outside the drawing, the window ignores the mouse so clicks reach the app behind.
- **Opening or hiding.** The last cursor position outside Knotch tells which edge it came through. The ends hide it; the bottom edge opens it.
- **Approvals.** A request stays on screen until you answer, the time runs out or the agent quits. In the last two cases Knotch decides nothing and the tool follows its normal flow.
- **Privacy.** `knotch-hook` works from a list of allowed fields. Prompts, replies and tool output never leave it. The channel is a Unix socket only your user can reach.

- **Files kept open.** FSEvents reports a file only when it is closed, and Codex keeps its logs open. Those files are watched one by one, by descriptor.
- **Diagnostics.** Window captures and simulated actions are inside `#if DEBUG`, so Release builds do not contain them. Only `toggle`, `expand`, `collapse` and `status` are public.

## Where data lives

| Path | Content |
| --- | --- |
| `~/Library/Application Support/Knotch` | Preferences, agent history, shelf references and, if kept, the clipboard history |
| `~/.knotch/knotch.sock` | Local channel for hooks and scripts |
| `~/.knotch/bin/knotch-hook` | Copy of the helper used by the hooks |

## Add a widget

1. Add a case to `WidgetID`.
2. Implement `NotchWidget`. `compactItem` defines what appears on the sides, and `setVisible` says when collecting data is worthwhile.
3. Register the instance in `AppDelegate`.

## Add an agent adapter

1. Add a case to `AgentProvider`.
2. Implement `AgentAdapter` and translate the tool's message into an `AgentEvent`.
3. If the tool accepts outside decisions, implement `permission` and `reply`.
4. Add the adapter to `AgentHub`, and a test with the tool's real format and made-up values.

Adapters never depend on each other.
