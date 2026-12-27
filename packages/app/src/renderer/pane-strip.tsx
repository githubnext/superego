// The pane strip: tabs for the thread and its panes (reordered by dragging), the row minimap (scrubbed by dragging),
// the pin keeping the thread in view, and the scroll/stack layout switch. Placed in the title bar via StripSlot.
import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Pane } from '@superegotools/protocol'
import { ArrowRightIcon, CardsIcon, ColumnsPlusRightIcon, IconButton, PushPinIcon, SegmentedControl, type SegmentedOption } from '@superegotools/ui'
import type { PaneLayout } from '../shared/app-settings.ts'
import type { PaneKind } from './extension-api.ts'
import { useRegistry } from './registry.tsx'
import { dropIndex, MAP_SCRUB, placeAmong, rowMap, slideOf } from './pane-layout.ts'
import { THREAD_COLUMN } from './maximized.ts'
import { useShortcut } from './keys.ts'
import { OverflowBox, OverflowRow, PRIORITY, useOverflowItem } from './overflow.tsx'

/** The strip's switch between the layouts. */
const LAYOUTS: SegmentedOption<PaneLayout>[] = [
  { value: 'scroll', label: 'Scroll panes', icon: ColumnsPlusRightIcon },
  { value: 'stack', label: 'Stack panes', icon: CardsIcon },
]

/** Where the strip goes, when the window has a place for it (the title bar); without one, it heads the columns. */
export const StripSlot = createContext<HTMLElement | null>(null)

/** Whether a pane's title is a file's name, as its kind says. */
const isFile = (kind: Pick<PaneKind, 'file'> | undefined, pane: Pane | undefined) =>
  typeof kind?.file === 'function' ? Boolean(pane && kind.file(pane)) : Boolean(kind?.file)

/** By a tab's title: edits there not yet saved. */
export const UnsavedDot = () => <span className="tab-unsaved" role="img" aria-label="Unsaved changes" title="Unsaved changes" />

/** A column's tab in the strip: the thread's (no `id`) or a pane's, and how much of its column is in view. */
export type StripTab = {
  id: string | undefined; label: string; kind: Pick<PaneKind, 'icon' | 'file'> | undefined; pane: Pane | undefined
  /** What the pane says on its tab (see useTabNote). */
  note?: ReactNode
  /** What it shows in place of its kind's glyph (see useTabGlyph). */
  glyph?: ReactNode
  /** Whether it has edits not yet saved (see useTabUnsaved). */
  unsaved?: boolean | undefined
  /** Its column's width, and how much of it is in view (0–1). */
  width: number; shown: number
  /** Where its column is, when it's mostly out of view. */
  away: 'left' | 'right' | 'behind' | undefined
  /** Why moving or resizing it last failed, as said on it. */
  failed?: string
}

/** The row the map shows (see PaneStrip): it, how far it's scrolled, how much of it is in view, and how far it scrolls. */
export type RowScroll = { row: RefObject<HTMLDivElement | null>; scrolled: number; rowWidth: number; maxScroll: number }

/**
 * The strip: a tab for the thread and each pane (`current` raised; narrow, a thumb under them that follows the row as
 * it scrolls), bringing its column into view; wide, the row in small (scrolled) and the switch between the layouts. In
 * the title bar, where the window has a place for it. A pane's tab drags along it to move the pane (`onMove`, its place
 * among the panes; none where the machine can't).
 */
