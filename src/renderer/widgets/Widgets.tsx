import { memo, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { AppWindow, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpRight, AudioLines, Battery, CalendarDays, CheckCircle2, Circle, ClipboardList, Eye, Folder, Gauge, Globe, HardDrive, House, Inbox, LayoutGrid, Link2, Lock, Menu, Music2, Pause, Play, Plus, Radio, RotateCcw, Search, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Square, SquareTerminal as TerminalIcon, Star, Text, Timer, Trash2, TriangleAlert, Video, Wand2, X } from 'lucide-react'
import { clock, dateFormat, zoneOffset } from '@shared/format'
import { notchBackground, readableTint, TINT } from '@shared/tint'
import { mainSource, type Count, type MediaSource, type ShelfFile, type SystemSample, type TabId, type WidgetAction } from '@shared/widgets'
import { Cross, LINGER, Pill as Button, RoundButton, Segments, Swap, useConfirm, useFlow } from '../parts'
import { send, useKnotch, useNow, useText } from '../state'

export const act = (action: WidgetAction) => send({ type: 'widget', action })

/** The system's symbols, with a line icon where there are none. */
const FALLBACK: Record<string, typeof Play> = {
  house: House, 'line.3.horizontal': Menu, 'slider.horizontal.3': SlidersHorizontal, 'music.note': Music2, sparkles: Sparkles, 'gauge.with.dots.needle.50percent': Gauge, tray: Inbox, calendar: CalendarDays, timer: Timer, 'square.grid.2x2': LayoutGrid, 'doc.on.clipboard': ClipboardList, terminal: TerminalIcon, 'stop.fill': Square, circle: Circle,
  'backward.fill': SkipBack, 'forward.fill': SkipForward, 'pause.fill': Pause, 'play.fill': Play, waveform: AudioLines, 'arrow.down': ArrowDown, 'arrow.up': ArrowUp, 'arrow.up.right': ArrowUpRight, xmark: X, 'xmark.circle.fill': X,
  'arrow.counterclockwise': RotateCcw, 'forward.end.fill': SkipForward, plus: Plus, 'video.fill': Video, magnifyingglass: Search, star: Star, 'star.fill': Star, trash: Trash2, link: Link2,
  'dot.radiowaves.left.and.right': Radio, eye: Eye, internaldrive: HardDrive, 'checkmark.circle': CheckCircle2, 'text.alignleft': Text, globe: Globe, 'wand.and.stars': Wand2,
  'arrow.down.to.line': ArrowDownToLine, lock: Lock, 'exclamationmark.triangle': TriangleAlert
}
export function SF({ name, size, className = '' }: { name: string; size: number; className?: string }) {
  const art = useKnotch(s => s.art.symbols[name])
  if (art) return <span aria-hidden className={`block shrink-0 bg-current ${className}`} style={{ width: art.width * size, height: art.height * size, mask: `url(${art.image}) center / contain no-repeat` }} />
  const Icon = FALLBACK[name] ?? Battery
  return <Icon aria-hidden size={size * 1.15} className={`shrink-0 ${className}`} />
}
export const TAB_SYMBOLS: Record<TabId, string> = { home: 'house', agents: 'sparkles', music: 'music.note', system: 'gauge.with.dots.needle.50percent', files: 'tray', calendar: 'calendar', time: 'timer', clipboard: 'doc.on.clipboard', shortcuts: 'square.grid.2x2', terminal: 'terminal' }

export function IconButton({ symbol, size = 13, ...rest }: { symbol: string; label: string; size?: number; onClick: () => void; tint?: string; filled?: boolean; disabled?: boolean }) {
  return <RoundButton size={size} {...rest}><Cross id={symbol} className="pop grid place-items-center"><SF name={symbol} size={size} /></Cross></RoundButton>
}
/** `brief`: in a narrow panel, only its symbol stays. */
export function Pill({ children, onClick, symbol, look, brief }: { children: string; onClick: () => void; symbol?: string; look?: string; brief?: boolean }) {
  const t = useText()
  return <Button onClick={onClick} look={look} label={brief ? children : undefined}>{symbol && <SF name={symbol} size={10} />}<span className={brief ? '@max-[500px]:hidden' : ''}>{t(children)}</span></Button>
}
function Hint({ symbol, title, note, children }: { symbol: string; title: string; note?: string; children?: ReactNode }) {
  const t = useText()
  return <div className="fade flex min-h-0 flex-1 flex-col items-center justify-center gap-[5px] text-center compact:flex-row compact:gap-3 compact:rounded-xl compact:bg-white/6 compact:px-3.5 compact:text-left">
    <SF name={symbol} size={22} className="text-tertiary" />
    <div className="flex min-w-0 flex-col items-center gap-[5px] compact:flex-1 compact:items-stretch compact:gap-0">
      <strong className="text-[13px] font-semibold">{t(title)}</strong>
      {note && <span className="max-w-[380px] text-[11.5px] text-secondary compact:max-w-none compact:truncate">{t(note)}</span>}
    </div>
    {children && <div className="mt-[9px] flex flex-wrap justify-center gap-1.5 compact:mt-0 compact:shrink-0">{children}</div>}
  </div>
}

// MARK: Music

/** The last covers and their colors. Every opening asks again, and reading one takes longer than a frame. */
const tints = new Map<string, string>()
/** The cover's dominant tint. */
export function useAccent(artwork: string | undefined): string {
  const [accent, setAccent] = useState('#ffffff'), known = artwork && tints.get(artwork)
  useEffect(() => {
    if (!artwork || tints.has(artwork)) { setAccent(artwork ? tints.get(artwork)! : '#ffffff'); return }
    const image = new Image()
    let idle = 0
    const read = () => {
      // Two places can ask for the same cover before the first answer.
      const ready = tints.get(artwork)
      if (ready) { setAccent(ready); return }
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return
      canvas.width = canvas.height = 12
      context.drawImage(image, 0, 0, 12, 12)
      const data = context.getImageData(0, 0, 12, 12).data
      let r = 0, g = 0, b = 0, sum = 0
      for (let i = 0; i < data.length; i += 4) {
        const weight = Math.max(data[i]!, data[i + 1]!, data[i + 2]!) - Math.min(data[i]!, data[i + 1]!, data[i + 2]!) + 8
        r += data[i]! * weight; g += data[i + 1]! * weight; b += data[i + 2]! * weight; sum += weight
      }
      const lift = Math.max(1, 200 * sum / Math.max(1, r, g, b))
      const tint = '#' + [r, g, b].map(v => Math.min(255, Math.round(v / sum * lift)).toString(16).padStart(2, '0')).join('')
      if (tints.size >= 2) tints.delete(tints.keys().next().value!)
      tints.set(artwork, tint)
      setAccent(tint)
    }
    image.onload = () => { idle = requestIdleCallback(read, { timeout: 1000 }) }
    image.src = artwork
    return () => { image.onload = null; cancelIdleCallback(idle) }
  }, [artwork])
  return known || accent
}
/** Every app with media: a click shows it, and its button plays or pauses it, or opens the app where that is not possible. */
function Sources({ sources, chosen, choose }: { sources: MediaSource[]; chosen: string; choose: (id: string) => void }) {
  const t = useText(), box = useFlow<HTMLDivElement>(sources.map(s => s.id), 0.96)
  return (
    <div ref={box} role="group" aria-label={t('Playing on this Mac')} className="relative flex max-h-[146px] w-[186px] shrink-0 flex-col gap-1 self-center overflow-y-auto">
      {sources.map(s => (
        <div key={s.id} data-flow={s.id} className={`tint flex h-[42px] shrink-0 items-center rounded-xl pr-1 ${s.id === chosen ? 'bg-white/12' : 'hover:bg-white/6'}`}>
          <button type="button" aria-pressed={s.id === chosen} title={[s.title, s.app].filter(Boolean).join(' · ')} onClick={() => choose(s.id)} className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left">
            {s.icon ? <img src={s.icon} alt="" draggable={false} className="size-[24px] shrink-0" /> : <span className="grid size-[24px] shrink-0 place-items-center text-secondary"><SF name="music.note" size={14} /></span>}
            <span className="min-w-0 flex-1"><span className={`tint block truncate text-[12px] font-medium ${s.playing ? '' : 'text-secondary'}`}>{s.title}</span><span className="block truncate text-[11px] text-tertiary">{s.elected ? `${s.app} · ${t('Media keys')}` : s.app}</span></span>
          </button>
          {s.control ? <IconButton symbol={s.playing ? 'pause.fill' : 'play.fill'} label="Play or pause" size={12} onClick={() => act({ kind: 'media', command: 'toggle', id: s.id })} />
            : <IconButton symbol="arrow.up.right" label="Open the app" size={11} onClick={() => act({ kind: 'media.open', id: s.id })} />}
        </div>
      ))}
    </div>
  )
}
/** On its own, so that the time passing redraws just this line. */
function Progress({ track, accent, choose }: { track: MediaSource; accent: string; choose: (id: string) => void }) {
  const t = useText(), now = useNow(500, track.playing), [dragging, setDragging] = useState<number | null>(null)
  const position = dragging ?? Math.min(track.duration || Infinity, track.elapsed + (track.playing ? Math.max(0, now - track.at) / 1000 * track.rate : 0))
  return (
    <div>
      <input type="range" aria-label={t('Progress')} min={0} max={track.duration || 1} step="any" value={track.duration ? position : 0} disabled={!(track.duration > 1) || !track.control || track.panelOnly}
        onChange={e => setDragging(Number(e.target.value))} onPointerUp={() => { if (dragging !== null) { choose(track.id); act({ kind: 'media.seek', seconds: dragging, id: track.id }) } setDragging(null) }}
        className="scrubber block w-full" style={{ '--fill': `${track.duration ? position / track.duration * 100 : 0}%`, '--accent': accent } as React.CSSProperties} />
      <div className="flex justify-between text-[11px] font-medium text-tertiary tabular-nums"><span>{clock(position)}</span><span>{track.duration > 1 ? `-${clock(track.duration - position)}` : t('Live')}</span></div>
    </div>
  )
}
const Music = memo(function Music() {
  const media = useKnotch(s => s.widgets!.media), t = useText(), [chosen, choose] = useState<string>()
  const track = media.sources.find(s => s.id === chosen) ?? mainSource(media), [wide, setWide] = useState(0)
  const prefs = useKnotch(s => s.prefs), cover = useAccent(prefs.artworkTint ? track?.artwork : undefined)
  const accent = prefs.artworkTint ? readableTint(cover, notchBackground(prefs, true)) : 'var(--color-accent)'
  if (!media.available) return <Hint symbol="exclamationmark.triangle" title="Media unavailable" note="macOS refused access to what is playing. Restart Knotch to try again." />
  if (!track) return <Hint symbol="music.note" title="Nothing playing" note="Play something in Spotify, Apple Music or your browser." />
  const press = (command: 'toggle' | 'next' | 'previous') => { choose(track.id); act({ kind: 'media', command, id: track.id }) }
  const ratio = track.artwork && wide > 1.25 ? Math.min(16 / 9, wide) : 0, side = ratio ? 138 * 0.82 : 138
  return (
    <div className="flex min-h-0 flex-1 items-center gap-5">
      <span className="relative shrink-0 overflow-hidden rounded-2xl bg-fill-strong" style={{ transition: 'width .3s, height .3s, box-shadow .5s', width: ratio ? side * ratio : side, height: side, boxShadow: `0 0 36px color-mix(in srgb, ${accent} 28%, transparent)` }}>
        <Swap id={track.artwork ? `${track.id}/${track.title}` : ''} linger={LINGER} className="fade absolute inset-0 grid place-items-center">{track.artwork ? <img src={track.artwork} alt="" draggable={false} onLoad={e => setWide(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} className="size-full object-cover" />
          : <SF name="music.note" size={55} className="text-secondary" />}</Swap>
      </span>
      <div className="flex h-[146px] min-w-0 flex-1 flex-col justify-between py-1">
        <div className="flex items-start gap-2.5">
          <div className="min-w-0 flex-1"><Cross id={`${track.id}/${track.title}/${track.artist}`}><strong className="block truncate text-[17px] font-semibold">{track.title}</strong><span className="block truncate text-[13px] text-secondary">{track.artist || track.album}</span></Cross></div>
          <span className="pt-[3px]" style={{ color: accent, transition: 'color .4s' }}><Cross id={track.playing ? 'on' : 'off'} className="pop grid place-items-center"><SF name={track.playing ? 'waveform' : 'pause.fill'} size={18} /></Cross></span>
        </div>
        <Progress track={track} accent={accent} choose={choose} />
        <div className="flex h-[46px] items-center justify-center gap-[18px]">
          {track.control ? <>
            <IconButton symbol="backward.fill" label="Previous" size={17} disabled={!track.skips || track.panelOnly} onClick={() => press('previous')} />
            <IconButton symbol={track.playing ? 'pause.fill' : 'play.fill'} label="Play or pause" size={22} onClick={() => press('toggle')} />
            <IconButton symbol="forward.fill" label="Next" size={17} disabled={!track.skips} onClick={() => press('next')} />
          </> : <Pill onClick={() => act({ kind: 'media.open', id: track.id })}>{`${t('Go to')} ${track.app}`}</Pill>}
        </div>
      </div>
      {media.sources.length > 1 && <Sources sources={media.sources} chosen={track.id} choose={choose} />}
    </div>
  )
})

// MARK: System

const size = (n: number, digits = 0) => n >= 1e9 ? `${(n / 1e9).toFixed(digits)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} KB` : `${Math.round(n)} B`
type Series = 'cpu' | 'gpu' | 'memory' | 'down' | 'up'
/** Kept outside the view so the charts go on where they were when the tab comes back. */
const history: Record<Series, number[]> = { cpu: [], gpu: [], memory: [], down: [], up: [] }
let recorded: SystemSample | null = null
function record(s: SystemSample | null) {
  if (!s || s === recorded) return
  recorded = s
  const values: Record<Series, number | undefined> = { cpu: s.cpu, gpu: s.gpu, memory: s.memoryUsed / s.memoryTotal, down: s.download, up: s.upload }
  for (const [k, v] of Object.entries(values) as [Series, number | undefined][]) if (v !== undefined) history[k] = [...history[k], v].slice(-40)
}
function Sparkline({ values, tint, ceiling }: { values: number[]; tint: string; ceiling?: number }) {
  const id = useId()
  if (values.length < 2) return null
  const top = Math.max(ceiling ?? Math.max(...values) * 1.15, 0.0001), step = 100 / 39, start = 100 - step * (values.length - 1)
  const points = values.map((v, i) => [start + i * step, 98 - 96 * Math.min(1, Math.max(0, v / top))] as const)
  const line = points.map(([x, y], i) => { if (!i) return `M${x} ${y}`; const [px, py] = points[i - 1]!, mid = (px + x) / 2; return `C${mid} ${py} ${mid} ${y} ${x} ${y}` }).join(' ')
  return <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="block size-full">
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={tint} stopOpacity="0.32" /><stop offset="1" stopColor={tint} stopOpacity="0" /></linearGradient>
    <path d={`${line} L100 100 L${points[0]![0]} 100 Z`} fill={`url(#${id})`} />
    <path d={line} fill="none" stroke={tint} strokeWidth="1.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </svg>
}
function Chart({ title, value, values, tint, detail }: { title: string; value: string; values: number[]; tint: string; detail?: string }) {
  const t = useText()
  return <div className="relative min-w-0 flex-1 overflow-hidden rounded-xl bg-fill">
    <div className="absolute inset-x-0 top-[38px] bottom-0"><Sparkline values={values} tint={tint} ceiling={1} /></div>
    <div className="relative px-3 pt-[9px] tabular-nums">
      <div className="flex justify-between gap-2 whitespace-nowrap"><span className="text-[11.5px] font-medium text-secondary">{t(title)}</span>{detail && <span className="truncate text-[11px] text-tertiary">{detail}</span>}</div>
      <strong className="block text-[21px] leading-tight font-semibold">{value}</strong>
    </div>
  </div>
}
function Traffic({ symbol, value, values, tint }: { symbol: string; value?: number; values: number[]; tint: string }) {
  return <div className="flex min-w-0 flex-1 items-center gap-2">
    <span style={{ color: tint }}><SF name={symbol} size={11} /></span>
    <div className="min-w-0 flex-1"><strong className="block truncate text-[12.5px] font-semibold tabular-nums">{value === undefined ? '–' : `${size(value)}/s`}</strong><div className="h-[18px]"><Sparkline values={values} tint={tint} /></div></div>
  </div>
}
function Info({ symbol, value, detail, tint = '' }: { symbol: string; value: string; detail: string; tint?: string }) {
  return <div className="flex shrink-0 items-center gap-[9px] rounded-xl bg-fill px-3">
    <span className={`grid w-6 place-items-center ${tint}`}><SF name={symbol} size={16} /></span>
    <div className="whitespace-nowrap"><strong className="block text-[13px] font-semibold tabular-nums">{value}</strong><span className="block text-[11px] text-secondary">{detail}</span></div>
  </div>
}
const percent = (n: number | undefined) => (n === undefined ? '–' : `${Math.round(n * 100)}%`)
const System = memo(function System() {
  const s = useKnotch(s => s.widgets!.system), t = useText()
  record(s)
  if (!s) return <Hint symbol="gauge.with.dots.needle.50percent" title="Reading the system" />
  const b = s.battery
  const batterySymbol = !b ? '' : b.plugged ? 'battery.100percent.bolt' : `battery.${b.level < 0.13 ? 0 : b.level < 0.38 ? 25 : b.level < 0.63 ? 50 : b.level < 0.88 ? 75 : 100}percent`
  const batteryDetail = !b ? '' : b.plugged ? [t(b.charging ? 'charging' : 'plugged in'), b.watts && `${b.watts} W`].filter(Boolean).join(', ') : b.remaining ? `${b.remaining} ${t('left')}` : t('calculating time')
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex min-h-0 flex-1 gap-2">
        <Chart title="CPU" value={percent(s.cpu)} values={history.cpu} tint={TINT.blue} detail={s.temperature ? `${Math.round(s.temperature)} °C` : undefined} />
        <Chart title="GPU" value={percent(s.gpu)} values={history.gpu} tint={TINT.purple} />
        <Chart title="Memory" value={percent(s.memoryUsed / s.memoryTotal)} values={history.memory} tint={TINT.green} detail={`${Math.round(s.memoryUsed / 2 ** 30)} ${t('of')} ${Math.round(s.memoryTotal / 2 ** 30)} GB`} />
      </div>
      <div className="flex h-[58px] shrink-0 gap-2">
        <div className="flex min-w-0 flex-1 gap-3 rounded-xl bg-fill px-3">
          <Traffic symbol="arrow.down" value={s.download} values={history.down} tint={TINT.blue} />
          <Traffic symbol="arrow.up" value={s.upload} values={history.up} tint={TINT.orange} />
        </div>
        {b && <Info symbol={batterySymbol} value={percent(b.level)} detail={batteryDetail} tint={b.plugged ? 'text-green' : b.level < 0.2 ? 'text-red' : ''} />}
        {s.diskFree !== undefined && <Info symbol="internaldrive" value={size(s.diskFree)} detail={t('free on disk')} />}
      </div>
    </div>
  )
})

// MARK: Files

const Files = memo(function Files() {
  const files = useKnotch(s => s.widgets!.files), mac = useKnotch(s => s.platform === 'darwin'), t = useText()
  const [picked, setPicked] = useState<string[]>([]), [dropping, setDropping] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const over = (e: DragEvent) => { if (!e.dataTransfer?.types.includes('Files')) return; setDropping(true); clearTimeout(timer); timer = setTimeout(() => setDropping(false), 150) }
    window.addEventListener('dragover', over)
    return () => { window.removeEventListener('dragover', over); clearTimeout(timer) }
  }, [])
  const cells = useFlow<HTMLDivElement>(files.map(f => f.path), 0.8, String(dropping)), empty = !files.length || dropping
  const chosen = picked.filter(p => files.some(f => f.path === p)), targets = chosen.length ? chosen : files.map(f => f.path)
  return <div className="relative min-h-0 flex-1"><Swap id={empty ? 'drop' : 'files'} linger={LINGER} className="fade absolute inset-0 flex flex-col gap-2">{empty ? (
    <div className={`tint relative flex min-h-0 flex-1 ${dropping ? 'text-accent' : ''}`}>
      <svg aria-hidden className="absolute inset-0 size-full"><rect x="0.75" y="0.75" rx="16" fill="none" strokeWidth="1.5" strokeDasharray="6 5" stroke={dropping ? 'currentColor' : 'var(--color-fill-strong)'} style={{ width: 'calc(100% - 1.5px)', height: 'calc(100% - 1.5px)' }} /></svg>
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5">
        <SF name={dropping ? 'arrow.down.to.line' : 'tray'} size={24} className={dropping ? '' : 'text-tertiary'} />
        <strong className="text-[13px] font-semibold text-white">{t(dropping ? 'Drop to keep' : 'Drag files to the notch')}</strong>
        <span className="text-[11.5px] text-secondary">{t('Only the reference stays here. The original does not move.')}</span>
      </div>
    </div>
  ) : <>
    <div className="@container shrink-0"><div className="flex items-center gap-1.5">
      <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-secondary">{chosen.length ? `${chosen.length} ${t('selected')}` : `${files.length} ${t(files.length === 1 ? 'file' : 'files')}`}</span>
      {mac && <><Pill brief symbol="dot.radiowaves.left.and.right" onClick={() => act({ kind: 'files.airdrop', paths: targets })}>AirDrop</Pill>
      <Pill brief symbol="eye" onClick={() => act({ kind: 'files.quicklook', paths: targets })}>Quick Look</Pill></>}
      <Pill brief symbol="link" onClick={() => act({ kind: 'files.copy', paths: targets })}>Copy paths</Pill>
      <Pill symbol="xmark" onClick={() => act(chosen.length ? { kind: 'files.discard', paths: chosen } : { kind: 'files.clear' })}>{chosen.length ? 'Remove' : 'Clear'}</Pill>
    </div></div>
    <div ref={cells} className="relative flex min-h-0 flex-1 items-start gap-2 overflow-x-auto [scrollbar-width:none]">
      {files.map(f => <Cell key={f.path} file={f} on={chosen.includes(f.path)} toggle={() => setPicked(chosen.includes(f.path) ? chosen.filter(p => p !== f.path) : [...chosen, f.path])} />)}
    </div>
  </>}</Swap></div>
})
function Cell({ file, on, toggle }: { file: ShelfFile; on: boolean; toggle: () => void }) {
  return <div data-flow={file.path} className="group relative shrink-0">
    <button type="button" draggable title={file.path} aria-pressed={on} onClick={e => { if (e.detail < 2) toggle() }} onDoubleClick={() => act({ kind: 'files.open', path: file.path })}
      onContextMenu={() => act({ kind: 'files.reveal', path: file.path })} onDragStart={e => { e.preventDefault(); window.knotch.drag(file.path) }}
      className={`press flex w-[106px] flex-col items-center gap-1.5 rounded-xl p-2 ${on ? 'bg-white/20' : 'bg-white/6 hover:bg-white/12'}`}>
      {file.thumb ?? file.icon ? <img src={file.thumb ?? file.icon} alt="" draggable={false} className="size-[66px] rounded-md object-contain" /> : <span className="grid size-[66px] place-items-center"><Folder size={40} /></span>}
      <span className="line-clamp-2 h-7 w-[90px] text-center text-[11px] font-medium break-all">{file.name}</span>
    </button>
    <span className="reveal absolute -top-1 -right-1"><IconButton symbol="xmark.circle.fill" label="Remove" onClick={() => act({ kind: 'files.remove', path: file.path })} /></span>
  </div>
}

