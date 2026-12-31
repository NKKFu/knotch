// Real renderer, temporary profile and synthetic sessions. No provider is contacted.
const { spawnSync } = require('node:child_process')
const { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const windows = process.platform === 'win32'
const { connect } = require('node:net')
const { setTimeout: wait } = require('node:timers/promises')
const assert = require('node:assert/strict')

if (!process.versions.electron) {
  const root = resolve(__dirname, '..')
  const home = mkdtempSync(join(windows ? tmpdir() : '/tmp', 'knotch-open-')), data = join(home, 'data')
  try {
    mkdirSync(data)
    cpSync(join(root, 'out'), join(home, 'out'), { recursive: true })
    cpSync(__filename, join(home, 'open.cjs'))
    for (const dir of ['resources', 'node_modules']) symlinkSync(join(root, dir), join(home, dir), windows ? 'junction' : 'dir')
    writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'knotch-opening-test', main: 'open.cjs', version: '0.0.1' }))
    const glide = process.argv.includes('--glide')
    const hover = glide || process.argv.includes('--hover')
    writeFileSync(join(data, 'preferences.json'), JSON.stringify({ format: 5, tabs: ['music', 'agents', 'system', 'files', 'calendar', 'time', 'shortcuts'], agentPassive: false, agentUsage: false,
      agentProviders: ['codex'], trigger: hover ? 'hover' : 'click', sounds: false, agentNotifyDone: false, agentNotifyWaiting: false }))
    const env = { ...process.env, HOME: home, USERPROFILE: home, KNOTCH_DATA: data, CODEX_HOME: join(home, 'codex'), XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), KNOTCH_NOTCH: process.argv.includes('--flat') ? '0x0' : process.platform === 'darwin' ? '185x32' : '', KNOTCH_PLAIN: '1' }
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'KNOTCH_CAPTURE', 'KNOTCH_CAPTURE_CLICK']) delete env[key]
    const idle = Number(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 60)
    assert.ok(idle >= 1 && idle <= 600)
    env.KNOTCH_PAUSE = String(idle)
    env.KNOTCH_BENCH_DRAG = process.argv.includes('--drag') ? '1' : '0'
    env.KNOTCH_HOVER_TEST = hover ? '1' : '0'
    env.KNOTCH_GLIDE_TEST = glide ? '1' : '0'
    env.KNOTCH_VERIFY_PANEL = process.argv.includes('--verify') ? '1' : '0'
    env.KNOTCH_VERIFY_MOTION = process.argv.includes('--check-motion') ? '1' : '0'
    env.KNOTCH_SESSION_COUNT = process.argv.includes('--empty') ? '0' : process.argv.includes('--large') ? '64' : '4'
    const child = spawnSync(require('electron'), [home], { env, stdio: 'inherit', timeout: (idle + 90) * 1000 })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally { rmSync(home, { recursive: true, force: true }) }
} else {
  const { app, BrowserWindow, screen } = require('electron')
  assert.equal(realpathSync(process.env.HOME), realpathSync(__dirname))
  require('./out/main/index.js')
  app.whenReady().then(measure).then(() => app.quit(), e => { console.error(e); app.exit(1) })

  async function measure() {
    const endpoint = windows ? '\\\\.\\pipe\\knotch-desktop-' + createHash('sha256').update(process.env.USERPROFILE.toLowerCase()).digest('hex').slice(0, 16)
      : join(__dirname, '.knotch-desktop/hook.sock')
    const request = msg => new Promise((resolve, reject) => {
      const socket = connect(endpoint)
      let reply = ''
      socket.on('connect', () => socket.write(JSON.stringify({ v: 1, ...msg }) + '\n'))
        .on('data', s => { reply += s }).on('error', reject).on('end', () => resolve(reply))
    })
    const ctl = name => request({ ctl: [name] })
    for (let i = 0; i < 200; i++) {
      if (await ctl('status').catch(() => '')) break
      await wait(50)
    }
    const window = BrowserWindow.getAllWindows()[0]
    assert.ok(window)
    const hover = process.env.KNOTCH_HOVER_TEST === '1'
    const glide = process.env.KNOTCH_GLIDE_TEST === '1'
    const bounds = window.getBounds(), x = bounds.x + bounds.width / 2
    let depth = 650, cursorOffset = 0
    // Isolated test process only. Synthesizing input here never moves the system cursor.
    if (hover) {
      // Keep real clicks on the user's desktop, even during a simulated
      // full-display drag. sendInputEvent still targets the renderer directly.
      const ignore = window.setIgnoreMouseEvents.bind(window)
      window.setIgnoreMouseEvents = () => ignore(true)
      ignore(true)
      const readCursor = screen.getCursorScreenPoint.bind(screen)
      screen.getCursorScreenPoint = () => {
        // Include the native cursor query in CPU samples, but never move the real pointer.
        readCursor()
        return { x: x + cursorOffset, y: bounds.y + depth }
      }
    }
    const move = y => {
      depth = y
      if (process.platform !== 'linux') window.webContents.emit('before-mouse-event', { preventDefault() {} }, { type: 'mouseMove', x: bounds.width / 2, y })
    }
    const evaluate = expression => window.webContents.executeJavaScript(expression)
    const until = async expression => {
      for (let i = 0; i < 100; i++) {
        if (await evaluate(expression)) return
        await wait(25)
      }
      assert.fail('Expected ' + expression)
    }
    const count = Number(process.env.KNOTCH_SESSION_COUNT)
    const startSession = i => request({ provider: 'codex', payload: { session_id: String(i), hook_event_name: 'PreToolUse',
      cwd: '/example/project-' + i, tool_name: 'Bash', tool_input: { command: 'echo preview' } } })
    for (let i = 1; i <= count; i++) await startSession(i)
    assert.ok((await ctl('status')).includes(' · ' + count + ' sessions · '))
    const idle = Number(process.env.KNOTCH_PAUSE)
    for (let i = 0; i < 8; i++) {
      const pause = i === 0 ? 2000 : i === 2 ? idle * 1000 : 1000
      // Set up the observer *before* resting so the test itself does not wake the renderer.
      const report = window.webContents.executeJavaScript(`new Promise(resolve => {
        let patchAt, contentAt
        const unsubscribe = window.knotch.onPatch(p => { if (p.phase === 'expanded') patchAt = Date.now() })
        const observer = new MutationObserver(() => {
          const header = document.querySelector('header')
          if (!header || header.closest('[inert],[hidden]')) return
          contentAt = Date.now()
          observer.disconnect()
          requestAnimationFrame(() => {
            const frameAt = Date.now()
            unsubscribe()
            requestAnimationFrame(() => resolve({patchAt, contentAt, frameAt, nextAt: Date.now()}))
          })
        })
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'inert'] })
      })`)
      const restingAt = Date.now()
      if (i === 2) console.log(JSON.stringify({ restingAt, pid: process.pid, pause }))
      await wait(pause)
      const restedMs = Date.now() - restingAt
      const approach = Date.now()
      if (glide) { move(380); await wait(25); move(275); await wait(25) }
      if (hover) { move(165); await wait(35) }
      const start = Date.now()
      if (hover) move(4)
      else assert.match(await ctl('expand'), /expanded/)
      const times = await Promise.race([report, wait(5000, null, { ref: false })])
      assert.ok(times, 'The panel did not appear within five seconds')
      const result = { hover, count, pause, restedMs, approachMs: start - approach, ...Object.fromEntries(Object.entries(times).map(([name, t]) => [name, t - start])) }
      console.log(JSON.stringify(result))
      assert.ok(Number.isFinite(result.frameAt))
      await wait(500)
      if (process.env.KNOTCH_VERIFY_PANEL === '1') {
        const visible = await window.webContents.executeJavaScript(`document.body.innerText.includes('${count ? 'project-1' : 'No agents running'}') && !!document.querySelector('header')?.getBoundingClientRect().height`)
        assert.ok(visible, 'Session rows should be visible on each opening')
        if (i === 2 && process.env.KNOTCH_BENCH_IMAGE) {
          const image = await window.webContents.capturePage()
          writeFileSync(process.env.KNOTCH_BENCH_IMAGE, image.toPNG())
        }
      }
      if (hover && i === 6 && process.env.KNOTCH_VERIFY_PANEL === '1') {
        const handle = "document.querySelector('.notch-handle')"
        const gripCursor = () => evaluate(`getComputedStyle(${handle}).cursor`)
        assert.equal(await gripCursor(), 'grab')
        const mouse = (type, y) => window.webContents.sendInputEvent({ type, x: Math.round(x + cursorOffset - window.getBounds().x), y,
          button: 'left', clickCount: 1, modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'] })
        const click = () => { mouse('mouseDown', 14); mouse('mouseUp', 14) }
        assert.equal(await evaluate("!!document.querySelector('.notch-handle svg')"), false)
        move(14)
        click()
        await until(handle + "?.getAttribute('aria-pressed') === 'true' && !document.querySelector('header')?.getBoundingClientRect().height")
        move(650)
        await wait(250)
        assert.doesNotMatch(await ctl('expand'), /expanded/)
        const lockCenter = `(() => {
          const rect = ${handle}.querySelector('svg').getBoundingClientRect()
          return rect.left + rect.width / 2 - innerWidth / 2
        })()`
        const shellHeight = "document.querySelector('.notch-base').getBoundingClientRect().height"
        const bottom = screen.getDisplayMatching(bounds).bounds.height - 75
        let attachedHeight
        // The page's frames and the window's changes reach the screen separately. Any frame after the release can be
        // shown where the window was before or where it is next, and has to put the strip in the same place in both.
        let edges = []
        const setBounds = window.setBounds.bind(window)
        window.setBounds = next => { edges.push(window.getBounds().x, next.x); setBounds(next) }
        const follow = () => {
          edges = [window.getBounds().x]
          return evaluate(`(() => {
            cancelAnimationFrame(window.following)
            window.middles = []
            const look = () => {
              const { left, width } = document.querySelector('.notch-base').getBoundingClientRect()
              window.middles.push(left + width / 2)
              window.following = requestAnimationFrame(look)
            }
            look()
          })()`)
        }
        const steady = async () => {
          const middles = await evaluate('cancelAnimationFrame(window.following), window.middles')
          assert.ok(middles.length > 5, 'No frame of the release was seen')
          const jump = Math.max(...edges.flatMap(edge => middles.map(middle => Math.abs(edge + middle - x))))
          assert.ok(jump < 20, `The strip can jump ${Math.round(jump)} px aside for a frame`)
        }
        // The window shrinks back once the strip has landed.
        const shrunk = async () => {
          for (let i = 0; i < 100 && window.getBounds().height !== bounds.height; i++) await wait(25)
          assert.deepEqual(window.getBounds(), bounds)
        }
        const drag = async (to, start, release = to) => {
          await follow()
          mouse('mouseDown', start)
          await wait(100)
          depth = to === 14 ? 126 : to
          mouse('mouseMove', start + (to > start ? 10 : -10))
          await until("!!document.querySelector('[data-moving]')")
          assert.equal(await gripCursor(), 'grabbing')
          await wait(100)
          await steady()
          // Time main-process pointer handling only. Linux polls instead of forwarding events.
          if (to === 300 && process.platform !== 'linux' && process.env.KNOTCH_BENCH_DRAG === '1') {
            const samples = []
            for (let round = 0; round < 8; round++) {
              const start = performance.now()
              for (let j = 0; j < 1000; j++) move(250 + j % 160)
              samples.push(+(performance.now() - start).toFixed(2))
            }
            move(to)
            console.log(JSON.stringify({ dragSamplesPerBatch: 1000, batchMs: samples }))
          }
          if (to === 14) {
            await until("Number(getComputedStyle(document.querySelector('.dock-guide i')).opacity) > .5")
            assert.ok(await evaluate(`(() => {
              const guide = document.querySelector('.dock-guide'), rect = guide.getBoundingClientRect()
              return getComputedStyle(guide).pointerEvents === 'none' && rect.top === 0 &&
                Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 1
            })()`))
            const guideOpacity = "Number(getComputedStyle(document.querySelector('.dock-guide i')).opacity)"
            await wait(180)
            const approachOpacity = await evaluate(guideOpacity)
            // Near the edge it stays under the pointer too, instead of trailing it.
            await evaluate(`(() => {
              window.behind = 0
              const anchor = document.querySelector('.notch-anchor'), look = () => {
                window.behind = Math.max(window.behind, Math.abs(anchor.getBoundingClientRect().top - parseFloat(anchor.style.translate.split(' ')[1] ?? 0)))
                window.looking = requestAnimationFrame(look)
              }
              look()
            })()`)
            depth = 42
            await until("document.querySelector('.notch-anchor:not([data-preview])')?.getBoundingClientRect().top >= 27")
            await wait(200)
            assert.ok(await evaluate('cancelAnimationFrame(window.looking), window.behind') < 1, 'The strip trails the pointer')
            assert.ok(await evaluate("document.querySelector('.notch-anchor').getBoundingClientRect().top >= 27"))
            assert.ok(await evaluate(guideOpacity) > approachOpacity)
            const color = "getComputedStyle(document.querySelector('.notch-base')).backgroundColor"
            const floatingColor = await evaluate(color)
            depth = 20
            // The strip has only started to grow: its bar must not be left hanging below it.
            await until(`(() => {
              if (!document.querySelector('.notch-anchor[data-preview]')) return false
              const { bottom } = document.querySelector('.notch-base').getBoundingClientRect(), opacity = node => Number(getComputedStyle(node).opacity)
              window.hanging = Array.from(document.querySelectorAll('.notch-handle i')).some(bar => opacity(bar) * opacity(bar.parentElement) > 0 && bar.getBoundingClientRect().bottom > bottom)
              return true
            })()`)
            assert.equal(await evaluate('window.hanging'), false, 'The bar hangs below the strip')
            await until("document.querySelector('.notch-anchor[data-preview]')?.getBoundingClientRect().top === 0")
            await wait(350)
            // Another color around the camera would show its cutout. Elsewhere it announces the landing.
            if (process.env.KNOTCH_NOTCH === '185x32') assert.equal(await evaluate(color), floatingColor)
            else assert.notEqual(await evaluate(color), floatingColor)
            await until("getComputedStyle(document.querySelector('.dock-guide i')).opacity === '0'")
            attachedHeight = await evaluate(shellHeight)
            depth = release
          }
          if (to === bottom) {
            // Closed, the panel keeps its place meanwhile. Following along, it would lay out all it holds at every step.
            const place = "(({ style }) => style.getPropertyValue('--panel-height') + ' ' + style.getPropertyValue('--panel-inset'))(document.querySelector('.panel-layer'))"
            const kept = await evaluate(place)
            cursorOffset = 200 - bounds.x - bounds.width / 2
            await until("document.querySelector('.notch-anchor').getBoundingClientRect().left < 0")
            assert.equal(await evaluate(place), kept, 'The closed panel follows the pointer')
            cursorOffset = 0
            await until("Math.abs(document.querySelector('.notch-anchor').getBoundingClientRect().left) < 1")
          }
          await wait(100)
          await follow()
          mouse('mouseUp', bounds.y + depth - window.getBounds().y)
          await until("!document.querySelector('[data-moving]')")
          assert.equal(await gripCursor(), 'pointer')
          assert.equal(await evaluate("!!document.querySelector('.dock-guide')"), false)
          if (to !== 14) {
            await wait(200)
            await steady()
          }
        }
        const verifyLanding = async () => {
          if (await evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")) return
          // Look at its highest point. It passes in a tenth of a second, which a busy computer can miss.
          await until(`(() => {
            const shell = document.querySelector('.notch-shell'), land = shell.getAnimations().find(a => a.animationName === 'dock-land')
            if (!land) return false
            const now = land.currentTime
            const { delay, duration } = land.effect.getComputedTiming()
            land.currentTime = delay + duration * .39
            const { m22 } = new DOMMatrix(getComputedStyle(shell).transform)
            land.currentTime = now
            window.landed = land.finished.then(() => true, () => false)
            return m22 > 1.1
          })()`)
          assert.ok(await evaluate('window.landed'), 'The landing was cut short')
          // The expanded shoulders and extra depth recede into the resting strip.
          await until("!document.querySelector('.notch-shell').getAnimations({subtree:true}).length")
          assert.ok(await evaluate(shellHeight) < attachedHeight - 4)
        }
        move(14)
        await wait(100)
        await drag(300, 14)
        assert.ok(await evaluate("!!document.querySelector('.island') && !!document.querySelector('.notch-handle[aria-pressed=true] svg')"))
        assert.doesNotMatch(await ctl('status'), /expanded/)
        assert.ok(await evaluate(`document.activeElement !== ${handle}`))
        assert.equal(await evaluate(`${handle}.focus(); getComputedStyle(${handle}).outlineStyle`), 'none')
        await evaluate(`${handle}.blur()`)
        await until(`Math.abs(${lockCenter}) < 1`)
        await drag(14, 300, 22)
        await verifyLanding()
        await shrunk()
        await wait(100)
        await steady()
        const physical = await evaluate(`${handle}.hasAttribute('data-physical')`)
        cursorOffset = Math.round(await evaluate(lockCenter))
        if (physical) assert.ok(cursorOffset > 185 / 2)
        else assert.equal(cursorOffset, 0)
        assert.doesNotMatch(await ctl('status'), /expanded/)
        move(14)
        await wait(100)
        click()
        await until(handle + "?.getAttribute('aria-pressed') === 'false'")
        cursorOffset = 0
        await wait(100)
        await until("!document.querySelector('.panel-layer').inert")
        assert.equal(await evaluate("!!document.querySelector('.notch-handle svg')"), false)
        await wait(400)
        // Pulled out while open, the panel's content has to fade with the shape: gone at once, it leaves a large empty box.
        await evaluate(`new Promise(done => {
          window.empty = []
          const base = document.querySelector('.notch-base'), layer = document.querySelector('.panel-layer'), full = base.getBoundingClientRect().height
          const look = () => {
            if (layer.inert && base.getBoundingClientRect().height > full * .8) window.empty.push(layer.hidden || getComputedStyle(layer).visibility === 'hidden')
            window.looking = requestAnimationFrame(look)
          }
          requestAnimationFrame(() => { look(); done() })
        })`)
        await drag(300, 14)
        await evaluate('cancelAnimationFrame(window.looking)')
        if (!await evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
          assert.ok(await evaluate('window.empty.length'), 'No frame of the fold was seen')
          assert.equal(await evaluate('window.empty.includes(true)'), false, 'The panel folded empty')
        }
        await until("document.querySelector('.panel-layer').hidden")
        await wait(350)
        // Grab again without leaving the closed strip or first opening it.
        await drag(bottom, 300)
        await wait(400)
        assert.doesNotMatch(await ctl('status'), /expanded/)
        assert.ok(await evaluate("!!document.querySelector('.island')"))
        const grip = handle + '.getBoundingClientRect()'
        const before = await evaluate(`[${grip}.left, ${grip}.top]`)
        move(100)
        await wait(150)
        move(bottom)
        await until("!!document.querySelector('[data-up] header') && !document.querySelector('.panel-layer').inert")
        for (const delay of [0, 60, 150, 300]) {
          await wait(delay)
          assert.deepEqual(await evaluate(`[${grip}.left, ${grip}.top]`), before)
        }
        assert.ok(await evaluate("!!document.querySelector('.notch-handle[data-icon] .shackle')"))
        assert.ok(await evaluate(`document.querySelector('footer').getBoundingClientRect().bottom <= ${grip}.top + 1`))
        // Toggle in place and ensure both clicks animate without moving the target.
        for (const pressed of [true, false]) {
          const y = Math.round(await evaluate(grip + '.top')) + 14
          mouse('mouseDown', y)
          mouse('mouseUp', y)
          await until(handle + `?.getAttribute('aria-pressed') === '${pressed}'`)
          if (!await evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches"))
            await until(handle + ".querySelector('svg').getAnimations().some(a => a.effect.getKeyframes().some(k => k.transform))")
          assert.deepEqual(await evaluate(`[${grip}.left, ${grip}.top]`), before)
          await wait(420)
        }
        await drag(14, Math.round(await evaluate(handle + '.getBoundingClientRect().top')) + 14)
        await until("!document.querySelector('.island')")
        await verifyLanding()
        assert.equal(await evaluate("!!document.querySelector('.notch-handle svg')"), false)
        assert.doesNotMatch(await ctl('status'), /expanded/)
        await shrunk()
        await wait(100)
        await steady()
        const pull = async () => {
          mouse('mouseDown', 14)
          await wait(50)
          depth = 300
          mouse('mouseMove', 24)
          await until("document.querySelector('.notch-anchor').getBoundingClientRect().top > 200")
        }
        // Flicked at the edge, it lands once it arrives and not on the way. What marks it as locked stays inside.
        await ctl('expand')
        await until("!document.querySelector('.panel-layer').inert")
        await wait(400)
        move(14)
        click()
        await until(handle + "?.getAttribute('aria-pressed') === 'true'")
        await wait(400)
        await pull()
        await evaluate(`(() => {
          window.early = 0
          window.outside = 0
          const seen = node => { let o = 1; for (; !node.classList.contains('notch-anchor'); node = node.parentElement) o *= Number(getComputedStyle(node).opacity); return o > .05 }
          const look = () => {
            if (document.querySelector('[data-landed]')) {
              const shell = Array.from(document.querySelectorAll('.notch-shell > .piece'), n => n.getBoundingClientRect())
              const right = Math.max(...shell.map(r => r.right)), bottom = Math.max(...shell.map(r => r.bottom))
              for (const mark of document.querySelectorAll('.notch-handle[data-physical] :is(i, svg)')) if (seen(mark)) {
                const r = mark.getBoundingClientRect()
                window.outside = Math.max(window.outside, r.right - right, r.bottom - bottom)
              }
            }
            const land = document.querySelector('.notch-shell').getAnimations().find(a => a.animationName === 'dock-land')
            if (land?.effect.getComputedTiming().progress) window.early = Math.max(window.early, document.querySelector('.notch-anchor').getBoundingClientRect().top)
            window.looking = requestAnimationFrame(look)
          }
          look()
        })()`)
        depth = 14
        await until("!!document.querySelector('[data-preview]')")
        mouse('mouseUp', 14)
        await until("!!document.querySelector('[data-landed]')")
        await shrunk()
        assert.ok(await evaluate('cancelAnimationFrame(window.looking), window.early') < 3, 'It lands in midair')
        assert.ok(await evaluate('window.outside') < 1, 'The bar or the lock reaches beyond the strip')
        // Called off, it goes straight home, not past it.
        await pull()
        await evaluate(`(() => {
          window.above = 0
          const look = () => {
            if (!document.querySelector('[data-moving]')) window.above = Math.min(window.above, document.querySelector('.notch-anchor').getBoundingClientRect().top)
            window.looking = requestAnimationFrame(look)
          }
          look()
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        })()`)
        await until("!document.querySelector('[data-moving]') && !document.querySelector('.island')")
        await wait(150)
        assert.ok(await evaluate('cancelAnimationFrame(window.looking), window.above') > -1, 'It leaves the screen')
        depth = 14
        mouse('mouseUp', 14)
        await shrunk()
        // Restoring the settings brings it back from anywhere.
        await pull()
        mouse('mouseUp', 300)
        await until("!document.querySelector('[data-moving]') && !!document.querySelector('.island')")
        await evaluate('window.knotch.setPrefs({ position: null })')
        await until("!document.querySelector('.island')")
        await shrunk()
        move(14)
        await wait(100)
        click()
        await until(handle + "?.getAttribute('aria-pressed') === 'false'")
        move(650)
        await until("!document.querySelector('header')?.getBoundingClientRect().height")
        console.log('Verified closed lock, drag capture, stable grip while opening upward and return to the notch')
      }
      if (hover && i === 7 && process.env.KNOTCH_VERIFY_PANEL === '1') {
        const pin = "document.querySelector('footer button[role=switch]')"
        await evaluate(pin + '.click()')
        await until(pin + "?.getAttribute('aria-checked') === 'true'")
        move(650)
        await wait(300)
        assert.match(await ctl('status'), /expanded/)
        await evaluate(pin + '.click()')
        await until("!document.querySelector('header')?.getBoundingClientRect().height")
        console.log('Verified Keep open across a pointer exit and automatic collapse on unpin')
      } else if (hover) move(650)
      else await ctl('collapse')
      await wait(300)
      assert.doesNotMatch(await ctl('status'), /expanded/)
    }
    if (process.env.KNOTCH_VERIFY_PANEL === '1' || process.env.KNOTCH_VERIFY_MOTION === '1') {
      await until("!document.querySelector('header')?.getBoundingClientRect().height")
      if (process.env.KNOTCH_VERIFY_MOTION === '1') {
        assert.ok(count, 'The motion check needs active sessions')
        const running = selector => `Array.from(document.querySelectorAll('${selector}')).some(el => el.getAnimations().length > 0)`
        const reduced = await evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")
        const waiting = () => request({ provider: 'codex', payload: { session_id: '1', hook_event_name: 'PermissionRequest', tool_name: 'Bash' } })
        await waiting()
        if (!reduced) await until(running('.ring-pulse'))
        await wait(3000)
        await until(`!${running('.ring-pulse, .comet')}`)
        await startSession(1)
        if (!reduced) await until(running('.comet'))
        // The ring is an image: what it is drawn with has to mean something on its own.
        assert.ok(await evaluate(`(async () => {
          const image = new Image()
          image.src = getComputedStyle(document.querySelector('.comet')).backgroundImage.slice(5, -2)
          await image.decode()
          const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')
          canvas.drawImage(image, 0, 0)
          return canvas.getImageData(0, 0, image.width, image.height).data.some((value, i) => i % 4 === 3 && value > 200)
        })()`), 'The rings are transparent')
        await wait(3000)
        await until(`!${running('.comet')}`)
        // All rings start a lap together, every eight seconds. In between, an event about the same work does not start another.
        await wait((11500 - Date.now() % 8000) % 8000)
        await startSession(1)
        await wait(200)
        assert.equal(await evaluate(running('.comet')), false)
        // The strip should resume on its own without another hook event.
        await wait(4000)
        if (!reduced) await until(running('.comet'))
        else assert.equal(await evaluate(running('.comet')), false)
        await ctl('expand')
        await until("!!document.querySelector('.panel-layer:not([inert]) .comet')")
        await wait(3200)
        const ring = "document.querySelector('.panel-layer:not([inert]) .comet')"
        assert.equal(await evaluate(running('.panel-layer .comet')), !reduced)
        if (!reduced) {
          const before = await evaluate(`getComputedStyle(${ring}).transform`)
          await wait(250)
          assert.notEqual(await evaluate(`getComputedStyle(${ring}).transform`), before)
        }
        await ctl('collapse')
        await until("document.querySelector('.panel-layer')?.hidden")
        console.log('Verified periodic strip motion, sustained panel motion and brief waiting alerts')
      }
      if (await evaluate("typeof window.knotch.onPrepare === 'function'")) {
        // A near miss can prepare layout briefly, never display the panel or take input.
        window.webContents.send('prepare')
        await until(`(() => {
          const layer = document.querySelector('.panel-layer')
          return layer?.inert && !layer.hidden && layer.getAttribute('aria-hidden') === 'true'
            && getComputedStyle(layer).visibility === 'hidden' && layer.getBoundingClientRect().height > 0
            && Array.from(layer.querySelectorAll('.comet, .spokes, .ring-pulse')).every(el => !el.getAnimations().length)
        })()`)
        assert.doesNotMatch(await ctl('status'), /expanded/)
        await until("document.querySelector('.panel-layer')?.hidden && !document.querySelector('header')?.getBoundingClientRect().height")
        // An immediate open takes precedence over a pending preparation frame.
        window.webContents.send('prepare')
        await ctl('expand')
        await until("!!document.querySelector('header')?.getBoundingClientRect().height && !document.querySelector('.panel-layer')?.inert")
        await ctl('collapse')
        await until("document.querySelector('.panel-layer')?.hidden")
        console.log('Verified invisible preparation and cleanup on a missed approach')
      }
      if (count > 4) {
        await request({ provider: 'codex', payload: { session_id: '1', hook_event_name: 'PreToolUse',
          tool_name: 'Bash', tool_input: { command: 'echo updated-row' } } })
        await ctl('expand')
        await until("document.body.innerText.includes('updated-row')")
        const mounted = await evaluate("document.querySelectorAll('[role=listitem]').length")
        assert.ok(mounted > 0 && mounted <= 12)
        const scroll = "document.querySelector('[role=list]').parentElement"
        await evaluate(scroll + '.scrollTop = 100000')
        await until("!!document.querySelector('[aria-posinset=\"64\"]')")
        await evaluate(scroll + '.scrollTop = 0')
        await until("!!document.querySelector('[aria-posinset=\"1\"]')")
        // The row in focus leaves the page on the way down. With the list in focus instead, the keyboard goes on scrolling.
        await evaluate(scroll + ".querySelector('button').focus()")
        await evaluate(scroll + '.scrollTop = 100000')
        await until("!!document.querySelector('[aria-posinset=\"64\"]')")
        assert.ok(await evaluate(`document.activeElement === ${scroll}`), 'The keyboard lost the list')
        await ctl('collapse')
        await until("!document.querySelector('header')?.getBoundingClientRect().height")
        console.log('Verified sparse update and scrolling through', count, 'sessions with', mounted, 'rows mounted initially')
      }
      if (!count) { await startSession(1); await startSession(2) }
      const answer = request({ provider: 'codex', reply: true, payload: { session_id: '1',
        hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'echo test-only' } } })
      await wait(180)
      assert.match(await ctl('status'), /1 waiting for approval/)
      window.webContents.send('prepare')
      await wait(80)
      assert.equal(await evaluate("document.body.textContent.includes('echo test-only')"), false)
      await ctl('expand')
      await until("document.body.innerText.includes('echo test-only')")
      await ctl('collapse')
      await until("!document.body.textContent.includes('echo test-only')")
      await request({ provider: 'codex', payload: { session_id: '1', hook_event_name: 'SessionEnd' } })
      assert.equal(await answer, '')
      await ctl('expand')
      // Sorted by name, only the first ones are drawn.
      await until("document.body.innerText.includes('project-" + (count > 9 ? 10 : 2) + "') && !Array.from(document.querySelectorAll('span')).some(s => s.innerText === 'project-1')")
      console.log('Panel visibility, approval privacy and session refresh passed')
    }
  }
}