export function PaneStrip({ tabs, current, stacked, kept, narrow, tight, thumb, scroll, onShow, onMaximize, onClose, onMove }: {
  tabs: StripTab[]; current: string | undefined; stacked: boolean; kept: boolean; narrow: boolean; onShow(pane: Pane | undefined): void; onClose(pane: Pane): void
  /** Too tight for the whole desktop (media.ts's TIGHT): the panes are stacked whatever the layout, with no switch. */
  tight: boolean
  onMaximize: ((column: string) => void) | undefined
  /** Narrow, the segmented control's thumb, which the row places as it scrolls. */
  thumb: RefObject<HTMLSpanElement | null>
  /** The row, for the map: how far it's scrolled, how much of it is in view, and how far it scrolls. */
  scroll: RowScroll
  onMove?: (pane: string, to: number) => void
}) {
  const dispatch = useRegistry().router.dispatch
  const slot = useContext(StripSlot)
  const layout = (next: PaneLayout) => void dispatch('pane.layout', { layout: next }, { source: 'strip' }).catch((error) => console.error(error))
  const keep = () => void dispatch('pane.keepThread', { keep: !kept }, { source: 'strip' }).catch((error) => console.error(error))
  const layoutKeys = useShortcut('pane.layout')
  // In the title bar, short of room, its parts give way (overflow.tsx): the map, then the switch, then the other tabs.
  const inBar = Boolean(slot)
  const paneIds = tabs.flatMap((tab) => tab.id ?? [])
  const mapRef = useOverflowItem('strip:map', inBar && { priority: PRIORITY.map })
  const strip = (
    <div className={`strip ${narrow ? 'strip--narrow' : ''}`} role="tablist" aria-label="The thread and its panes">
      {/* Stacked, the thread stands on its own beside the stack's tabs: one tablist still, in the same order. */}
      {(stacked ? [tabs.filter((tab) => !tab.id), tabs.filter((tab) => tab.id)] : [tabs]).map((group, i) => (
        <div key={i} className={`strip__tabs ${stacked && i === 0 ? 'strip__tabs--thread' : ''}`}>
          {narrow && <span className="strip__thumb" ref={thumb} aria-hidden />}
          {group.map((tab) => <StripTabButton key={tab.id ?? 'thread'} tab={tab} focused={tab.id === current} inBar={inBar} onMaximize={onMaximize} onShow={onShow} onClose={onClose}
            {...(onMove && tab.id ? { onDrag: (event: React.PointerEvent<HTMLButtonElement>) => dragTab(event, (to, shown) => onMove(tab.id!, placeAmong(paneIds, shown, tab.id!, to))) } : {})} />)}
        </div>
      ))}
      {!narrow && (
        <>
          {/* The row in small, to scrub along and jump from (see RowMap). */}
          {!stacked && <RowMap tabs={tabs} current={current} kept={kept} scroll={scroll} onShow={onShow} mapRef={mapRef} />}
          {/* Scrolled, the pin keeping the thread in view. */}
          {!stacked && (
            <OverflowBox id="strip:keep" priority={PRIORITY.keepThread} className="strip__keep-item"
              row={<OverflowRow icon={PushPinIcon}>{kept ? 'Let thread scroll' : 'Keep thread in view'}</OverflowRow>}>
              <IconButton label="Keep thread in view" aria-pressed={kept} className={`strip__keep ${kept ? 'is-on' : ''}`} onClick={keep}>
                <PushPinIcon size={14} weight={kept ? 'fill' : 'regular'} aria-hidden />
              </IconButton>
            </OverflowBox>
          )}
          {!tight && (
            <OverflowBox id="strip:layout" priority={PRIORITY.layout} className="strip__layout-item"
              row={<OverflowRow icon={stacked ? ColumnsPlusRightIcon : CardsIcon}>{stacked ? 'Scroll panes' : 'Stack panes'}</OverflowRow>}
              select={() => layout(stacked ? 'scroll' : 'stack')}>
              <SegmentedControl label="Pane layout" keys={layoutKeys} className="strip__layout" options={LAYOUTS} value={stacked ? 'stack' : 'scroll'} onChange={layout} />
            </OverflowBox>
          )}
        </>
      )}
    </div>
  )
  return slot ? createPortal(strip, slot) : strip
}

/** A minimap pointer gesture: pressed (click candidate) until moved past MAP_SCRUB, then actively scrubbing the row. */
type MapScrubPhase =
  | { phase: 'pressed'; startX: number; held: number | undefined }
  | { phase: 'scrubbing'; held: number | undefined }

/**
 * The row in small (pane-layout.ts's rowMap): a bar for each column as wide as it is (the thread's darker, kept in
 * view; the focused one's a step darker), under a lens over what's in view of the columns that scroll. Dragged, the row
 * scrubs along under it, at once: the lens held where it was pressed, or pressed off it, its middle under the pointer.
 * Clicked, a bar's column is brought into view and focused, as its tab would.
 */