// MARK: Calendar

const eventKey = (e: { start: number; end: number; title: string }) => `${e.start} ${e.end} ${e.title}`
const Calendar = memo(function Calendar() {
  const calendar = useKnotch(s => s.widgets!.calendar), language = useKnotch(s => s.prefs.language), t = useText(), now = useNow(30000)
  const list = useFlow<HTMLDivElement>([...calendar.events.map(e => eventKey(e)), ...calendar.reminders.map(r => r.id)], 0.96)
  if (calendar.status === 'loading') return <Hint symbol="calendar" title="Loading calendar…" />
  // Only its own tab asks for the permission.
  if (calendar.status === 'prompt') return <Hint symbol="calendar" title="Connect your calendar" note="Knotch reads events straight from the Calendar app, on this Mac."><Pill onClick={() => act({ kind: 'tab', tab: 'calendar' })}>Connect</Pill></Hint>
  if (calendar.status === 'denied') return <Hint symbol="calendar" title="No access to the calendar" note="Allow it in System Settings, under Privacy & Security."><Pill onClick={() => send({ type: 'permission', pane: 'Calendars' })}>Open System Settings</Pill></Hint>
  if (calendar.status === 'unavailable') return <Hint symbol="calendar" title="Calendar unavailable" />
  const part = (o: Intl.DateTimeFormatOptions) => dateFormat(language, o)
  const time = part({ timeStyle: 'short' }), today = new Date(now).toDateString()
  return <div className="flex min-h-0 flex-1 items-start gap-4">
    <div className="w-[104px] shrink-0 compact:hidden">
      <span className="block text-[12px] font-semibold text-accent">{part({ weekday: 'long' }).format(now)}</span>
      <strong className="block text-[40px] leading-[1.15] font-semibold tabular-nums">{new Date(now).getDate()}</strong>
      <span className="block text-[12px] text-secondary">{part({ month: 'long' }).format(now)}</span>
    </div>
    {!calendar.events.length && !calendar.reminders.length ? <div className="flex h-full flex-1"><Hint symbol="checkmark.circle" title="Nothing scheduled" note="You are free until tomorrow." /></div>
      : <div ref={list} className="scroll relative flex h-full min-w-0 flex-1 flex-col gap-1">
        {calendar.events.map((e, i) => (
          <div key={eventKey(e)} data-flow={eventKey(e)} data-wide="" className="flex h-10 shrink-0 items-center gap-2.5 rounded-[10px] bg-fill px-2">
            <span className="h-7 w-[3px] rounded-full" style={{ background: e.color }} />
            <span className="min-w-0 flex-1"><strong className="block truncate text-[12.5px] font-semibold">{e.title}</strong><span className="block truncate text-[11px] text-secondary tabular-nums">
              {new Date(e.start).toDateString() === today || e.start < now ? '' : `${part({ weekday: 'short', day: 'numeric' }).format(e.start)}, `}{e.allDay ? t('all day') : `${time.format(e.start)} – ${time.format(e.end)}`}</span></span>
            {e.link && <Pill symbol="video.fill" look={e.start - now < 600000 ? 'bg-blue text-[color:contrast-color(var(--color-blue))]' : 'bg-white/10 text-blue hover:bg-blue hover:text-[color:contrast-color(var(--color-blue))]'} onClick={() => act({ kind: 'calendar.join', index: i })}>Join</Pill>}
          </div>
        ))}
        {calendar.reminders.map(r => (
          <div key={r.id} data-flow={r.id} data-wide="" className="flex h-[30px] shrink-0 items-center gap-[9px]">
            <IconButton symbol="circle" label="Complete" tint="text-(color:--notch-orange)" onClick={() => act({ kind: 'reminder.complete', id: r.id })} />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{r.title}</span>
            {r.due && <span className={`pr-2 text-[11px] ${r.due < now ? 'text-red' : 'text-tertiary'}`}>{part({ day: 'numeric', month: 'short' }).format(r.due)}</span>}
          </div>
        ))}
      </div>}
  </div>
})

