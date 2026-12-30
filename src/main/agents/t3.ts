import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { rows } from './database'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** T3 stores its own thread ID alongside the native Codex ID. Resolve it only when opening a session. */
export function t3ThreadLink(sessionID: string): string | null {
  if (!UUID.test(sessionID)) return null
  const state = join(process.env.T3CODE_HOME?.trim() || join(homedir(), '.t3'), 'userdata')
  let environmentID: string
  try { environmentID = readFileSync(join(state, 'environment-id'), 'utf8').trim() }
  catch { return null }
  if (!UUID.test(environmentID)) return null

  const matches = rows(join(state, 'statev2.sqlite'), `
    SELECT DISTINCT thread_id FROM orchestration_v2_projection_provider_threads
    WHERE driver = 'codex' AND thread_id IS NOT NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId') END = ?
    LIMIT 2
  `, sessionID)
  const threadID = matches?.length === 1 ? matches[0]?.['thread_id'] : undefined
  return typeof threadID === 'string' && UUID.test(threadID) ? `t3code://threads/${environmentID}/${threadID}` : null
}
