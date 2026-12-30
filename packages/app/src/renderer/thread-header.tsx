// The thread in the window's title bar: where it is and what it's called (renamed in place), its profile's badge, its
// copy ref, pin, snooze and archive buttons (thread-actions.tsx, snooze.tsx), and what's said about it at the right (where it runs, extensions' chips, the
// pane menu). A project's conversation is the project ("🐹 Hamster Farm · Question": its icon and name, no profile), and
// Superego's own is Superego (its mark and name).
import { useLayoutEffect, useRef, type ComponentType, type ReactElement, type ReactNode } from 'react'
import { isShared, isStart, type ThreadInfo } from '@superegotools/protocol'
import { ArchiveIcon, ArrowElbowDownRightIcon, AtIcon, ClockIcon, DotsThreeIcon, Glyph, IconButton, IdentificationBadgeIcon, MachineName, Menu, PencilSimpleIcon, PanePlusIcon, PushPinIcon, SquareSplitHorizontalIcon, StatusGlyph, StatusWord, SuperegoMark, Tooltip } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { useRegistry, styleScope } from './registry.tsx'
import { placingIn, PlacedViews, Slot, usePaneMenu, ViewScopeProvider, type MoreOffer } from './placement.tsx'
import { ViewContextPopup, withContextMenu } from './view-menu.tsx'
import { useDoing, useJob } from './away.tsx'
import { isLive } from './machine-state.ts'
import { kindWords, OwnMark } from './machine-mark.tsx'
import { hasParent, ParentRef } from './thread-ref.tsx'
import { ArchiveButton, CopyRefButton, PinButton, UnarchiveButton } from './thread-actions.tsx'
import { askSnooze, SnoozeButton, snoozable, SnoozedNote } from './snooze.tsx'
import { ProfileBadge } from './profile-card.tsx'
import { startRename, stopRename, useRenaming } from './rename.ts'
import { isPinned } from './pins.ts'
import { useShortcut } from './keys.ts'
import { useNarrow } from './media.ts'
import { useAllProjects, useProjects } from './state.tsx'
import { ProjectIcon } from './project-icon.tsx'
import { conversationOf } from './sidebar/conversation.ts'
import { isSuperego } from './sidebar/superego.ts'
import { Contained } from './contained.tsx'
import { OverflowBox, OverflowRow, PRIORITY, ShownText, useOverflow } from './overflow.tsx'
import type { ViewProps } from './extension-api.ts'
import type { Registry } from './registry.tsx'
import { sayFailure } from './sidebar/state.ts'

/**
 * Where you are, in the window's title bar: the thread's project (and machine, where it isn't this one), then its mark,
 * title and what it's doing in a word (Working, Question, Failed: not Done, which you're looking at), its profile's
 * badge, and buttons to rename it (or the name being edited), to copy its ref (as an @ mention writes it), to pin it, to snooze it and to archive it (not an extension's own hidden
 * thread, which that extension looks after), or, archived, to bring it back; snoozed, how long, and Unsnooze. A project's conversation is named as its
 * project (its icon and name; its own title, which its row shows under the name, a tooltip), with no profile badge: it's
 * the project you talk to. Superego's own conversation is Superego, its mark before it.
 */