// MARK: Time

type Mode = 'timer' | 'stopwatch' | 'pomodoro' | 'clocks'
const MODES: [Mode, string][] = [['timer', 'Timer'], ['stopwatch', 'Stopwatch'], ['pomodoro', 'Pomodoro'], ['clocks', 'Clocks']]
let lastMode: Mode = 'timer'
const BIG = 'text-[52px] font-medium tabular-nums whitespace-nowrap'
const left = (c: Count, now: number) => (c.since ? Math.max(0, c.left - (now - c.since)) : c.left)
const count = (ms: number) => clock(Math.ceil(ms / 1000))

function TimerView() {
  const timer = useKnotch(s => s.widgets!.time.timer), now = useNow(200, !!timer.since), t = useText(), [custom, setCustom] = useState(15)
  return <Cross id={timer.total ? 'running' : 'choosing'} className="flex items-center justify-center">{timer.total ? <div className="flex items-center gap-6">
    <span className={BIG}>{count(left(timer, now))}</span>
    <div className="flex items-center gap-2">
      <IconButton symbol={timer.since ? 'pause.fill' : 'play.fill'} label={timer.since ? 'Pause' : 'Resume'} size={18} filled onClick={() => act({ kind: 'timer.toggle' })} />
      <Pill onClick={() => act({ kind: 'timer.extend' })}>+1 min</Pill>
      <IconButton symbol="xmark" label="Cancel" tint="text-secondary" filled onClick={() => act({ kind: 'timer.reset' })} />
    </div>
  </div> : <div className="flex flex-col items-center gap-3.5">
    <div className="flex gap-2">{[1, 5, 10, 25, 45, 60].map(m => <Pill key={m} onClick={() => act({ kind: 'timer.start', minutes: m })}>{`${m} min`}</Pill>)}</div>
    <div className="flex items-center gap-3">
      <input type="range" aria-label={t('Timer')} min={1} max={180} value={custom} onChange={e => setCustom(Number(e.target.value))} className="slider w-[220px]" style={{ '--fill': `${(custom - 1) / 179 * 100}%` } as React.CSSProperties} />
      <strong className="w-[60px] text-[13px] font-semibold tabular-nums">{custom} min</strong>
      <Pill symbol="play.fill" look="bg-[#ff9e45]/90 text-black hover:bg-[#ff9e45]" onClick={() => act({ kind: 'timer.start', minutes: custom })}>Start</Pill>
    </div>
  </div>}</Cross>
}
function StopwatchView() {
  const watch = useKnotch(s => s.widgets!.time.stopwatch), now = useNow(200, !!watch.since)
  const elapsed = watch.elapsed + (watch.since ? now - watch.since : 0)
  return <div className="flex items-center gap-6">
    <span className={BIG}>{clock(Math.floor(Math.max(0, elapsed) / 1000))}</span>
    <div className="flex items-center gap-2">
      <IconButton symbol={watch.since ? 'pause.fill' : 'play.fill'} label={watch.since ? 'Pause' : 'Start'} size={18} filled onClick={() => act({ kind: 'stopwatch.toggle' })} />
      {(watch.since || watch.elapsed > 0) && <div className="fade pop"><IconButton symbol="arrow.counterclockwise" label="Reset" tint="text-secondary" filled onClick={() => act({ kind: 'stopwatch.reset' })} /></div>}
    </div>
  </div>
}
function PomodoroView() {
  const p = useKnotch(s => s.widgets!.time.pomodoro), now = useNow(200, !!p.since), t = useText()
  const started = !!p.since || p.rest || p.rounds > 0 || p.left !== p.total, filled = p.rounds > 0 && p.rounds % 4 === 0 ? 4 : p.rounds % 4
  return <div className="flex items-center gap-[26px]">
    <div>
      <span className={`tint block text-[12px] font-semibold ${p.rest ? 'text-green' : 'text-(color:--notch-orange)'}`}>{t(p.rest ? 'Break' : started ? 'Focus' : '25 min focus')}</span>
      <span className={`tint block ${BIG} ${started ? '' : 'text-tertiary'}`}>{count(left(p, now))}</span>
      <div className="flex gap-[5px]">{[0, 1, 2, 3].map(i => <span key={i} className={`tint h-1 w-[22px] rounded-full ${i < filled ? 'bg-(--notch-orange)' : 'bg-fill-strong'}`} />)}</div>
    </div>
    <div className="flex items-center gap-2">
      <IconButton symbol={p.since ? 'pause.fill' : 'play.fill'} label={p.since ? 'Pause' : 'Start'} size={18} filled onClick={() => act({ kind: 'pomodoro.toggle' })} />
      {started && <div className="fade pop flex gap-2"><IconButton symbol="forward.end.fill" label="Skip stage" tint="text-secondary" filled onClick={() => act({ kind: 'pomodoro.skip' })} />
        <IconButton symbol="xmark" label="End" tint="text-secondary" filled onClick={() => act({ kind: 'pomodoro.reset' })} /></div>}
    </div>
  </div>
}
function ClocksView() {
  const zones = useKnotch(s => s.prefs.timeZones), language = useKnotch(s => s.prefs.language), now = useNow(5000), t = useText()
  const here = -new Date(now).getTimezoneOffset()
  return <div className="flex size-full gap-2 py-3.5">
    {zones.slice(0, 5).map(zone => {
      const minutes = zoneOffset(now, zone) - here, h = Math.floor(Math.abs(minutes) / 60), m = Math.abs(minutes) % 60
      return <div key={zone} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl bg-fill px-1.5">
        <span className="max-w-full truncate text-[11.5px] font-medium text-secondary">{zone.split('/').pop()!.replace(/_/g, ' ')}</span>
        <strong className="text-[22px] font-semibold whitespace-nowrap tabular-nums">{dateFormat(language, { timeStyle: 'short', timeZone: zone }).format(now)}</strong>
        <span className="text-[11px] text-tertiary">{minutes ? `${minutes > 0 ? '+' : '−'}${h}h${m ? String(m).padStart(2, '0') : ''}` : t('same time')}</span>
      </div>
    })}
  </div>
}
const TIME_VIEWS = { timer: TimerView, stopwatch: StopwatchView, pomodoro: PomodoroView, clocks: ClocksView }
const Time = memo(function Time() {
  const [mode, setMode] = useState(lastMode), View = TIME_VIEWS[mode]
  return <div className="flex min-h-0 flex-1 flex-col gap-2.5">
    <Segments items={MODES} value={mode} onChange={id => { lastMode = id; setMode(id) }} />
    <div className="relative min-h-0 flex-1"><Swap id={mode} linger={LINGER} className="fade absolute inset-0 flex items-center justify-center"><View /></Swap></div>
  </div>
})

