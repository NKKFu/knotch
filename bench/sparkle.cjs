// macOS integration test. Use a disposable bundle ID, two copies of the actual
// packaged Electron app, an ephemeral Ed25519 key and a loopback-only feed.
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { generateKeyPairSync, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { createServer } = require('node:http')
const { join, resolve } = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { appcast } = require('../scripts/sparkle-feed.cjs')
const { withSDK } = require('../scripts/sparkle-sdk.cjs')
const { version } = require('../package.json')

async function fixture(config) {
  const { app } = require('electron')
  const { join } = require('node:path')
  const fs = require('node:fs')
  const record = text => fs.appendFileSync(join(config.home, 'events'), text + '\n')
  app.setPath('userData', config.home)
  await app.whenReady()
  app.dock.hide()
  record('started ' + app.getVersion())
  if (app.getVersion() === config.version) { app.quit(); return }
  const chunks = join(process.resourcesPath, 'original.asar/out/main/chunks')
  const { loadSparkle, prepareUpdate } = require(join(chunks, fs.readdirSync(chunks).find(name => name.startsWith('sparkle-'))))
  const driver = await loadSparkle()
  for (const test of ['feed', 'image', 'valid']) {
    fs.writeFileSync(join(config.home, 'mode'), test)
    let install
    try {
      install = await prepareUpdate(driver, config.version, config.name, () => {})
    } catch (error) {
      if (test === 'valid') throw error
      record('rejected ' + test)
      await new Promise(resolve => setTimeout(resolve, 800))
      continue
    }
    if (test !== 'valid') throw Error('Accepted tampered ' + test)
    if (config.onQuit) { record('normal exit'); app.quit(); return }
    record('confirmed')
    await install()
  }
}

async function run() {
  if (process.platform !== 'darwin' || !process.argv[2]) throw Error('Expected the path to a packaged Mac app')
  const source = resolve(process.argv[2]), onQuit = process.argv.includes('--on-quit')
  const home = fs.mkdtempSync('/tmp/knotch-sparkle-')
  const id = 'app.knotch.test.' + randomUUID().toLowerCase()
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')
  const name = 'Knotch-Desktop-' + version + '-mac-' + process.arch + '.dmg'
  const dmg = join(home, name), feed = join(home, 'sparkle.xml')
  const live = join(home, 'Knotch Test.app'), target = join(home, 'next/Knotch Test.app')
  const events = () => fs.existsSync(join(home, 'events')) ? fs.readFileSync(join(home, 'events'), 'utf8') : ''
  const downloads = []
  const server = createServer((req, res) => {
    const mode = fs.readFileSync(join(home, 'mode'), 'utf8')
    const path = req.url.split('?')[0]
    if (path === '/feed.xml') {
      const data = fs.readFileSync(feed, 'utf8')
      res.setHeader('Content-Type', 'application/xml')
      res.setHeader('Cache-Control', 'no-store')
      res.end(mode === 'feed' ? data.replace('Knotch Desktop', 'Kotnch Desktop') : data)
    } else if (path === '/' + name) {
      downloads.push(mode)
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Length', fs.statSync(dmg).size)
      const input = fs.createReadStream(dmg)
      if (mode === 'image') input.once('data', chunk => { chunk[0] ^= 1 })
      input.pipe(res)
    } else { res.writeHead(404); res.end() }
  })
  let child
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = 'http://127.0.0.1:' + server.address().port
    fs.mkdirSync(join(home, 'next'))
    execFileSync('ditto', [source, live])
    const resources = join(live, 'Contents/Resources')
    for (const suffix of ['', '.unpacked']) fs.renameSync(join(resources, 'app.asar' + suffix), join(resources, 'original.asar' + suffix))
    fs.mkdirSync(join(resources, 'app'))
    fs.writeFileSync(join(resources, 'app/index.cjs'), '(' + fixture.toString() + ')(' + JSON.stringify({ home, version, name, onQuit }) +
      ').catch(error => { console.error(error); require("electron").app.exit(1) })')
    const set = (app, property, value) => execFileSync('plutil', ['-replace', property, '-string', value, join(app, 'Contents/Info.plist')])
    set(live, 'CFBundleIdentifier', id)
    set(live, 'SUFeedURL', url + '/feed.xml')
    set(live, 'SUPublicEDKey', key)
    execFileSync('ditto', [live, target])
    for (const [app, v] of [[live, '0.2.99'], [target, version]]) {
      fs.writeFileSync(join(app, 'Contents/Resources/app/package.json'), JSON.stringify({ version: v, name: id, main: 'index.cjs' }))
      set(app, 'CFBundleShortVersionString', v)
      set(app, 'CFBundleVersion', v)
      execFileSync('codesign', ['--force', '--sign', '-', app])
      execFileSync('codesign', ['--verify', '--deep', '--strict', app])
    }
    execFileSync('hdiutil', ['create', '-quiet', '-format', 'UDRO', '-srcfolder', join(home, 'next'), dmg])
    withSDK(sdk => {
      const sign = (...args) => execFileSync(join(sdk, 'bin/sign_update'), ['--ed-key-file', '-', ...args], {
        encoding: 'utf8', input: Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url').toString('base64')
      }).trim()
      fs.writeFileSync(feed, appcast(id, version, url + '/' + name, fs.statSync(dmg).size, sign('-p', dmg)))
      sign('--disable-signing-warning', feed)
    })
    const env = { ...process.env, HOME: home }
    delete env.ELECTRON_RUN_AS_NODE
    child = spawn(join(live, 'Contents/MacOS/Knotch Desktop'), [], { env, stdio: 'inherit' })
    const deadline = Date.now() + 140000
    if (onQuit) {
      while (child.exitCode === null && Date.now() < deadline) await wait(300)
      assert.equal(child.exitCode, 0)
      const installed = () => {
        try { return execFileSync('plutil', ['-extract', 'CFBundleVersion', 'raw', join(live, 'Contents/Info.plist')], { encoding: 'utf8' }).trim() }
        catch { return '' }
      }
      while (installed() !== version && Date.now() < deadline) await wait(300)
      assert.equal(installed(), version)
      assert.ok(events().endsWith('normal exit\n'))
      child = spawn(join(live, 'Contents/MacOS/Knotch Desktop'), [], { env, stdio: 'inherit' })
    }
    while (!events().includes('started ' + version) && Date.now() < deadline) {
      if (child.exitCode) throw Error('Update fixture exited with status ' + child.exitCode)
      await wait(300)
    }
    assert.deepEqual(events().trim().split('\n'), ['started 0.2.99', 'rejected feed', 'rejected image', onQuit ? 'normal exit' : 'confirmed', 'started ' + version])
    assert.deepEqual(downloads, ['image', 'valid'])
    execFileSync('codesign', ['--verify', '--deep', '--strict', live])
    console.log('Rejected altered feed and DMG. Updated 0.2.99 → ' + version, onQuit ? 'at quit' : 'and relaunched')
    await wait(500)
  } catch (error) {
    console.error(events(), downloads)
    throw error
  } finally {
    if (child && child.exitCode === null) child.kill('SIGTERM')
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
