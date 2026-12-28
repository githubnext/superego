// Panes: views beside a thread. A thread keeps which are open, which has focus (pane.open, pane.focus, pane.close) and
// its layout (pane.setLayout), so they follow it to every client; the agent opens them too (pane_open). Wide, they're
// laid out one of two ways (kept per thread, defaulting to the app setting `app.panes.layout`, switched from the strip):
// - Scroll: the thread and its panes are a row of columns with room between, scrolled as Dinky's (and niri's)
//   scrolling layout is. Each column has its own width: to start, the thread and a pane half the row (no wider than
//   760, no narrower than 640 where there's room), or as a pane's kind says (`defaultWidth`); the room after a column
//   (the last one's too) is its handle. Nothing fills what they leave: on a wide screen it's the mat, past the last.
//   Dragged, a width is kept with the thread (pane.resize), as a factor of the window's width: the same proportions in
//   any window, on any client. Past the edge the row scrolls, and the focused column scrolls just far enough to show
//   whole. The row runs a little past the last handle, so it's never at the window's edge. Except on portrait tablets, by
//   default (`app.panes.keepThread`, the strip's pin), the thread is kept in view: its column and handle stand still at the
//   row's start (sticky) while its panes scroll beside it, and a pane is brought into view beside it.
// - Stack: the thread, and beside it one column its panes share, one in front at a time; the row never passes the
//   window's edge. The strip's tabs bring one to the front; so does its getting the focus (a click, ⌃Tab, ⌘⌥←/→, the
//   navigator, pane.focus from anywhere) and its opening. The thread's handle drags the line between the two.
// Either way, a column (the thread's or a pane's) can be maximized, remembered for the thread: over the rest, which stay as they were under it (see
// maximized.ts). ⌃Tab moves the focus along. A pane's tab dragged along the strip moves it among the others
// (pane.move, kept with the thread; ⌘⌥⇧←/→ too). On a phone each column is the screen's width, and a swipe moves between them.
// Built in: editor and thread. Extensions and profiles add kinds with superego.pane(kind, …) (Changes is git's; a web
// page or an HTML file, browser's). A pane of a kind only an extension the thread goes without draws isn't shown.
import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { mentionRef, type Pane, type ThreadInfo } from '@superegotools/protocol'
import { ArrowSquareOutIcon, AtIcon, Button, autoFocusOnOpen, ChatTextIcon, CornersInIcon, CornersOutIcon, FileTextIcon, Menu, Popover, Tooltip, XIcon } from '@superegotools/ui'
import { PANE_KEEP_THREAD, PANE_LAYOUT, PANE_MAT, type PaneLayout } from '../shared/app-settings.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { useWake } from './away.tsx'
import { has, useAppSetting } from './client.ts'
import { isLive, resting } from './machine-state.ts'
import type { PaneProps, UiApi } from './extension-api.ts'
import { useRegistry, whose, styleScope } from './registry.tsx'
import { fileKind, paneKind, paneTitle, shownPanes } from './lookups.ts'
import { ViewScopeProvider } from './placement.tsx'
import { TABLET_PORTRAIT, useMedia, useNarrow } from './media.ts'
import { Diagnose } from './diagnose.tsx'
import { Contained } from './contained.tsx'
import { Inspected, paneInfo } from './inspect.tsx'
import { useLocalState } from './local-state.ts'
import { useAllThreads, useMachines } from './state.tsx'
import { ThreadBody } from './thread-body.tsx'
import { PaneMoveTo } from './view-menu.tsx'
import { FileEditor, showInPane } from './file-editor.tsx'
import { paneShown, type PaneActHow } from './pane-acts.tsx'
import { showsThread } from './window-lease.ts'
import { HeaderSlot, PANE_PRIORITY, PaneHeader, PaneItem, PaneNote } from './pane-header.tsx'
import { insertInComposer } from './composer-items.ts'
import { noteEngaged } from './pane-target.ts'
import { beforeThread, columnOrder, moveColumn, reconcilePrefix } from './pane-order.ts'
import { noteLocalFocus, useLocalFocus } from './pane-focus.ts'
import { useMinimizedPanes } from './minimized-panes.ts'
import { besideWaking, isWaking, useWaking, withWaking, type WakingPane } from './waking-panes.ts'
import { BRING_FORWARD, focusRegion, passFocusOn } from './focus.ts'
import { bringColumnIntoView } from './column-view.ts'
import { scrollBehavior } from './scroll.ts'
import { arranged, columnVisibility, columnWidths, draggedWidth, edgeScroll, frontOf, GAP, keepInWindow, keptPx, MAT_END, paneDefault, placeAmong, roomOf, rowLength, rowMode, rowTail, settledScroll, sideDefault, tailWidth, thumbAt, phoneRestingAt, phoneRests, wholeOf, windowFactor, type DefaultWidth, type SavedWidth, type WindowWidths } from './pane-layout.ts'
import { PaneStrip, StripSlot, UnsavedDot, type StripTab } from './pane-strip.tsx'
import { maximizedColumn, maximizedStore, restored as withoutMaximized, restoresOn, THREAD_COLUMN } from './maximized.ts'
import { useShortcut } from './keys.ts'
import { Overflow, OverflowMenu, OverflowProvider, OverflowRow, PANE_TITLE_KEPT, useOverflowItem } from './overflow.tsx'
import { WebViewPane } from './web-view.tsx'
import { PaneParams } from './pane-resume.tsx'
import { leaveUnsaved, unsavedInPane } from './unsaved-files.tsx'
import { MatHidden, matNotice, PaneMat } from './pane-mat.tsx'
import { MissingPane, PaneLoadError } from './profile-ui-notice.tsx'

export { StripSlot }

/**
 * Told the row of columns as it mounts, on a phone: the drawer's swipe edge goes in it (Shell.tsx), at its start, over
 * the thread's column, and scrolls out of the way with it as a pane comes in.
 */
export const SwipeEdgeRef = createContext<((row: HTMLElement | null) => void) | null>(null)

/**
 * How far each thread's row was scrolled when last seen, by `machine/thread`, kept in this window, and what it showed
 * then (`view`: the focused column, the panes, whether the thread was kept in view). The row is drawn afresh each time
 * the thread shows (back from Settings, from the Superego agent's thread, from another thread): it comes back scrolled as it was left.
 */
const MAX_ROW_SCROLLS = 100
const rowScrolls = new Map<string, { left: number; view: string }>()
function rememberRowScroll(key: string, value: { left: number; view: string }) {
  rowScrolls.delete(key)
  rowScrolls.set(key, value)
  if (rowScrolls.size > MAX_ROW_SCROLLS) {
    const oldest = rowScrolls.keys().next().value
    if (oldest !== undefined) rowScrolls.delete(oldest)
  }
}

/**
 * Shown again, the row scrolled as it was left, as soon as its columns are laid out (the row measured): showing what
 * was in view then, the focused column as it was (even partly scrolled away). Shown for the first time in this
 * window, or with the focus or the panes changed meanwhile (an agent opened one), the focused column is brought in
 * (`bringIntoView`), as it is whenever the focus or the panes change. Returns what keeps the row's scroll as it scrolls.
 */
function useRowScrollMemory(row: RefObject<HTMLDivElement | null>, { threadKey, rowWidth, portrait, stacked, focused, ids, kept, onRestore, bringIntoView }: {
  threadKey: string; rowWidth: number; portrait: boolean; stacked: boolean; focused: string | undefined; ids: string[]; kept: boolean
  onRestore: (left: number) => void; bringIntoView: (id: string | undefined) => void
}) {
  const view = [focused, ids.join(), kept, portrait].join('|')
  // The thread whose row has been restored (and so is kept as it scrolls), and whether it came back as it was left.
  const restored = useRef<string>(undefined)
  const asLeft = useRef(false)
  useLayoutEffect(() => {
    const el = row.current
    if (!el || !rowWidth || restored.current === threadKey) return
    restored.current = threadKey
    const left = rowScrolls.get(threadKey)
    if (!left || stacked) return
    el.scrollLeft = left.left
    onRestore(el.scrollLeft)
    asLeft.current = left.view === view
  }, [rowWidth, threadKey])
  // Not before the row is measured: its columns aren't laid out yet.
  useEffect(() => {
    if (!rowWidth) return
    if (asLeft.current) asLeft.current = false
    else bringIntoView(focused)
  }, [focused, ids.join(), rowWidth, portrait, kept, stacked])
  return () => {
    const el = row.current
    if (el && restored.current === threadKey) rememberRowScroll(threadKey, { left: el.scrollLeft, view })
  }
}