/**
 * A text field. The panel does not take the keyboard when clicked, so the field asks for it, and gives it back when left.
 * Without the keyboard, the page is told about the click but not about the focus.
 */
function Field(props: ComponentProps<'input'>) {
  const used = useRef(false)
  const use = (on: boolean) => { if (on || used.current) send({ type: 'typing', on }); used.current = on }
  useEffect(() => () => use(false), [])
  return <input {...props} onClick={() => use(true)} onFocus={() => use(true)} onBlur={() => use(false)} />
}

// MARK: Clipboard

const Clipboard = memo(function Clipboard() {
  const clips = useKnotch(s => s.widgets!.clips), t = useText(), clear = useConfirm(() => act({ kind: 'clips.clear' }))
  const [query, setQuery] = useState(''), [only, setOnly] = useState(false), [shown, setShown] = useState(20)
  const needle = query.toLocaleLowerCase()
  const results = clips.filter(c => (!only || c.favorite) && (!needle || c.text.toLocaleLowerCase().includes(needle)))
  const list = useFlow<HTMLDivElement>(results.map(c => String(c.id)), 0.96, String(shown))
  return <div className="flex min-h-0 flex-1 flex-col gap-2">
    <div className="flex shrink-0 items-center gap-1.5">
      <label className="flex h-[26px] min-w-0 flex-1 items-center gap-1.5 rounded-full bg-fill px-2.5">
        <SF name="magnifyingglass" size={11} className="text-tertiary" />
        <Field value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Search history')} className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" />
      </label>
      <IconButton symbol={only ? 'star.fill' : 'star'} label="Favorites only" size={12} tint={only ? 'text-yellow' : 'text-secondary'} onClick={() => setOnly(!only)} />
      {clear.asking ? <Button kind="deny" disabled={!clear.ready} onClick={clear.press}>Clear?</Button>
        : <IconButton symbol="trash" label="Clear history (keeps favorites)" size={12} tint="text-secondary" disabled={!clips.some(c => !c.favorite)} onClick={clear.press} />}
    </div>
    {!results.length ? <Hint symbol="doc.on.clipboard" title={needle ? 'No results' : 'Nothing copied yet'} note={needle ? 'Try another word.' : 'What you copy shows up here. Passwords marked as confidential are ignored.'} />
      : <div ref={list} className="scroll relative flex min-h-0 flex-1 flex-col gap-[3px]" onScroll={e => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 40 && shown < results.length) setShown(shown + 20) }}>
        {results.slice(0, shown).map(c => (
          <div key={c.id} data-flow={String(c.id)} data-wide="" title={t('Click to copy')} onClick={() => act({ kind: 'clips.copy', id: c.id })} className="tint group flex h-[30px] shrink-0 cursor-pointer items-center gap-[9px] rounded-[9px] bg-white/4 px-1.5 hover:bg-white/12">
            <span className="grid w-[30px] place-items-center text-tertiary"><SF name={/^https?:\/\/\S+$/.test(c.text) ? 'link' : 'text.alignleft'} size={11} /></span>
            <span className="min-w-0 flex-1 truncate text-[12px]">{c.text.slice(0, 300).replace(/\s+/g, ' ')}</span>
            <span className="reveal"><IconButton symbol="xmark" label="Remove" size={9} tint="text-secondary" onClick={() => act({ kind: 'clips.remove', id: c.id })} /></span>
            <span className={c.favorite ? '' : 'reveal'}><IconButton symbol={c.favorite ? 'star.fill' : 'star'} label="Favorite" size={10} tint={c.favorite ? 'text-yellow' : 'text-secondary'} onClick={() => act({ kind: 'clips.favorite', id: c.id })} /></span>
          </div>
        ))}
      </div>}
  </div>
})

