# Limitations

## macOS

- **Now Playing.** Apple closed this reading to other apps in macOS 15.4. Knotch uses mediaremote-adapter, which goes through the system's Perl. A macOS update could break it; the tab then says media is unavailable.
- **Volume and brightness.** The only way to avoid two indicators is to take over the keys, which needs the Accessibility permission. That is why it is off by default. Brightness uses a private interface and works on the built-in display only.
- **Temperature and GPU.** These come from undocumented interfaces. If they stop answering, the value disappears; nothing is estimated.
- **Bluetooth.** Knotch announces the charge of headphones only when macOS itself reports it.
- **Clipboard.** Passwords are ignored when the source app marks the content as confidential. Without that mark they cannot be recognized. The history has no encryption of its own.
- **Distribution.** The app has a development signature and is not notarized, which requires a paid Apple account.
- **Live Activities.** Unlike the iPhone's Dynamic Island, Knotch cannot receive Live Activities from other apps, because macOS offers no interface for it.

## Menu bar

- macOS does not tell an app where other apps' icons are, so activity beside the notch can cover menus and icons. Move along the bar into either end to hide Knotch; it returns 0.9 s after the cursor leaves the bar.
- To know which edge the cursor came through, Knotch keeps its last position outside the app in memory. Nothing is saved.
- In Settings > General you can turn this gesture off or put the activity below the notch, where four icons fit.
- The type of space (desktop or full screen) comes from a private macOS interface. If it changes, Knotch goes back to inferring it from the windows.

## Keep open

While the panel is pinned, notices for volume, brightness and finished tasks do not appear over it. The pin is not remembered after Knotch reopens.

## Agents

| Tool | Without setup | With hooks or plugin | Limits |
| --- | --- | --- | --- |
| Claude Code | State, every step and when it waits for you | Approve from Knotch | 5 hours and weekly, from `claude -p "/usage"` |
| Codex CLI and desktop | State and every step | Approve from Knotch | The plan's, from `codex app-server` |
| Antigravity | State and every step | Nothing more | 5 hours and weekly, from `agy usage` |
| OpenCode 2.x | State and every step | Approve from Knotch | None of its own; shows today's tokens and cost |
| Cursor | Only whether it is open | Steps | Not published |
| Gemini CLI | Nothing | Steps and waiting | Not published |

- **Waiting for you.** Claude Code records when it asks for permission or asks a question. Codex and OpenCode only tell through hooks or the plugin. Antigravity does not tell.
- **Approving needs hooks.** Reading files shows what is happening but gives no way to answer the agent.
- **Where limits come from.** Knotch runs the tool's official command, which uses the tool's own login. No model is called and Knotch reads no credentials. The query runs when the tab opens, at most every 3 minutes, and can be turned off in Settings > AI Agents.
- **Antigravity.** The card shows the most used model family; hover to see them all. Google has not said publicly whether other apps may display the output of `agy usage`.
- **Codex.** It only runs hooks you trust: after connecting, open the CLI and use `/hooks`.
- **Internal formats.** The local logs are not stable interfaces. If a format changes, the session or step stops appearing; the hooks keep working.
- **What is read.** From transcripts, Knotch uses only the tool name and its target, with secrets hidden. In OpenCode's database it queries only the session tables.
- **Icons.** They are read from the apps installed on the Mac and do not ship with Knotch. Without the app, a letter is shown.
- **Opening a session.** A click opens the exact tab in Terminal and iTerm. In editors such as VS Code and Cursor it opens the project's window. Other apps are only brought forward.
- **Exact conversation.** For the Claude app, ChatGPT/Codex, Antigravity and OpenCode, the click opens the app, not the specific conversation.
