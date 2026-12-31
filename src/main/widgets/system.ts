import { statfs } from 'node:fs/promises'
import os from 'node:os'
import type { SystemSample } from '@shared/widgets'

/** What only the system's own interfaces tell, read by the native helper. */
export interface NativeSample { memoryUsed?: number; received?: number; sent?: number; battery?: SystemSample['battery']; gpu?: number; temperature?: number }

/** Without the helper, only what Node knows. */
export class Sampler {
  constructor(private native: () => Promise<NativeSample | undefined>) {}
  private cpu?: { busy: number; total: number }
  private network?: { received: number; sent: number; at: number }
  /** After a pause, an average over the whole gap would not describe now. */
  reset(): void { this.cpu = undefined; this.network = undefined }
  async sample(): Promise<SystemSample> {
    const [found = {}, disk] = await Promise.all([this.native(), statfs(process.platform === 'darwin' ? '/' : os.homedir()).catch(() => undefined)])
    const sample: SystemSample = { memoryTotal: os.totalmem(), memoryUsed: found.memoryUsed ?? os.totalmem() - os.freemem(), battery: found.battery, gpu: found.gpu, temperature: found.temperature }
    let busy = 0, total = 0
    for (const { times: t } of os.cpus()) { const all = t.user + t.nice + t.sys + t.irq + t.idle; busy += all - t.idle; total += all }
    if (this.cpu && total > this.cpu.total) sample.cpu = (busy - this.cpu.busy) / (total - this.cpu.total)
    this.cpu = { busy, total }
    if (found.received !== undefined && found.sent !== undefined) {
      const { received, sent } = found, at = Date.now(), last = this.network
      if (last && at > last.at && received >= last.received && sent >= last.sent) {
        sample.download = (received - last.received) * 1000 / (at - last.at); sample.upload = (sent - last.sent) * 1000 / (at - last.at)
      }
      this.network = { received, sent, at }
    }
    if (disk) { sample.diskFree = disk.bavail * disk.bsize; sample.diskTotal = disk.blocks * disk.bsize }
    return sample
  }
}