// MARK: Shortcuts

const Shortcuts = memo(function Shortcuts() {
  const launchers = useKnotch(s => s.widgets!.launchers), mac = useKnotch(s => s.platform === 'darwin'), [adding, setAdding] = useState(false)
  const grid = useFlow<HTMLDivElement>([...launchers.map(l => l.target), '+'], 0.8)
  const choices = <>
    <Pill onClick={() => act({ kind: 'launcher.add', type: 'app' })}>Add app…</Pill>
    <Pill onClick={() => act({ kind: 'launcher.add', type: 'folder' })}>Add folder…</Pill>
    <Pill onClick={() => act({ kind: 'launcher.add', type: 'url' })}>Add copied link</Pill>
    {mac && <Pill onClick={() => act({ kind: 'launcher.add', type: 'shortcut' })}>Add Apple Shortcut…</Pill>}
  </>
  if (!launchers.length) return <Hint symbol="square.grid.2x2" title="Your shortcuts live here" note="Add apps, links, folders and Apple Shortcuts.">
    {adding ? choices : <Pill symbol="plus" onClick={() => setAdding(true)}>Add shortcut</Pill>}
  </Hint>
  return <div className="scroll flex min-h-0 flex-1 flex-col gap-2">
    <div ref={grid} className="relative grid shrink-0 grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2">
      {launchers.map((l, i) => (
        <div key={l.target} data-flow={l.target} className="group relative min-w-0">
          <button type="button" title={l.target} onClick={() => act({ kind: 'launch', index: i })} className="press flex h-[76px] w-full flex-col items-center justify-center gap-1.5 rounded-xl bg-fill px-1.5 hover:bg-fill-strong">
            {l.icon ? <img src={l.icon} alt="" draggable={false} className="size-9" />
              : <span className="grid size-9 place-items-center text-accent">{l.kind === 'url' ? <SF name="globe" size={24} /> : l.kind === 'shortcut' ? <SF name="wand.and.stars" size={22} /> : l.kind === 'app' ? <AppWindow size={28} /> : <Folder size={28} />}</span>}
            <span className="max-w-full truncate text-[11.5px] font-medium">{l.title}</span>
          </button>
          <span className="reveal absolute -top-1 -right-1"><IconButton symbol="xmark.circle.fill" label="Remove" onClick={() => act({ kind: 'launcher.remove', index: i })} /></span>
        </div>
      ))}
      <button type="button" data-flow="+" aria-label="+" onClick={() => setAdding(!adding)} className="press grid h-[76px] place-items-center rounded-xl bg-white/4 text-tertiary hover:text-white"><span className="transition-[rotate] duration-200" style={{ rotate: adding ? '45deg' : '0deg' }}><SF name="plus" size={16} /></span></button>
    </div>
    {adding && <div className="fade card flex shrink-0 flex-wrap justify-center gap-1.5">{choices}</div>}
  </div>
})

