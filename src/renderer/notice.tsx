import { NOTICE_TINT, TINT } from '@shared/tint'
import type { Notice } from '@shared/types'
import { ProviderIcon, Symbol } from './parts'
import { SF } from './widgets/Widgets'

const NOTICE_SYMBOL = { done: 'check', waiting: 'hand', error: 'alert' } as const
const INDICATOR_TINT: Record<string, string> = TINT
export const tintOf = (n: Notice) => n.style === 'track' ? 'var(--color-white)' : n.style ? INDICATOR_TINT[n.tint ?? ''] ?? 'var(--color-white)' : NOTICE_TINT[n.kind]

/** The size of an agent's icon in the same line. */
export function NoticeIcon({ notice: n }: { notice: Notice }) {
  if (n.image) return <img src={n.image} alt="" draggable={false} className="size-[18px] shrink-0 rounded-[5px] object-cover" />
  if (n.provider) return <ProviderIcon provider={n.provider} size={18} />
  return <span className="shrink-0" style={{ color: tintOf(n) }}>{n.symbol ? <SF name={n.symbol} size={13} /> : <Symbol name={NOTICE_SYMBOL[n.kind]} size={12} />}</span>
}
export function Level({ notice: n }: { notice: Notice }) {
  return <span className="h-[5px] w-16 shrink-0 overflow-hidden rounded-full bg-white/18"><span className="block h-full rounded-full transition-all duration-150" style={{ width: `${Math.min(1, n.level ?? 0) * 100}%`, background: tintOf(n) }} /></span>
}
/** A level moves within the same notice; other words take the place of the old ones. */
export const said = (n: Notice) => n.level === undefined ? [n.key, n.title, n.short, n.detail].join('/') : n.key
/** The title already names the account. */
export const spoken = (n: Notice) => [n.title, n.account ? n.detail.replace(`${n.account.name} · `, '') : n.detail].filter(Boolean).join(', ')
