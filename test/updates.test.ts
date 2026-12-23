import { afterEach, describe, expect, it, vi } from 'vitest'
import { diskImage, newerVersion, Updates, type Offer, type Release } from '../src/main/updates'
import { defaults } from '../src/shared/defaults'
import { merge } from '../src/main/prefs'
import { translate } from '../src/shared/locale'

const release: Release = { tag_name: 'v0.10.0', draft: false, prerelease: false, assets: [{
  name: 'Knotch-Desktop-0.10.0-mac-arm64.dmg', digest: 'sha256:' + 'a'.repeat(64), size: 1024, state: 'uploaded'
}] }

it('accepts only stable, newer tags and verified images of the requested architecture', () => {
  expect(newerVersion(release, '0.2.0')).toBe('0.10.0')
  expect(newerVersion(release, '1.0.0')).toBeUndefined()
  expect(newerVersion(release, '0.10.0')).toBeUndefined()
  for (const tag_name of ['v1.0.0-rc.1', '1.0.0', 'v0.2.1/../other', 'v01.1.0']) {
    expect(() => newerVersion({ ...release, tag_name }, '0.2.0')).toThrow()
  }
  expect(() => newerVersion({ ...release, prerelease: true }, '0.2.0')).toThrow()
  expect(() => newerVersion({ ...release, draft: true }, '0.2.0')).toThrow()
  expect(diskImage(release, 'arm64')?.url).toBe('https://github.com/NKKFu/knotch/releases/download/v0.10.0/Knotch-Desktop-0.10.0-mac-arm64.dmg')
  expect(diskImage(release, 'x64')).toBeUndefined()
  for (const bad of [{ size: -1 }, { size: 2 ** 31 }, { digest: '1234' }, { state: 'starter' }]) {
    expect(diskImage({ ...release, assets: [{ ...release.assets[0]!, ...bad }] }, 'arm64')).toBeUndefined()
  }
})

it('upgrades old settings and handles invalid language or update preferences', () => {
  const prefs = defaults('darwin')
  expect(merge(prefs, { autoUpdate: 'false', language: 'unknown' })).toEqual(prefs)
  expect(merge(prefs, { autoUpdate: false, language: 'pt-BR' })).toMatchObject({ autoUpdate: false, language: 'pt-BR' })
  expect(translate('pt-BR', 'Allow once')).toBe('Permitir uma vez')
  expect(translate('en', 'History')).toBe('History')
})

function setup() {
  const install = vi.fn(async () => {})
  const download = vi.fn(async (progress: (percent: number) => void) => { progress(43.2); return install })
  const lookup = vi.fn(async (): Promise<Offer | undefined> => ({ version: '1.0.0', download }))
  const host = { lookup, change: vi.fn(), confirm: vi.fn(async () => true), pending: vi.fn(() => false), releases: vi.fn(async () => {}) }
  return { updates: new Updates(host), ...host, download, install }
}

describe('updates', () => {
  afterEach(() => vi.useRealTimers())

  it('delays network access and downloads in the background without starting an install', async () => {
    vi.useFakeTimers()
    const { updates, lookup, change, install } = setup()
    updates.configure(true)
    await vi.advanceTimersByTimeAsync(44999)
    expect(lookup).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ status: 'downloading', percent: 43 }))
    expect(updates.state.status).toBe('ready')
    await vi.advanceTimersByTimeAsync(21600000)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(install).not.toHaveBeenCalled()
    updates.configure(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('coalesces repeated clicks and checks for approvals again after confirmation', async () => {
    const { updates, lookup, download, install, pending, confirm } = setup()
    await Promise.all([updates.run('check'), updates.run('check')])
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(download).not.toHaveBeenCalled()
    await Promise.all([updates.run('download'), updates.run('download')])
    expect(download).toHaveBeenCalledTimes(1)
    pending.mockReturnValueOnce(true)
    await updates.run('install')
    expect(confirm).not.toHaveBeenCalled()
    confirm.mockResolvedValueOnce(false)
    await updates.run('install')
    pending.mockReturnValueOnce(false).mockReturnValueOnce(true)
    await updates.run('install')
    expect(install).not.toHaveBeenCalled()
    await updates.run('install')
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('blocks a changed cached file and an approval arriving during verification', async () => {
    const { updates, lookup, download, pending, install } = setup()
    const verify = vi.fn(async () => { pending.mockReturnValueOnce(true) })
    lookup.mockResolvedValueOnce({ version: '1.0.0', download, verify })
    await updates.run('check')
    await updates.run('download')
    await updates.run('install')
    expect(updates.state.status).toBe('ready')
    verify.mockRejectedValueOnce(new Error('Changed file'))
    await updates.run('install')
    expect(updates.state.status).toBe('failed')
    expect(install).not.toHaveBeenCalled()
  })

  it('recovers from an offline check and keeps portable packages manual', async () => {
    const { updates, lookup, download, releases } = setup()
    lookup.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ version: '1.2.3' })
    await updates.run('check')
    expect(updates.state.status).toBe('failed')
    await updates.run('check')
    expect(updates.state.status).toBe('current')
    await updates.run('check')
    expect(updates.state.status).toBe('manual')
    await updates.run('download')
    expect(download).not.toHaveBeenCalled()
    await updates.run('releases')
    expect(releases).toHaveBeenCalledOnce()
  })

  it('never installs an incomplete download and retries on request', async () => {
    const { updates, download, install } = setup()
    download.mockRejectedValueOnce(new Error('Interrupted'))
    await updates.run('check')
    await updates.run('download')
    await updates.run('install')
    expect(updates.state.status).toBe('failed')
    expect(install).not.toHaveBeenCalled()
    await updates.run('check')
    await updates.run('download')
    expect(updates.state.status).toBe('ready')
  })
})
