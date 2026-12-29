import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import type { Command, KnotchAPI, Snapshot, StatePatch } from '@shared/types'
import { translate } from '@shared/locale'
import { applyPatch, applyWidgets } from '@shared/updates'

declare global { interface Window { knotch: KnotchAPI } }

export const useKnotch = create<Snapshot>()(() => ({}) as Snapshot)
export const send = (command: Command) => window.knotch.send(command)

/** Listens before asking, so no change between the two is lost. */
export async function connect(): Promise<void> {
  const early: StatePatch[] = []
  const apply = ({ widgets, ...patch }: StatePatch) => useKnotch.setState(state => ({
    ...applyPatch(state.agents, patch), ...(widgets && { widgets: applyWidgets(state.widgets!, widgets) })
  }))
  let ready = false
  window.knotch.onPatch(patch => { if (ready) apply(patch); else early.push(patch) })
  useKnotch.setState(await window.knotch.snapshot(), true)
  for (const patch of early) apply(patch)
  document.documentElement.lang = useKnotch.getState().prefs.language
  useKnotch.subscribe(({ prefs }, previous) => {
    if (previous.prefs.language !== prefs.language) document.documentElement.lang = prefs.language
  })
  ready = true
}
export function useText() {
  const language = useKnotch(s => s.prefs.language)
  return (label: string) => translate(language, label)
}

function clock(every: number) {
  let now = Date.now(), timer: ReturnType<typeof setInterval>
  const subscribers = new Set<() => void>()
  return {
    // With nobody listening the time stands still, so the first look after a pause brings it up to date.
    read: () => { if (!subscribers.size && Date.now() - now >= every) now = Date.now(); return now },
    subscribe: (update: () => void) => {
      if (!subscribers.size) {
        now = Date.now()
        timer = setInterval(() => { now = Date.now(); for (const notify of subscribers) notify() }, every)
      }
      subscribers.add(update)
      return () => { subscribers.delete(update); if (!subscribers.size) clearInterval(timer) }
    }
  }
}
const clocks = new Map<number, ReturnType<typeof clock>>()
const still = () => () => {}
/** One timer per refresh rate, running only while a visible component needs it. `on`: whether anything is counting. */
export function useNow(every = 1000, on = true): number {
  let shared = clocks.get(every)
  if (!shared) clocks.set(every, shared = clock(every))
  return useSyncExternalStore(on ? shared.subscribe : still, shared.read)
}