/**
 * On a phone, the tabs' thumb follows the row as it scrolls (see thumbAt): under the finger as it swipes,
 * gliding as a tab tapped scrolls it smoothly. Placed straight on the page, not drawn: as the row scrolls, after each
 * drawing (tabs come and go, a tab's note changes its width), and as a tab or the row is resized. A swipe that settles
 * on a column says which (`onSettle`, its index). Wide, nothing.
 */
function usePhoneRow(row: RefObject<HTMLDivElement | null>, { narrow, ids, rowWidth, onSettle }: {
  narrow: boolean; ids: string[]; rowWidth: number; onSettle: (index: number) => void
}) {
  const thumb = useRef<HTMLSpanElement>(null)
  const settled = useRef<ReturnType<typeof setTimeout>>(undefined)
  const placeThumb = () => {
    const el = row.current
    const pill = thumb.current
    const track = pill?.parentElement
    if (!el || !pill || !track) return
    const tabs = [...track.querySelectorAll<HTMLElement>(':scope > .strip__tab:not([data-out])')]
    const rests = phoneRests(el.clientWidth, el.scrollWidth - el.clientWidth, tabs.length)
    const at = thumbAt(tabs.map((tab) => ({ left: tab.offsetLeft, width: tab.offsetWidth })), el.scrollLeft, rests)
    if (!at) return
    pill.style.width = `${at.width}px`
    pill.style.transform = `translate3d(${at.left}px, 0, 0)`
    // With more tabs than fit, the track scrolls to keep it in view.
    if (at.left < track.scrollLeft) track.scrollLeft = at.left
    else if (at.left + at.width > track.scrollLeft + track.clientWidth) track.scrollLeft = at.left + at.width - track.clientWidth
  }
  useLayoutEffect(() => { if (narrow) placeThumb() })
  useEffect(() => {
    const pill = thumb.current
    if (!narrow || !pill?.parentElement || !row.current) return
    const observer = new ResizeObserver(() => placeThumb())
    observer.observe(row.current)
    for (const tab of pill.parentElement.querySelectorAll(':scope > .strip__tab')) observer.observe(tab)
    return () => observer.disconnect()
  }, [narrow, ids.join()])
  useLayoutEffect(() => () => clearTimeout(settled.current), [ids.join(), narrow])
  const scrolled = () => {
    const el = row.current
    if (!narrow || !el) return
    placeThumb()
    clearTimeout(settled.current)
    // Only once it's at a card: a scroll still on its way (a pane opened, scrolled to smoothly) that stalls a moment
    // isn't a swipe settling where it is.
    settled.current = setTimeout(() => {
      const at = rowWidth ? phoneRestingAt(el.scrollLeft, phoneRests(rowWidth, el.scrollWidth - el.clientWidth, ids.length)) : undefined
      if (at !== undefined) onSettle(at)
    }, 120)
  }
  return { thumb, scrolled }
}