// MARK: Terminal

const Terminal = memo(function Terminal() {
  const terminal = useKnotch(s => s.widgets!.terminal), t = useText()
  const [command, setCommand] = useState(''), [at, setAt] = useState(0), screen = useRef<HTMLDivElement>(null)
  useEffect(() => { const el = screen.current; if (el) el.scrollTop = el.scrollHeight }, [terminal.output])
  return <div className="flex min-h-0 flex-1 flex-col gap-2">
    <div ref={screen} className={`scroll min-h-0 flex-1 rounded-xl bg-fill p-2.5 font-mono text-[11.5px] break-all whitespace-pre-wrap select-text ${terminal.output ? '' : 'text-tertiary'}`}>
      {terminal.output || t('Output shows up here. One command at a time, no interactive programs.')}
    </div>
    <form className="flex h-[30px] shrink-0 items-center gap-2 rounded-full bg-fill px-3" onSubmit={e => { e.preventDefault(); if (!command.trim() || terminal.running) return; act({ kind: 'terminal.run', command }); setCommand(''); setAt(0) }}>
      <span className="font-mono text-[13px] font-bold text-accent">%</span>
      <Field value={command} onChange={e => setCommand(e.target.value)} placeholder={t('Command')} spellCheck={false} className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] outline-none"
        onKeyDown={e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          const next = Math.max(0, Math.min(terminal.recent.length, at + (e.key === 'ArrowUp' ? 1 : -1)))
          setAt(next); setCommand(next ? terminal.recent[terminal.recent.length - next]! : '')
        }} />
      <Cross id={terminal.running ? 'busy' : String(terminal.code)} className="grid place-items-center">{terminal.running ? <IconButton symbol="stop.fill" label="Stop" size={11} tint="text-red" onClick={() => act({ kind: 'terminal.stop' })} />
        : terminal.code !== undefined && <span className={`text-[11px] font-semibold ${terminal.code ? 'text-red' : 'text-green'}`}>{terminal.code ? `exit ${terminal.code}` : 'ok'}</span>}</Cross>
    </form>
  </div>
})

export const VIEWS: Record<Exclude<TabId, 'agents' | 'home'>, () => ReactNode> = { music: () => <Music />, system: () => <System />, files: () => <Files />, calendar: () => <Calendar />, time: () => <Time />, clipboard: () => <Clipboard />, shortcuts: () => <Shortcuts />, terminal: () => <Terminal /> }
