import { writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, Display } from 'electron'
import type { Overlay } from './overlay'

/** Development only: `KNOTCH_CAPTURE=<folder>` saves pictures of Knotch's own windows, never of the screen, and prints where they are. */
export function capture(overlay: Overlay, openSettings: (pane?: string) => void, settings: () => BrowserWindow | null, display: Display): void {
  const folder = process.env['KNOTCH_CAPTURE']!
  const save = async (window: BrowserWindow, name: string) => writeFileSync(join(folder, `${name}.png`), (await window.webContents.capturePage()).toPNG())
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  void (async () => {
    await wait(2500)
    console.log('display', JSON.stringify(display.bounds), 'work area', JSON.stringify(display.workArea), 'window', JSON.stringify(overlay.window.getBounds()))
    await save(overlay.window, 'closed')
    // How smooth opening is: frames drawn in the first 700 ms, and what blocked the longest one.
    for (let i = 0; i < 4; i++) {
      const report = overlay.window.webContents.executeJavaScript(`new Promise(done => {
        const at = [], slow = [], start = performance.now(), step = () => { at.push(performance.now() - start); if (at.at(-1) < 700) requestAnimationFrame(step); else setTimeout(() => {
          const gaps = at.slice(1).map((t, i) => [Math.round(t - at[i]), Math.round(at[i])]).sort((a, b) => b[0] - a[0]).slice(0, 3)
          done('frames ' + at.length + ' · longest ' + gaps.map(g => g[0] + ' ms at ' + g[1]).join(', ') + ' · blocked ' + (slow.join(', ') || 'never')) }, 50) }
        new PerformanceObserver(list => list.getEntries().forEach(e => slow.push(Math.round(e.duration) + ' ms at ' + Math.round(e.startTime - start)))).observe({ type: 'longtask' })
        requestAnimationFrame(step) })`) as Promise<string>
      await wait(100)
      overlay.expand()
      console.log(await report, "· load", loadavg()[0]!.toFixed(1), "· at", Math.round(performance.now()))
      if (i < 3) { overlay.collapse(); await wait(900) }
    }
    await wait(Number(process.env['KNOTCH_CAPTURE_WAIT'] ?? 1500))
    await save(overlay.window, 'open')
    await wait(4000)
    await save(overlay.window, 'later')
    overlay.collapse()
    await wait(900)
    await save(overlay.window, 'sides')
    overlay.expand()
    await wait(600)
    const label = process.env['KNOTCH_CAPTURE_CLICK']
    if (label) await overlay.window.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)})?.click()`)
    overlay.collapse()
    await wait(900)
    // Walks a pretend cursor into Knotch: along the menu bar it steps aside, from below it opens.
    const real = overlay.cursor, middle = display.bounds.x + display.bounds.width / 2, top = display.bounds.y
    const walk = async (name: string, path: [number, number][]) => {
      for (const [dx, y] of path) { overlay.cursor = () => ({ x: Math.round(middle + dx), y: top + y }); await wait(40) }
      await wait(500)
      console.log(name, overlay.describe())
      await save(overlay.window, name)
      overlay.cursor = () => ({ x: middle, y: top + 700 })
      await wait(1600)
      console.log('  then away', overlay.describe())
    }
    const along = Array.from({ length: 30 }, (_, i): [number, number] => [-600 + i * 20, 15])
    await walk('from-left', along)
    await walk('from-right', along.map(([dx, y]) => [-dx, y]))
    await walk('from-below', Array.from({ length: 20 }, (_, i): [number, number] => [0, 400 - i * 21]))
    overlay.cursor = real
    for (const pane of ['general', 'tabs', 'agents', 'motion', 'shortcuts']) {
      openSettings(pane)
      await wait(1500)
      for (const [i, part] of ['top', 'bottom'].entries()) {
        await settings()!.webContents.executeJavaScript(`document.querySelector('main').scrollTo(0, ${i} * 99999)`)
        await wait(250)
        await save(settings()!, `settings-${pane}-${part}`)
      }
    }
    console.log('captured')
  })()
}
