import type { Hub } from '../src/main/hub'
import { defaults } from '../src/shared/defaults'
import { emptyAgents } from '../src/main/agents/store'
import { metricsFrom } from '../src/shared/geometry'
import type { Snapshot } from '../src/shared/types'

/** A hub without Electron, applying changes at once. */
export function fakeHub(platform = 'darwin'): Hub {
  const listeners = new Set<(patch: Partial<Snapshot>) => void>()
  const hub = {
    state: { platform, version: '0', metrics: metricsFrom({ width: 185, height: 32 }, 33), phase: 'idle', pinned: false, peeking: false, notice: null, prefs: defaults(platform), agents: emptyAgents(), art: { apps: {}, symbols: {} } } as Snapshot,
    set(patch: Partial<Snapshot>) { hub.state = { ...hub.state, ...patch }; for (const listener of listeners) listener(patch) },
    onPatch(listener: (patch: Partial<Snapshot>) => void) { listeners.add(listener); return () => listeners.delete(listener) }
  }
  return hub as unknown as Hub
}
