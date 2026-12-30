// A phone's thread sheet: what the title bar holds wide, as a menu up from the foot. At its top, the title (a project's
// conversation: the project's name), then tiles for what's done most (rename, pin, snooze, archive), then its rows in
// iOS's inset groups, by what they're for: what the thread is and how it runs (its profile, where it came from,
// extensions' chips, header views, what it has cost), each its name with its value under it; what to do with it (copy
// its ref, hand it off, extensions' actions (`thread.menu`), the commands); the panes to open beside it, and the views placed nowhere; what destroys
// something, apart at the end. A chip with a menu opens it as a page of the sheet, with a way back. Under them, the
// views the layout puts beside the thread, which are panels, not rows.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isStart, type ThreadInfo } from '@superegotools/protocol'
import { ArchiveIcon, ArrowCounterClockwiseIcon, ArrowElbowDownRightIcon, AtIcon, BaseUI, CaretLeftIcon, ClockIcon, CommandIcon, CurrencyDollarIcon, IdentificationBadgeIcon, PencilSimpleIcon, popupFocus, PushPinIcon, SquareSplitHorizontalIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { has } from './client.ts'
import { useJob } from './away.tsx'
import { MachineWhere } from './machine-mark.tsx'
import { isLive, isWakeable } from './machine-state.ts'
import { continueThread } from './thread-actions.tsx'
import { sayFailure } from './sidebar/state.ts'
import type { ViewProps } from './extension-api.ts'
import { useRegistry, type Registry, styleScope } from './registry.tsx'
import { placingIn, PlacedViews, Slot, useLayout, usePaneMenu, viewsIn, ViewScopeProvider, type MoreOffer } from './placement.tsx'
import { withMenuButton } from './view-menu.tsx'
import { Contained } from './contained.tsx'
import { controlOf } from './overflow.tsx'
import { ProfileBadge } from './profile-card.tsx'
import { hasParent, ParentRef } from './thread-ref.tsx'
import { isPinned } from './pins.ts'
import { useAllProjects, useProjects, useSelection } from './state.tsx'
import { conversationOf } from './sidebar/conversation.ts'
import { startRename, useRenaming } from './rename.ts'
import { TitleField } from './thread-header.tsx'
import { askSnooze, snoozable, unsnooze } from './snooze.tsx'
import { ChipRows, SheetItem, SheetMenu, type ChipHead } from './thread-menu.tsx'

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>

/** The sheet's pages (a chip's menu, each): where they're drawn, which is shown (none: the sheet itself), showing one. */
const Pages = createContext<{ at: HTMLElement | null; shown: string | null; show(id: string | null): void }>({ at: null, shown: null, show() {} })

/**
 * Over the thread, from the foot: Base UI's Drawer, back down with a swipe, a tap beside it, or Escape (a menu open from
 * it closes first; a page of it goes back). Drawn into the window (`container`), under its styles. Choosing a row
 * closes it, unless the row opens something of its own from there (a popover, the details shown under it, a page).
 */
export function ThreadSheet({ machine, thread, open, onOpenChange, handle, container }: {
  machine: MachineEntry; thread: ThreadInfo; open: boolean; onOpenChange(open: boolean): void
  handle: BaseUI.Drawer.Handle<unknown>; container: HTMLElement | null
}) {
  const registry = useRegistry()
  const where = { machine: machine.id, thread }
  const { placed } = useLayout(where)
  const { kinds, more } = usePaneMenu(machine, thread)
  const besides = viewsIn(registry, placed, 'beside', where)
  const pinned = isPinned(useProjects().pins, { machine: machine.id, thread: thread.id })
  const renaming = useRenaming() === `${machine.id}/${thread.id}`
  // A project's conversation goes by the project's name, as the bar over it does.
  const conversation = conversationOf(thread, machine.machine?.id, useAllProjects()[machine.id])
  const popup = useRef<HTMLDivElement>(null)
  // Closed by a pane or the palette opened from it, the focus is theirs to take, not the title's again.
  const opened = useRef(false)
  const [pagesAt, setPagesAt] = useState<HTMLDivElement | null>(null)
  const [danger, setDanger] = useState<HTMLDivElement | null>(null)
  const [page, setPage] = useState<string | null>(null)
  const pages = useMemo(() => ({ at: pagesAt, shown: page, show: setPage }), [pagesAt, page])
  // Opened again, or for another thread, it opens on itself, not a page.
  useEffect(() => { if (!open) setPage(null) }, [open])
  useEffect(() => setPage(null), [machine.id, thread.id])
  const run = (id: string, params: Record<string, unknown>, options: { machine?: string } = { machine: machine.id }) => {
    onOpenChange(false)
    void registry.router.dispatch(id, params, { ...options, source: 'sheet' }).catch((error) => console.error(error))
  }
  const { selection, select } = useSelection()
  // Opened for another thread (from its row in the drawer), a pane opened from it shows with that thread.
  const openPane = (kind: string) => {
    opened.current = true
    run('pane.open', { thread: thread.id, kind })
    if (selection?.machine !== machine.id || selection.thread !== thread.id) select({ machine: machine.id, thread: thread.id })
  }
  // One that isn't a pane shows under the sheet's rows, the sheet left open on it.
  const showBeside = ({ kind, title }: MoreOffer) => void registry.router
    .dispatch('layout.place', { view: kind, place: 'beside', on: true, narrow: true, ...placingIn(where) }, { source: 'sheet' })
    .catch((error: unknown) => sayFailure('Views', `Couldn’t show ${title}`, error))
  const close = useCallback(() => onOpenChange(false), [onOpenChange])
  const ref = { machine: machine.id, thread: thread.id }
  // A start's: where it's to be.
  const job = useJob(machine.id, thread.id)
  const own = isStart(thread.id) && job?.kind ? { ...machine, kind: job.kind, thread: thread.id } : undefined
  const cost = thread.cost ? `$${thread.cost.toFixed(2)}` : undefined
  // Its machine at rest, or gone: what's its to do isn't offered (away.ts).
  const up = isLive(machine, thread)
  const ended = thread.copy?.ended
  const tiles = !thread.hidden && [
    !renaming && (up || isStart(thread.id)) && <Tile key="rename" id="rename" icon={PencilSimpleIcon} onClick={() => startRename(machine.id, thread.id)}>Rename</Tile>,
    !thread.archived && <Tile key="pin" id="pin" icon={PushPinIcon} pressed={pinned} onClick={() => run(pinned ? 'thread.unpin' : 'thread.pin', ref, {})}>{pinned ? 'Unpin' : 'Pin'}</Tile>,
    thread.snoozed
      ? <Tile key="unsnooze" id="unsnooze" icon={ClockIcon} pressed onClick={() => { close(); void unsnooze(registry.router.dispatch, [ref], 'sheet') }}>Unsnooze</Tile>
      : up && snoozable(machine, thread) && <Tile key="snooze" id="snooze" icon={ClockIcon} onClick={() => { close(); askSnooze([ref]) }}>Snooze</Tile>,
    ended ? ended.next && <Tile key="continue" id="continue" icon={ArrowElbowDownRightIcon} onClick={() => { close(); void continueThread(registry.router.dispatch, thread).catch((error: unknown) => sayFailure('Threads', `Couldn’t continue ${thread.title}`, error)) }}>Continue</Tile>
    : thread.archived
      ? <Tile key="unarchive" id="unarchive" icon={ArrowCounterClockwiseIcon} onClick={() => run('thread.unarchive', { thread: thread.id })}>Unarchive</Tile>
      : <Tile key="archive" id="archive" icon={ArchiveIcon} onClick={() => run('thread.archive', { thread: thread.id })}>Archive</Tile>,
  ].filter(Boolean)
  return (
    <BaseUI.Drawer.Root open={open} handle={handle} swipeDirection="down"
      onOpenChange={(next, details) => { if (!next && page && details.reason === 'escape-key') setPage(null); else onOpenChange(next) }}>
      <BaseUI.Drawer.Portal container={container}>
        <BaseUI.Drawer.Backdrop className="app__scrim app__scrim--sheet" />
        <BaseUI.Drawer.Viewport className="app__sheet">
          {/* Opened by a finger, the sheet holds the focus itself (no keyboard over it); from the keyboard, its first row. */}
          <BaseUI.Drawer.Popup ref={popup} className="thread-sheet" aria-label={conversation?.name ?? thread.title}
            initialFocus={popupFocus(popup)}
            finalFocus={() => { const back = !opened.current; opened.current = false; return back }}>
            <BaseUI.Drawer.Content className="app__drawer-content">
              {/* iOS's grabber: it drags (the whole sheet does). */}
              <div className="thread-sheet__grabber" aria-hidden />
              <Pages.Provider value={pages}>
                <div className="thread-sheet__main" hidden={page !== null}>
                  <div className="thread-sheet__head">
                    {renaming
                      ? <TitleField machine={machine} thread={thread} className="thread-sheet__field" source="sheet" onEnter={close} />
                      : <div className="thread-sheet__title">{conversation?.name ?? thread.title}</div>}
                    {conversation
                      ? machine.id !== 'local' && <div className="thread-sheet__project"><MachineWhere machine={machine} /></div>
                      : <div className="thread-sheet__project">{own ? <><MachineWhere machine={own} /> · </> : machine.id !== 'local' && <><MachineWhere machine={machine} /> · </>}{thread.project.name}</div>}
                  </div>
                  {tiles && tiles.length > 0 && <div className="thread-sheet__tiles" role="group" aria-label="Thread actions">{tiles}</div>}
                  <div className="thread-sheet__group" role="group" aria-label="Thread">
                    {thread.profile && (
                      <HostedItem id="profile" icon={IdentificationBadgeIcon} title="Profile" onDone={close}>
                        <ProfileBadge machine={machine} thread={{ ...thread, profile: thread.profile }} />
                      </HostedItem>
                    )}
                    {hasParent(thread) && (
                      <HostedItem id="parent" icon={ArrowElbowDownRightIcon} title="From" of=".parent-ref" leads onDone={close}>
                        <ParentRef machine={machine.id} thread={thread} />
                      </HostedItem>
                    )}
                    <Slot name="header.chips" props={{ machine, thread }} frame={(key, drawn) => (
                      <ChipItem key={key} id={`chip:${key}`} onDone={close}>{drawn}</ChipItem>
                    )} />
                    <PlacedViews place="header" machine={machine} thread={thread} frame={(view, drawn) => (
                      <HostedItem id={`view:${view.id}`} icon={view.icon} title={view.title} said={<Said view={view} machine={machine} thread={thread} />} onDone={close}>
                        {drawn}
                      </HostedItem>
                    )} />
                    {/* What it has spent, said, not a button. */}
                    {cost && (
                      <div className="superego-menu__item thread-sheet__item thread-sheet__item--two thread-sheet__info" data-item="cost">
                        <span className="superego-menu__text thread-sheet__label">
                          <CurrencyDollarIcon size={18} aria-hidden />
                          <span className="thread-sheet__words"><span className="thread-sheet__name">Cost</span><span className="thread-sheet__value">{cost} so far</span></span>
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="thread-sheet__group" role="group" aria-label="Actions">
                    {!thread.hidden && <>
                      <SheetItem id="copy-ref" icon={AtIcon} onClick={() => run('thread.copyRef', ref, {})}>Copy ref</SheetItem>
                      {!thread.owner && isWakeable(machine, thread) && has(machine, 'thread-handoff-draft') && (
                        <SheetItem id="handoff" icon={ArrowElbowDownRightIcon} onClick={() => run('thread.handoffSibling', ref, {})}>
                          Hand off to new thread…
                        </SheetItem>
                      )}
                      {!thread.archived && <SheetMenu close={close} danger={danger}><Slot name="thread.menu" props={{ machine, thread }} /></SheetMenu>}
                    </>}
                    {/* ⌘K's, where there's no ⌘ to press. */}
                    <SheetItem id="commands" icon={CommandIcon} onClick={() => { opened.current = true; run('app.palette', {}, {}) }}>Commands</SheetItem>
                  </div>
                  {kinds.length > 0 && (
                    <>
                      <div className="thread-sheet__header" id="thread-sheet-panes">Open in pane</div>
                      <div className="thread-sheet__group" role="group" aria-labelledby="thread-sheet-panes">
                        {kinds.map(({ kind, title, icon }) => <SheetItem key={kind} id={`pane:${kind}`} icon={icon ?? SquareSplitHorizontalIcon} onClick={() => openPane(kind)}>{title}</SheetItem>)}
                      </div>
                    </>
                  )}
                  {more.length > 0 && (
                    <>
                      <div className="thread-sheet__header" id="thread-sheet-more">More views</div>
                      <div className="thread-sheet__group" role="group" aria-labelledby="thread-sheet-more">
                        {more.map((view) => (
                          <SheetItem key={view.kind} id={`view:${view.kind}`} icon={view.icon ?? SquareSplitHorizontalIcon}
                            onClick={() => view.opens === 'pane' ? openPane(view.kind) : showBeside(view)}>{view.title}</SheetItem>
                        ))}
                      </div>
                    </>
                  )}
                  {/* What destroys something (`ThreadMenuItem`'s `danger`), apart at the end. */}
                  <div ref={setDanger} className="thread-sheet__group" role="group" aria-label="Destructive" />
                  {besides.length > 0 && <div className="thread-sheet__beside"><PlacedViews place="beside" machine={machine} thread={thread} frame={withMenuButton('beside', where)} /></div>}
                </div>
                <div ref={setPagesAt} className="thread-sheet__pages" />
              </Pages.Provider>
            </BaseUI.Drawer.Content>
          </BaseUI.Drawer.Popup>
        </BaseUI.Drawer.Viewport>
      </BaseUI.Drawer.Portal>
    </BaseUI.Drawer.Root>
  )
}

/** One of the tiles at the sheet's top: its icon over a word. */
function Tile({ id, icon: Icon, pressed, onClick, children }: { id: string; icon: Icon; pressed?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className="thread-sheet__tile" data-item={id} aria-pressed={pressed} onClick={onClick}>
      <Icon size={22} aria-hidden />
      <span>{children}</span>
    </button>
  )
}

/**
 * A row for something the title bar draws as it is (a chip, the profile's badge, an extension's header view): drawn
 * here too, hidden under the row, and the row says what it shows. Choosing the row clicks it there, as the title bar's
 * ··· does, so its popover or menu opens from the row, or (`opens`) opens a page of the sheet. What the row says: its
 * name, and under it its value: `said`'s text ("Model: claude-opus", split at the colon), else `title` over what it
 * shows (of its part `of`), else what it shows alone. One that draws nothing (a view with nothing to say for this
 * thread) has no row. A › where it opens something: a page, a popover, what shows under it (pointing down while it
 * does), or a thread it `leads` to.
 *
 * The sheet stays open for what opens from the row or shows under it (a control with a popup or pressed state), and
 * closes for the rest (`onDone`).
 */
function HostedItem({ id, icon, title, of, said, leads, opens, onRead, onDone, children }: {
  id: string; icon?: Icon | undefined; title?: string | undefined; of?: string; said?: ReactNode; leads?: boolean; opens?: (() => void) | undefined
  onRead?: (text: string) => void; onDone(): void; children: ReactNode
}) {
  const host = useRef<HTMLSpanElement>(null)
  const saidRef = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState<{ text: string; said: string; control: boolean; stays: boolean; pressed: boolean | undefined } | null>(null)
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const read = () => {
      const control = controlOf(el)
      const text = clean(((of && el.querySelector(of)) || el).textContent)
      const next = {
        text, said: clean(saidRef.current?.textContent), control: Boolean(control),
        stays: Boolean(control && (control.hasAttribute('aria-haspopup') || control.hasAttribute('aria-expanded') || control.hasAttribute('aria-pressed'))),
        pressed: control?.hasAttribute('aria-pressed') ? control.getAttribute('aria-pressed') === 'true' : undefined,
      }
      setShown((was) => was && was.text === next.text && was.said === next.said && was.control === next.control && was.stays === next.stays && was.pressed === next.pressed ? was : next)
    }
    read()
    const observer = new MutationObserver(read)
    observer.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-haspopup', 'aria-expanded'] })
    if (saidRef.current) observer.observe(saidRef.current, { subtree: true, childList: true, characterData: true })
    return () => observer.disconnect()
  }, [of])
  useEffect(() => { if (shown) onRead?.(shown.text) }, [shown, onRead])
  const empty = !shown || (!shown.text && !shown.control && !opens)
  const colon = shown?.said.indexOf(': ') ?? -1
  const [label, value] = shown?.said
    ? colon > 0 ? [shown.said.slice(0, colon), shown.said.slice(colon + 2)] : [shown.said, undefined]
    : title ? [title, shown?.text && shown.text !== title ? shown.text : undefined] : [shown?.text, undefined]
  const choose = () => {
    if (opens) return opens()
    const control = host.current && controlOf(host.current)
    if (!control) return
    const stays = control.hasAttribute('aria-haspopup') || control.hasAttribute('aria-expanded') || control.hasAttribute('aria-pressed')
    control.click()
    if (!stays) onDone()
  }
  return (
    <div className="thread-sheet__hosted" hidden={empty}>
      <span ref={host} className="thread-sheet__host" aria-hidden>{children}</span>
      {said && <span ref={saidRef} className="thread-sheet__host" aria-hidden>{said}</span>}
      <SheetItem id={id} icon={icon} value={value} opens={Boolean(opens || shown?.stays || (leads && shown?.control))}
        expanded={opens ? false : shown?.pressed} disabled={!opens && !shown?.control} onClick={choose}>{label}</SheetItem>
    </div>
  )
}

/**
 * A header chip's row; with a menu (`HeaderChip`'s `menu`), the row opens it as a page of the sheet: Back, what the
 * chip is, its rows, and those that destroy something apart under them.
 */
function ChipItem({ id, onDone, children }: { id: string; onDone(): void; children: ReactNode }) {
  const pages = useContext(Pages)
  const [rows, setRows] = useState<HTMLDivElement | null>(null)
  const [danger, setDanger] = useState<HTMLDivElement | null>(null)
  const [head, setHead] = useState<ChipHead>({})
  const [text, setText] = useState('')
  const [menu, setMenu] = useState(false)
  const describe = useCallback((next: ChipHead) => setHead((was) => was.label === next.label && was.icon === next.icon ? was : next), [])
  const value = useMemo(() => ({ rows, danger, close: onDone, describe }), [rows, danger, onDone, describe])
  // Whether its menu has rows: it opens a page only then.
  useLayoutEffect(() => {
    if (!rows) return
    const read = () => setMenu(rows.childElementCount > 0)
    read()
    const observer = new MutationObserver(read)
    observer.observe(rows, { childList: true })
    return () => observer.disconnect()
  }, [rows])
  const shown = pages.shown === id
  const back = useRef<HTMLButtonElement>(null)
  const page = useRef<HTMLDivElement>(null)
  // A page with nothing left in it (the chip gone, its menu emptied) goes back.
  useEffect(() => { if (shown && !menu) pages.show(null) }, [shown, menu, pages])
  // Opened, it's read from its top, the focus on its Back; gone back, the focus is the chip's row again.
  const was = useRef(false)
  useLayoutEffect(() => {
    const sheet = page.current?.closest<HTMLElement>('.thread-sheet')
    if (shown) {
      if (sheet) sheet.scrollTop = 0
      back.current?.focus({ preventScroll: true })
    } else if (was.current) sheet?.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
    was.current = shown
  }, [shown, id])
  return (
    <>
      <ChipRows.Provider value={value}>
        <HostedItem id={id} icon={head.icon} title={head.label} opens={menu ? () => pages.show(id) : undefined} onRead={setText} onDone={onDone}>{children}</HostedItem>
      </ChipRows.Provider>
      {pages.at && createPortal(
        <div ref={page} className="thread-sheet__page" data-page={id} hidden={!shown}>
          <div className="thread-sheet__pagehead">
            <button ref={back} type="button" className="thread-sheet__back" onClick={() => pages.show(null)}><CaretLeftIcon size={20} aria-hidden />Back</button>
            <div className="thread-sheet__title">{head.label ?? text}</div>
            {head.label && text && <div className="thread-sheet__project">{text}</div>}
          </div>
          <div ref={setRows} className="thread-sheet__group" role="group" aria-label={head.label ?? text} />
          <div ref={setDanger} className="thread-sheet__group" role="group" aria-label="Destructive" />
        </div>,
        pages.at,
      )}
    </>
  )
}

const clean = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() ?? ''

/** What a header view's row says: its `menuItem` ("Model: claude-opus"), drawn to be read. */
function Said({ view, machine, thread }: { view: Registry['views'][number]; machine: MachineEntry; thread: ThreadInfo }) {
  const Item = view.menuItem as ComponentType<ViewProps> | undefined
  if (!Item) return null
  return <ViewScopeProvider value={{ machine: machine.id, thread }}><Contained name={view.owner.extension} scope={styleScope(view.owner)} inline><Item place="header" machine={machine} thread={thread} /></Contained></ViewScopeProvider>
}