export function ThreadPanes({ machine, thread, main }: { machine: PaneProps['machine']; thread: ThreadInfo; main: ReactNode }) {
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
  const threadKey = `${machine.id}/${thread.id}`
  // In the thread's order; while a move from the strip is on its way to the thread, in the order asked for.
  // Those on their way (their machine waking for them) at the end, where they'll be.
  const waking = useWaking(machine.id, thread.id)
  // None minimized here (minimized-panes.ts): they're still the thread's, with no column.
  const minimized = useMinimizedPanes(machine.id, thread.id)
  const served = besideWaking(shownPanes(registry, { machine: machine.id, thread }).filter((pane) => !minimized.includes(pane.id)), waking)
  const [asked, setAsked] = useState<{ thread: string; order: string[] }>()
  const panes = arranged(served, asked?.thread === threadKey ? asked.order : undefined)
  const servedOrder = served.map((pane) => pane.id).join()
  // Once the thread has it (or panes opened or closed meanwhile), the thread's own order again.
  useEffect(() => {
    if (asked && (asked.thread !== threadKey || panes === served || servedOrder === asked.order.join())) setAsked(undefined)
  }, [asked, threadKey, servedOrder])
  // A move or resize that failed, by column (the thread's, or a pane's): said on its tab until the next.
  const [failed, setFailed] = useState<{ column: string; message: string }>()
  const where = { machine: machine.id, thread }
  const title = (pane: Pane) => paneTitle(registry, pane, where)
  // A pane of a view's kind can move to the other places the view fits, from its tab's ···.
  const isView = (pane: Pane) => !isWaking(pane.id) && registry.views.some((v) => v.id === pane.kind && v.fits.includes('pane'))
  const swipeEdgeRef = useContext(SwipeEdgeRef)
  const narrow = useNarrow()
  const [defaultLayout] = useAppSetting<PaneLayout>(PANE_LAYOUT)
  const layout = thread.paneLayout ?? defaultLayout
  const portrait = useMedia(TABLET_PORTRAIT)
  const [keepThread] = useAppSetting<boolean | null>(PANE_KEEP_THREAD)
  const row = useRef<HTMLDivElement>(null)
  const setRow = useCallback((element: HTMLDivElement | null) => { row.current = element; swipeEdgeRef?.(element) }, [swipeEdgeRef])
  const [scrolled, setScrolled] = useState(0)

  // Widths and handles are indexed Thread first, independently of visual order.
  const ids = panes.map((pane) => pane.id)
  const keys = [THREAD_COLUMN, ...ids]
  // Their widths kept with the thread (pane.resize), for every window: where the machine can keep them.
  const resize = (index: number, last: boolean, width: number | undefined) => {
    const column = keys[index]!
    const pane = panes[index - 1]
    setFailed(undefined)
    return dispatch('pane.resize', { thread: thread.id, ...(pane ? { pane: pane.id } : {}), ...(width === undefined ? {} : { width }), ...(last ? { last } : {}) }, { machine: machine.id, source: 'panes' })
      .catch((error: Error) => {
        console.error(`Resizing ${pane ? `pane ${pane.id}` : 'the thread'}`, error)
        setFailed({ column, message: `Couldn't keep its width: ${error.message}` })
        throw error
      })
  }
  // A machine that can't (an older daemon): kept in this window instead, by thread, the same factors of its width.
  const withThread = has(machine, 'pane-resize') && isLive(machine, thread)
  const [inWindow, setInWindow] = useLocalState<Record<string, WindowWidths>>('pane.columnWidths', {})
  const keepHere = async (index: number, last: boolean, width: number | undefined) => {
    setInWindow((all) => {
      const { [threadKey]: was, ...rest } = all
      const next = keepInWindow(was, keys, keys[index]!, last, width)
      return next ? { ...rest, [threadKey]: next } : rest
    })
  }
  const keptHere = inWindow[threadKey] ?? {}
  // With no pane open, the room beside the thread is the mat (pane-mat.tsx), where a pane would open: unless it's
  // turned off, or there's no room for a pane there. Not on a phone.
  const [matOn, setMatOn] = useAppSetting<boolean>(PANE_MAT)
  // Hidden from its corner: for every thread, said for a moment with a way back (in whichever thread shows).
  const matHidden = matNotice.use()
  const setMatHidden = matNotice.set
  const turnMat = (on: boolean) => setMatOn(on).then(
    () => setMatHidden(on ? undefined : {}),
    (error: Error) => {
      console.error(`${on ? 'Showing' : 'Hiding'} the mat`, error)
      setMatHidden({ failed: `Couldn't ${on ? 'show' : 'hide'} the mat: ${error.message}` })
    },
  )
  const hideMat = () => void turnMat(false)
  const showMat = () => void turnMat(true)
  const { mode, rowWidth, widths, tail, threadWidth, stackWidth, drag, reset, problems } = useColumnWidths(row, {
    scope: threadKey, keys, layout, keepThread: keepThread ?? !portrait, portrait, narrow, matOn: matOn !== false,
    own: panes.map((pane) => paneKind(registry, pane.kind, where)?.defaultWidth),
    saved: withThread
      ? [{ width: thread.width, lastWidth: thread.lastWidth }, ...panes.map((pane) => ({ width: pane.width }))]
      : keys.map((key) => keptHere[key] ?? {}),
    save: withThread ? resize : keepHere,
  })
  const stacked = mode === 'stack'
  const kept = mode === 'kept'
  const before = beforeThread.use()[threadKey]
  useLayoutEffect(() => {
    // Wait for a strip move to land: its optimistic order may still roll back.
    if (panes === served) reconcilePrefix(threadKey, ids)
  }, [threadKey, servedOrder, panes === served, before])
  const columns = columnOrder(ids, stacked || kept ? undefined : before)
  const position = (index: number) => columns.indexOf(keys[index]!)
  const inOrder = <T,>(values: T[]) => columns.map((id) => values[keys.indexOf(id)]!)
  const tailKind = rowTail(mode, tail, matOn !== false)
  const widthOf = (pane: Pane) => widths[panes.indexOf(pane) + 1]!

  // The focused column, in this window (pane-focus.ts): a pane, or (none, or one that closed) the thread. Taken from
  // the thread as it's first shown here; then only this window's own moves it, never another device's.
  const local = useLocalFocus(machine.id, withWaking(machine.id, thread), columns)
  const focused = panes.find((p) => p.id === local)?.id

  // The pane in front of the stack, by thread, kept in this window (in either layout, for when it's stacked).
  const [fronts, setFronts] = useLocalState<Record<string, string>>('pane.front', {})
  const front = frontOf(ids, fronts[threadKey], focused)
  const bringForward = (id: string) => setFronts((all) => all[threadKey] === id ? all : { ...all, [threadKey]: id })
  // A pane comes to the front as it gets the focus, here or from anywhere (pane.focus), and as it opens.
  useLayoutEffect(() => { if (focused) bringForward(focused) }, [focused])
  const known = useRef(ids)
  useLayoutEffect(() => {
    const opened = ids.filter((id) => !known.current.includes(id)).at(-1)
    known.current = ids
    if (opened) bringForward(opened)
  }, [ids.join()])
  // A column maximized over the rest (see maximized.ts), remembered for this thread; forgotten once it doesn't hold
  // (its pane closed, another opened). Wide only: on a phone each column is the screen's already.
  const stored = maximizedStore.use()
  const remembered = maximizedColumn(stored, threadKey, ids)
  const maximized = narrow ? undefined : remembered
  const threadMaximized = maximized === THREAD_COLUMN
  const maximizedRef = useRef(maximized)
  maximizedRef.current = maximized
  const restore = () => maximizedStore.set((all) => withoutMaximized(all, threadKey))
  useEffect(() => { if (stored[threadKey] && !remembered) restore() }, [stored, threadKey, remembered])
  // What this window draws beside the thread, told its machine as it settles (window-lease.ts): acts in a pane go to
  // the window the user is in.
  useEffect(() => {
    showsThread(machine.id, { thread: thread.id, drawn: ids.filter((id) => !isWaking(id)), visible: () => ids.filter((id) => !isWaking(id) && paneShown(id)) })
  }, [threadKey, ids.join(), front, maximized, focused])
  useEffect(() => () => showsThread(machine.id, undefined), [machine.id])
  // Esc restores it, unless something in the column took it (the prompt's, leaving it for the transcript) (an editor's search, a terminal) or it's pressed in a dialog.
  useEffect(() => {
    if (!maximized) return
    const onKey = (event: KeyboardEvent) => {
      const at = event.target instanceof Element ? event.target : null
      if (!restoresOn(event, at === document.body || Boolean(at?.closest('.app__main')))) return
      event.preventDefault()
      restore()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [maximized])
  const maximize = (column: string) => void dispatch('pane.maximize', { column }, { source: 'panes' })
  // One at the back the focus is going to (see focus.ts) comes to the front first, so it can take it; one under a
  // maximized column, the layout restored.
  useEffect(() => {
    const el = row.current
    const bring = (event: Event) => {
      const id = (event.target as HTMLElement).dataset.column
      if (!id) return
      flushSync(() => {
        if (maximizedRef.current && id !== maximizedRef.current) restore()
        if (id !== THREAD_COLUMN) bringForward(id)
      })
    }
    el?.addEventListener(BRING_FORWARD, bring)
    return () => el?.removeEventListener(BRING_FORWARD, bring)
  }, [panes.length > 0])
  const columnOf = (id: string | undefined) => row.current?.querySelector<HTMLElement>(`[data-column="${id ?? 'thread'}"]`)
  // Brought into view as it gets the focus, and as it moves: just far enough to show it whole (beside the thread kept
  // in view, see column-view.ts; the thread itself is in view already, and the panes stay as they are).
  const bringIntoView = (id: string | undefined) => {
    const column = columnOf(id)
    if (column) bringColumnIntoView(column, scrollBehavior())
  }
  const rememberScroll = useRowScrollMemory(row, { threadKey, rowWidth, portrait, stacked, focused, ids: columns, kept, onRestore: setScrolled, bringIntoView })
  // Opened with a pane focused, that pane takes the keyboard (the thread's prompt does otherwise, see composer-view.tsx).
  useEffect(() => {
    if (!focused) return
    const column = columnOf(focused)
    if (autoFocusOnOpen(column)) focusRegion(column, { visible: false })
  }, [])

  const focus = (pane?: string) => {
    // The pane the user last worked in, kept in this window for their next message (pane-target.ts).
    if (pane) noteEngaged({ machine: machine.id, thread: thread.id }, pane)
    if (pane === focused) return
    // Asleep, its machine isn't told: where this window is is its own to know.
    if (!isLive(machine, thread)) return noteLocalFocus({ machine: machine.id, thread: thread.id }, pane)
    void dispatch('pane.focus', { thread: thread.id, ...(pane ? { pane } : {}) }, { machine: machine.id, source: 'panes' })
  }
  // A click on a column's own parts that leaves the focus outside it, or on its title (which a click focuses): the
  // focus goes to what's used there, the editor's text or the page, as the keyboard takes it there. Shown as a click's
  // would be, unless the click came from the keyboard (⏎ on the title).
  const takeFocus = (event: React.MouseEvent<HTMLElement>) => {
    // A click in what the column portals out (its menu) isn't on the column: the menu keeps the focus.
    if (!event.currentTarget.contains(event.target as Node)) return
    const at = document.activeElement
    if (!event.currentTarget.contains(at) || at?.matches('.panes__label')) focusRegion(event.currentTarget, { visible: event.detail === 0 })
  }
  // Its edits not yet saved asked about first (unsaved-files.tsx).
  const close = async (pane: Pane) => {
    if (!await leaveUnsaved(unsavedInPane(machine.id, thread.id, pane.id))) return
    setFailed(undefined)
    await dispatch('pane.close', { thread: thread.id, pane: pane.id }, { machine: machine.id, source: 'panes' }).catch((error: Error) => {
      console.error(`Closing pane ${pane.id}`, error)
      setFailed({ column: pane.id, message: `Couldn't close it: ${error.message}` })
    })
  }
  // A pane moved to `to` among those shown, from the strip: shown there at once, while the thread is told. Its place
  // among all the thread's panes is before the one shown there now (one of a kind not drawn here keeps its own).
  const move = (id: string, to: number) => {
    setFailed(undefined)
    const change = moveColumn(threadKey, columns, id, to)
    if (!change) return
    const at = placeAmong((thread.panes ?? []).map((pane) => pane.id), ids, id, change.to)
    setAsked({ thread: threadKey, order: change.panes })
    dispatch('pane.move', { thread: thread.id, pane: id, to: at }, { machine: machine.id, source: 'strip' }).catch((error: Error) => {
      change.undo()
      console.error(`Moving pane ${id}`, error)
      setAsked(undefined)
      setFailed({ column: id, message: `Couldn't move it: ${error.message}` })
    })
  }

  // How much of each column is in view, and on which side the rest are: for the strip (see columnVisibility).
  const visibility = columnVisibility({ mode, keys: columns, widths: inOrder(widths), scrolled, rowWidth, front, maximized })

  // The columns stay in the page in the order they opened, and are laid out in the thread's (`order`): a pane moved
  // keeps what moving it in the page would lose (the focus, a framed page).
  const placed = useRef<string[]>([])
  placed.current = [...placed.current.filter((id) => ids.includes(id)), ...ids.filter((id) => !placed.current.includes(id))]
  // A column, its placeholder while maximized, and its handle.
  const orderOf = (index: number, part: 0 | 1 | 2 = 0) => 3 * position(index) + part
  const tailOrder = 3 * columns.length
  const gap = (index: number) => !narrow && (
    <div className={`panes__gap ${index === 0 ? 'panes__gap--thread' : ''} ${(position(index) < panes.length || mode === 'mat') ? 'is-between' : ''}`} style={{ order: orderOf(index, 2), ...(kept && index === 0 ? { left: widths[0] } : {}) }}
      onPointerDown={drag(index)} onDoubleClick={() => reset(index)} role="separator" aria-orientation="vertical"
      aria-label={`${index === 0 ? 'Thread' : title(panes[index - 1]!)} width`} title="Drag to resize, double-click to reset" />
  )
  // On a phone, a swipe that settles on a column gives it the focus.
  const phone = usePhoneRow(row, { narrow, ids: columns, rowWidth, onSettle: (index) => focus(columns[index] === THREAD_COLUMN ? undefined : columns[index]) })
  const onScroll = () => {
    const el = row.current
    if (!el) return
    phone.scrolled()
    setScrolled(el.scrollLeft)
    rememberScroll()
  }
  // A tab in the strip: brings its column into view and gives it the focus.
  const show = (pane?: Pane) => {
    const column = columnOf(pane?.id)
    bringIntoView(pane?.id)
    focus(pane?.id)
    if (column) focusRegion(column, { visible: false })
  }
  const [marks, setMarks] = useState<Record<string, TabMarks>>({})
  const marksFor = useRef(new Map<string, SetTabMark>())
  const setMarkFor = (id: string) => {
    let set = marksFor.current.get(id)
    if (!set) marksFor.current.set(id, set = ((mark, value) => setMarks((all) => ({ ...all, [id]: { ...all[id], [mark]: value } }))) as SetTabMark)
    return set
  }
  // The thread's own tab, then each pane's, drawn as its kind says (its glyph, and whether its title is a file's name).
  const tabs = inOrder<StripTab>([
    { id: undefined, label: 'Thread', kind: { icon: ChatTextIcon }, pane: undefined, width: widths[0]!, ...visibility[position(0)]!,
      ...(failed?.column === THREAD_COLUMN ? { failed: failed.message } : {}) },
    ...panes.map((pane, i) => ({
      id: pane.id, label: title(pane), kind: paneKind(registry, pane.kind, where), pane, note: marks[pane.id]?.note, glyph: marks[pane.id]?.glyph, unsaved: marks[pane.id]?.unsaved, width: widths[i + 1]!, ...visibility[position(i + 1)]!,
      ...(failed?.column === pane.id ? { failed: failed.message } : problems[i] ? { failed: problems[i] } : {}),
    })),
  ])
  // What a pane stands for, put in the thread's composer from its header: the thread shown (a maximized pane restored),
  // its composer given the keyboard.
  const mentionOf = (pane: Pane) => {
    const said = marks[pane.id]?.mention
    if (!said) return undefined
    const made = paneMentionRef(said, thread.cwd)
    if (!made) return undefined
    const name = said.title ?? title(pane)
    if ('problem' in made) return { title: name, problem: made.problem }
    return {
      title: name,
      add() {
        if (maximizedRef.current) restore()
        show(undefined)
        insertInComposer({ machine: machine.id, thread: thread.id }, made.ref)
      },
    }
  }
  // The tab raised: the focused column's; stacked, the one in front once a pane opening covers the focused one.
  const current = stacked && focused && focused !== front ? front : focused

  return (
    <div className={`sheet ${panes.length ? 'has-panes' : ''}`}>
      {panes.length > 0 && <PaneStrip tabs={tabs} current={current} stacked={stacked} kept={kept} narrow={narrow} thumb={phone.thumb} onMaximize={narrow ? undefined : maximize} onShow={show} onClose={close}
        scroll={{ row, scrolled, rowWidth, maxScroll: rowLength(widths) + tail - rowWidth }}
        {...(has(machine, 'pane-move') ? { onMove: (id: string, to: number) => { flushSync(() => move(id, to)); show(panes.find((p) => p.id === id)) } } : {})} />}
      {/* Stacked, a grid: the thread, its handle, the panes on top of each other, the room at the end. */}
      {/* Kept in view, the thread and its handle stand still at the start (sticky) and the panes pass under them: one
          brought into view shows beside them (column-view.ts). */}
      <div className={`panes ${narrow ? 'panes--narrow' : ''} ${stacked ? 'panes--stack' : ''} ${kept ? 'panes--keep' : ''} ${kept && scrolled > 0 ? 'is-scrolled' : ''} ${maximized ? 'has-maximized' : ''}`}
        ref={setRow} onScroll={onScroll}
        style={stacked ? { gridTemplateColumns: `${threadWidth}px ${GAP}px ${stackWidth}px ${GAP}px` } : undefined}>
        {/* Focus moving into a column (a click, a key) makes it the focused one: the app and the keyboard agree. */}
        <div data-column={THREAD_COLUMN} tabIndex={-1} className={`panes__column panes__column--thread ${panes.length && columns.at(-1) === THREAD_COLUMN ? 'is-last' : ''} ${threadMaximized ? 'is-maximized' : maximized ? 'is-covered' : ''}`}
          inert={Boolean(maximized) && !threadMaximized} style={{ order: orderOf(0), width: threadMaximized ? undefined : widths[0] }}
          onPointerDownCapture={() => focus(undefined)} onFocusCapture={() => focus(undefined)}>{main}</div>
        {/* Scrolled, its place in the row is kept while it's over the rest, so they stay where they were. */}
        {!stacked && threadMaximized && <div className="panes__kept" style={{ width: widths[0], order: orderOf(0, 1) }} aria-hidden />}
        {/* The gap after each column is its handle: drag it to make that one wider or narrower. */}
        {gap(0)}
        {placed.current.map((id) => {
          const index = ids.indexOf(id)
          const pane = panes[index]!
          return (
          <Fragment key={pane.id}>
          <Inspected info={() => paneInfo(registry, pane, title(pane), where)}>
          <PaneColumn pane={pane} title={title(pane)} focused={pane.id === focused} width={widthOf(pane)} order={orderOf(index + 1)} last={!stacked && columns.at(-1) === pane.id}
            behind={stacked && pane.id !== front && pane.id !== maximized} maximized={maximized === undefined ? undefined : pane.id === maximized}
            unsaved={Boolean(marks[pane.id]?.unsaved)} onFocus={() => focus(pane.id)} onClick={takeFocus} onClose={() => void close(pane)} {...(narrow ? {} : { onMaximize: () => maximize(pane.id) })} mention={mentionOf(pane)}
            view={isView(pane) ? { view: pane.kind, machine: machine.id, thread } : undefined}>
            <TabMark.Provider value={setMarkFor(pane.id)}><PaneBody machine={machine} thread={thread} pane={pane} /></TabMark.Provider>
          </PaneColumn>
          </Inspected>
          {/* Scrolled, its place in the row is kept while it's over the rest, so they stay where they were. */}
          {!stacked && pane.id === maximized && <div className="panes__kept" style={{ width: widthOf(pane), order: orderOf(index + 1, 1) }} aria-hidden />}
          {!stacked && gap(index + 1)}
          </Fragment>
          )
        })}
        {stacked && <div className="panes__end" aria-hidden />}
        {/* Past the last column, what the columns leave of the row: the mat, where it's room for one (with no pane open,
            where one would open; past the panes, bare); else a little room, so the last handle isn't at the edge. */}
        {tailKind === 'mat' || tailKind === 'bare-mat' ? (
          <>
            <PaneMat machine={machine} thread={thread} width={tail - MAT_END} order={tailOrder} bare={tailKind === 'bare-mat'} onHide={hideMat} />
            <div className="panes__mat-end" style={{ order: tailOrder + 1 }} aria-hidden />
          </>
        ) : tailKind === 'tail' ? (
          <div className="panes__tail" style={{ width: tail, order: tailOrder }} aria-hidden />
        ) : null}
      </div>
      {matHidden && <MatHidden failed={matHidden.failed} onUndo={showMat} onDone={() => setMatHidden(undefined)} />}
    </div>
  )
}

/**
 * Each column's width in px, from the widths kept (`saved`, by `keys`: the thread's, then each pane's; factors of the
 * window's width), and the dragging of the handle after each. Until it's dragged, a column takes its default: the
 * thread beside its panes (or the mat) and each pane sideDefault, unless its kind says otherwise (`own`, see
 * paneDefault); the thread alone, the whole row (its `lastWidth` once dragged so). Nothing fills the rest: what the
 * columns leave of the row is the room past the last (the tail, the mat's: see restMat). With the thread kept in view
 * (`kept`), default panes fit beside it while dragged panes can still grow up to the row's width (see keptWidths). Stacked, the thread's is the only one: its
 * panes' column takes the rest. On a phone each is a card (phoneWidths).
 *
 * A drag is shown as it goes and handed to `save` as it ends (a factor of the window's width; none: the default
 * again), shown so until `saved` has it (or saving fails). `scope` names the thread: a drag shows only on its own.
 */
/**
 * Whether the row is holding slack past the last column so it never shrinks under a dragged handle:
 * - `idle`: no slack held.
 * - `dragging`: a handle in `scope` is being dragged; `held` is the longest row length seen so far.
 * - `settling`: the drag ended and the row is easing back to its end; only the matching `token` releases the slack.
 */
type HoldState =
  | { phase: 'idle' }
  | { phase: 'dragging'; scope: string; held: number }
  | { phase: 'settling'; scope: string; held: number; token: number }

function useColumnWidths(row: RefObject<HTMLDivElement | null>, { scope, keys, saved, own, layout, keepThread, portrait, narrow, matOn, save }: {
  scope: string; keys: string[]; saved: SavedWidth[]; layout: PaneLayout | undefined; keepThread: boolean; portrait: boolean; narrow: boolean; matOn: boolean
  /** Each pane's kind's own default width (`PaneKind.defaultWidth`), if it says. */
  own: (DefaultWidth | undefined)[]
  save: (index: number, last: boolean, width: number | undefined) => Promise<unknown>
}) {
  const [rowWidth, setRowWidth] = useState(0)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const hasPanes = keys.length > 1
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    // What's inside its padding (wide, the room at its start), which the columns and their handles share; and the
    // window's width, which the widths the thread keeps are factors of. The window resizing resizes the row: both are
    // read as it does.
    const measure = () => {
      const style = getComputedStyle(el)
      setRowWidth(el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0))
      setWindowWidth(window.innerWidth)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [hasPanes])

  // The width being dragged, or dragged and on its way to the thread: by column, and whether it's the thread's alone.
  const [draft, setDraft] = useState<{ scope: string; column: string; last: boolean; width: number | undefined }>()
  // While a column is dragged, the row never gets shorter (see tailWidth): the room past the end holds what it's lost
  // since it was longest, until the drag ends and the row eases back to its end.
  const [holding, setHolding] = useState<string>()
  const hold = useRef<HoldState>({ phase: 'idle' })
  const settleToken = useRef(0)
  const live = draft?.scope === scope ? draft : undefined
  const savedOf = (index: number): SavedWidth => {
    const column = saved[index] ?? {}
    return live && keys[index] === live.column ? { ...column, [live.last ? 'lastWidth' : 'width']: live.width } : column
  }
  // Once the thread has it (or the column's gone, or another thread is shown), what the thread keeps again.
  const served = live && saved[keys.indexOf(live.column)]
  const arrived = served && served[live.last ? 'lastWidth' : 'width'] === live.width
  useEffect(() => {
    if (draft && hold.current.phase !== 'dragging' && (!live || !keys.includes(live.column) || arrived)) setDraft(undefined)
  }, [draft, live, arrived, keys.join()])

  // The room the columns' defaults reckon with, and each one's default: a pane's kind may say its own, and one that
  // says something that isn't a width takes the usual one, saying why on its tab.
  const mode = rowMode({ narrow, hasPanes, layout, keepThread, matOn, rowWidth })
  const room = roomOf(rowWidth)
  const problems: (string | undefined)[] = []
  const paneDefaults = own.map((width, i) => {
    // Not measured yet: nothing to work it out from.
    if (!rowWidth) return sideDefault(room)
    try {
      return paneDefault(room, width)
    } catch (error) {
      problems[i] = `Its kind's default width failed: ${(error as Error).message}`
      reportOnce(keys[i + 1]!, problems[i]!, error)
      return sideDefault(room)
    }
  })
  const stacked = mode === 'stack'
  const kept = mode === 'kept'
  const alone = mode === 'alone'
  const defaults = [alone ? wholeOf(rowWidth) : sideDefault(room), ...paneDefaults]
  /** The widths shown with each column kept at `px` (none: its default). */
  const widthsFor = (px: (number | undefined)[]) => columnWidths(mode, rowWidth, px, defaults, portrait)
  // The thread's own width alone is kept apart (`lastWidth`).
  const keyOf = (index: number) => index === 0 && alone ? 'lastWidth' as const : 'width' as const
  const px = keys.map((_, i) => keptPx(savedOf(i)[keyOf(i)], windowWidth))
  const widths = widthsFor(px)
  const [threadWidth, stackWidth] = stacked ? [widths[0]!, widths[1] ?? 0] : [widths[0]!, 0]

  const length = rowLength(widths)
  const holds = holding === scope && mode !== 'stack' && mode !== 'narrow'
  const heldLength = holds && hold.current.phase !== 'idle' && hold.current.scope === scope ? hold.current.held : undefined
  const tail = tailWidth(rowWidth, length, heldLength)
  useLayoutEffect(() => {
    if (holds && hold.current.phase !== 'idle' && hold.current.scope === scope) {
      hold.current.held = Math.max(hold.current.held, length)
    }
  })
  // What's shown, for a drag to see what its last step did; and the room past the end held for it (see settle).
  const shown = useRef(widths)
  shown.current = widths
  const slack = useRef(0)
  slack.current = tail - tailWidth(rowWidth, length, undefined)

  // Kept with the thread, a factor of the window's width; shown so meanwhile. Saving failed, what the thread keeps again.
  const keep = (index: number, width: number | undefined) => {
    const next = { scope, column: keys[index]!, last: keyOf(index) === 'lastWidth', width }
    setDraft(next)
    // `save` says what went wrong itself (on the column's tab): here, only what's shown goes back.
    save(index, next.last, width).catch(() => setDraft((now) => now === next ? undefined : now))
  }
  // The gap after a column resizes it (`index`), kept for next time as a factor of the window's width; let go about
  // where it starts (its default), it takes that again. Shown as it's dragged, kept once it's let go. A double click
  // puts any back as it was.
  //
  // The handle stays under the pointer: a column that scrolls with the row (all but the thread kept in view) is as wide
  // as the pointer's way along the row says, the row's scroll counted in. Dragged to the edge of what's in view (or
  // past it), the row scrolls on, as it does selecting text, the column growing (or shrinking) with it: its far side
  // goes out of view and the handle stays put under the pointer, in one drag however far. The row never gets shorter
  // meanwhile (see tailWidth), so its scroll never gives way under the handle.
  const drag = (index: number) => (event: React.PointerEvent<HTMLElement>) => {
    const el = row.current
    if (event.button !== 0 || !el) return
    const handle = event.currentTarget
    const pointerId = event.pointerId
    const startX = event.clientX
    const start = widths[index]!
    // Where it starts: as it's shown with no width of its own.
    const unset = widthsFor(px.map((width, i) => i === index ? undefined : width))[index]!
    const column = keys[index]!
    const key = keyOf(index)
    const follows = !stacked && !narrow && !(kept && index === 0)
    const startScroll = el.scrollLeft
    // The part of the row that scrolls: beside the thread kept in view (its handle stands still), else all of it.
    const box = el.getBoundingClientRect()
    const left = kept ? el.querySelector('.panes__gap--thread')?.getBoundingClientRect().right ?? box.left : box.left
    let x = startX
    let scroll = startScroll
    let width: number | undefined = savedOf(index)[key]
    let moved = false
    // The width for the pointer where it is and the row scrolled `to`: snapping to where it starts, unless the row's
    // scrolling on (it'd stop it there).
    const widthAt = (to: number, snap: boolean) => {
      const dragged = draggedWidth(start + x - startX + (follows ? to - startScroll : 0), rowWidth, snap ? unset : undefined)
      return dragged === undefined ? undefined : windowFactor(dragged, windowWidth)
    }
    const show = (next: number | undefined) => {
      if (moved && next === width) return
      width = next
      moved = true
      setDraft({ scope, column, last: key === 'lastWidth', width })
    }
    // A frame of scrolling on, while the pointer's at the edge: the column a step wider (or narrower) and the row
    // scrolled by as much, drawn together. Once the column goes no further, it waits for the pointer to move.
    const edge = () => edgeScroll(x, startX, left, box.right)
    const scrollingOn = frameLoop(() => {
      const by = edge()
      if (!by) return false
      const before = shown.current[index]
      flushSync(() => show(widthAt(scroll + by, false)))
      if (shown.current[index] === before) { flushSync(() => show(widthAt(scroll, false))); return false }
      el.scrollLeft = scroll + by
      const asked = scroll + by
      scroll = el.scrollLeft
      if (scroll !== asked) flushSync(() => show(widthAt(scroll, false)))
      return true
    })
    const move = (e: PointerEvent) => {
      x = e.clientX
      if (follows && edge()) scrollingOn.start()
      show(widthAt(scroll, !scrollingOn.running()))
    }
    // Scrolled meanwhile (a wheel, a trackpad): the handle still under the pointer.
    const scrolled = () => {
      if (el.scrollLeft === scroll) return
      scroll = el.scrollLeft
      if (follows) show(widthAt(scroll, !scrollingOn.running()))
    }
    const root = document.documentElement
    const up = () => {
      try { if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture?.(pointerId) } catch { /* synthetic events */ }
      root.classList.remove('is-resizing-columns')
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      el.removeEventListener('scroll', scrolled)
      scrollingOn.stop()
      const prevHeld = hold.current.phase !== 'idle' && hold.current.scope === scope ? hold.current.held : length
      const token = ++settleToken.current
      hold.current = { phase: 'settling', scope, held: prevHeld, token }
      // Drawn before the row settles, which measures it: let go within SNAP of where it starts, it does again.
      if (moved) flushSync(() => { show(widthAt(scroll, true)); keep(index, width) })
      settle(token)
    }
    // Let go, the room held past the end goes; in view, the row eases back to its end first.
    const settle = (token: number) => {
      const to = settledScroll(el.scrollLeft, el.scrollWidth, el.clientWidth, Math.max(0, slack.current))
      const done = () => {
        if (hold.current.phase !== 'settling' || hold.current.token !== token) return
        hold.current = { phase: 'idle' }
        setHolding((now) => now === scope ? undefined : now)
      }
      if (to >= el.scrollLeft - 0.5) return done()
      el.addEventListener('scrollend', done, { once: true })
      // Should the easing not end (taken over, or never begun), the room goes anyway.
      setTimeout(done, 1000)
      el.scrollTo({ left: to, behavior: scrollBehavior() })
    }
    // Pressed again as the row eases back from the last: it stops where it is, holding the room it has still.
    const continuing = hold.current.phase !== 'idle' && hold.current.scope === scope
    if (continuing) el.scrollTo({ left: el.scrollLeft, behavior: 'instant' })
    hold.current = { phase: 'dragging', scope, held: continuing && hold.current.phase !== 'idle' ? hold.current.held : length }
    setHolding(scope)
    root.classList.add('is-resizing-columns')
    try { handle.setPointerCapture?.(pointerId) } catch { /* synthetic events */ }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    el.addEventListener('scroll', scrolled, { passive: true })
    event.preventDefault()
    event.stopPropagation()
  }
  const reset = (index: number) => keep(index, undefined)
  return { mode, rowWidth, widths, tail, threadWidth, stackWidth, drag, reset, problems }
}

/**
 * `step` run a frame at a time once started, for as long as it says to go on; stopped, or once it doesn't, it waits
 * to be started again.
 */
function frameLoop(step: () => boolean) {
  let frame = 0
  const tick = () => {
    frame = 0
    if (step()) frame = requestAnimationFrame(tick)
  }
  return {
    running: () => frame !== 0,
    start() { if (!frame) frame = requestAnimationFrame(tick) },
    stop() { cancelAnimationFrame(frame); frame = 0 },
  }
}

/** A kind's default width that failed, said once (by pane and what it said): it's worked out each time the row draws. */
const reported = new Set<string>()
function reportOnce(pane: string, message: string, error: unknown) {
  const key = `${pane}\u0000${message}`
  if (reported.has(key)) return
  reported.add(key)
  console.error(`Pane ${pane}: ${message}`, error)
}

/**
 * What a pane shows on its tab in the strip: a note after its title (Changes: +3 −1), a glyph in place of its kind's (a
 * spinner); and what it stands for as a mention, for its header's Add to message.
 */
type TabMarks = { note?: ReactNode; glyph?: ReactNode; mention?: PaneMention; unsaved?: boolean }
type SetTabMark = <K extends keyof TabMarks>(mark: K, value: TabMarks[K]) => void
const TabMark = createContext<SetTabMark | null>(null)

/** Shown on the pane's tab in the strip, after its title, until `key` changes or the pane goes. */
export function useTabNote(note: ReactNode, key: string) {
  const set = useContext(TabMark)
  useEffect(() => { set?.('note', note ?? undefined); return () => set?.('note', undefined) }, [key])
}

/**
 * Shown on the pane's tab in the strip in place of its kind's glyph (14px: a `Glyph`, a spinner while it loads), until
 * `key` changes or the pane goes; none (null) for its kind's own.
 */
export function useTabGlyph(glyph: ReactNode, key: string) {
  const set = useContext(TabMark)
  useEffect(() => { set?.('glyph', glyph ?? undefined); return () => set?.('glyph', undefined) }, [key])
}

/** The pane's tab says it has edits not yet saved (a dot by its title), while `unsaved` holds and the pane is there. */
export function useTabUnsaved(unsaved: boolean) {
  const set = useContext(TabMark)
  useEffect(() => { set?.('unsaved', unsaved || undefined); return () => set?.('unsaved', undefined) }, [unsaved])
}

/**
 * What a pane shows, as a mention: of `kind` (`'pr'`, or the Mentions extension's own `'file'`, `'folder'`,
 * `'thread'`), named `id`, written as `@` writes it (`mentionRef`). `title`: what it is, in a few words, for the button.
 */
export type PaneMention = { kind: string; id: string; title?: string }

/**
 * The pane stands for `mention` (none: for nothing, now): its header shows Add to message, which puts the mention in the
 * thread's composer where the caret was, and gives it the keyboard. Kept until the mention changes or the pane goes.
 * A file or folder is mentioned by its path in the thread's folder: one outside it, as `@` offers none, has no button.
 */
export function usePaneMention(mention: PaneMention | undefined) {
  const set = useContext(TabMark)
  const key = mention ? JSON.stringify([mention.kind, mention.id, mention.title]) : ''
  useEffect(() => {
    if (!mention) return
    const made = paneMentionRef(mention, '')
    if (made && 'problem' in made) console.error(`A pane's mention (${mention.kind}): ${made.problem}`)
    set?.('mention', mention)
    return () => set?.('mention', undefined)
  }, [key])
}

/**
 * How a pane's mention is written in the composer of a thread in `cwd`: a file or folder by its path there (one outside
 * it names nothing a mention can: none), or why it can't be (an id no mention holds).
 */
export function paneMentionRef(mention: PaneMention, cwd: string): { ref: string } | { problem: string } | undefined {
  const { kind } = mention
  let { id } = mention
  if ((kind === 'file' || kind === 'folder') && id.startsWith('/')) {
    const root = cwd.replace(/\/+$/, '')
    if (!id.startsWith(`${root}/`)) return undefined
    id = id.slice(root.length + 1)
  }
  try { return { ref: mentionRef(kind, id) } } catch (error) { return { problem: (error as Error).message } }
}

export { PaneAction, PaneButton, PaneHeader, PaneItem, PaneNote, PaneTabs, PaneToolbar } from './pane-header.tsx'

/** What a pane says in place of what it shows: Loading…, nothing here, or what went wrong. Centred in the pane. */
export const PaneMessage = ({ children }: { children: ReactNode }) => <div className="pane-empty superego-selectable">{children}</div>

/**
 * Marks a pane's head `data-scrolled` while what's right under it is scrolled up beneath it, for its shadow: the tab
 * (its `PaneHeader` in it), or a bar a pane kind draws of its own under it. Whatever scrolls in a pane is the pane kind's own
 * (an editor, a list, a terminal), so it listens for scroll events on the way down (they don't bubble) and minds only a
 * scroller whose top meets the bottom of one of those: one further down (a code block, a file's sideways scroll) has
 * something between. Reads layout only when a scroll has already laid out, and only touches an attribute React doesn't
 * own (the tab's class changes with the focus).
 */
function useScrolledUnder(column: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = column.current
    if (!el) return
    const onScroll = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      const top = target.getBoundingClientRect().top
      const head = [...el.querySelectorAll(':scope > .panes__tab, :scope > .panes__body .pane-bar')]
        .find((bar) => Math.abs(bar.getBoundingClientRect().bottom - top) <= 1)
      head?.toggleAttribute('data-scrolled', target.scrollTop > 0)
    }
    el.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => el.removeEventListener('scroll', onScroll, { capture: true })
  }, [column])
}

