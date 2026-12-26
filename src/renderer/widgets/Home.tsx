import { memo, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { contentHeight, HOME_GAP } from '@shared/geometry'
import { homeBlock, homeHeight, homeTray } from '@shared/phase'
import { HOME_LIMIT, homeLimit, homeRest, homeTabs, TAB_TITLES, type TabId } from '@shared/widgets'
import { Segments, useFlow } from '../parts'
import { send, useKnotch, useText } from '../state'
import { act, IconButton, SF, TAB_SYMBOLS } from './Widgets'

type View = Exclude<TabId, 'home'>
const HEIGHTS = [['compact', 'Compact'], ['normal', 'Normal'], ['tall', 'Tall']] as const

/** What customizes one tab, over it: its place, its height and whether it stays. */
function Controls({ id, place, shown }: { id: View; place: number; shown: View[] }) {
  const t = useText(), { chosen, tall } = useKnotch(useShallow(s => ({ chosen: s.prefs.homeHeights[id], tall: homeLimit(id, contentHeight(s.metrics, s.prefs) * 1.75) })))
  const compact = homeLimit(id, 0), name = t(TAB_TITLES[id])
  const move = (by: number) => { const home = [...shown]; home.splice(place, 1); home.splice(place + by, 0, id); void window.knotch.setPrefs({ home }) }
  const size = (to: string) => {
    const { [id]: _, ...rest } = useKnotch.getState().prefs.homeHeights
    void window.knotch.setPrefs({ homeHeights: to === 'normal' ? rest : { ...rest, [id]: to === 'tall' ? tall : compact } })
  }
  const release = () => send({ type: 'resize', edge: null })
  return <div role="group" aria-label={name} className="fade absolute -inset-x-2 -inset-y-1.5 z-10 grid place-items-center rounded-[18px] bg-black/70 ring-1 ring-white/16 ring-inset">
    <div className="flex h-9 items-center gap-1 rounded-full bg-[#242426] pr-1.5 pl-3.5 shadow-[0_4px_16px_rgb(0_0_0/.5)] ring-1 ring-white/10">
      <SF name={TAB_SYMBOLS[id]} size={12} /><strong className="mr-1.5 ml-1 text-[12px] font-semibold whitespace-nowrap">{name}</strong>
      <IconButton symbol="arrow.up" label="Move up" size={11} disabled={!place} onClick={() => move(-1)} />
      <IconButton symbol="arrow.down" label="Move down" size={11} disabled={place === shown.length - 1} onClick={() => move(1)} />
      <span className="mx-1 h-4 w-px bg-white/14" />
      <Segments items={HEIGHTS} value={chosen === undefined ? 'normal' : chosen === compact ? 'compact' : chosen === tall ? 'tall' : '' as 'normal'} onChange={size} />
      <span className="mx-1 h-4 w-px bg-white/14" />
      <IconButton symbol="xmark" label="Remove" size={11} onClick={() => void window.knotch.setPrefs({ home: shown.filter(x => x !== id) })} />
    </div>
    {/* Any other height. The main process follows the cursor from the press to the release. */}
    <span role="separator" aria-orientation="horizontal" aria-label={`${name}: ${t('Drag to resize')}`} title={t('Drag to resize')} className="group absolute inset-x-4 bottom-0 grid h-4 cursor-ns-resize touch-none place-items-center"
      onPointerDown={e => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); send({ type: 'resize', edge: 'bottom', block: id }) }}
      onPointerUp={release} onLostPointerCapture={release} onPointerMove={e => { if (!e.buttons && e.currentTarget.hasPointerCapture(e.pointerId)) release() }}>
      <i className="tint h-1 w-9 rounded-full bg-white/35 group-hover:bg-white/80 group-active:bg-white" /></span>
  </div>
}

