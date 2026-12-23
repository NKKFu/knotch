// Run on an empty staging directory populated only by the installer builds.
// Produces the stable electron-updater channels and a portable checksum list.
const { createHash } = require('node:crypto')
const { createReadStream, openSync, closeSync, readSync, statSync, readdirSync, writeFileSync } = require('node:fs')
const { inflateRawSync } = require('node:zlib')
const { version } = require('../package.json')
const { verifyFeed } = require('./sparkle-feed.cjs')
const prefix = 'Knotch-Desktop-' + version + '-'
const releaseDate = new Date().toISOString()

async function hash(path, algorithm, encoding) {
  const digest = createHash(algorithm)
  for await (const bytes of createReadStream(path)) digest.update(bytes)
  return digest.digest(encoding)
}

function blockMapSize(path, size) {
  const fd = openSync(path, 'r')
  try {
    const length = Buffer.alloc(4)
    readSync(fd, length, 0, 4, size - 4)
    const n = length.readUInt32BE()
    if (!n || n > 16 * 1024 * 1024 || n > size - 4) throw Error('Invalid AppImage block map')
    const data = Buffer.alloc(n)
    readSync(fd, data, 0, n, size - 4 - n)
    const map = JSON.parse(inflateRawSync(data))
    if (!map.files?.length) throw Error('Empty AppImage block map')
    return n
  } finally { closeSync(fd) }
}

async function channel(name, paths) {
  const files = []
  for (const url of paths) {
    const size = statSync(url).size
    const file = { url, sha512: await hash(url, 'sha512', 'base64'), size }
    if (url.endsWith('.AppImage')) file.blockMapSize = blockMapSize(url, size)
    files.push(file)
  }
  // JSON is also valid YAML and can be generated without installing build dependencies.
  const info = { version, files, path: files[0].url, sha512: files[0].sha512, releaseDate }
  writeFileSync(name, JSON.stringify(info, null, 2) + '\n')
}

async function main() {
  if (!process.argv[2] || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected a staging directory and stable version')
  process.chdir(process.argv[2])
  const win = prefix + 'win-x64.exe', linux = prefix + 'linux-x86_64.AppImage'
  const mac = ['arm64', 'x64'].map(arch => prefix + 'mac-' + arch)
  const input = readdirSync('.')
  const files = [win, win + '.blockmap', prefix + 'win-x64.zip', linux, prefix + 'linux-x64.tar.gz', ...mac.map(s => s + '.dmg')]
  // A rehearsal has no access to the release key. It still tests the installer
  // on each Mac runner with temporary keys. Never publish a rehearsal.
  const rehearsal = process.argv[3] === '--rehearsal'
  if (!rehearsal) files.push('sparkle-arm64.xml', 'sparkle-x64.xml')
  for (const file of files) {
    if (!input.includes(file) || !statSync(file).isFile() || !statSync(file).size) throw Error('Missing or empty ' + file)
  }
  for (const file of input) if (!files.includes(file)) throw Error('Unexpected release asset ' + file)
  if (!rehearsal) for (const arch of ['arm64', 'x64']) verifyFeed('.', arch)
  await channel('latest.yml', [win])
  await channel('latest-linux.yml', [linux])
  const checksums = []
  for (const path of readdirSync('.').sort()) checksums.push(await hash(path, 'sha256', 'hex') + '  ' + path)
  writeFileSync('SHA256SUMS.txt', checksums.join('\n') + '\n')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
