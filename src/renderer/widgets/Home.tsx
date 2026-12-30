import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { contentHeight, HOME_GAP } from '@shared/geometry'
import { homeBlock, homeHeight, homeTray } from '@shared/phase'
import { HOME_LIMIT, homeRest, homeTabs, TAB_TITLES, type TabId } from '@shared/widgets'
import { useFlow } from '../parts'
import { send, useKnotch, useText } from '../state'
import { act, IconButton, SF, TAB_SYMBOLS } from './Widgets'

type View = Exclude<TabId, 'home'>

/** What customizes one tab, over it: held anywhere it moves, held by its bottom it changes height. */
function Controls({ id, place, shown, held }: { id: View; place: number; shown: View[]; held: boolean }) {
  const t = useText(), name = t(TAB_TITLES[id])
  const move = (by: number) => { const home = [...shown]; home.splice(place, 1); home.splice(place + by, 0, id); void window.knotch.setPrefs({ home }) }
  const release = () => send({ type: 'resize', edge: null })
  return <div role="group" aria-label={name} title={t('Drag to move')} className={`tint absolute -inset-x-2 -inset-y-1.5 z-10 grid cursor-grab touch-none place-items-center rounded-[18px] ring-1 ring-inset ${held ? 'ring-accent' : 'ring-white/16 hover:ring-white/35'}`}>
    <div className="flex h-9 items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--notch-background),var(--color-white)_14%)] pr-1.5 pl-3.5 ring-1 ring-white/10">
      <SF name="line.3.horizontal" size={11} className="mr-1.5 text-tertiary" /><SF name={TAB_SYMBOLS[id]} size={12} /><strong className="mr-1.5 ml-1 text-[12px] font-semibold whitespace-nowrap">{name}</strong>
      <span className="mx-1 h-4 w-px bg-white/14" />
      <IconButton symbol="arrow.up" label="Move up" size={11} disabled={!place} onClick={() => move(-1)} />
      <IconButton symbol="arrow.down" label="Move down" size={11} disabled={place === shown.length - 1} onClick={() => move(1)} />
      <span className="mx-1 h-4 w-px bg-white/14" />
      <IconButton symbol="xmark" label="Remove" size={11} onClick={() => void window.knotch.setPrefs({ home: shown.filter(x => x !== id) })} />
    </div>
    {/* The main process follows the cursor from the press to the release. */}
    <span role="separator" aria-orientation="horizontal" aria-label={`${name}: ${t('Drag to resize')}`} title={t('Drag to resize')} className="group absolute inset-x-4 bottom-0 grid h-4 cursor-ns-resize touch-none place-items-center"
      onPointerDown={e => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); send({ type: 'resize', edge: 'bottom', block: id }) }}
      onPointerUp={release} onLostPointerCapture={release} onPointerMove={e => { if (!e.buttons && e.currentTarget.hasPointerCapture(e.pointerId)) release() }}>
      <i className="tint h-1 w-9 rounded-full bg-white/35 group-hover:bg-white/80 group-active:bg-white" /></span>
  </div>
}

