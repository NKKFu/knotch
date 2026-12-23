import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { Command, KnotchAPI, Snapshot } from '@shared/types'

declare global { interface Window { knotch: KnotchAPI } }

export const useKnotch = create<Snapshot>()(() => ({}) as Snapshot)
export const send = (command: Command) => window.knotch.send(command)

/** Listens before asking, so no change between the two is lost. */
export async function connect(): Promise<void> {
  const early: Partial<Snapshot>[] = []
  let ready = false
  window.knotch.onPatch(patch => { if (ready) useKnotch.setState(patch); else early.push(patch) })
  useKnotch.setState(await window.knotch.snapshot(), true)
  for (const patch of early) useKnotch.setState(patch)
  ready = true
}
/** The current time, refreshed only while something on screen needs it. */
export function useNow(every = 1000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t) }, [every])
  return now
}