function RowMap({ tabs, current, kept, scroll, onShow, mapRef }: {
  tabs: StripTab[]; current: string | undefined; kept: boolean; scroll: RowScroll; onShow(pane: Pane | undefined): void
  mapRef: (element: HTMLElement | null) => void
}) {
  const { row, scrolled, rowWidth, maxScroll } = scroll
  const map = rowMap(tabs.map((tab) => tab.width), rowWidth, kept)
  const lens = map.lens(scrolled)
  const scrolls = maxScroll > 0
  const bars = useRef<HTMLSpanElement>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const press = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    const el = row.current
    const track = bars.current
    if (!el || !track) return
    event.preventDefault()
    const target = event.currentTarget
    const pointer = event.pointerId
    target.setPointerCapture?.(pointer)
    const origin = track.getBoundingClientRect().left
    let gesture: MapScrubPhase = { phase: 'pressed', startX: event.clientX, held: map.grab(event.clientX - origin, el.scrollLeft) }
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      if (gesture.phase === 'pressed') {
        if (Math.abs(e.clientX - gesture.startX) < MAP_SCRUB) return
        gesture = { phase: 'scrubbing', held: gesture.held }
        setScrubbing(true)
        document.documentElement.classList.add('is-scrubbing-map')
      }
      if (scrolls) el.scrollLeft = map.scrollFor(e.clientX - origin, gesture.held, maxScroll)
    }
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', end)
      target.removeEventListener('pointercancel', end)
      if (target.hasPointerCapture?.(pointer)) target.releasePointerCapture(pointer)
      document.documentElement.classList.remove('is-scrubbing-map')
      setScrubbing(false)
      if (gesture.phase === 'pressed' && e.type === 'pointerup') onShow(tabs[map.barAt(e.clientX - origin)]?.pane)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', end)
    target.addEventListener('pointercancel', end)
  }
  return (
    <span className={`strip__map ${scrolls ? 'is-scrollable' : ''} ${scrubbing ? 'is-scrubbing' : ''}`} role="group" aria-label="Pane minimap" ref={mapRef} onPointerDown={press}>
      <span className="strip__map-bars" ref={bars}>
        {tabs.map((tab, i) => (
          <i key={tab.id ?? 'thread'} title={tab.label} data-pane={tab.id}
            className={`${kept && i === 0 ? 'is-pinned' : ''} ${tab.id === current ? 'is-focused' : ''}`} style={{ width: map.bars[i]!.width }} />
        ))}
        {rowWidth > 0 && <span className="strip__map-lens" style={{ left: lens.left, width: lens.width }} aria-hidden />}
      </span>
    </span>
  )
}

/** A column's tab: in the title bar, short of room, one not focused shrinks to its glyph, then goes to the ···. */
function StripTabButton({ tab, focused, inBar, onShow, onMaximize, onClose, onDrag }: {
  onMaximize: ((column: string) => void) | undefined
  tab: StripTab; focused: boolean; inBar: boolean; onShow(pane: Pane | undefined): void; onClose(pane: Pane): void; onDrag?: (event: React.PointerEvent<HTMLButtonElement>) => void
}) {
  const Icon = tab.kind?.icon
  // The whole of what the tab may cut short: a file's path, a page's address, or its title.
  const { path, url } = (tab.pane?.params ?? {}) as { path?: string; url?: string }
  const full = path ?? url ?? tab.label
  const ref = useOverflowItem(`tab:${tab.id ?? 'thread'}`, inBar && !focused && {
    priority: PRIORITY.tabs, compactAt: PRIORITY.tabsCompact, row: <OverflowRow icon={Icon}>{tab.label}</OverflowRow>,
  })
  return (
    <button ref={ref} type="button" role="tab" aria-selected={focused} data-pane={tab.id}
      className={`strip__tab ${focused ? 'is-focused' : tab.away ? 'is-away' : 'is-shown'} ${tab.failed ? 'is-failed' : ''}`}
      title={tab.failed ? `${tab.label}: ${tab.failed}` : full}
      onPointerDown={onDrag} onClick={() => onShow(tab.pane)}
      onDoubleClick={onMaximize && (() => onMaximize(tab.id ?? THREAD_COLUMN))}
      // A middle click closes a pane's tab, as in a browser; on the thread's it does nothing (and doesn't autoscroll).
      onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
      onAuxClick={(event) => { if (event.button === 1 && tab.pane) onClose(tab.pane) }}>
      {tab.glyph ?? (Icon && <Icon size={14} aria-hidden />)}
      <span className={`strip__label overflow-part ${isFile(tab.kind, tab.pane) ? 'strip__label--file' : ''}`}>{tab.label}</span>
      {tab.unsaved && <UnsavedDot />}
      {tab.id && tab.note && <span className="strip__note overflow-part">{tab.note}</span>}
      {tab.away === 'right' && <ArrowRightIcon className="strip__away" size={11} aria-hidden />}
    </button>
  )
}

