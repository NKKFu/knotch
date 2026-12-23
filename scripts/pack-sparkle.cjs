const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { withSDK } = require('./sparkle-sdk.cjs')
const { publicKey, repository } = require('./sparkle-feed.cjs')

// Runs before electron-builder signs the nested executables and the host app.
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const { Arch } = require('electron-builder')
  const arch = Arch[context.arch]
  if (!['arm64', 'x64'].includes(arch)) throw Error('Unsupported Mac architecture')
  const contents = join(context.appOutDir, 'Knotch Desktop.app/Contents')
  const frameworks = join(contents, 'Frameworks')
  withSDK(sdk => {
    execFileSync('/usr/bin/ditto', [join(sdk, 'Sparkle.framework'), join(frameworks, 'Sparkle.framework')])
    execFileSync('/usr/bin/xcrun', ['clang', '-arch', arch === 'arm64' ? 'arm64' : 'x86_64', '-mmacosx-version-min=13.0',
      '-fobjc-arc', '-Wall', '-Werror', '-dynamiclib', 'src/native/SparkleBridge.m', '-F' + sdk, '-framework', 'Sparkle',
      '-framework', 'Cocoa', '-Wl,-rpath,@loader_path', '-install_name', '@rpath/KnotchSparkle.dylib',
      '-o', join(frameworks, 'KnotchSparkle.dylib')], { stdio: 'inherit' })
  })
  require('./native.cjs')(join(contents, 'Resources'), frameworks, arch)
  const settings = {
    CFBundleVersion: require('../package.json').version,
    SUPublicEDKey: publicKey,
    SUFeedURL: repository + '/releases/latest/download/sparkle-' + arch + '.xml',
    SUEnableAutomaticChecks: false,
    SUAutomaticallyUpdate: false,
    SUVerifyUpdateBeforeExtraction: true,
    SURequireSignedFeed: true,
    SURequireFeedBundleIdentifier: true,
    SUAllowsKeyRotationBeforeExtraction: false
  }
  for (const [key, value] of Object.entries(settings)) {
    execFileSync('/usr/bin/plutil', ['-replace', key, typeof value === 'string' ? '-string' : '-bool', String(value), join(contents, 'Info.plist')])
  }
}