export function ThreadTitle({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const editing = useRenaming() === `${machine.id}/${thread.id}`
  const pinned = isPinned(useProjects().pins, { machine: machine.id, thread: thread.id })
  const conversation = conversationOf(thread, machine.machine?.id, useAllProjects()[machine.id])
  const superego = isSuperego(thread)
  // A new title (or the field for one) asks for room again: squeezed, its box may not change size with it.
  const overflow = useOverflow()
  useLayoutEffect(() => overflow?.dirty(), [overflow, thread.id, thread.title, editing, conversation?.name])
  // Its own machine is said after its name, by its kind: it's called what the thread is.
  const where = machine.id !== 'local' && isShared(machine) && <><MachineName machine={machine} /><span className="titlebar__dot">·</span></>
  // Its own machine, or the one a start's to have; its machine gone, there's nothing to do to it but read it.
  const job = useJob(machine.id, thread.id)
  const doing = useDoing(machine, thread)
  const own = !isShared(machine) ? machine : isStart(thread.id) && job?.kind ? { id: 'local', kind: job.kind, state: 'connected' as const } : undefined
  const ended = Boolean(thread.copy?.ended)
  // A start can be called something else already: what it becomes is called that.
  const up = isLive(machine, thread) || isStart(thread.id)
  const name = conversation ? conversation.name : thread.title.replace(/\.$/, '')
  return (
    <span className="titlebar__crumb">
      <span className="titlebar__seg titlebar__title">
        {conversation || superego
          ? where && <span className="titlebar__project">{where}</span>
          : (
            <Tooltip kind="detail" side="bottom" content={`${thread.project.name}\n${thread.cwd}`}>
              <span className="titlebar__project">{where}{thread.project.name}</span>
            </Tooltip>
          )}
        {/* The thread itself: its status and its name, closer to each other than to the rest. */}
        <span className="titlebar__name">
          {conversation && <span className="titlebar__icon"><ProjectIcon machine={machine.id} project={conversation} size={15} /></span>}
          {superego && <span className="titlebar__icon titlebar__icon--superego"><SuperegoMark className="psb-superego__mark" /></span>}
          {doing ? <Glyph shape="working" quiet label={doing} /> : <StatusGlyph status={thread.status} quiet={thread.quiet} />}
          {editing ? <TitleField machine={machine} thread={thread} />
            : conversation
              ? (
                <Tooltip kind="detail" side="bottom" content={`${thread.title}\n${thread.cwd}`}>
                  <span className="thread__title" data-title={thread.title} onDoubleClick={() => { if (up) startRename(machine.id, thread.id) }}>{name}</span>
                </Tooltip>
              )
              : <span className="thread__title" title={thread.title} onDoubleClick={() => { if (up) startRename(machine.id, thread.id) }}>{name}</span>}
        </span>
        {own && !thread.archived && <span className="titlebar__archived own-tag"><OwnMark machine={own} size={12} />{kindWords(own)}</span>}
        {thread.archived && ended && <span className="titlebar__archived">Archived</span>}
        {!editing && !ended && (
          <>
            {!doing && thread.status.state !== 'done' && <StatusWord status={thread.status} quiet={thread.quiet} className="titlebar__word" />}
            {thread.profile && !conversation && (
              <OverflowBox id="profile" priority={PRIORITY.profile} row={<OverflowRow icon={IdentificationBadgeIcon}>Profile: {thread.profile.name}</OverflowRow>}>
                <ProfileBadge machine={machine} thread={{ ...thread, profile: thread.profile }} />
              </OverflowBox>
            )}
            <span className="titlebar__actions">
              <OverflowBox id="rename" priority={PRIORITY.rename} row={<OverflowRow icon={PencilSimpleIcon}>Rename</OverflowRow>}>
                <IconButton variant="ghost" label="Rename" disabled={!up} className="titlebar__action" onClick={() => startRename(machine.id, thread.id)}>
                  <PencilSimpleIcon size={13} aria-hidden />
                </IconButton>
              </OverflowBox>
              <OverflowBox id="copy-ref" priority={PRIORITY.copyRef} row={<OverflowRow icon={AtIcon}>Copy ref</OverflowRow>}>
                <CopyRefButton machine={machine} thread={thread} className="titlebar__action" />
              </OverflowBox>
              {!thread.hidden && !thread.archived && (
                <OverflowBox id="pin" priority={PRIORITY.pin} row={<OverflowRow icon={PushPinIcon}>{pinned ? 'Unpin' : 'Pin'}</OverflowRow>}>
                  <PinButton machine={machine} thread={thread} className="titlebar__action" />
                </OverflowBox>
              )}
              {snoozable(machine, thread) && !thread.snoozed && (
                <OverflowBox id="snooze" priority={PRIORITY.snooze} row={<OverflowRow icon={ClockIcon}>Snooze…</OverflowRow>}
                  select={() => askSnooze([{ machine: machine.id, thread: thread.id }])}>
                  <SnoozeButton machine={machine} thread={thread} className="titlebar__action" />
                </OverflowBox>
              )}
              {!thread.hidden && !thread.archived && (
                <OverflowBox id="archive" priority={PRIORITY.archive} row={<OverflowRow icon={ArchiveIcon}>Archive</OverflowRow>}>
                  <ArchiveButton machine={machine} thread={thread} className="titlebar__action" />
                </OverflowBox>
              )}
            </span>
          </>
        )}
      </span>
      {thread.archived && !ended && <span className="titlebar__archived">Archived</span>}
      {thread.archived && !ended && !thread.hidden && <UnarchiveButton machine={machine} thread={thread} />}
      {thread.snoozed && <SnoozedNote machine={machine} thread={thread} />}
    </span>
  )
}

/**
 * The title, editable: ⏎ (or leaving it) renames the thread, esc leaves it as it was. In the title bar, and in a phone's
 * thread sheet (`className`, `source`, and `onEnter` to close it).
 */
export function TitleField({ machine, thread, className = 'titlebar__field', source = 'titlebar', onEnter }: {
  machine: MachineEntry; thread: ThreadInfo; className?: string; source?: string; onEnter?(): void
}) {
  const dispatch = useRegistry().router.dispatch
  const done = useRef(false)
  const finish = (title: string | undefined) => {
    if (done.current) return
    done.current = true
    stopRename()
    const next = title?.trim()
    // The field's gone by the time it answers: the window says what failed.
    if (next && next !== thread.title) void dispatch('thread.rename', { thread: thread.id, title: next }, { machine: machine.id, source }).catch((error: unknown) => sayFailure('Rename', `Couldn’t rename ${thread.title} to ${next}`, error))
  }
  return (
    <input className={className} aria-label="Thread title" defaultValue={thread.title} autoFocus spellCheck={false}
      onFocus={(e) => e.currentTarget.select()} onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(e.currentTarget.value); onEnter?.() }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(undefined) }
      }} />
  )
}

