// The two native pieces of the Mac tabs: the Now Playing adapter and the calendar reader.
const { execFileSync } = require('node:child_process')
const { copyFileSync, mkdirSync, readdirSync } = require('node:fs')
const { join } = require('node:path')

module.exports = function build(resources, frameworks, arch = process.arch) {
  const target = arch === 'arm64' ? 'arm64' : 'x86_64', vendor = 'vendor/mediaremote-adapter'
  const framework = join(frameworks, 'MediaRemoteAdapter.framework')
  for (const dir of [resources, framework]) mkdirSync(dir, { recursive: true })
  const sources = ['src/native/media.m', ...readdirSync(join(vendor, 'Sources'), { recursive: true }).filter(f => f.endsWith('.m')).map(f => join(vendor, 'Sources', f))]
  execFileSync('/usr/bin/xcrun', ['clang', '-arch', target, '-mmacosx-version-min=13.0', '-fobjc-arc', '-w', '-dynamiclib', ...sources,
    '-I', join(vendor, 'include'), '-I', join(vendor, 'Sources'), '-framework', 'Foundation', '-framework', 'AppKit', '-framework', 'UniformTypeIdentifiers',
    '-install_name', '@rpath/MediaRemoteAdapter.framework/MediaRemoteAdapter', '-o', join(framework, 'MediaRemoteAdapter')], { stdio: 'inherit' })
  copyFileSync('src/native/media.pl', join(resources, 'knotch-media.pl'))
  copyFileSync(join(vendor, 'bin/mediaremote-adapter.pl'), join(resources, 'mediaremote-adapter.pl'))
  for (const name of ['calendar', 'events', 'media-controls']) execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-suppress-warnings', '-target', target + '-apple-macos14.0',
    'src/native/' + name + '.swift', '-o', join(resources, 'knotch-' + name)], { stdio: 'inherit' })
}
if (require.main === module) module.exports('build/native', 'build/Frameworks')