/** The tools that are not in Home yet, one click away. */
function Tray({ rest, shown }: { rest: TabId[]; shown: View[] }) {
  const t = useText(), full = shown.length >= HOME_LIMIT
  // The first one in an empty home is not the last: go on from there.
  const add = (id: TabId) => { send({ type: 'editHome', on: true }); void window.knotch.setPrefs({ home: [...shown, id] }) }
  return <div className="flex flex-wrap items-center justify-center gap-1.5">
    <span className="mr-1 text-[11.5px] text-secondary">{t(full ? 'Home is full' : 'Add')}</span>
    {rest.map(id => <button key={id} type="button" disabled={full} onClick={() => add(id)} className="press flex h-[26px] items-center gap-1.5 rounded-full bg-white/10 pr-3 pl-2 text-[11.5px] font-semibold whitespace-nowrap hover:bg-white/18 disabled:opacity-35">
      <SF name="plus" size={8} className="text-accent" /><SF name={TAB_SYMBOLS[id]} size={11} />{t(TAB_TITLES[id])}</button>)}
  </div>
}

/** Whole tabs, one under the other, each with the room it has on its own or the one chosen for it. */
export const Home = memo(function Home({ view, editing }: { view: (id: View) => ReactNode; editing: boolean }) {
  const t = useText()
  const { over, tray } = useKnotch(useShallow(({ metrics, prefs, agents }) => {
    const { wanted, extra } = homeHeight(metrics, prefs, agents, editing)
    return { over: wanted > contentHeight(metrics, prefs) + extra + 1, tray: homeTray(prefs) }
  }))
  const shown = useKnotch(useShallow(s => homeTabs(s.prefs))) as View[], rest = useKnotch(useShallow(s => homeRest(s.prefs)))
  const heights = useKnotch(useShallow(s => homeTabs(s.prefs).map(id => homeBlock(id, s.metrics, s.prefs, s.agents)))), connect = useKnotch(s => s.widgets!.calendar.status === 'loading')
  const list = useFlow<HTMLDivElement>(shown, 0.97, heights.join()), count = useRef(shown.length)
  useLayoutEffect(() => {
    if (editing && shown.length > count.current) list.current?.parentElement?.scrollTo({ top: 9999, behavior: 'smooth' })
    count.current = shown.length
  }, [shown.length, editing])
  if (!shown.length) return <div className="fade flex min-h-0 flex-1 flex-col items-center justify-center gap-1">
    <strong className="text-[13px] font-semibold">{t('Your home is empty')}</strong><span className="mb-3 text-[12px] text-secondary">{t('Add up to four tools below.')}</span><Tray rest={rest} shown={shown} />
  </div>
  // Only a list that does not fit scrolls, so that swiping up still closes the panel.
  return <div className="relative -mb-px flex min-h-0 flex-1 flex-col">
    <div className={`-mx-2 -mt-1.5 min-h-0 flex-1 px-2 pt-1.5 ${over ? `scroll ${editing ? 'pb-1.5' : ''}` : ''}`}><div ref={list} className="relative flex flex-col">
      {shown.map((id, i) => <section key={id} data-flow={id} aria-label={t(TAB_TITLES[id])} className="relative shrink-0" style={{ height: heights[i], marginTop: i ? HOME_GAP : 0 }}>
        {i > 0 && <span className={`tint absolute inset-x-0 -top-[9px] h-px ${editing ? '' : 'bg-white/10'}`} />}
        {/* The calendar asks for its permission only in its own tab. */}
        <div inert={editing} onClick={id === 'calendar' && connect ? () => act({ kind: 'tab', tab: id }) : undefined} className="fade relative flex h-full flex-col gap-2">{view(id)}</div>
        {editing && <Controls id={id} place={i} shown={shown} />}
      </section>)}
    </div></div>
    {editing && rest.length > 0 && <div className="fade flex shrink-0 flex-col justify-end" style={{ height: tray }}><Tray rest={rest} shown={shown} /></div>}
  </div>
})
