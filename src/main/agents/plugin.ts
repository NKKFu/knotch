export const PLUGIN_ID = 'app.knotch.desktop.bridge'

/** OpenCode 2.x has plugins instead of hooks. It is a file of its own, so removing it touches nothing else. */
export const openCodePlugin = (socket: string): string => `// ${PLUGIN_ID} v1 — created by Knotch. It can be removed in Knotch > Settings > AI Agents.
// Sends session state to Knotch over a local socket. Never sends prompts, replies or tool output.
import net from "node:net"
import { lstatSync } from "node:fs"
import { dirname } from "node:path"

const SOCKET = ${JSON.stringify(socket)}
const TYPES = [
  "session.created", "session.deleted", "session.execution.started", "session.execution.succeeded",
  "session.execution.failed", "session.execution.interrupted", "session.tool.called", "session.tool.success",
  "session.tool.failed", "permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled",
]

function send(payload, reply) {
  if (SOCKET.startsWith("/tmp/knotch-channel-")) {
    const stat = lstatSync(dirname(SOCKET), { throwIfNoEntry: false })
    if (!stat?.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) return Promise.resolve("")
  }
  return new Promise((resolve) => {
    let output = ""
    const socket = net.createConnection(SOCKET)
    socket.setTimeout(reply ? 595000 : 3000, () => socket.destroy())
    socket.on("connect", () => {
      socket.write(JSON.stringify({ v: 1, provider: "opencode", time: Date.now(), reply, ppid: process.pid, payload }) + "\\n")
      if (!reply) socket.end()
    })
    socket.on("data", (chunk) => { output += chunk })
    socket.on("error", () => resolve(""))
    socket.on("close", () => resolve(output))
  })
}

const brief = (value) => {
  const out = {}
  for (const key of ["command", "description", "filePath", "file_path", "path", "pattern", "query", "url"])
    if (typeof value?.[key] === "string") out[key] = value[key].slice(0, 400)
  return out
}

export default {
  id: "${PLUGIN_ID}",
  setup(ctx) {
    const controller = new AbortController()
    const directories = new Map()
    const directoryOf = async (sessionID) => {
      if (!directories.has(sessionID)) {
        const session = await ctx.session.get({ sessionID }).catch(() => undefined)
        const info = session?.data ?? session
        directories.set(sessionID, info?.location?.directory ?? info?.directory ?? null)
      }
      return directories.get(sessionID)
    }
    const handle = async (event) => {
      const data = event.data ?? event.properties ?? {}
      const sessionID = data.sessionID ?? data.form?.sessionID ?? data.info?.id
      if (!sessionID) return
      const cwd = event.type === "session.deleted" ? directories.get(sessionID) : await directoryOf(sessionID)
      // Each open folder loads its own copy of the plugin; only the one that owns the session speaks for it.
      if (cwd && cwd !== ctx.location.directory) return
      const payload = {
        hook_event_name: event.type, session_id: sessionID, cwd: cwd ?? ctx.location.directory,
        request_id: event.type === "permission.asked" ? data.id : data.requestID ?? data.id,
        tool_name: data.tool ?? data.name ?? data.action, tool_input: brief(data.input), resources: data.resources,
        error: typeof data.error?.message === "string" ? data.error.message.slice(0, 300) : undefined,
      }
      if (event.type !== "permission.asked") return void send(payload, false)
      const decision = await send(payload, true)
      if (decision === "once" || decision === "reject")
        await ctx.permission.reply({ sessionID, requestID: data.id, decision }).catch(() => {})
    }
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: TYPES, signal: controller.signal })) void handle(event).catch(() => {})
      } catch {}
    })()
    return () => controller.abort()
  },
}
`
