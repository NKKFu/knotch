import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { app, session, shell, type DownloadItem } from 'electron'
import { diskImage, latest, newerVersion, releaseAsset, type Offer } from './updates'

type Asset = NonNullable<ReturnType<typeof releaseAsset>>
const cache = () => join(app.getPath('userData'), 'update-images')

async function verify(path: string, image: Asset) {
  if ((await stat(path)).size !== image.size) throw new Error('Unexpected update size')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  if (hash.digest('hex') !== image.digest) throw new Error('Update verification failed')
}

// Keep the normal Chromium download path and OS checks. Never unpack or replace an
// ad hoc signed app ourselves. Verify again before opening the image in Finder.
async function downloadImage(image: Asset, progress: (percent: number) => void) {
  await mkdir(cache(), { recursive: true, mode: 0o700 })
  const folder = await mkdtemp(join(cache(), 'knotch-')), path = join(folder, image.name)
  try {
    await new Promise<void>((resolve, reject) => {
      const client = session.fromPartition('knotch-updates')
      let active: DownloadItem | undefined
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        client.removeListener('will-download', start)
        if (ok) resolve()
        else reject(new Error('Download interrupted'))
      }
      const timer = setTimeout(() => { active?.cancel(); finish(false) }, 15 * 60 * 1000)
      const start = (event: Electron.Event, item: DownloadItem) => {
        if (item.getURLChain()[0] !== image.url || item.getURLChain().some(url => new URL(url).protocol !== 'https:')) {
          event.preventDefault()
          finish(false)
          return
        }
        active = item
        item.setSavePath(path)
        item.on('updated', () => {
          if (item.getReceivedBytes() > image.size) item.cancel()
          else progress(100 * item.getReceivedBytes() / image.size)
        })
        item.once('done', (_, status) => finish(status === 'completed'))
      }
      client.once('will-download', start)
      client.downloadURL(image.url)
    })
    await verify(path, image)
    return async () => {
      await verify(path, image)
      if (await shell.openPath(path)) throw new Error('Unable to open image')
    }
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}

async function developerSigned() {
  try {
    const { stderr } = await promisify(execFile)('/usr/bin/codesign', ['-dv', '--verbose=2', process.execPath], { timeout: 5000 })
    return /^Authority=Developer ID Application:/m.test(stderr)
  } catch { return false }
}

export async function lookup(): Promise<Offer | undefined> {
  const release = await latest()
  const version = newerVersion(release, app.getVersion())
  if (process.platform === 'darwin' && app.isPackaged) await rm(cache(), { recursive: true, force: true }).catch(() => {})
  if (!version) return
  if (!app.isPackaged) return { version }

  const mac = process.platform === 'darwin'
  const native = mac ? await developerSigned() && release.assets.some(asset => asset.name === 'latest-mac.yml')
    : process.platform === 'win32' ? existsSync(join(dirname(process.execPath), 'Uninstall Knotch Desktop.exe'))
    : process.platform === 'linux' && !!process.env['APPIMAGE']
  if (!native) {
    const image = mac && diskImage(release, process.arch)
    return image ? { version, installer: true, download: progress => downloadImage(image, progress) } : { version }
  }

  // Load the updater only when GitHub actually reports a new stable release.
  const { autoUpdater } = (await import('electron-updater')).default
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  const result = await autoUpdater.checkForUpdates()
  if (!result?.isUpdateAvailable) return
  const suffix = mac ? 'mac-' + process.arch + '.zip' : process.platform === 'win32' ? 'win-x64.exe' : 'linux-x86_64.AppImage'
  const asset = releaseAsset(release, 'Knotch-Desktop-' + version + '-' + suffix)
  const file = result.updateInfo.files.find(f => f.url === asset?.name)
  if (!asset || result.updateInfo.version !== version || !file?.sha512 || file.size !== asset.size)
    throw new Error('Release metadata mismatch')

  let path: string
  return {
    version,
    // electron-updater checks SHA-512 at download time. Re-read the cached file
    // against the GitHub asset digest when the user later confirms installation.
    verify: () => verify(path, asset),
    async download(progress) {
      const changed = ({ percent }: { percent: number }) => progress(percent)
      autoUpdater.on('download-progress', changed)
      try {
        const [downloaded] = await autoUpdater.downloadUpdate()
        if (!downloaded || basename(downloaded) !== asset.name) throw new Error('Unexpected update file')
        path = downloaded
      } finally { autoUpdater.removeListener('download-progress', changed) }
      return () => new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer)
          autoUpdater.removeListener('error', finish)
          app.removeListener('before-quit', quit)
          if (error) reject(error)
          else resolve()
        }
        const quit = () => finish()
        const timer = setTimeout(() => finish(new Error('Installer did not start')), 60000)
        autoUpdater.once('error', finish)
        app.once('before-quit', quit)
        try { autoUpdater.quitAndInstall(false, true) }
        catch { finish(new Error('Installer failed')) }
      })
    }
  }
}
