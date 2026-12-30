import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentService } from '../src/main/agents/service'
import { AgentStore } from '../src/main/agents/store'
import { fakeHub } from './helpers'

const { openExternal, openApp } = vi.hoisted(() => ({
  openExternal: vi.fn<(link: string) => Promise<void>>(),
  openApp: vi.fn<() => Promise<boolean>>()
}))
vi.mock('electron', () => ({ shell: { openExternal } }))
vi.mock('../src/main/agents/processes', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/agents/processes')>(), openApp
}))

const sessionID = '019a1b2c-0000-7000-8000-0123456789ab'
const threadID = '124b9476-fe9a-4f3c-a42a-3f8b2003e57a'
const environmentID = 'ca407259-4a68-4a5c-9cbc-c4f48d036a96'
let folder: string
let db: DatabaseSync
let service: AgentService

beforeEach(() => {
  vi.resetAllMocks()
  folder = mkdtempSync(join(tmpdir(), 'knotch-t3-'))
  vi.stubEnv('T3CODE_HOME', folder)
  const state = join(folder, 'userdata')
  mkdirSync(state)
  writeFileSync(join(state, 'environment-id'), environmentID + '\n')
  db = new DatabaseSync(join(state, 'statev2.sqlite'))
  db.exec('CREATE TABLE orchestration_v2_projection_provider_threads (driver TEXT, thread_id TEXT, payload_json TEXT)')
  const hub = fakeHub()
  const store = new AgentStore(hub, folder, () => {}, () => {}, () => {})
  store.apply({ provider: 'codex', sessionID, time: Date.now(), origin: 'hook', kind: { type: 'turnStarted' } })
  service = new AgentService(hub, store, folder, () => '')
})

afterEach(() => {
  db.close()
  rmSync(folder, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function mapThread(id: string) {
  db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?)')
    .run('codex', id, JSON.stringify({ nativeThreadRef: { nativeId: sessionID } }))
}

it('opens the exact T3 Code thread for a mapped Codex session', async () => {
  mapThread(threadID)
  await service.open(`codex:${sessionID}`)
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(`t3code://threads/${environmentID}/${threadID}`)
  expect(openApp).not.toHaveBeenCalled()
})

it('uses the usual opener when the T3 Code mapping is missing or ambiguous', async () => {
  await service.open(`codex:${sessionID}`)
  mapThread(threadID)
  mapThread('be5c22f3-f630-422a-b7ba-50088839f052')
  await service.open(`codex:${sessionID}`)
  expect(openExternal).not.toHaveBeenCalled()
  expect(openApp).toHaveBeenCalledTimes(2)
})

it('uses the usual opener when the T3 Code link cannot be launched', async () => {
  mapThread(threadID)
  openExternal.mockRejectedValueOnce(new Error('No handler'))
  await service.open(`codex:${sessionID}`)
  expect(openExternal).toHaveBeenCalledTimes(1)
  expect(openApp).toHaveBeenCalledExactlyOnceWith('codex')
})
