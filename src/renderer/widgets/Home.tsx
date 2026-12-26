import { Fragment, memo, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { contentHeight } from '@shared/geometry'
import { homeBlock, homeHeight } from '@shared/phase'
import { HOME_LIMIT, HOME_TABS, homeTabs, TAB_TITLES, type TabId } from '@shared/widgets'
import { send, useKnotch, useText } from '../state'
import { act, SF, TAB_SYMBOLS } from './Widgets'

type View = Exclude<TabId, 'home'>

/** Every tab that can be here; the number is its place. */
function Editor({ edit }: { edit: () => void }) {
  const t = useText(), { home, tabs } = useKnotch(useShallow(s => ({ home: s.prefs.home, tabs: s.prefs.tabs }))), shown = homeTabs({ home, tabs })
  // The first choice in an empty home is not the last.
  const toggle = (id: TabId) => { edit(); void window.knotch.setPrefs({ home: shown.includes(id) ? shown.filter(x => x !== id) : [...shown, id] }) }
  return <div className="flex h-full flex-col items-center justify-center gap-3">
    {!shown.length && <strong className="text-[13px] font-semibold">{t('Your home is empty')}</strong>}
    <span className="text-[12px] text-secondary">{t('Pick up to four, in the order you want them.')}</span>
    <div className="flex max-w-[580px] flex-wrap justify-center gap-1.5">{HOME_TABS.filter(id => id === 'agents' || tabs.includes(id)).map(id => {
      const place = shown.indexOf(id) + 1
      return <button key={id} type="button" aria-pressed={!!place} disabled={!place && shown.length >= HOME_LIMIT} onClick={() => toggle(id)}
        className={`press flex h-[28px] items-center gap-2 rounded-full px-3 text-[12px] font-semibold disabled:opacity-35 ${place ? 'bg-accent/90 text-black' : 'bg-white/10 hover:bg-white/18'}`}>
        <SF name={TAB_SYMBOLS[id]} size={11} />{t(TAB_TITLES[id])}{place > 0 && <span className="grid size-4 place-items-center rounded-full bg-black/20 text-[10px] tabular-nums">{place}</span>}</button>
    })}</div>
  </div>
}

/** Back to the height the tab has on its own. */
export function restore(id: TabId | undefined): void {
  const { [id ?? 'home']: old, ...homeHeights } = useKnotch.getState().prefs.homeHeights
  if (old !== undefined) void window.knotch.setPrefs({ homeHeights })
}
/** The line under a tab. The main process follows the cursor from the press to the release. */
function Line({ id }: { id: TabId }) {
  const t = useText(), help = `${t(TAB_TITLES[id])}: ${t('Drag to change the height. Double-click to restore it.')}`
  const release = () => send({ type: 'resize', edge: null })
  return <div role="separator" aria-orientation="horizontal" aria-label={help} title={help} className="group relative z-10 grid h-[17px] shrink-0 cursor-ns-resize touch-none place-items-center"
    onPointerDown={e => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); send({ type: 'resize', edge: 'bottom', block: id }) }}
    onPointerUp={release} onLostPointerCapture={release} onPointerMove={e => { if (!e.buttons && e.currentTarget.hasPointerCapture(e.pointerId)) release() }} onDoubleClick={() => restore(id)}>
    <span className="tint absolute inset-x-0 top-2 h-px bg-white/10 group-hover:bg-white/30 group-active:bg-white/40" /><span className="tint relative h-[3px] w-8 rounded-full bg-white/22 group-hover:bg-white/70 group-active:bg-white" />
  </div>
}

/** Whole tabs, one under the other, each with the room it has on its own or the one chosen for it. */
export const Home = memo(function Home({ view, editing, edit }: { view: (id: View) => ReactNode; editing: boolean; edit: () => void }) {
  const t = useText()
  const { room, over } = useKnotch(useShallow(({ metrics, prefs, agents }) => {
    const { wanted, extra } = homeHeight(metrics, prefs, agents), room = contentHeight(metrics, prefs) + extra
    return { room, over: wanted > room + 1 }
  }))
  const shown = useKnotch(useShallow(s => homeTabs(s.prefs))) as View[], heights = useKnotch(useShallow(s => homeTabs(s.prefs).map(id => homeBlock(id, s.metrics, s.prefs, s.agents))))
  const connect = useKnotch(s => s.widgets!.calendar.status === 'loading'), choosing = editing || !shown.length
  // Only a list that does not fit scrolls, so that swiping up still closes the panel.
  return <div className={`relative -mb-px flex min-h-0 flex-1 flex-col ${over || choosing ? 'scroll' : ''}`}>
    {choosing && <><div className="fade shrink-0" style={{ height: Math.min(168, room) }}><Editor edit={edit} /></div>{shown.length > 0 && <div className="my-2 h-px shrink-0 bg-white/10" />}</>}
    {shown.map((id, i) => <Fragment key={id}>
      {/* The calendar asks for its permission only in its own tab. */}
      <section aria-label={t(TAB_TITLES[id])} onClick={id === 'calendar' && connect ? () => act({ kind: 'tab', tab: id }) : undefined} className="fade relative flex shrink-0 flex-col gap-2" style={{ height: heights[i] }}>{view(id)}</section>
      {/* The last one has the border of the panel, unless that is not where it ends. */}
      {(i < shown.length - 1 || over || choosing) && <Line id={id} />}
    </Fragment>)}
  </div>
})