/** How far a tab goes before it's dragged rather than clicked. */
const DRAG_THRESHOLD = 4

/** A tab reorder gesture: pressed until moved past DRAG_THRESHOLD, then actively dragging toward `to`. */
type TabDragPhase =
  | { phase: 'pressed' }
  | { phase: 'dragging'; to: number }

/**
 * A pane's tab dragged along the strip, from a press on it: past DRAG_THRESHOLD it follows the pointer (along the
 * pane tabs, no further) and the others slide aside to show where it'd go; let go, `drop` gets its place among the
 * tabs shown (`shown`, their panes, it among them), the click that follows doesn't count, and it settles into its
 * place. Esc, or the press cut short, puts it back. Under that, a click as any. Styled from the page (data-*, inline
 * transforms), not React: nothing's drawn again while the pointer moves, and what React draws meanwhile is left be.
 */
function dragTab(event: React.PointerEvent<HTMLButtonElement>, drop: (to: number, shown: string[]) => void) {
  if (event.button !== 0 || event.pointerType === 'touch') return
  const tab = event.currentTarget
  const strip = tab.closest<HTMLElement>('.strip')
  // A pane's tab in the title bar's ··· isn't in the strip to drag along.
  const tabs = [...strip?.querySelectorAll<HTMLElement>('.strip__tab[data-pane]') ?? []].filter((el) => !el.hasAttribute('data-out'))
  const from = tabs.indexOf(tab)
  if (!strip || from < 0) return
  // Where each is laid out, apart from where it's slid to (a tab still settling from the last drag).
  const slots = tabs.map((el) => ({ left: el.offsetLeft, width: el.offsetWidth }))
  const self = slots[from]!
  const size = self.width + (parseFloat(getComputedStyle(tab.parentElement!).columnGap) || 0)
  const least = slots[0]!.left - self.left
  const most = slots.at(-1)!.left + slots.at(-1)!.width - (self.left + self.width)
  const startX = event.clientX
  const root = document.documentElement
  let gesture: TabDragPhase = { phase: 'pressed' }
  const place = (el: HTMLElement, x: number) => { el.style.transform = x ? `translateX(${x}px)` : '' }

  const move = (e: PointerEvent) => {
    const dx = e.clientX - startX
    if (gesture.phase === 'pressed') {
      if (Math.abs(dx) < DRAG_THRESHOLD) return
      gesture = { phase: 'dragging', to: from }
      for (const el of tabs) el.removeAttribute('data-settling')
      strip.setAttribute('data-dragging', '')
      tab.setAttribute('data-dragged', '')
      root.classList.add('is-dragging-tab')
    }
    const x = Math.min(most, Math.max(least, dx))
    place(tab, x)
    const to = dropIndex(slots, from, x)
    gesture.to = to
    tabs.forEach((el, i) => { if (i !== from) place(el, slideOf(i, from, to, size)) })
  }
  const finish = (commit: boolean) => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('blur', cancel)
    if (gesture.phase !== 'dragging') return
    const { to } = gesture
    root.classList.remove('is-dragging-tab')
    // A drag release counts as neither a click nor the second click of a double-click.
    const swallow = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault() }
    for (const type of ['click', 'dblclick'] as const) {
      window.addEventListener(type, swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener(type, swallow, { capture: true }))
    }
    const at = tab.getBoundingClientRect().left
    if (commit && to !== from) {
      // In their new places at once: the others where they'd slid to, and this one from where it was let go.
      strip.removeAttribute('data-dragging')
      for (const el of tabs) place(el, 0)
      drop(to, tabs.map((el) => el.dataset.pane!))
    } else {
      for (const el of tabs) if (el !== tab) place(el, 0)
    }
    tab.removeAttribute('data-dragged')
    place(tab, 0)
    // It settles into its place: from where it was let go, eased.
    place(tab, at - tab.getBoundingClientRect().left)
    void tab.offsetWidth
    tab.setAttribute('data-settling', '')
    place(tab, 0)
    const done = () => { tab.removeAttribute('data-settling'); if (!strip.querySelector('[data-dragged]')) strip.removeAttribute('data-dragging') }
    tab.addEventListener('transitionend', done, { once: true })
    setTimeout(done, 250)
  }
  const up = () => finish(true)
  const cancel = () => finish(false)
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || gesture.phase !== 'dragging') return
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', key, true)
  window.addEventListener('blur', cancel)
}
