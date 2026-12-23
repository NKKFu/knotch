const NOTES: Record<string, [frequency: number, at: number][]> = {
  Glass: [[880, 0], [1318.5, 0.09]], Ping: [[1174.7, 0], [1174.7, 0.16]], Basso: [[220, 0], [174.6, 0.12]]
}
let context: AudioContext | undefined
/** Short tones drawn on the spot: the same on every system, with no files to ship. */
export function play(name: string): void {
  context ??= new AudioContext()
  void context.resume()
  for (const [frequency, at] of NOTES[name] ?? []) {
    const start = context.currentTime + at + 0.02, tone = context.createOscillator(), volume = context.createGain()
    tone.type = name === 'Basso' ? 'triangle' : 'sine'
    tone.frequency.value = frequency
    volume.gain.setValueAtTime(0, start)
    volume.gain.linearRampToValueAtTime(0.14, start + 0.008)
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.45)
    tone.connect(volume).connect(context.destination)
    tone.start(start)
    tone.stop(start + 0.5)
  }
}
