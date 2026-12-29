import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import os from 'node:os'
import type { SystemSample } from '@shared/widgets'

const run = (file: string, args: string[]) => new Promise<string>(resolve => execFile(file, args, { timeout: 3000, maxBuffer: 4 << 20 }, (error, out) => resolve(error ? '' : out)))

export function parseMemory(vmStat: string): number | undefined {
  const page = Number(/page size of (\d+)/.exec(vmStat)?.[1])
  const pages = (name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(vmStat)?.[1])
  // Same math as Activity Monitor: app memory + wired + compressed.
  const used = (pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page
  return Number.isFinite(used) ? used : undefined
}
/** Bytes received and sent by physical interfaces; tunnels would count the same traffic twice. */
export function parseNetwork(netstat: string): [number, number] {
  let received = 0, sent = 0
  for (const line of netstat.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (!/^en\d+$/.test(f[0] ?? '') || !f[2]?.startsWith('<Link')) continue
    // The address column is missing on some interfaces, so count from the end.
    received += Number(f[f.length - 5]) || 0; sent += Number(f[f.length - 2]) || 0
  }
  return [received, sent]
}
export function parseBattery(pmset: string): SystemSample['battery'] {
  const m = /(\d+)%;\s*([^;]+);\s*(\d+:\d+)?/.exec(pmset)
  if (!m) return
  return { level: Number(m[1]) / 100, charging: m[2] === 'charging' || m[2] === 'finishing charge', plugged: pmset.includes('AC Power'), remaining: m[3] && m[3] !== '0:00' ? m[3] : undefined }
}

export class Sampler {
  constructor(private helper?: string) {}
  private cpu?: { busy: number; total: number }
  private network?: { received: number; sent: number; at: number }
  /** After a pause, an average over the whole gap would not describe now. */
  reset(): void { this.cpu = undefined; this.network = undefined }
  async sample(): Promise<SystemSample> {
    const mac = process.platform === 'darwin', battery = mac ? run('/usr/bin/pmset', ['-g', 'batt']) : Promise.resolve('')
    const [vm, io, net, pmset, adapter, temperature, disk] = await Promise.all([
      mac ? run('/usr/bin/vm_stat', []) : '', mac ? run('/usr/sbin/ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator']) : '',
      mac ? run('/usr/sbin/netstat', ['-ibn']) : '', battery,
      // The adapter only counts while plugged in.
      battery.then(out => parseBattery(out)?.plugged ? run('/usr/bin/pmset', ['-g', 'adapter']) : ''), mac && this.helper ? run(this.helper, ['temperature']) : '',
      statfs(mac ? '/' : os.homedir()).catch(() => undefined)
    ])
    const sample: SystemSample = { memoryTotal: os.totalmem(), memoryUsed: parseMemory(vm) ?? os.totalmem() - os.freemem(), battery: parseBattery(pmset) }
    const watts = Number(/Wattage = (\d+)W/.exec(adapter)?.[1])
    if (sample.battery?.plugged && watts) sample.battery.watts = watts
    if (Number(temperature) > 0) sample.temperature = Number(temperature)
    let busy = 0, total = 0
    for (const { times: t } of os.cpus()) { const all = t.user + t.nice + t.sys + t.irq + t.idle; busy += all - t.idle; total += all }
    if (this.cpu && total > this.cpu.total) sample.cpu = (busy - this.cpu.busy) / (total - this.cpu.total)
    this.cpu = { busy, total }
    const gpu = /"Device Utilization %"=(\d+)/.exec(io)?.[1]
    if (gpu) sample.gpu = Number(gpu) / 100
    if (net) {
      const [received, sent] = parseNetwork(net), at = Date.now(), last = this.network
      if (last && at > last.at && received >= last.received && sent >= last.sent) {
        sample.download = (received - last.received) * 1000 / (at - last.at); sample.upload = (sent - last.sent) * 1000 / (at - last.at)
      }
      this.network = { received, sent, at }
    }
    if (disk) { sample.diskFree = disk.bavail * disk.bsize; sample.diskTotal = disk.blocks * disk.bsize }
    return sample
  }
}
