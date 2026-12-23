import type { UpdateAction, UpdateState } from '@shared/types'

export interface Release {
  tag_name: string
  draft: boolean
  prerelease: boolean
  assets: { name: string; size: number; digest?: string; state: string }[]
}

export interface Offer {
  version: string
  installer?: boolean
  verify?: () => Promise<void>
  download?: (progress: (percent: number) => void) => Promise<() => Promise<void>>
}

export const REPOSITORY = 'https://github.com/NKKFu/knotch'
export async function latest(): Promise<Release> {
  const response = await fetch('https://api.github.com/repos/NKKFu/knotch/releases/latest', {
    signal: AbortSignal.timeout(20000), redirect: 'error',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Knotch-Desktop' }
  })
  if (!response.ok) throw new Error('Release lookup failed')
  return response.json() as Promise<Release>
}

// Only the stable, increasing vX.Y.Z channel is eligible for an automatic download.
export function newerVersion(release: Release, installed: string): string | undefined {
  const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/
  if (release.draft !== false || release.prerelease !== false || !release.tag_name?.startsWith('v') ||
      !Array.isArray(release.assets)) throw new Error('Unexpected release')
  const version = release.tag_name.slice(1)
  if (!stable.test(version) || !stable.test(installed)) throw new Error('Unexpected version')
  const current = installed.split('.').map(Number), next = version.split('.').map(Number)
  const diff = next.findIndex((part, i) => part !== current[i])
  return diff >= 0 && next[diff]! > current[diff]! ? version : undefined
}

export function diskImage(release: Release, arch: string) {
  if (arch !== 'arm64' && arch !== 'x64') return
  return releaseAsset(release, 'Knotch-Desktop-' + release.tag_name.slice(1) + '-mac-' + arch + '.dmg')
}

export function releaseAsset(release: Release, name: string) {
  const asset = release.assets.find(a => a.name === name && a.state === 'uploaded')
  if (!asset || !asset.digest || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 512 * 1024 * 1024) return
  return { name, size: asset.size, digest: asset.digest.slice(7), url: REPOSITORY + '/releases/download/' + release.tag_name + '/' + name }
}

export class Updates {
  state: UpdateState = { status: 'idle' }
  private timer?: NodeJS.Timeout
  private offer?: Offer
  private install?: () => Promise<void>
  private enabled = false
  private busy = false
  constructor(private readonly host: {
    lookup: () => Promise<Offer | undefined>
    change: (state: UpdateState) => void
    confirm: (installer: boolean) => Promise<boolean>
    pending: () => boolean
    releases: () => Promise<void>
  }) {}

  configure(enabled: boolean) {
    clearTimeout(this.timer)
    this.enabled = enabled
    if (!enabled) return
    const check = () => {
      this.timer = setTimeout(check, 6 * 60 * 60 * 1000)
      this.timer.unref()
      void this.run('check', true)
    }
    this.timer = setTimeout(check, 45000)
    this.timer.unref()
  }

  private set(state: UpdateState) {
    this.state = state
    this.host.change(state)
  }

  async run(action: UpdateAction, automatic = false): Promise<void> {
    if (action === 'releases') return this.host.releases().catch(() => {})
    if (this.busy || this.state.status === 'installing') return
    this.busy = true
    try {
      if (action === 'install') {
        if (!this.install || this.state.status !== 'ready' || this.host.pending()) return
        const installer = !!this.state.installer
        if (!await this.host.confirm(installer) || this.host.pending()) return
        const ready = this.state
        this.set({ ...ready, status: 'installing' })
        await this.offer?.verify?.()
        if (this.host.pending()) { this.set(ready); return }
        await this.install()
        if (installer) this.set(ready)
        return
      }
      if (this.state.status === 'ready') return
      if (action === 'check') {
        this.set({ status: 'checking' })
        this.offer = undefined
        this.offer = await this.host.lookup()
        if (!this.offer) { this.set({ status: 'current' }); return }
        const { version, installer, download } = this.offer
        this.set({ status: download ? 'available' : 'manual', version, installer })
        if (!automatic || !this.enabled) return
      } else if (action !== 'download') return
      if (!this.offer?.download || this.state.status !== 'available') return
      const { version, installer } = this.offer
      this.set({ status: 'downloading', version, installer, percent: 0 })
      this.install = await this.offer.download(percent => {
        const value = Math.min(100, Math.max(0, Math.floor(percent)))
        if (Number.isFinite(value) && this.state.status === 'downloading' && this.state.percent !== value)
          this.set({ ...this.state, percent: value })
      })
      this.set({ status: 'ready', version, installer })
    } catch {
      this.install = undefined
      this.set({ status: 'failed', version: this.offer?.version })
    } finally { this.busy = false }
  }
}
