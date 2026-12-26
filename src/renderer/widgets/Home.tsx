import { Fragment, memo, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { contentHeight } from '@shared/geometry'
import { extraHeight, homeHeight } from '@shared/phase'
import { HOME_LIMIT, HOME_TABS, homeTabs, TAB_TITLES, type TabId } from '@shared/widgets'
import { useKnotch, useText } from '../state'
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

/** Whole tabs, one under the other, each with the room it has on its own. */
export const Home = memo(function Home({ view, editing, edit }: { view: (id: View) => ReactNode; editing: boolean; edit: () => void }) {
  const t = useText()
  const { height, more, over } = useKnotch(useShallow(({ metrics, prefs, agents }) => {
    const { wanted, extra } = homeHeight(metrics, prefs, agents), height = contentHeight(metrics, prefs)
    return { height, more: extraHeight(agents), over: wanted > height + extra + 1 }
  }))
  const shown = useKnotch(useShallow(s => homeTabs(s.prefs))) as View[], connect = useKnotch(s => s.widgets!.calendar.status === 'loading'), choosing = editing || !shown.length
  const line = <div className="my-2 h-px shrink-0 bg-white/10" />
  // Only a list that does not fit scrolls, so that swiping up still closes the panel.
  return <div className={`relative -mb-px flex min-h-0 flex-1 flex-col ${over || choosing ? 'scroll' : ''}`}>
    {choosing && <div className="fade shrink-0" style={{ height }}><Editor edit={edit} /></div>}
    {shown.map((id, i) => <Fragment key={id}>
      {(i > 0 || choosing) && line}
      {/* The calendar asks for its permission only in its own tab. */}
      <section aria-label={t(TAB_TITLES[id])} onClick={id === 'calendar' && connect ? () => act({ kind: 'tab', tab: id }) : undefined} className="fade relative flex shrink-0 flex-col gap-2" style={{ height: height + (id === 'agents' ? more : 0) }}>{view(id)}</section>
    </Fragment>)}
  </div>
})