/**
 * What the title bar says about the thread, at its right: where it runs (the thread that started it, here or on another
 * machine, extensions' chips
 * like its worktree's branch) and what extensions add to the header. It comes and goes, so it's before the strip: the
 * tabs and the pane controls after it, at the bar's end, stay put. (On a phone, the thread's sheet lists the same as
 * rows: thread-sheet.tsx.)
 */
export function ThreadTools({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const where = { machine: machine.id, thread }
  const inMenu = withContextMenu('header', where)
  return (
    <span className="thread__tools">
      <span className="thread__chips">
        {hasParent(thread) && (
          <OverflowBox id="parent" priority={PRIORITY.parent} row={<OverflowRow icon={ArrowElbowDownRightIcon}><ShownText id="parent" title="From" of=".parent-ref" /></OverflowRow>}>
            <span className="header__chip thread__parent">from <ParentRef machine={machine.id} thread={thread} /></span>
          </OverflowBox>
        )}
        <Slot name="header.chips" props={{ machine, thread }} frame={(key, drawn) => (
          <OverflowBox key={key} id={`chip:${key}`} priority={PRIORITY.chips} row={<OverflowRow><ShownText id={`chip:${key}`} /></OverflowRow>}>{drawn}</OverflowBox>
        )} />
      </span>
      <PlacedViews place="header" machine={machine} thread={thread} frame={(view, drawn) => (
        <OverflowBox id={`view:${view.id}`} priority={PRIORITY.header} row={<ViewRow view={view} machine={machine} thread={thread} />}>
          {inMenu(view, drawn)}
        </OverflowBox>
      )} />
    </span>
  )
}

/**
 * A header view's row in the title bar's ···: its icon, then what its `menuItem` says ("Model: claude-opus-5-5"), else
 * its title and the text it shows.
 */
function ViewRow({ view, machine, thread }: { view: Registry['views'][number]; machine: MachineEntry; thread: ThreadInfo }) {
  const Item = view.menuItem as ComponentType<ViewProps> | undefined
  return (
    <OverflowRow icon={view.icon}>
      {Item
        ? <ViewScopeProvider value={{ machine: machine.id, thread }}><Contained name={view.owner.extension} scope={styleScope(view.owner)} inline><Item place="header" machine={machine} thread={thread} /></Contained></ViewScopeProvider>
        : <ShownText id={`view:${view.id}`} title={view.title} />}
    </OverflowRow>
  )
}

/**
 * Open a pane beside the thread, last in the title bar, with panes shown or not: the kinds that show something without
 * being told what (Changes, a profile's own). Each is a view the layout puts in the pane menu: a right-click on it moves it elsewhere or takes it out.
 */
export function PaneMenu({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const keys = useShortcut('pane.pick')
  return (
    <OverflowBox id="panes" priority={PRIORITY.panes} row={<OverflowRow icon={PanePlusIcon}>Open in pane…</OverflowRow>}>
      <PaneOpenMenu machine={machine} thread={thread} source="header" trigger={<IconButton label="Open in pane" keys={keys} className="thread__panes" />}>
        <PanePlusIcon size={18} aria-hidden />
      </PaneOpenMenu>
    </OverflowBox>
  )
}

/**
 * The menu of panes to open beside the thread, from `trigger` (the title bar's button; on a phone, the bar's). A pane
 * opened from it takes the focus, so the row brings it into view (on a phone, scrolls to its card). Views placed nowhere
 * are under More views; on a phone, only those that open as a pane (what's beside the thread is in its sheet, which
 * offers the rest). Nothing to open: no menu, the trigger disabled (`disabled`), or nothing at all.
 */
export function PaneOpenMenu({ machine, thread, source, trigger, disabled, children }: {
  machine: MachineEntry; thread: ThreadInfo; source: string; trigger: ReactElement; disabled?: ReactNode; children: ReactNode
}) {
  const registry = useRegistry()
  const { kinds, more: all, thread: awake } = usePaneMenu(machine, thread)
  const narrow = useNarrow()
  const more = narrow ? all.filter((view) => view.opens === 'pane') : all
  if (!kinds.length && !more.length) return disabled ?? null
  const open = (kind: string) => void registry.router.dispatch('pane.open', { thread: thread.id, kind }, { machine: machine.id, source }).catch((error) => console.error(error))
  const show = ({ kind, title, opens }: MoreOffer) => {
    if (opens === 'pane') return open(kind)
    void registry.router.dispatch('layout.place', { view: kind, place: 'beside', on: true, ...placingIn({ machine: machine.id, thread }) }, { source })
      .catch((error: unknown) => sayFailure('Views', `Couldn’t show ${title}`, error))
  }
  return (
    <Menu.Root>
      <Menu.Trigger render={trigger}>{children}</Menu.Trigger>
      <Menu.Popup align="end" className="pane-open-menu">
        {kinds.map(({ kind, title, icon }) => {
          const Icon = icon ?? SquareSplitHorizontalIcon
          return (
            <Menu.Item key={kind} data-view={kind} onClick={() => open(kind)}
              contextPopup={<ViewContextPopup view={kind} place="pane" machine={machine.id} thread={awake} />}>
              <Icon size={15} aria-hidden />{title}
            </Menu.Item>
          )
        })}
        {more.length > 0 && (
          <Menu.SubmenuRoot>
            <Menu.SubmenuTrigger><DotsThreeIcon size={15} aria-hidden />More views</Menu.SubmenuTrigger>
            <Menu.SubmenuPopup className="pane-open-menu">
              {more.map((view) => {
                const Icon = view.icon ?? SquareSplitHorizontalIcon
                return <Menu.Item key={view.kind} data-view={view.kind} onClick={() => show(view)}><Icon size={15} aria-hidden />{view.title}</Menu.Item>
              })}
            </Menu.SubmenuPopup>
          </Menu.SubmenuRoot>
        )}
      </Menu.Popup>
    </Menu.Root>
  )
}
