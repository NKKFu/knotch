import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export interface Sparkle {
  check: (filename: string) => void
  accept: (install: number) => number
  status: () => string
  cancel: () => void
}

let driver: Sparkle | undefined

export async function loadSparkle(): Promise<Sparkle> {
  if (!driver) {
    const { default: koffi } = await import('koffi')
    const library = koffi.load(join(process.resourcesPath, '../Frameworks/KnotchSparkle.dylib'))
    driver = {
      check: library.func('void knotchSparkleCheck(const char *filename)'),
      accept: library.func('int knotchSparkleAccept(int install)'),
      status: library.func('const char *knotchSparkleStatus(void)'),
      cancel: library.func('void knotchSparkleCancel(void)')
    }
  }
  return driver
}

// No polling while idle or waiting for the user. Calls run on the macOS main
// thread. Only Sparkle's verified ready state can enable a restart.
export async function prepareUpdate(bridge: Sparkle, version: string, filename: string,
  progress: (percent: number) => void): Promise<() => Promise<void>> {
  const wait = async (phase: string, timeout: number) => {
    const deadline = Date.now() + timeout
    for (;;) {
      const status = bridge.status()
      if (status !== phase && !status.startsWith(phase + ':')) return status
      if (Date.now() >= deadline) throw Error('Sparkle timed out')
      if (phase === 'downloading') progress(Number(status.split(':')[1]))
      await delay(150)
    }
  }
  try {
    bridge.check(filename)
    const offer = await wait('checking', 60_000)
    if (offer === 'available:' + version) {
      if (!bridge.accept(0) || await wait('downloading', 15 * 60_000) !== 'ready')
        throw Error('Sparkle could not prepare the update')
    } else if (offer !== 'ready:' + version) throw Error('Sparkle release mismatch')
  } catch (error) {
    bridge.cancel()
    throw error
  }
  progress(100)
  return async () => {
    if (!bridge.accept(1)) throw Error('Update is no longer ready')
    // Sparkle will request normal termination and relaunch the same bundle.
    // If installation fails while we are still running, surface the error.
    try {
      await wait('installing', 60_000)
      throw Error('Knotch did not restart')
    } finally {
      bridge.cancel()
    }
  }
}
