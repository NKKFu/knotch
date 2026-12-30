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
  const { app, BrowserWindow, screen } = require('electron')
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
    const until = async fn => {
      for (let i = 0; i < 200; i++) { if (await fn()) return; await wait(50) }
      throw Error('Timed out waiting for ' + fn)
    }
    const capture = async (win, name) => {
      if (!process.env.KNOTCH_SCREENSHOTS) return
      await wait(650)
      writeFileSync(join(process.env.KNOTCH_SCREENSHOTS, name + '.png'), (await win.webContents.capturePage()).toPNG())
    }
    await until(() => request({ ctl: ['status'] }).catch(() => ''))
    const panel = BrowserWindow.getAllWindows()[0]
    screen.getCursorScreenPoint = () => ({ x: 0, y: 800 })
    const action = (provider, project, command) => request({ provider, payload: { session_id: project, hook_event_name: 'PreToolUse',
      cwd: '/example/' + project, tool_name: 'Bash', tool_input: { command } } })
    await action('codex', 'knotch', 'npm run check')
    await action('claude', 'design-system', 'npm run build')
    await action('codex', 'api', 'npm test')
    await capture(panel, 'strip')
    await request({ ctl: ['expand'] })
    const inspect = js => panel.webContents.executeJavaScript(js)
    await until(() => inspect("document.body.innerText.includes('design-system')"))
    await capture(panel, 'sessions')
    await inspect("document.querySelector('button[aria-label=Settings]').click()")
    const settingsWindow = () => BrowserWindow.getAllWindows().find(w => w !== panel)
    await until(settingsWindow)
    const settings = settingsWindow()
    const evaluate = js => settings.webContents.executeJavaScript(js)
    const has = text => evaluate('document.body.innerText.includes(' + JSON.stringify(text) + ')')
    await until(() => has('Language'))
    const toggleOnly = () => evaluate(`document.querySelector('button[aria-label="Agents only"]').click()`)
    await toggleOnly()
    await request({ ctl: ['expand'] })
    await until(() => inspect("document.querySelectorAll('header [role=tab]').length === 1 && document.body.innerText.includes('design-system')"))
    await toggleOnly()
    await until(() => inspect("document.querySelectorAll('header [role=tab]').length === 7"))
    assert.equal(await inspect("window.knotch.accounts({kind:'list'}).then(() => true, () => false)"), false)
    await request({ ctl: ['collapse'] })
    await evaluate("window.knotch.setPrefs({agentUsage:true,agentProviders:['codex','claude','cursor']})")
    await evaluate("document.querySelectorAll('nav button')[1].click()")
    await until(() => has('Additional accounts'))
    await evaluate("const provider=document.querySelector('select[aria-label=Provider]'); provider.value='cursor'; provider.dispatchEvent(new Event('change',{bubbles:true}))")
    await until(() => evaluate("!!document.querySelector('input[type=password]')"))
    await capture(settings, 'accounts')
    await evaluate("window.knotch.setPrefs({agentUsage:false,agentProviders:['codex','claude']})")
    await evaluate("document.querySelectorAll('nav button')[0].click()")
    await until(() => has('Language'))
    console.log('Verified Agents only, tab restoration, subscription controls and account IPC isolation')
    await evaluate("const picker=document.querySelector('select[aria-label=Language]'); picker.value='pt-BR'; picker.dispatchEvent(new Event('change', { bubbles: true }))")
    await until(() => has('Idioma'))
    await evaluate("document.querySelectorAll('nav button')[3].click()")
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
  }
}
