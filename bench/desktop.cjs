// Drive only the isolated Electron windows. Keep screenshots free of real session data.
const { spawnSync } = require('node:child_process')
const { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { connect } = require('node:net')
const { setTimeout: wait } = require('node:timers/promises')
const assert = require('node:assert/strict')

if (!process.versions.electron) {
  if (process.platform === 'win32') throw new Error('This UI test uses a Unix socket.')
  const home = mkdtempSync('/tmp/knotch-ui-'), root = resolve(__dirname, '..'), data = join(home, 'data')
  const screenshots = process.argv[2] ? resolve(process.argv[2]) : ''
  try {
    if (screenshots) mkdirSync(screenshots, { recursive: true })
    mkdirSync(data)
    cpSync(join(root, 'out'), join(home, 'out'), { recursive: true })
    cpSync(__filename, join(home, 'desktop.cjs'))
    for (const name of ['node_modules', 'resources']) symlinkSync(join(root, name), join(home, name))
    const { version } = JSON.parse(readFileSync(join(root, 'package.json')))
    writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'knotch-ui-test', version, main: 'desktop.cjs' }))
    writeFileSync(join(data, 'preferences.json'), JSON.stringify({ format: 5, tabs: ['music', 'agents', 'system', 'files', 'calendar', 'time', 'shortcuts'], agentPassive: false, agentUsage: false,
      agentProviders: ['codex', 'claude'], agentNotifyWaiting: false, trigger: 'click', sounds: false }))
    const env = { ...process.env, HOME: home, KNOTCH_DATA: data, CODEX_HOME: join(home, 'codex'), CLAUDE_CONFIG_DIR: join(home, 'claude'),
      KNOTCH_NOTCH: '185x32', KNOTCH_PLAIN: '1', KNOTCH_SCREENSHOTS: screenshots, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home }
    for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'KNOTCH_CAPTURE']) delete env[k]
    const result = spawnSync(require('electron'), [home], { env, stdio: 'inherit', timeout: 75000 })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally { rmSync(home, { recursive: true, force: true }) }
} else {
  const { app, BrowserWindow, nativeTheme, screen } = require('electron')
  assert.equal(realpathSync(process.env.HOME), __dirname)
  require('./out/main/index.js')
  app.whenReady().then(run).then(() => app.quit(), e => { console.error(e); app.exit(1) })

  async function run() {
    const request = message => new Promise((resolve, reject) => {
      const socket = connect(join(__dirname, '.knotch-desktop/hook.sock'))
      let text = ''
      socket.on('connect', () => socket.write(JSON.stringify({ v: 1, ...message }) + '\n'))
        .on('data', chunk => { text += chunk }).on('error', reject).on('end', () => resolve(text))
    })
    const until = async (fn, tries = 200) => {
      for (let i = 0; i < tries; i++) { if (await fn()) return; await wait(50) }
      throw Error('Timed out waiting for ' + fn)
    }
    const capture = async (win, name) => {
      if (!process.env.KNOTCH_SCREENSHOTS) return
      await wait(650)
      writeFileSync(join(process.env.KNOTCH_SCREENSHOTS, name + '.png'), (await win.webContents.capturePage()).toPNG())
    }
    await until(() => request({ ctl: ['status'] }).catch(() => ''))
    const panel = BrowserWindow.getAllWindows()[0]
    const execute = async (window, js) => {
      try { return await window.webContents.executeJavaScript(js) }
      catch (cause) { throw new Error(`Desktop check script failed: ${js}`, { cause }) }
    }
    const inspect = js => execute(panel, js)
    const pointer = screen.getCursorScreenPoint.bind(screen)
    screen.getCursorScreenPoint = () => ({ x: 0, y: 800 })
    const action = (provider, project, command) => request({ provider, payload: { session_id: project, hook_event_name: 'PreToolUse',
      cwd: '/example/' + project, tool_name: 'Bash', tool_input: { command } } })
    await action('codex', 'knotch', 'npm run check')
    await action('claude', 'design-system', 'npm run build')
    await action('codex', 'api', 'npm test')
    if (process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true') {
      // The hosted VM can simulate entering the strip and observe its response.
      const { bounds } = screen.getDisplayMatching(panel.getBounds())
      const outside = screen.getCursorScreenPoint
      const inside = () => ({ x: Math.round(bounds.x + bounds.width / 2), y: bounds.y + 12 })
      const resting = value => inspect(`document.querySelector('.notch-handle')?.hasAttribute('data-resting') === ${value}`)
      await until(() => resting(true))
      for (let pass = 0; pass < 2; pass++) {
        screen.getCursorScreenPoint = inside
        await until(() => resting(false))
        assert.equal(panel.isFocused(), false)
        screen.getCursorScreenPoint = outside
        await until(() => resting(true))
      }
      console.log('Verified strip hover feedback and re-entry without panel focus')
    } else if (process.platform === 'darwin') {
      // Check the native cursor before the first click, without moving the real pointer.
      const objc = require('koffi').load('/usr/lib/libobjc.A.dylib')
      const cls = objc.func('void *objc_getClass(const char *)')('NSCursor')
      const sel = objc.func('void *sel_registerName(const char *)')
      const get = objc.func('objc_msgSend', 'void *', ['void *', 'void *'])
      const cursor = name => get(cls, sel(name))
      // AppKit can report the requested hand locally while the system still shows an arrow.
      const image = name => get(get(cursor(name), sel('image')), sel('TIFFRepresentation'))
      const equal = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *'])
      const systemHand = () => equal(image('pointingHandCursor'), sel('isEqualToData:'), image('currentSystemCursor'))
      // The docked hit area starts at the display edge. AppKit can report the
      // native window origin below the menu bar on a display without a notch.
      const { bounds } = screen.getDisplayMatching(panel.getBounds())
      const outside = screen.getCursorScreenPoint
      const x = Math.round(bounds.x + bounds.width / 2)
      const hover = async () => {
        // The real pointer may rest on a link in another app, which shows a hand as well.
        const already = systemHand()
        screen.getCursorScreenPoint = () => ({ x, y: bounds.y + 12 })
        await until(() => cursor('currentCursor') === cursor('pointingHandCursor'), 60)
        await wait(100)
        await until(systemHand, 60)
        assert.equal(panel.isFocused(), false)
        screen.getCursorScreenPoint = outside
        await until(() => cursor('currentCursor') !== cursor('pointingHandCursor') && (already || !systemHand()), 60)
      }
      for (let pass = 0, retries = 0; pass < 2; pass++) {
        const before = pointer()
        await hover().catch(async error => {
          // Someone using the mouse meanwhile changes the cursor or clicks the panel. Only then does it count for nothing.
          const now = pointer()
          if (++retries > 8 || (now.x === before.x && now.y === before.y)) throw error
          pass = -1
          screen.getCursorScreenPoint = outside
          panel.blur()
          await wait(500)
        })
      }
      console.log('Verified first hover and re-entry without panel focus')
    }
    await capture(panel, 'strip')
    await request({ ctl: ['expand'] })
    await until(() => inspect("document.body.innerText.includes('design-system')"))
    await capture(panel, 'sessions')
    await inspect("document.querySelector('button[aria-label=Settings]').click()")
    const settingsWindow = () => BrowserWindow.getAllWindows().find(w => w !== panel)
    await until(settingsWindow)
    const settings = settingsWindow()
    await until(() => settings.isFocused() && panel.isVisible() && panel.isAlwaysOnTop())
    if (process.platform === 'darwin') {
      const koffi = require('koffi')
      const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
      const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
      const list = cg.func('void *CGWindowListCreate(uint32_t, uint32_t)')
      const count = cf.func('long CFArrayGetCount(void *)')
      const at = cf.func('void *CFArrayGetValueAtIndex(void *, long)')
      const release = cf.func('void CFRelease(void *)')
      const windowId = win => Number(win.getMediaSourceId().split(':')[1])
      await until(() => {
        const windows = list(1, 0)
        try {
          const ids = Array.from({ length: count(windows) }, (_, i) => Number(koffi.address(at(windows, i))))
          const settingsIndex = ids.indexOf(windowId(settings)), notchIndex = ids.indexOf(windowId(panel))
          return notchIndex >= 0 && settingsIndex > notchIndex
        } finally { release(windows) }
      })
    }
    settings.blur()
    await until(() => !settings.isFocused() && panel.isVisible() && panel.isAlwaysOnTop())
    settings.focus()
    await until(() => settings.isFocused() && panel.isVisible() && panel.isAlwaysOnTop())
    const evaluate = js => execute(settings, js)
    const has = text => evaluate('document.body.innerText.includes(' + JSON.stringify(text) + ')')
    await until(() => has('Language'))
    const pane = n => evaluate(`document.querySelectorAll('nav button')[${n}].click()`)
    const [GENERAL, TABS, AGENTS, APPEARANCE, , UPDATES] = [0, 1, 2, 3, 4, 5]
    await pane(TABS)
    await until(() => has('Agents only'))
    const agentsOnly = 'button[aria-label="Agents only"]'
    const setAgentsOnly = async enabled => {
      await evaluate(`document.querySelector('${agentsOnly}').click()`)
      await until(() => evaluate(`document.querySelector('${agentsOnly}').getAttribute('aria-checked') === '${enabled}'`))
    }
    await setAgentsOnly(true)
    await request({ ctl: ['expand'] })
    await until(() => inspect("document.querySelectorAll('header [role=tab]').length === 1 && document.body.innerText.includes('design-system')"))
    await setAgentsOnly(false)
    await until(() => inspect("document.querySelectorAll('header [role=tab]').length === 7"))
    assert.equal(await inspect("window.knotch.accounts({kind:'list'}).then(() => true, () => false)"), false)
    const cursor = (run, selector) => run(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).cursor`)
    assert.equal(await cursor(inspect, 'header [role="tab"]'), 'pointer')
    await request({ ctl: ['collapse'] })
    await pane(APPEARANCE)
    await until(() => has('Closed notch color'))
    const pickColor = (label, color) => evaluate(`{
      const picker = document.querySelector('input[aria-label="${label}"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(picker, '${color}')
      picker.dispatchEvent(new Event('input', { bubbles: true }))
    }`)
    const openPicker = 'input[aria-label="Open notch color"]'
    const appearanceLayout = () => evaluate(`(() => {
      const main = document.querySelector('main')
      const controls = [...main.querySelectorAll('input, [role="switch"], select, h2')]
      return [main.scrollHeight, ...controls.map(control => {
        const { x, y, width, height } = control.getBoundingClientRect()
        return [x, y, width, height]
      })]
    })()`)
    assert.equal(await evaluate(`document.querySelector('input[aria-label="Closed notch color"]').value`), '#000000')
    assert.equal(await evaluate(`document.querySelector('${openPicker}').disabled`), true)
    assert.equal(await cursor(evaluate, 'input[aria-label="Closed notch color"]'), 'pointer')
    assert.equal(await cursor(evaluate, openPicker), 'default')
    assert.equal(await cursor(evaluate, 'input[type="range"]'), 'ew-resize')
    const openRowOpacity = () => evaluate(`getComputedStyle(document.querySelector('${openPicker}').parentElement).opacity`)
    assert.equal(await openRowOpacity(), '0.5')
    const originalLayout = await appearanceLayout()
    const themeColor = color => evaluate(`getComputedStyle(document.body).backgroundColor === '${color}'`)
    const themeSource = nativeTheme.themeSource
    try {
      nativeTheme.themeSource = 'light'
      await until(() => themeColor('rgb(246, 247, 250)'))
      await capture(settings, 'appearance-light')
      nativeTheme.themeSource = 'dark'
      await until(() => themeColor('rgb(22, 22, 24)'))
      assert.deepEqual(await appearanceLayout(), originalLayout)
    } finally { nativeTheme.themeSource = themeSource }
    await pickColor('Closed notch color', '#193549')
    const notchHasColor = color => inspect(`{
      const fills = [...document.querySelectorAll('.piece svg path')]
      const rectangles = [...document.querySelectorAll('.piece')].filter(node => !node.firstChild && !node.style.boxShadow)
      rectangles.length === 2 && fills.length === 6 &&
        rectangles.every(node => getComputedStyle(node).backgroundColor === '${color}') &&
        fills.every(node => getComputedStyle(node).fill === '${color}')
    }`)
    await until(() => notchHasColor('rgb(25, 53, 73)'))
    await request({ ctl: ['expand'] })
    await until(() => inspect("document.body.innerText.includes('design-system')"))
    assert.equal(await notchHasColor('rgb(25, 53, 73)'), true)
    await request({ ctl: ['collapse'] })
    await evaluate(`document.querySelector('[aria-label="Use a different color when open"]').click()`)
    await until(() => evaluate(`!document.querySelector('${openPicker}').disabled`))
    assert.equal(await cursor(evaluate, openPicker), 'pointer')
    assert.equal(await evaluate(`document.querySelector('${openPicker}').value`), '#193549')
    assert.equal(await openRowOpacity(), '1')
    assert.deepEqual(await appearanceLayout(), originalLayout)
    await pickColor('Open notch color', '#ffffff')
    await until(() => evaluate("window.knotch.snapshot().then(state => state.prefs.openNotchColor === '#ffffff')"))
    await capture(settings, 'appearance')
    assert.equal(await notchHasColor('rgb(25, 53, 73)'), true)

    const changeShellColor = async (command, color) => {
      const reducedMotion = await inspect(`(() => {
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return true
        const shell = document.querySelector('.notch-shell')
        window.sawFillTransition = false
        function onTransition(event) {
          if (event.target !== shell || event.propertyName !== 'fill') return
          window.sawFillTransition = true
          shell.removeEventListener('transitionrun', onTransition)
        }
        shell.addEventListener('transitionrun', onTransition)
        return false
      })()`)
      await request({ ctl: [command] })
      await until(() => notchHasColor(color))
      if (!reducedMotion) await until(() => inspect('window.sawFillTransition'))
    }
    await changeShellColor('expand', 'rgb(255, 255, 255)')
    const pinButton = '.panel-layer:not([inert]) footer button[role="switch"]'
    await until(() => inspect(`Boolean(document.querySelector('${pinButton}'))`))
    assert.equal(await inspect(`getComputedStyle(document.querySelector('.panel-layer header')).color`), 'rgb(0, 0, 0)')
    await inspect(`document.querySelector('${pinButton}').click()`)
    await until(() => inspect(`document.querySelector('${pinButton}')?.getAttribute('aria-checked') === 'true'`))
    assert.equal(await inspect(`getComputedStyle(document.querySelector('${pinButton}.text-white')).color`), 'rgb(0, 0, 0)')
    await inspect(`document.querySelector('${pinButton}').click()`)
    await until(() => inspect(`document.querySelector('${pinButton}')?.getAttribute('aria-checked') === 'false'`))
    await changeShellColor('collapse', 'rgb(25, 53, 73)')
    assert.equal(await inspect(`getComputedStyle(document.querySelector('.notch-theme')).color`), 'rgb(255, 255, 255)')
    const toggleColors = () => evaluate(`document.querySelector('[aria-label="Use a different color when open"]').click()`)
    await toggleColors()
    await until(() => evaluate(`document.querySelector('${openPicker}').disabled`))
    assert.equal(await evaluate(`document.querySelector('${openPicker}').value`), '#ffffff')
    assert.equal(await openRowOpacity(), '0.5')
    await request({ ctl: ['expand'] })
    await until(() => inspect("document.body.innerText.includes('design-system')"))
    assert.equal(await notchHasColor('rgb(25, 53, 73)'), true)
    await toggleColors()
    await until(() => notchHasColor('rgb(255, 255, 255)'))
    assert.equal(await evaluate(`document.querySelector('${openPicker}').value`), '#ffffff')
    await request({ ctl: ['collapse'] })
    await evaluate("[...document.querySelectorAll('main button')].find(button => button.textContent === 'Restore defaults').click()")
    await until(() => notchHasColor('rgb(0, 0, 0)'))
    assert.equal(await evaluate(`document.querySelector('[aria-label="Use a different color when open"]').getAttribute('aria-checked')`), 'false')
    assert.equal(await evaluate(`document.querySelector('${openPicker}').disabled`), true)
    assert.deepEqual(await appearanceLayout(), originalLayout)
    console.log('Verified live system theme changes, retained open color, transitions, restoring defaults and stable Appearance layout')
    await evaluate("window.knotch.setPrefs({agentUsage:true,agentProviders:['codex','claude','cursor']})")
    await pane(AGENTS)
    await until(() => has('Additional accounts'))
    await evaluate("const provider=document.querySelector('select[aria-label=Provider]'); provider.value='cursor'; provider.dispatchEvent(new Event('change',{bubbles:true}))")
    await until(() => evaluate("!!document.querySelector('input[type=password]')"))
    assert.equal(await cursor(evaluate, 'input[type="password"]'), 'text')
    await capture(settings, 'accounts')
    await evaluate("window.knotch.setPrefs({agentUsage:false,agentProviders:['codex','claude']})")
    await pane(GENERAL)
    await until(() => has('Language'))
    console.log('Verified Agents only, tab restoration, subscription controls and account IPC isolation')
    await evaluate("const picker=document.querySelector('select[aria-label=Language]'); picker.value='pt-BR'; picker.dispatchEvent(new Event('change', { bubbles: true }))")
    await until(() => has('Idioma'))
    await pane(UPDATES)
    await until(() => has('Buscar atualizações'))
    // Exercise the real IPC and update logic without a network dependency.
    const original = global.fetch
    try {
      global.fetch = async url => {
        assert.equal(url, 'https://api.github.com/repos/NKKFu/knotch/releases/latest')
        return Response.json({ tag_name: 'v' + app.getVersion(), draft: false, prerelease: false, assets: [] })
      }
      await evaluate("document.querySelector('main button:not([role=switch])').click()")
      await until(() => has('O Knotch está atualizado.'))
      await capture(settings, 'updates-pt')
      await evaluate("window.knotch.setPrefs({ language: 'en' })")
      await until(() => has('Knotch is up to date.'))
      await capture(settings, 'updates')
      await evaluate("window.knotch.setPrefs({ language: 'pt-BR' })")
      await request({ ctl: ['expand'] })
      await until(() => inspect("document.body.innerText.includes('Sessões')"))
      await capture(panel, 'sessions-pt')
      assert.equal(await inspect("window.knotch.update('install').then(() => true, () => false)"), false)
    } finally { global.fetch = original }
    console.log('Verified English, Brazilian Portuguese, update status and restricted IPC')

    if (process.env.KNOTCH_SCREENSHOTS) {
      panel.webContents.setBackgroundThrottling(false)
      settings.webContents.setBackgroundThrottling(false)
      const tabs = ['Home', 'Music', 'Agents', 'System', 'Files', 'Calendar', 'Time', 'Clipboard', 'Shortcuts', 'Terminal']
      const track = { id: 'sample', title: 'Sample track', artist: 'Sample artist', app: 'Music', playing: true, elapsed: 42,
        duration: 180, rate: 1, at: Date.now(), control: true, skips: true }
      const media = { available: true, sources: [track], main: track.id }
      const calendar = { status: 'ready', reminders: [], events: [{ title: 'Design review', start: Date.now() + 3600000,
        end: Date.now() + 5400000, allDay: false, color: '#6477d8' }] }
      const tab = name => inspect(`document.querySelector('[role="tab"][aria-label="${name}"]').click()`)
      await evaluate(`window.knotch.setPrefs({ language: 'en', tabs: ${JSON.stringify(tabs.map(name => name.toLowerCase()))}, home: ['agents', 'music'], separateNotchColors: false })`)
      for (const [mode, background] of [['light', '#ffffff'], ['dark', '#000000']]) {
        nativeTheme.themeSource = mode
        await evaluate(`window.knotch.setPrefs({ notchColor: '${background}' })`)
        for (const [index, name] of ['General', 'Tabs', 'Agents', 'Appearance', 'Keyboard', 'Updates'].entries()) {
          await pane(index)
          await capture(settings, `review-settings-${mode}-${name.toLowerCase()}`)
        }
        await request({ ctl: ['collapse'] })
        await capture(panel, `review-notch-${mode}-closed`)
        await request({ ctl: ['expand'] })
        await until(() => inspect(`document.querySelectorAll('header [role="tab"]').length === ${tabs.length}`))
        for (const name of tabs) {
          await tab(name)
          await until(() => inspect(`document.querySelector('[role="tab"][aria-label="${name}"]').getAttribute('aria-selected') === 'true' && !document.querySelector('.panel-layer main > .leaving')`))
          panel.webContents.send('patch', { widgets: { media, calendar } })
          await capture(panel, `review-notch-${mode}-${name.toLowerCase()}`)
        }
        await tab('Home')
        await until(() => inspect(`!![...document.querySelectorAll('footer button')].find(button => button.textContent === 'Customize')`))
        await inspect(`[...document.querySelectorAll('footer button')].find(button => button.textContent === 'Customize').click()`)
        await until(() => inspect(`!!document.querySelector('[role="group"][title="Drag to move"]')`))
        panel.webContents.send('patch', { widgets: { media } })
        await capture(panel, `review-notch-${mode}-home-editing`)
        await inspect(`[...document.querySelectorAll('footer button')].find(button => button.textContent === 'Done editing').click()`)
      }
    }
  }
}
