// One build per runner. Only the release job can publish the finished set.
const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const [os, arch = os === 'mac' ? process.arch : 'x64'] = process.argv.slice(2)
// Unset Actions secrets are passed as empty strings.
for (const name of ['CSC_LINK', 'WIN_CSC_LINK', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'])
  if (!process.env[name]) delete process.env[name]
const dist = process.env.KNOTCH_DIST || 'release'
const args = ['--publish', 'never', '-c.directories.output=' + dist]
const run = (...options) => execFileSync(process.execPath, [require.resolve('electron-builder/cli.js'), ...args, ...options], { stdio: 'inherit' })

// npm installs only the one of this computer. Without it, a text field in the panel gets no typing on Windows and Linux.
const koffi = 'node_modules/@koromix/koffi-' + ({ mac: 'darwin', win: 'win32' }[os] ?? os) + '-' + arch
if (['mac', 'win', 'linux'].includes(os) && ['arm64', 'x64'].includes(arch) && !existsSync(koffi))
  throw Error('Install the Koffi binary for the requested system first: ' + koffi)

if (os === 'mac' && ['arm64', 'x64'].includes(arch)) {
  if (process.env.CSC_LINK) {
    for (const key of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'])
      if (!process.env[key]) throw Error('Notarization requires ' + key)
    run('--mac', 'dmg', '--' + arch, '-c.forceCodeSigning=true', '-c.mac.hardenedRuntime=true', '-c.mac.notarize=true')
  } else {
    run('--mac', 'dmg', '--' + arch, '-c.mac.identity=-', '-c.mac.hardenedRuntime=false')
  }
} else if (os === 'win' && arch === 'x64') {
  // Windows uses the default makensis.exe directly. The unified bundle's
  // .cmd wrapper mishandles quoted parameters, but its Mac tool runs on ARM.
  if (process.platform === 'darwin') args.push('-c.toolsets.nsis=1.2.1')
  if (process.env.WIN_CSC_LINK) args.push('-c.forceCodeSigning=true')
  run('--win', 'nsis', 'zip', '--x64')
} else if (os === 'linux' && arch === 'x64') {
  run('--linux', 'AppImage', 'tar.gz', '--x64')
} else {
  throw Error('Expected mac [arm64|x64], win or linux')
}

const folder = os === 'mac' ? ['mac' + (arch === 'arm64' ? '-arm64' : ''), 'Knotch Desktop.app', 'Contents', 'Resources']
  : [os + '-unpacked', 'resources']
const resources = join(dist, ...folder)
if (os === 'mac') {
  const frameworks = join(resources, '../Frameworks')
  if (!existsSync(join(frameworks, 'KnotchSparkle.dylib')) || !existsSync(join(frameworks, 'Sparkle.framework/Autoupdate')))
    throw Error('Missing embedded Sparkle updater')
} else if (!existsSync(join(resources, 'app-update.yml'))) throw Error('Missing embedded updater configuration')