/** Drag of a tab to another place. The others make way as it passes the middle of each; the order is saved on release. */
function useReorder(saved: View[], heights: Partial<Record<View, number>>) {
  const [order, setOrder] = useState<View[] | null>(null), [held, setHeld] = useState<View | null>(null)
  const shown = order && order.length === saved.length && order.every(id => saved.includes(id)) ? order : saved
  const now = useRef({ shown, heights }), drag = useRef<{ stop: () => void } | null>(null)
  useLayoutEffect(() => { now.current = { shown, heights } })
  useLayoutEffect(() => () => drag.current?.stop(), [])
  // Until the saved order arrives, the one left by the drag stays.
  useEffect(() => { if (order && !held && order.join() === saved.join()) setOrder(null) }, [order, held, saved])

  const grab = (e: PointerEvent<HTMLElement>, id: View) => {
    if (e.button || drag.current || !(e.target as Element).closest('[role=group]') || (e.target as Element).closest('button, [role=separator]')) return
    const node = e.currentTarget, list = node.parentElement!, scroller = list.parentElement!, from = now.current.shown
    const start = { y: e.clientY, top: node.offsetTop, scroll: scroller.scrollTop }
    let y = e.clientY, frame = 0
    const topOf = (all: View[], of: View) => { let top = 0; for (const x of all) { if (x === of) break; top += (now.current.heights[x] ?? 0) + HOME_GAP } return top }
    const follow = () => {
      const { heights } = now.current, height = heights[id] ?? 0, top = Math.max(-8, Math.min(list.offsetHeight - height + 8, start.top + y - start.y + scroller.scrollTop - start.scroll))
      const all = [...now.current.shown]
      for (let i = all.indexOf(id); ;) {
        const above = all[i - 1], below = all[i + 1]
        const to = above && top < topOf(all, above) + heights[above]! / 2 ? i - 1 : below && top + height > topOf(all, below) + heights[below]! / 2 ? i + 1 : i
        if (to === i) break
        all[i] = all[to]!; all[to] = id; i = to
      }
      if (all.join() !== now.current.shown.join()) flushSync(() => setOrder(all))
      node.style.translate = `0 ${top - topOf(all, id)}px`
    }
    // Near the top or the bottom of a list that scrolls, it goes on.
    const roll = () => {
      const box = scroller.getBoundingClientRect(), by = y < box.top + 32 ? -7 : y > box.bottom - 32 ? 7 : 0, was = scroller.scrollTop
      if (by && scroller.classList.contains('scroll')) { scroller.scrollTop += by; if (scroller.scrollTop !== was) follow() }
      frame = requestAnimationFrame(roll)
    }
    const move = (e: globalThis.PointerEvent) => { if (!e.buttons) { stop(); return } y = e.clientY; follow() }
    const stop = () => {
      drag.current = null
      cancelAnimationFrame(frame)
      for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) list.removeEventListener(end, stop)
      list.removeEventListener('pointermove', move)
      const left = node.style.translate
      node.style.translate = ''
      if (left && !matchMedia('(prefers-reduced-motion: reduce)').matches) node.animate([{ translate: left }, { translate: '0 0' }], { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
      setHeld(null)
      const home = now.current.shown
      if (home.join() !== from.join()) void window.knotch.setPrefs({ home }).then(error => { if (error) setOrder(null) })
    }
    drag.current = { stop }
    setHeld(id)
    list.setPointerCapture(e.pointerId)
    list.addEventListener('pointermove', move)
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) list.addEventListener(end, stop)
    frame = requestAnimationFrame(roll)
  }
  return { shown, held, grab }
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
  const { over, tray } = useKnotch(useShallow(({ metrics, prefs, agents, floating }) => {
    const { wanted, extra } = homeHeight(metrics, prefs, agents, editing)
    return { over: !!floating || wanted > contentHeight(metrics, prefs) + extra + 1, tray: homeTray(prefs) }
  }))
  const saved = useKnotch(useShallow(s => homeTabs(s.prefs))) as View[], rest = useKnotch(useShallow(s => homeRest(s.prefs)))
  const heights: Partial<Record<View, number>> = useKnotch(useShallow(s => Object.fromEntries(homeTabs(s.prefs).map(id => [id, homeBlock(id, s.metrics, s.prefs, s.agents)])))), connect = useKnotch(s => s.widgets!.calendar.status === 'loading')
  const { shown, held, grab } = useReorder(saved, heights)
  const list = useFlow<HTMLDivElement>(shown, 0.97, shown.map(id => heights[id]).join()), count = useRef(shown.length)
  useLayoutEffect(() => {
    if (editing && shown.length > count.current) list.current?.parentElement?.scrollTo({ top: 9999, behavior: 'smooth' })
    count.current = shown.length
  }, [shown.length, editing])
  // Put in order by style alone: a tab taken out and back into the page would start over, with its scrolling and fades.
  const placed = useRef<View[]>([])
  placed.current = [...placed.current.filter(id => shown.includes(id)), ...shown.filter(id => !placed.current.includes(id))]
  useLayoutEffect(() => () => { placed.current = [] }, [])
  if (!shown.length) return <div className="fade flex min-h-0 flex-1 flex-col items-center justify-center gap-1">
    <strong className="text-[13px] font-semibold">{t('Your home is empty')}</strong><span className="mb-3 text-[12px] text-secondary">{t('Add up to four tools below.')}</span><Tray rest={rest} shown={shown} />
  </div>
  // Only a list that does not fit scrolls, so that swiping up still closes the panel.
  return <div className="relative -mb-px flex min-h-0 flex-1 flex-col">
    <div className={`-mx-2 -mt-1.5 min-h-0 flex-1 px-2 pt-1.5 ${over ? `scroll ${editing ? 'pb-1.5' : ''}` : ''}`}><div ref={list} className={`relative flex flex-col ${held ? 'cursor-grabbing' : ''}`}>
      {placed.current.map(id => { const i = shown.indexOf(id); return <section key={id} data-flow={id} data-held={held === id ? '' : undefined} aria-label={t(TAB_TITLES[id])} onPointerDown={editing ? e => grab(e, id) : undefined}
        className={`relative shrink-0 ${held === id ? 'z-20' : ''}`} style={{ order: i, height: heights[id], marginTop: i ? HOME_GAP : 0 }}>
        {editing && <span className={`tint absolute -inset-x-2 -inset-y-1.5 rounded-[18px] ${held === id ? 'bg-[color-mix(in_srgb,var(--notch-background),var(--color-white)_8%)]' : 'bg-(--notch-background)'}`} />}
        {i > 0 && <span className={`tint absolute inset-x-0 -top-[9px] h-px ${editing ? '' : 'bg-white/10'}`} />}
        {/* The calendar asks for its permission only in its own tab. */}
        <div inert={editing} onClick={id === 'calendar' && connect ? () => act({ kind: 'tab', tab: id }) : undefined} className={`fade relative flex h-full flex-col gap-2 ${editing ? 'opacity-30' : id === 'calendar' && connect ? 'cursor-pointer' : ''}`}>{view(id)}</div>
        {editing && <Controls id={id} place={i} shown={shown} held={held === id} />}
      </section> })}
    </div></div>
    {editing && rest.length > 0 && <div className="fade flex shrink-0 flex-col justify-end" style={{ height: tray }}><Tray rest={rest} shown={shown} /></div>}
  </div>
})
