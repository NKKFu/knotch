const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')

const version = '2.11.1'
const digest = 'd1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98'

// Pin the upstream binary release, verify the archive on every use and extract
// into a new private directory before executing any of its tools.
function withSDK(run) {
  if (process.platform !== 'darwin') throw Error('Sparkle requires a Mac')
  const name = 'Sparkle-' + version + '.tar.xz'
  const cache = resolve('node_modules/.cache/knotch')
  mkdirSync(cache, { recursive: true })
  const archive = join(cache, name)
  if (!existsSync(archive)) execFileSync('/usr/bin/curl', ['--fail', '--silent', '--show-error', '--location',
    '--proto', '=https', '--retry', '3', '--output', archive, 'https://github.com/sparkle-project/Sparkle/releases/download/' + version + '/' + name])
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== digest) throw Error('Invalid Sparkle archive at ' + archive)
  const sdk = mkdtempSync(join(tmpdir(), 'knotch-sdk-'))
  try {
    execFileSync('/usr/bin/tar', ['-xf', archive, '-C', sdk])
    return run(sdk)
  } finally { rmSync(sdk, { recursive: true, force: true }) }
}
module.exports = { withSDK }
