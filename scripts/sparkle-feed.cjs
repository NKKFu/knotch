// Sign only the two native disk images and their exact versioned download URLs.
// The matching private key stays in the release maintainer's login Keychain.
const { execFileSync } = require('node:child_process')
const { createPublicKey, verify } = require('node:crypto')
const { readFileSync, statSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { version } = require('../package.json')
const { withSDK } = require('./sparkle-sdk.cjs')
const publicKey = 'FPbkfbmk8tdWZVqvInLrMR8NY0EN9VzWhbBuEhIZxss='
const bundleId = 'app.knotch.desktop'
const account = bundleId + '.sparkle'
const repository = 'https://github.com/NKKFu/knotch'

function appcast(id, version, url, length, signature) {
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Knotch Desktop</title>
    <sparkle:bundleIdentifier>${id}</sparkle:bundleIdentifier>
    <item>
      <title>Knotch Desktop ${version}</title>
      <sparkle:version>${version}</sparkle:version>
      <sparkle:shortVersionString>${version}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <enclosure url="${url}" length="${length}" type="application/octet-stream" sparkle:edSignature="${signature}" />
    </item>
  </channel>
</rss>
`
}

function files(dir, arch) {
  if (!['arm64', 'x64'].includes(arch) || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid architecture or version')
  const name = 'Knotch-Desktop-' + version + '-mac-' + arch + '.dmg'
  return { dmg: join(dir, name), feed: join(dir, 'sparkle-' + arch + '.xml'), url: repository + '/releases/download/v' + version + '/' + name }
}

function verifyFeed(dir, arch) {
  const { dmg, feed, url } = files(dir, arch)
  const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey, 'base64').toString('base64url') } })
  const xml = readFileSync(feed, 'utf8')
  const signature = xml.match(/sparkle:edSignature="([A-Za-z0-9+/]{86}==)"/)?.[1]
  const signed = xml.match(/<!-- sparkle-signatures:\nedSignature: ([A-Za-z0-9+/]{86}==)\nlength: (\d+)\n-->\n?$/)
  const body = appcast(bundleId, version, url, statSync(dmg).size, signature)
  if (!signature || !signed || xml.slice(0, signed.index) !== body || Number(signed[2]) !== Buffer.byteLength(body) ||
    !verify(null, Buffer.from(body), key, Buffer.from(signed[1], 'base64')) ||
    !verify(null, readFileSync(dmg), key, Buffer.from(signature, 'base64'))) throw Error('Invalid Sparkle release for ' + arch)
}

function signFeed(dir, arch) {
  const { dmg, feed, url } = files(dir, arch)
  withSDK(sdk => {
    const secret = process.env.KNOTCH_SPARKLE_KEY
    const sign = (...args) => execFileSync(join(sdk, 'bin/sign_update'),
      [...(secret ? ['--ed-key-file', '-'] : ['--account', account]), ...args],
      { encoding: 'utf8', input: secret, env: { HOME: process.env.HOME, PATH: process.env.PATH } }).trim()
    const signature = sign('-p', dmg)
    writeFileSync(feed, appcast(bundleId, version, url, statSync(dmg).size, signature))
    sign('--disable-signing-warning', feed)
  })
  verifyFeed(dir, arch)
  console.log('Verified Sparkle feed and disk image for ' + arch)
}

if (require.main === module) signFeed(process.argv[2], process.argv[3])
module.exports = { publicKey, repository, appcast, verifyFeed }
