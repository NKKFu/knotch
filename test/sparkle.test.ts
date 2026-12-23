import { describe, expect, it, vi } from 'vitest'
import { prepareUpdate, type Sparkle } from '../src/main/sparkle'
import { Updates } from '../src/main/updates'

const version = '0.3.0', file = 'Knotch-Desktop-0.3.0-mac-arm64.dmg'

function create(...steps: string[]) {
  return {
    check: vi.fn(), accept: vi.fn(() => 1), cancel: vi.fn(),
    status: vi.fn(() => steps.shift() ?? 'failed')
  } satisfies Sparkle
}

describe('Sparkle user driver', () => {
  it.each(['failed', 'current', 'available:0.4.0', 'available:0.3.0-beta', 'ready:0.2.0'])('rejects %s without accepting anything', async status => {
    const bridge = create(status)
    await expect(prepareUpdate(bridge, version, file, vi.fn())).rejects.toThrow()
    expect(bridge.check).toHaveBeenCalledWith(file)
    expect(bridge.accept).not.toHaveBeenCalled()
    expect(bridge.cancel).toHaveBeenCalledOnce()
  })

  it('waits for signature verification, then keeps the install separate from the download', async () => {
    const bridge = create('available:' + version, 'downloading:77', 'ready')
    const progress = vi.fn()
    const install = await prepareUpdate(bridge, version, file, progress)
    expect(progress.mock.calls).toEqual([[77], [100]])
    expect(bridge.accept.mock.calls).toEqual([[0]])
    bridge.accept.mockReturnValueOnce(0)
    await expect(install()).rejects.toThrow('no longer ready')
    expect(bridge.accept.mock.calls).toEqual([[0], [1]])
  })

  it('refuses to mark a rejected download as ready', async () => {
    const bridge = create('available:' + version, 'failed')
    const progress = vi.fn()
    await expect(prepareUpdate(bridge, version, file, progress)).rejects.toThrow()
    expect(progress).not.toHaveBeenCalled()
    expect(bridge.accept.mock.calls).toEqual([[0]])
    expect(bridge.cancel).toHaveBeenCalledOnce()
  })

  it('never accepts a resumed installer on a background check or during an approval', async () => {
    const bridge = create('ready:' + version)
    const confirm = vi.fn(async () => true)
    const updates = new Updates({
      lookup: async () => ({ version, download: progress => prepareUpdate(bridge, version, file, progress) }),
      change: vi.fn(), confirm, pending: () => true, releases: vi.fn()
    })
    updates.configure(true)
    try {
      await updates.run('check', true)
      expect(updates.state.status).toBe('ready')
      await updates.run('install')
      expect(confirm).not.toHaveBeenCalled()
      expect(bridge.accept).not.toHaveBeenCalled()
    } finally { updates.configure(false) }
  })
})
