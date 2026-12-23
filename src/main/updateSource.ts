import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app } from 'electron'
import { diskImage, latest, newerVersion, releaseAsset, type Offer } from './updates'

type Asset = NonNullable<ReturnType<typeof releaseAsset>>
const cache = () => join(app.getPath('userData'), 'update-images')

async function verify(path: string, image: Asset) {
  if ((await stat(path)).size !== image.size) throw new Error('Unexpected update size')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  if (hash.digest('hex') !== image.digest) throw new Error('Update verification failed')
}

export async function lookup(): Promise<Offer | undefined> {
  const release = await latest()
  const version = newerVersion(release, app.getVersion())
  if (process.platform === 'darwin' && app.isPackaged) await rm(cache(), { recursive: true, force: true }).catch(() => {})
  if (!version) return
  if (!app.isPackaged) return { version }

  if (process.platform === 'darwin') {
    const image = diskImage(release, process.arch)
    if (!image || !release.assets.some(a => a.name === 'sparkle-' + process.arch + '.xml' && a.state === 'uploaded'))
      return { version }
    return {
      version,
      async download(progress) {
        const { loadSparkle, prepareUpdate } = await import('./sparkle')
        return prepareUpdate(await loadSparkle(), version, image.name, progress)
      }
    }
  }

  const native = process.platform === 'win32' ? existsSync(join(dirname(process.execPath), 'Uninstall Knotch Desktop.exe'))
    : process.platform === 'linux' && !!process.env['APPIMAGE']
  if (!native) return { version }

  // Load the updater only when GitHub actually reports a new stable release.
  const { autoUpdater } = (await import('electron-updater')).default
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  const result = await autoUpdater.checkForUpdates()
  if (!result?.isUpdateAvailable) return
  const suffix = process.platform === 'win32' ? 'win-x64.exe' : 'linux-x86_64.AppImage'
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