function PaneColumn({ pane, title, focused, width, order, last, behind, maximized, unsaved, onFocus, onClick, onClose, onMaximize, mention, view, children }: {
  pane: Pane; title: string; focused: boolean; width: number; behind: boolean
  /** Whether it has edits not yet saved: a dot by its title. */
  unsaved: boolean
  /** Its place in the row (CSS `order`), and whether it's the last one scrolled. */
  order: number; last: boolean
  /** Whether it's the one maximized, while one is (undefined: none is). */
  maximized: boolean | undefined
  onFocus(): void; onClick(event: React.MouseEvent<HTMLElement>): void; onClose(): void
  /** Maximize it, or restore it (wide only). */
  onMaximize?: () => void
  /** What it stands for as a mention (usePaneMention), and putting it in the thread's composer; or why it can't be. */
  mention?: { title: string; add?: () => void; problem?: string }
  /** The view it shows, if it's one: what its menu moves elsewhere (see PaneMoveTo). */
  view?: { view: string; machine: string; thread: ThreadInfo }
  children: ReactNode
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const column = useRef<HTMLDivElement>(null)
  useScrolledUnder(column)
  // Holding the focus itself, it passes it on to what its pane marks `data-focus` (or an editor's text) once drawn.
  useEffect(() => column.current ? passFocusOn(column.current) : undefined, [])
  // Short of room, its header gives way (pane-header.tsx): what its kind put there, then its @ and maximize, to its ···.
  const [overflow] = useState(() => new Overflow({ name: `${pane.kind}'s header` }))
  useLayoutEffect(() => overflow.dirty(), [overflow, title])
  const keys = useShortcut('pane.maximize')
  const closeKeys = useShortcut('pane.closeFocused')
  const label = maximized ? 'Restore' : 'Maximize'
  // At the back of a stack, or under a maximized pane, it's kept (its page, its place in a file), out of sight and out
  // of reach.
  const covered = maximized === false
  // Its ···: what's gone from its header; for a view that has somewhere to go, always, with moving it and what its
  // buttons do (its Maximize there, so not a row of its own once gone).
  const more = (extra?: ReactNode) => <OverflowMenu className="panes__more" buttonClassName={`view-menu__button ${extra ? '' : 'panes__more-button'}`} popupClassName={extra ? 'view-menu pane-menu' : ''} label={`${title}: more`} size={16} extra={extra} />
  return (
    <OverflowProvider value={overflow}>
    <div ref={column} data-column={pane.id} tabIndex={-1} className={`panes__column ${behind ? 'is-behind' : ''} ${last ? 'is-last' : ''} ${maximized ? 'is-maximized' : covered ? 'is-covered' : ''}`}
      inert={behind || covered} style={maximized ? { order } : { width, order }} onPointerDownCapture={onFocus} onFocusCapture={onFocus} onClick={onClick}>
      {/* A double-click anywhere on its header maximizes it, but on what's there to press or type in (its tools, @, ×). */}
      <div ref={overflow.setBar} className={`panes__tab overflow-bar ${focused ? 'is-active' : ''}`}
        onDoubleClick={onMaximize && ((event) => { if (!pressable(event.target, event.currentTarget)) onMaximize() })}>
        {/* Its words in a box of their own: a button doesn't say how far they're cut short (its scrollWidth), a box does. */}
        <button className="panes__label" title={title}><span className="panes__label-text" data-keep={PANE_TITLE_KEPT}>{title}</span>{unsaved && <UnsavedDot />}</button>
        <span className="panes__tools" ref={setSlot} />
        <span className="panes__fill" data-keep="0" />
        {view
          ? <PaneMoveTo {...view} pane={pane.id} menu={(moveTo) => moveTo === undefined ? more() : more(<>
              {onMaximize && <Menu.Item data-maximize hint={keys} onClick={onMaximize}>{label}</Menu.Item>}
              {moveTo}
              <Menu.Separator />
              <Menu.Item data-close hint={closeKeys} onClick={onClose}>Close</Menu.Item>
            </>)} />
          : more()}
        {mention && (
          <PaneItem label="Add to message" icon={AtIcon} priority={PANE_PRIORITY.mention}>
            <AddToMessage title={mention.title} {...(mention.add ? { onAdd: mention.add } : {})} {...(mention.problem ? { problem: mention.problem } : {})} />
          </PaneItem>
        )}
        {onMaximize && <MaximizeButton label={label} title={title} keys={keys} maximized={Boolean(maximized)} inMenu={Boolean(view)} onMaximize={onMaximize} />}
        <Tooltip content="Close" keys={closeKeys} side="bottom">
          <button className="panes__close" aria-label={`Close ${title}`} onClick={onClose}><XIcon size={12} aria-hidden /></button>
        </Tooltip>
      </div>
      <div className="panes__body"><HeaderSlot.Provider value={{ at: slot, title }}>{children}</HeaderSlot.Provider></div>
    </div>
    </OverflowProvider>
  )
}

/** A pane's maximize (or restore): one of its header's items, the last to go but its close. */
function MaximizeButton({ label, title, keys, maximized, inMenu, onMaximize }: {
  label: string; title: string; keys: string | undefined; maximized: boolean
  /** Its pane's ··· has it already: no row of its own there once it's gone. */
  inMenu: boolean
  onMaximize(): void
}) {
  const Glyph = maximized ? CornersInIcon : CornersOutIcon
  const ref = useOverflowItem('maximize', { priority: PANE_PRIORITY.maximize, ...(inMenu ? {} : { row: <OverflowRow icon={Glyph}>{label}</OverflowRow>, hint: keys }) })
  return (
    <Tooltip content={label} keys={keys} side="bottom">
      <button ref={ref} className="panes__maximize" aria-label={`${label} ${title}`} onClick={onMaximize}>
        <Glyph size={13} aria-hidden />
      </button>
    </Tooltip>
  )
}

/**
 * A pane's Add to message: its mention put in the thread's composer. For one no mention holds, dimmed (not disabled,
 * which shows no tooltip on some platforms), and a click says why.
 */
function AddToMessage({ title, onAdd, problem }: { title: string; onAdd?: () => void; problem?: string }) {
  if (!onAdd) {
    const why = problem ? `Can't add it to the message: ${problem}` : "Can't add it to the message"
    return (
      <Popover side="bottom" align="end" className="panes__mention-problem superego-selectable"
        trigger={<button type="button" className="panes__mention" aria-label={`Add ${title} to message`} aria-disabled title={why} onClick={(event) => event.stopPropagation()}><AtIcon size={14} aria-hidden /></button>}>
        {why}
      </Popover>
    )
  }
  return (
    <Tooltip content="Add to message" side="bottom">
      <button type="button" className="panes__mention" aria-label={`Add ${title} to message`}
        onClick={(event) => { event.stopPropagation(); onAdd() }}>
        <AtIcon size={14} aria-hidden />
      </button>
    </Tooltip>
  )
}

export function PaneBody({ machine, thread, pane }: PaneProps) {
  const registry = useRegistry()
  const kind = paneKind(registry, pane.kind, { machine: machine.id, thread })
  const waking = useWaking(machine.id, thread.id).find((w) => (w.open ?? w.id) === pane.id)
  if (waking && !waking.open) return <PaneAsleep machine={machine} waking={waking} />
  if (!kind) return <MissingPane machine={machine} thread={thread} kind={pane.kind} />
  // Its machine at rest, nothing answers a pane: it waits in its place, as it was, for the machine to be up.
  // One with edits not yet saved stays drawn: they're only there.
  if (resting(machine) && !unsavedInPane(machine.id, thread.id, pane.id).length) return <PaneAsleep machine={machine} waking={waking} />
  const Component = kind.component
  const scope = styleScope(kind.owner)
  // A view open as a pane is drawn for its thread: its placement hooks read and change that thread's places. A web page
  // in it is kept for the pane, drawn or not (kept-web-views.ts).
  return (
    <ViewScopeProvider value={{ machine: machine.id, thread }}>
      <WebViewPane.Provider value={{ machine: machine.id, thread: thread.id, pane: pane.id }}>
        {scope && <PaneLoadError kind={pane.kind} scope={scope} machine={machine} thread={thread} />}
        <PaneParams.Provider value={pane.params}>
          <Contained name={whose(kind, pane.kind)} scope={scope} diagnose={(error) => (
            <Diagnose machine={machine} thread={thread} kind={pane.kind} extension={whose(kind, pane.kind)} problem={error instanceof Error ? error.stack ?? error.message : String(error)} />
          )}>
            <Component machine={machine} thread={thread} pane={pane} />
          </Contained>
        </PaneParams.Provider>
      </WebViewPane.Provider>
    </ViewScopeProvider>
  )
}

/**
 * A pane whose machine sleeps, or is on its way up: a word, and the way to wake it. `waking`: picked meanwhile, the
 * machine woken for it; or why it isn't open, to try again.
 */
function PaneAsleep({ machine, waking }: { machine: MachineEntry; waking?: WakingPane | undefined }) {
  const dispatch = useRegistry().router.dispatch
  const own = useWake(machine)
  const failure = waking ? waking.failure : own.failure
  const up = waking ? failure === undefined : machine.state === 'waking'
  const again = () => {
    if (!waking) return own.wake()
    const { thread, kind, title, params } = waking
    dispatch('pane.open', { thread, kind, ...(title ? { title } : {}), ...(params !== undefined ? { params } : {}) }, { machine: machine.id, source: 'wake' })
      .catch((error: unknown) => console.error(`Opening ${kind} failed`, error))
  }
  return (
    <div className="pane-empty pane-asleep">
      {(up || resting(machine)) && <p>{up || machine.state === 'waking' ? 'Waking…' : 'Asleep'}</p>}
      {!up && (waking || machine.state === 'asleep') && <Button onClick={again}>{resting(machine) ? 'Wake' : 'Try again'}</Button>}
      {failure && <p className="setting__error superego-selectable" role="alert">{failure}</p>}
    </div>
  )
}

// ── Built-in panes ──────────────────────────────────────────────────────────────────────────────────────────────

/** A machine as a thread mention names it: by its name, where that is one word; else by its id (as `@` writes it). */
const threadMachineName = (machine: PaneProps['machine']) => /^[\w.-]+$/.test(machine.label) ? machine.label : machine.id

/** The file a pane shows, by name: its tab's title. */
const fileName = (pane: Pane) => (pane.params as { path?: string } | undefined)?.path?.split('/').at(-1)

export function registerBuiltInPanes(superego: UiApi) {
  superego.pane('editor', { title: (pane) => fileName(pane) ?? 'Editor', icon: FileTextIcon, file: true, component: EditorPane, fallback: true })
  superego.pane('thread', { title: 'Thread', icon: ChatTextIcon, component: ThreadPane })
}

/** Whether `target`, inside a pane's header `bar`, is something of its own to press or type in: not its title. */
function pressable(target: EventTarget, bar: Element): boolean {
  const hit = target instanceof Element ? target.closest('button, a, input, select, textarea, [role="button"], [contenteditable="true"]') : null
  return Boolean(hit && bar.contains(hit) && !hit.classList.contains('panes__label'))
}

const params = <T,>(pane: Pane) => (pane.params ?? {}) as T

/** A file of the thread's, in its folder or anywhere on its machine, to read and edit (see FileEditor). */
function EditorPane({ machine, thread, pane }: PaneProps) {
  const { path, line } = params<{ path?: string; line?: number }>(pane)
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
  usePaneMention(path ? { kind: 'file', id: path } : undefined)
  if (!path) return <div className="pane-empty">No file given.</div>
  // Another file from beside it (the file tree): shown here instead, or in a pane of its own beside (always, when another
  // kind takes that file).
  // Shown here, what's not yet saved of the one it shows now is asked about first (unsaved-files.tsx).
  const open = async (file: string, { beside }: { beside: boolean }) => {
    const kind = fileKind(registry, { machine: machine.id, thread }, file)
    if (!kind) return
    if (beside || kind !== pane.kind) return void dispatch('pane.open', { thread: thread.id, kind, params: { path: file } }, { machine: machine.id, source: 'editor' })
    if (file !== path && !await leaveUnsaved(unsavedInPane(machine.id, thread.id, pane.id))) return
    void dispatch('pane.update', { thread: thread.id, pane: pane.id, params: { path: file } }, { machine: machine.id, source: 'editor' })
  }
  // Another file shown here by an act (the agent's reveal with a path): what it shows is the agent's then, and Back
  // shows this one again.
  const show = (file: string, lines: { line: number; to: number }, how: PaneActHow) => showInPane({ machine: machine.id, thread: thread.id, pane: pane.id }, file, lines, how.by,
    () => dispatch('pane.update', { thread: thread.id, pane: pane.id, params: { path: file }, ...(how.by === 'agent' ? { by: 'agent' } : {}) }, { machine: machine.id, source: how.by === 'agent' ? 'agent' : 'editor' }),
    () => void dispatch('pane.update', { thread: thread.id, pane: pane.id, params: { path } }, { machine: machine.id, source: 'editor' }).catch((error: Error) => console.error(`Showing ${path} again in pane ${pane.id}:`, error)))
  return <FileEditor key={path} machine={machine} thread={thread} path={path} {...(line ? { line } : {})} onOpenFile={(file, options) => void open(file, options)} onShowFile={show} />
}

/**
 * Another thread, beside this one: on this thread's machine, or on the one `machine` names. That's the machine's own
 * id (as its hello says it), not this window's name for it: the pane is kept with the thread, for every window to show.
 * Read-only, and saying so: its conversation and what it asks (answerable by its options), no composer, and none of its
 * own panes (they're the selected thread's to show). Open thread shows it in full, a step in back/forward as any.
 */
function ThreadPane({ machine: here, pane }: PaneProps) {
  const { thread: id, machine: named } = params<{ thread?: string; machine?: string }>(pane)
  const machines = useMachines()
  const threads = useAllThreads()
  const machine = named === undefined ? here : machines.find((m) => m.machine?.id === named)
  const thread = machine && threads[machine.id]?.find((s) => s.id === id)
  usePaneMention(thread ? { kind: 'thread', id: machine.id === here.id ? thread.id : `${threadMachineName(machine)}/${thread.id}`, title: thread.title } : undefined)
  if (!machine) return <div className="pane-empty">Not connected to the machine thread {id ?? ''} is on.</div>
  if (!thread) return <div className="pane-empty">No thread {id ?? ''} on {machine.label}.</div>
  return (
    <div className="thread-pane">
      {/* Which thread, in its header: the kind's title says only "Thread". */}
      <PaneHeader><PaneNote title={thread.title}>{thread.title}</PaneNote></PaneHeader>
      <ThreadPaneBar machine={machine.id} thread={thread} />
      <ThreadBody machine={machine} thread={thread} readOnly />
    </div>
  )
}

/** "Shown here, read-only", what opening it brings (its panes), and Open thread. */
export function ThreadPaneBar({ machine, thread }: { machine: string; thread: ThreadInfo }) {
  const dispatch = useRegistry().router.dispatch
  const panes = thread.panes?.length ?? 0
  const open = () => void dispatch('thread.select', { machine, thread: thread.id }, { source: 'thread pane' })
    .catch((error) => console.error(`Opening thread ${thread.id}:`, error))
  return (
    <div className="pane-bar thread-pane__bar">
      <span className="thread-pane__about">
        <span>Shown here, read-only</span>
        {panes > 0 && <span className="thread-pane__panes">{panes === 1 ? 'Its pane shows when opened' : `Its ${panes} panes show when opened`}</span>}
      </span>
      <Button className="thread-pane__open" onClick={open}><ArrowSquareOutIcon aria-hidden />Open thread</Button>
    </div>
  )
}

