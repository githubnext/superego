// The window's sidebar, the core's own: its projects, Superego's conversation and Settings. You don't think in threads
// here: a project a row, in a stable order (newest first, or by name: the ··· menu). Its first line is its icon and
// name; its second, its conversation's title (on several machines, how many: the lines under it name the machines) and
// the project's word, from its unread and what waits on you in its threads (`facts.waiting`): needs you, unread, 3 lanes working, Not started
// (no conversation anywhere), "workbox · offline" (only on machines the window doesn't reach), or, quiet, when it was
// last active. Each machine with a folder of a project may have a conversation of it (its lead, in the code). A row
// opens the one you last opened of the project (`recentStore`), else this computer's, with its board beside it; where
// there's none, an empty conversation (a draft on the conversation's profile, named after the project) whose first
// message starts it. A project running on several machines (a conversation or a thread on each, not a folder alone)
// lists a line per machine under it, named after the machine (this computer first); on one, the row is that
// machine's, its chip after the name where it isn't this computer. A chip is two letters in the machine's colour (two
// machines' told apart), its name the tooltip. A project made in this window's New project lands in its empty
// conversation too. Nothing starts one for you. Its lanes sit under its line, a step further in (on one machine, the
// row is the conversation: a step in, under its title, before its other threads), those started on another machine too
// (`parentAt`) or in a folder of no project or another's, that machine's chip after their titles; every project's other
// threads under it, a step in, newest first by when they started (so they don't move); a thread another started under
// that one, a step further. A project's lines are a tree under its row, ├ └ guides drawn to each from its icon. A thread's line has extensions' marks after its title (`thread.badge`) and its right-click their
// actions (`thread.menu`), Pin, Snooze ▸ and Archive; one back from a snooze by itself is marked until it's looked at
// (snooze.tsx), and an unfolded project with snoozed threads ends in "N snoozed", to All threads' Snoozed. A project folds by its caret (or ← and →): the row and its word alone, the
// thread shown kept in sight; so does a thread with others under it; folds are this window's, kept across reloads.
// A machine the window doesn't reach keeps what was last heard of it, muted, "offline"; a project only there, greyed.
// The head: "Projects" (or what narrows it, `superego.sidebarFilter`), extensions' buttons (`sidebar.heading`), ⌕ (All
// threads, ⌘L), ··· (the order, Show pinned) and + (New project). Pinned, above the projects, lists the pinned
// threads (the app's pins; none while Show pinned is off, or while something narrows the sidebar), each saying where
// it is. The foot, kept in sight: the notices, then Superego's row (its conversation, ⌘0; its threads outside any
// project, counted, and their unread, unfolded under it by its caret: foot.tsx), then Settings (⌘,; on a phone, ⌘ at its end for Commands). ⌘⇧] and ⌘⇧[ go down
// and up it as shown; ⌘1–⌘9 open the projects in its order. ⌃T (the shell's) puts the keyboard on the selected row: ↑ ↓
// go along the rows, ⏎ opens, ← → fold, Esc or ⌃T back to the prompt. A conversation just started and shown is its
// machine's until its profile names it so. Before any project: what one is, New project, and the folders you've used,
// each to make a project of. A row's right-click: Start on ▸ (or Open on ▸) a machine with a folder of it, Pin
// project, Focus on project, Edit project, Project settings… (its default profile, and what extensions declared), and Clone to ▸ a
// connected machine it isn't on yet. Projects with no
// threads anywhere (as last heard) are idle: after the rest under Inactive, dimmed, which folds them away (kept as
// folds are; the one shown stays). Focus on project (its
// right-click, or `project.focus`) narrows this window's sidebar to it: its row and its pinned threads, a "Focused on"
// bar above them; × on the bar, Esc in the sidebar, or the action again, out of it.
// The spacing is the sidebar's custom properties (styles.css).
import { isLive, isWakeable, sharedOf } from '../machine-state.ts'
import { useDoing, useJob } from '../away.tsx'
import { isCancelled, type Doing } from '../away-threads.ts'
import { MachineDot, MachineMark, OwnMark } from '../machine-mark.tsx'
import type { MachineEntry } from '../../shared/bridge.ts'
import { machineAuthUrl } from '../MachineAuthNotice.tsx'
import { memo, useCallback, useEffect, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { isStart, statusShape, unread, type ThreadInfo } from '@superegotools/protocol'
import {
  ArchiveIcon, Button, CaretRightIcon, ContextMenu, Dialog, DotsThreeIcon, FolderSimpleIcon, Glyph, HoverCard, IconButton, List, ListItem, machineStyle,
  MagnifyingGlassIcon, Menu, NotePencilIcon, PlusIcon, PushPinIcon, PushPinSlashIcon, shortcutAttributes, StatusGlyph, XIcon, type GlyphShape,
} from '@superegotools/ui'
import { has, useAppSetting } from '../client.ts'
import { useNarrow } from '../media.ts'
import { useShortcut } from '../keys.ts'
import { isPinned, SHOW_PINNED } from '../pins.ts'
import { ProjectIcon } from '../project-icon.tsx'
import { ProjectSettingsDialog } from '../project-settings.tsx'
import { CloneProjectDialog } from '../CloneProject.tsx'
import { DeleteProjectDialog } from '../DeleteProject.tsx'
import { Slot } from '../placement.tsx'
import { useRegistry } from '../registry.tsx'
import { conversationPanes } from '../lookups.ts'
import type { UiApi } from '../extension-api.ts'
import type { SidebarSteps } from '../projects.ts'
import {
  useAllProjects, useAllThreads, useDestinations, useMachines, useNarrowing, useProjects, useSelection, useSettingsDialog, useShell, useSnoozedAll, type Narrowing,
} from '../state.tsx'
import { BackMark, SnoozeMenu, snoozable } from '../snooze.tsx'
import { conversationOn } from './conversation.ts'
import { leadDraft, otherLeads } from './draft.ts'
import {
  ago, draftedRow, focusOn, foldable, homely, INACTIVE, inactive, isLane, keyOf, PINNED, pinnedRows, projectRows, rowWord, seatOf, several, shownPinned,
  shownRows, sidebarSteps, threadFold, treeLines,
  under, usedFolders, wordOf, type At, type Folded, type Line, type PinnedAt, type ProjectRow, type Recent, type Seat, type Sort,
  type Source, type Tone, type TreeLine, type Word,
} from './model.ts'
import { draftId } from '../history.ts'
import { promptDrop, stage, threadDrop, threadTarget, type Drop } from './drop.ts'
import { failure, focusStore, footOpenStore, footRoomStore, sayFailure, foldStore, PROJECT_PINS, projectFocusAction, readSidebarState, recentStore, setFocus, setFold, sortStore } from './state.ts'
import { Foot } from './foot.tsx'
import { footLines } from './foot-model.ts'
import { ThreadCard } from './card.tsx'
import { swipedJustNow, useCoarse, useRowSwipe } from './swipe.tsx'
import { ProblemNote, Unreachable, useProblem, type Failed } from './problem.tsx'
import { heldAt, heldClass, holdClicks, useHeld, useHeldRow } from './held.ts'
import './styles.css'

/**
 * The sidebar's own registrations, the core's: the project focus action; the conversation last opened in each project,
 * as one is shown from anywhere (a row, ⌘L, a link); New project landing in the project's empty conversation; and a
 * failure where nothing else can say it, said in the window (`sayFailure`).
 */
export function registerSidebar(core: UiApi) {
  readSidebarState()
  core.action(projectFocusAction)
  // A conversation opened, from here or anywhere: the one its project's row shows and opens next. Any thread at a
  // project's top level is kept, but the row only opens one its machine names as the project's.
  core.on('select', ({ selection }) => {
    const thread = core.window.thread
    if (!selection || thread?.id !== selection.thread || !thread.project.id || thread.parent || thread.parentAt) return
    const project = thread.project.id
    const recent = recentStore.get()
    if (recent[project]?.machine === selection.machine && recent[project]?.thread === selection.thread) return
    recentStore.set({ ...recent, [project]: { machine: selection.machine, thread: selection.thread } })
  })
  // A project made (or a folder added to one) in this window's New project: its empty conversation there, unless that
  // machine has one of it already.
  core.on('project.made', ({ machine, project }) => {
    const daemon = core.window.machines.find((m) => m.id === machine)?.machine?.id
    if (daemon && conversationOn(project, daemon)) return
    const draft = leadDraft(machine, project, otherLeads(project, machine, core.window.machines, core.window.threads))
    if (!draft) return
    void core.dispatch('thread.draft', draft).catch((error: unknown) => sayFailure('Projects', `Couldn’t open ${project.name}’s conversation`, error))
  })
  core.slot('overlay', Failure)
}

/** A failure where nothing else can say it (`sayFailure`), said in the window until it's dismissed. */
function Failure() {
  const said = failure.use()
  const close = () => failure.set(null)
  if (!said) return null
  return <Dialog title={said.title} size="small" onClose={close} footer={<Button variant="primary" onClick={close}>OK</Button>}><span className="superego-selectable">{said.text}</span></Dialog>
}

/** The leads a project has on machines other than one, for its lead conversation's line (`otherLeads`). */
function useOtherLeads() {
  const machines = useMachines()
  const projects = useAllProjects()
  const threads = useAllThreads()
  return (project: string, machine: string) => {
    const record = projects[machine]?.find((p) => p.id === project)
    return record ? otherLeads(record, machine, machines, threads) : []
  }
}

/**
 * The model: `all`, every project's row; `rows` and `pinned`, what shows (focused on a project, its row and its pinned
 * threads: `focusOn`; Inactive folded, the inactive but the one open: `shownRows`); `inactive`, how many projects the
 * Inactive section holds (none while focused); `focus`, the project focused on, if it's listed; `steps`, what ⌘⇧[ and
 * ⌘⇧] step through.
 */
export type SidebarModel = {
  sources: Source[]; ready: boolean; all: ProjectRow[]; rows: ProjectRow[]; inactive: number; pinned: PinnedAt[]; outside: At[]; outsideUnder: Map<string, At[]>; folded: Folded; focus?: ProjectRow
  /** Superego's threads under its row at the foot, as they show (`footLines`), and how many more All threads has. */
  foot: { lines: Line[]; more: number }
  steps: SidebarSteps
  /** While something narrows it: how many of the projects' threads it hides and shows. */
  narrowed: { hidden: number; shown: number }
}

/** Whether two records hold the same values, by identity (each machine's list, as the window keeps it). */
const sameRecord = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

/** The last model worked out, and what from: the sidebar, its steps and its covers read the one. */
let last: {
  machines: unknown; projects: Record<string, unknown>; threads: unknown; selection: string; draft: string; sort: Sort; recent: Recent; folds: readonly string[]; pins: string
  projectPins: unknown; focus: string | null; narrowing: Narrowing | undefined; footOpen: boolean; footRoom: number; model: SidebarModel
} | undefined

/**
 * Each machine's threads as the sidebar takes them: while something narrows it (`superego.sidebarFilter`), those it
 * lets through, the one shown and each project's conversations (a row's head) kept; and how many of the projects'
 * threads it hides and shows, for its footer.
 */
function narrowed(sources: Source[], narrowing: Narrowing | undefined, selection: { machine: string; thread: string } | undefined): { sources: Source[]; hidden: number; shown: number } {
  if (!narrowing) return { sources, hidden: 0, shown: 0 }
  let hidden = 0, shown = 0
  const list = sources.map((source) => {
    const daemon = source.machine.machine?.id
    const heads = new Set((source.projects ?? []).flatMap((p) => { const id = daemon && conversationOn(p, daemon); return id ? [id] : [] }))
    const threads = source.threads?.filter((thread) => {
      const kept = heads.has(thread.id) || (selection?.machine === source.machine.id && selection.thread === thread.id) || narrowing.shows(source.machine.id, thread)
      if (thread.project.id && !heads.has(thread.id)) { if (kept) shown++; else hidden++ }
      return kept
    })
    return { ...source, threads }
  })
  return { sources: list, hidden, shown }
}

/**
 * The sidebar's model, one for every part of it (the list drawn, what ⌘⇧[ and ⌘⇧] step through, what ⌘1–⌘9 open):
 * the machines' projects and threads as sources, a machine the window doesn't reach with what it last heard; the rows;
 * the steps. Worked out once per change, whichever part asks first.
 */
export function useSidebarModel(): SidebarModel {
  const machines = useMachines()
  const projects = useAllProjects({ offline: true })
  const threads = useAllThreads()
  // A destination covers the return place without changing which rows fit through folds and filters.
  const { selection, draft } = useDestinations().previous
  const sort = sortStore.use()
  const recent: Recent = recentStore.use()
  const folds = foldStore.use()
  // The pins (the app's), as they were pinned: none while Show pinned is off, or while something narrows the sidebar.
  const { pins: threadPins } = useProjects()
  const [showPinned] = useAppSetting<boolean>(SHOW_PINNED)
  const narrowing = useNarrowing()
  const shownPins = showPinned === false || narrowing ? [] : threadPins
  const pins = shownPins.map((pin) => `${pin.machine}/${pin.thread}`).join(' ')
  const picked = selection ? `${selection.machine}/${selection.thread}` : ''
  // A project's empty conversation shown: its row stays in sight under a folded Inactive.
  const drafting = draft?.conversation ? `${draft.machine}\u0000${draft.cwd ?? ''}` : ''
  // The projects pinned (yours, every window's), first pinned first; and the one this window is focused on.
  const projectPins = useProjectPins()
  const focus = focusStore.use()
  const footOpen = footOpenStore.use()
  const footRoom = footRoomStore.use()
  if (last && last.machines === machines && sameRecord(last.projects, projects) && last.threads === threads && last.selection === picked && last.draft === drafting && last.sort === sort && last.recent === recent && last.folds === folds && last.pins === pins
    && last.projectPins === projectPins && last.focus === focus && last.narrowing === narrowing
    && last.footOpen === footOpen && last.footRoom === footRoom) return last.model
  const { sources, hidden, shown } = narrowed(machines.filter((m) => m.state !== 'disabled').map((machine): Source => ({
    machine: machineAuthUrl(machine) ? { ...machine, signIn: true } : machine, projects: projects[machine.id], threads: threads[machine.id],
  })), narrowing, selection)
  const { rows: all, outside, outsideUnder } = projectRows(sources, selection, sort, recent, projectPins)
  const folded: Folded = new Set(folds)
  const { rows: focusedRows, pinned: pinnedAt } = focusOn(all, pinnedRows(sources, all, shownPins), focus)
  // Focused on a project, it shows whatever it is: no Inactive section.
  const rows = focus ? focusedRows : shownRows(focusedRows, folded, draftedRow(focusedRows, draft)?.id)
  const focused = all.find((row) => row.id === focus)
  const foot = footLines(outside, footOpen, footRoom, selection, outsideUnder)
  const model: SidebarModel = {
    sources, ready: projects.local !== undefined, all, rows, inactive: focus ? 0 : focusedRows.filter(inactive).length,
    pinned: pinnedAt, outside, outsideUnder, folded, ...(focused ? { focus: focused } : {}), foot,
    steps: sidebarSteps(rows, selection, folded, pinnedAt, foot.lines), narrowed: { hidden, shown },
  }
  last = { machines, projects, threads, selection: picked, draft: drafting, sort, recent, folds, pins, projectPins, focus, narrowing, footOpen, footRoom, model }
  return model
}

const NO_PINS: string[] = []

/** The projects pinned (yours, every window's), first pinned first. */
function useProjectPins(): string[] {
  const [pins] = useAppSetting<string[]>(PROJECT_PINS)
  return Array.isArray(pins) ? pins : NO_PINS
}

/**
 * Open a project as its row does: the conversation last opened of it (`ProjectRow.lead`), or `on` a machine, with the
 * panes its extensions open beside a conversation (`PaneKind.conversation`: Lead's board) that it hasn't open (`front`:
 * and those it has brought forward); else its empty conversation where it runs (on several machines, the first the
 * window reaches).
 */
export function useOpenProject() {
  const { select } = useSelection()
  const { draftThread } = useShell()
  const registry = useRegistry()
  const otherLeadsOf = useOtherLeads()
  return async (row: ProjectRow, on?: Seat, drop?: Drop, front = false) => {
    const lead = on ? on.lead : row.lead
    if (lead) {
      if (drop) stage(threadTarget(lead.machine, lead.thread.id), drop)
      select({ machine: lead.machine, thread: lead.thread.id })
      if (!row.machines.find((m) => m.id === lead.machine)?.online) return
      for (const kind of conversationPanes(registry, { machine: lead.machine, thread: lead.thread })) {
        const open = lead.thread.panes?.find((p) => p.kind === kind)
        if (open) {
          if (front) await registry.router.dispatch('pane.focus', { thread: lead.thread.id, pane: open.id }, { machine: lead.machine, source: 'sidebar' })
          continue
        }
        await registry.router.dispatch('pane.open', { thread: lead.thread.id, kind }, { machine: lead.machine, source: 'sidebar' })
      }
      return
    }
    const seat = on ?? (several(row) ? row.machines.find((m) => m.online) : seatOf(row)?.online ? seatOf(row) : undefined)
    if (!seat) throw new Unreachable(row.id, row.name)
    const draft = leadDraft(seat.id, { name: row.name, paths: [seat.path], ...(seat.conversationProfile ? { conversationProfile: seat.conversationProfile } : {}) }, otherLeadsOf(row.id, seat.id))
    if (!draft) throw new Error(`${row.name} has no folder on ${seat.label}`)
    if (drop) stage(draftId(draft), drop)
    draftThread(draft)
  }
}

/**
 * The sidebar. On a phone: `onCommands`, ⌘ at the Settings row's end opens Commands (there's no ⌘K to press);
 * `onNewThread`, New thread at the end of its head (the bar's trailing button opens a pane there).
 */
export function Sidebar({ model, onCommands, onNewThread }: { model: SidebarModel; onCommands?: () => void; onNewThread?: () => void }) {
  const { sources, ready, all, rows, pinned, outside, foot, folded, focus } = model
  // Inactive projects under a heading of their own that folds them (`INACTIVE`); none to hold, or focused, no heading.
  const sectioned = model.inactive > 0
  const top = sectioned ? rows.filter((row) => !inactive(row)) : rows
  const focusing = focusStore.use()
  // A fold of a project no longer listed (deleted), or a thread (archived), goes, once every machine has said what it has.
  // So does focus on a project that's gone.
  const heard = ready && sources.every((s) => s.projects !== undefined && s.threads !== undefined)
  useEffect(() => {
    if (!heard) return
    const listed = new Set([PINNED, INACTIVE, ...all.flatMap((row) => [row.id, ...row.threads.map(threadFold)])])
    const gone = [...folded].filter((id) => !listed.has(id))
    if (gone.length) setFold(gone, false)
    if (focusing && !all.some((row) => row.id === focusing)) setFocus(null)
  }, [heard, all, folded, focusing])
  const sort = sortStore.use()
  const { problem, failed, attempt, dismiss } = useProblem(all)
  const narrowing = useNarrowing()
  // ⌃T comes here from wherever the keyboard is.
  const focusKeys = useShortcut('focus.sidebar')
  // ⌘- and ⇧-clicks on threads' rows hold them (held.ts).
  const { selection, select } = useSelection()
  const holding = useHeld().length > 0
  const holds = holdClicks({ shown: selection && `${selection.machine}/${selection.thread}`, show: (key) => select(heldAt(key)) })
  return (
    // Esc, focused on a project: out of it first (the shell's Esc, back to the prompt, the next one).
    <div className={`psb ${ready ? 'is-ready' : ''} ${holding ? 'is-holding' : ''}`} data-focus-scope {...shortcutAttributes(focusKeys)} {...holds} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !focusing || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      event.preventDefault()
      setFocus(null)
    }}>
      <Head sort={sort} onSort={(next) => sortStore.set(next)} failed={failed} title={narrowing?.by.find((n) => n.title)?.title} onNewThread={onNewThread} />
      <div className="psb__body">
      <ProblemNote problem={problem} onDismiss={dismiss} />
      {focusing && <FocusBar row={focus} />}
      {ready && pinned.length > 0 && <Pinned pinned={pinned} rows={all} folded={folded.has(PINNED)} />}
      {!ready ? null : all.length === 0 ? <Empty sources={sources} /> : (
        <div className="psb-list">
          {top.map((row) => (
            <Row key={row.id} row={row} index={rows.indexOf(row)} folds={folded} folded={folded.has(row.id)} failed={failed} attempt={attempt} />
          ))}
          {sectioned && (
            <Inactive count={model.inactive} folded={folded.has(INACTIVE)}>
              {rows.filter(inactive).map((row) => (
                <Row key={row.id} row={row} index={rows.indexOf(row)} folds={folded} folded={folded.has(row.id)} failed={failed} attempt={attempt} />
              ))}
            </Inactive>
          )}
        </div>
      )}
      {narrowing && <Narrowed narrowing={narrowing} counts={model.narrowed} />}
      </div>
      <Foot outside={outside} lines={foot.lines} more={foot.more} onCommands={onCommands} />
    </div>
  )
}

/**
 * At the end of the projects while something narrows them: its own word (`SidebarFilter.footer`), else, while it hides
 * any, how many.
 */
function Narrowed({ narrowing, counts }: { narrowing: Narrowing; counts: { hidden: number; shown: number } }) {
  const Footer = narrowing.by.find((n) => n.footer)?.footer
  if (Footer) return <div className="psb__narrowed"><Footer hidden={counts.hidden} shown={counts.shown} /></div>
  return counts.hidden > 0 ? <div className="psb__narrowed psb__narrowed--count">{counts.hidden} hidden</div> : null
}

/**
 * Focused on a project: a bar saying which, above it, and × (or Esc in the sidebar) to see every project again. A
 * project not listed (yet: its machine not heard) is "a project".
 */
function FocusBar({ row }: { row: ProjectRow | undefined }) {
  return (
    <div className="psb-focus" role="status">
      {row && <ProjectIcon machine={(row.machines.find((m) => m.online) ?? row.machines[0])?.id ?? 'local'} project={row} size={14} />}
      <span className="psb-focus__text">Focused on <strong>{row?.name ?? 'a project'}</strong></span>
      <IconButton label="Show all projects" className="psb-focus__leave" onClick={() => setFocus(null)}><XIcon size={12} aria-hidden /></IconButton>
    </div>
  )
}

/**
 * "Projects" (or what narrows it), extensions' buttons, ⌕ (All threads), the ··· menu (the order, Show pinned), + (New
 * project) and, on a phone, New thread (`onNewThread`).
 */
function Head({ sort, onSort, failed, title, onNewThread }: { sort: Sort; onSort(sort: Sort): void; failed: Failed; title?: string | undefined; onNewThread?: (() => void) | undefined }) {
  const { newProject } = useShell()
  const dispatch = useRegistry().router.dispatch
  const commandsKeys = useShortcut('app.palette')
  const findKeys = useShortcut('app.navigator')
  // Show pinned: the app's setting, as Threads' menu has it (the same, both ways).
  const [showPinned, setShowPinned] = useAppSetting<boolean>(SHOW_PINNED)
  return (
    <div className="psb__head">
      <span className="psb__title">{title ?? 'Projects'}</span>
      <span className="psb__actions">
        <Slot name="sidebar.heading" props={{}} />
        <IconButton label="All threads" keys={findKeys} className="psb__find"
          onClick={() => void dispatch('app.navigator', {}, { source: 'sidebar' }).catch(failed('Couldn’t open All threads'))}>
          <MagnifyingGlassIcon size={14} aria-hidden />
        </IconButton>
        <Menu.Root>
          <Menu.Trigger render={<IconButton label="Projects options" />}><DotsThreeIcon size={16} weight="bold" aria-hidden /></Menu.Trigger>
          <Menu.Popup>
            <Menu.Item hint={commandsKeys} onClick={() => void dispatch('app.palette', {}, { source: 'sidebar' }).catch(failed('Couldn’t open Commands'))}>Commands</Menu.Item>
            <Menu.Separator />
            <Menu.Group>
              <Menu.GroupLabel>Sort</Menu.GroupLabel>
              <Menu.RadioGroup value={sort} onValueChange={(value) => onSort(value as Sort)}>
                <Menu.RadioItem value="created">Newest first</Menu.RadioItem>
                <Menu.RadioItem value="name">Alphabetical</Menu.RadioItem>
              </Menu.RadioGroup>
            </Menu.Group>
            <Menu.Separator />
            <Menu.CheckboxItem checked={showPinned !== false} onCheckedChange={(checked) => void setShowPinned(checked).catch(failed(`Couldn’t ${checked ? 'show' : 'hide'} the pinned`))}>Show pinned</Menu.CheckboxItem>
          </Menu.Popup>
        </Menu.Root>
        <IconButton label="New project…" className="psb__new" onClick={() => newProject()}>
          <PlusIcon size={14} aria-hidden />
        </IconButton>
        {onNewThread && (
          <IconButton label="New thread" className="psb__new-thread" onClick={onNewThread}>
            <NotePencilIcon size={14} aria-hidden />
          </IconButton>
        )}
      </span>
    </div>
  )
}

/**
 * `folds`: everything folded (the row's, its threads'); `folded`, the row is; `index`, its place among the rows (⌘1–⌘9);
 * `failed` and `attempt`, the sidebar's problem (`useProblem`).
 */
type RowProps = {
  row: ProjectRow; index: number; folds: Folded; folded: boolean; failed: Failed
  attempt(of: string, doing: string, run: () => Promise<unknown>): void
}

/**
 * A project's row: its word from its threads' unread and what waits on you in them (`rowWord`), the most pressing
 * across its machines; one only on machines the window doesn't reach, greyed, says so.
 */
function Row(props: RowProps) {
  const { selection } = useSelection()
  // A machine offline's threads say what they did when last heard: not what the project's doing now.
  return <ProjectLines {...props} word={rowWord(props.row, selection)} />
}

const SHAPE: Partial<Record<Tone, GlyphShape>> = { blocked: 'question', working: 'working', done: 'done' }

/** The shapes an other thread's row marks before its title, as the Threads list does: those that want a look, and working. */
const MARKED = new Set(['working', 'done', 'question', 'permission', 'signin', 'error'])

/**
 * What a thread's line marks before its title (`MARKED`), in a column every line keeps, marked or not (a lead's too),
 * as Threads keeps its status column: titles one above another line up, a lane's a step in from its lead's.
 */
export function Mark({ thread, doing }: { thread?: ThreadInfo; doing?: Doing | undefined }) {
  if (thread && doing) return <Glyph shape="working" quiet label={doing} />
  return thread && MARKED.has(statusShape(thread.status, thread.quiet)) ? <StatusGlyph status={thread.status} quiet={thread.quiet} /> : null
}

/** A machine's mark by its seat in a project: as the window has the machine now (asleep, say). */
function SeatMark({ seat }: { seat: Seat | undefined }) {
  const machine = useMachines().find((m) => m.id === seat?.id)
  return <MachineMark machine={machine ?? seat} />
}

/**
 * A thread's row's end: how long ago it was last active, or what's being done about it in a word (`doing`); before it,
 * where it is on a machine of its own, or on its way to one (a start's), its icon.
 */
function RowEnd({ machine, thread, doing }: { machine: MachineEntry | undefined; thread: ThreadInfo; doing: Doing | undefined }) {
  const job = useJob(machine?.id ?? '', thread.id)
  const own = machine?.thread !== undefined ? machine : isStart(thread.id) && job?.kind ? { id: 'local', kind: job.kind, state: 'connected' as const } : undefined
  const said = doing ?? (isCancelled(thread, job) ? 'not started' : ago(thread.activeAt))
  return own ? <span className="psb-row-end"><OwnMark machine={own} />{said}</span> : <>{said}</>
}

/** A word as a row says it: its glyph and its text; quiet, how long ago (`at`). */
function Said({ word, at, short }: { word: Word; at: number; short?: boolean }) {
  const shape = SHAPE[word.tone]
  if (word.tone === 'idle') return <span className="psb-row__ago">{ago(at)}</span>
  // A lead's own line says its lanes briefly: "2 lanes".
  const text = short ? word.text.replace(/ working$/, '') : word.text
  return <span className={`psb-word psb-word--${word.tone}`}>{shape && <Glyph shape={shape} />}<span className="psb-word__text">{text}</span></span>
}

const sameTree = (a: TreeLine | undefined, b: TreeLine | undefined) =>
  a === b || (Boolean(a && b) && a!.level === b!.level && a!.more === b!.more && a!.through.join() === b!.through.join())

const sameSeat = (a: Seat | undefined, b: Seat | undefined) =>
  a === b || (Boolean(a && b) && a!.id === b!.id && a!.label === b!.label && a!.colour === b!.colour && a!.online === b!.online)

/** A thread's line in a project (or the foot), skipped when its thread, placement, selection and seat haven't changed. */
export const ThreadRow = memo(function ThreadRow({ line, tree, seat, chip, lane, selected, failed, onSelect }: {
  line: Line; tree?: TreeLine | undefined; seat: Seat | undefined; chip: boolean; lane: boolean; selected: boolean
  failed(doing: string): (error: unknown) => void; onSelect(selection: { machine: string; thread: string }): void
}) {
  const onOpen = useCallback(() => onSelect({ machine: line.at.machine, thread: line.at.thread.id }), [onSelect, line.at.machine, line.at.thread.id])
  return (
    <ThreadMenu at={line.at} failed={failed}>
      <ThreadLine line={line} tree={tree} seat={seat} chip={chip} selected={selected} lane={lane} onOpen={onOpen} />
    </ThreadMenu>
  )
}, (a, b) =>
  a.line.at.machine === b.line.at.machine && a.line.at.thread === b.line.at.thread
  && a.line.depth === b.line.depth && a.line.fold === b.line.fold && a.line.folded === b.line.folded && sameTree(a.tree, b.tree)
  && sameSeat(a.seat, b.seat) && a.chip === b.chip && a.lane === b.lane
  && a.selected === b.selected && a.failed === b.failed && a.onSelect === b.onSelect)

/**
 * The two lines, and under them a line per machine's lead where it runs on several, then its other threads; folded,
 * the row alone (and the thread shown, if it's one of those).
 */
function ProjectLines({ row: given, index, folds, folded, word, failed, attempt }: RowProps & { word: Word }) {
  // ⌘1–⌘9 go to the first nine, in this order (`project.goto1`…).
  const gotoKeys = useShortcut(index >= 0 && index < 9 ? `project.goto${index + 1}` : '')
  const { select } = useSelection()
  const { selection, keep } = useLit()
  const narrow = useNarrow()
  const openProject = useOpenProject()
  const lit = (at: At) => selection?.machine === at.machine && selection.thread === at.thread.id
  const { row, drafting } = useDrafted(given)
  const lines = several(row)
  const lead = row.lead
  const seat = seatOf(row)
  const machineOf = (machine: string) => row.machines.find((m) => m.id === machine)
  const shown = under(row, folds, keep)
  // Its lines a tree under the row, guides drawn to each.
  const tree = treeLines(row, shown)
  const canFold = foldable(row)
  // On one machine, the row is its conversation: held as a thread's line is.
  const holdKey = !lines && lead ? keyOf(lead) : undefined
  const held = heldClass(useHeldRow(holdKey))
  // Opening it, anywhere: what failed to open it before goes once it opens.
  const open = (doing: string, on?: Seat) => attempt(`open:${row.id}`, doing, () => openProject(row, on))
  // ← and → on the row: fold it, unfold it.
  const foldKeys = (event: KeyboardEvent<HTMLLIElement>) => {
    if (!canFold || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    setFold([row.id], event.key === 'ArrowLeft')
  }
  return (
    <section className={`psb-project ${folded ? 'is-folded' : ''} ${row.open ? 'is-open' : ''}`} data-of={row.id}>
      <List>
        <RowMenu row={row} failed={failed} onLead={(seat) => open(`Opening ${row.name} on ${seat.label}`, seat)}>
          <ListItem {...promptDrop((drop) => openProject(row, undefined, drop))} data-project={row.id} {...shortcutAttributes(gotoKeys)} className={`psb-row ${row.open ? 'is-open' : ''} ${row.offline ? 'is-stale' : ''} ${folded ? 'is-folded' : ''} ${held}`} data-hold={holdKey}
            selected={Boolean(drafting) || (!lines && Boolean(lead && lit(lead)))}
            {...(canFold ? { 'aria-expanded': !folded } : {})} onKeyDown={foldKeys}
            leading={<ProjectIcon machine={(row.machines.find((m) => m.online) ?? row.machines[0])?.id ?? 'local'} project={row} size={narrow ? 18 : 16} />}
            onClick={() => open(`Opening ${row.name}`)}>
            <span className="psb-row__name">
              <span className="psb-row__title">{row.name}</span>
              {row.pinned && <PushPinIcon className="psb-pin" size={10} weight="fill" aria-label="Pinned project" />}
              {!lines && <SeatMark seat={seat} />}
            </span>
            <span className="psb-row__line">
              {lines
                ? <span className="psb-row__work psb-row__count">{row.running.length} machines</span>
                : lead && <span className="psb-row__work">{lead.thread.title}</span>}
              {!lines && lead && <PinMark at={lead} />}
              {!lines && lead && <BackMark thread={lead.thread} />}
              <Said word={word} at={row.activeAt} />
            </span>
            <span className="psb-row__badges"><ProjectBadges row={row} /></span>
            {canFold && (
              <button type="button" tabIndex={-1} className="psb-caret" aria-expanded={!folded} aria-label={`${folded ? 'Expand' : 'Collapse'} ${row.name}`}
                onClick={(event) => { event.stopPropagation(); setFold([row.id], !folded) }}>
                <CaretRightIcon size={10} weight="bold" aria-hidden />
              </button>
            )}
          </ListItem>
        </RowMenu>
        {shown.map((line, i) => {
          // A machine whose projects aren't heard yet has no seat: its thread's line is drawn without one.
          const seat = machineOf(line.at.machine)
          // On one machine the row names it; a lane its lead started on another says where it runs.
          return line.lead && seat
            ? (
              <ThreadMenu key={keyOf(line.at)} at={line.at} failed={failed}>
                <LeadLine project={row.id} seat={seat} line={line} tree={tree[i]} selected={lit(line.at)}
                  onOpen={() => open(`Opening ${row.name} on ${seat.label}`, seat)} />
              </ThreadMenu>
            )
            : <ThreadRow key={keyOf(line.at)} line={line} tree={tree[i]} seat={seat} chip={lines || line.at.machine !== seatOf(row)?.id} selected={lit(line.at)}
                lane={isLane(line.at, row.leads)} failed={failed} onSelect={select} />
        })}
        {!folded && <SnoozedLink row={row} failed={failed} />}
      </List>
    </section>
  )
}

/** What extensions count of a project (`project.badge`), as this computer has it, else the first machine reached. */
function ProjectBadges({ row }: { row: ProjectRow }) {
  const machines = useMachines()
  const on = row.machines.flatMap((seat) => machines.find((m) => m.id === seat.id && isLive(m)) ?? [])
  const machine = on.find((m) => m.id === 'local') ?? on[0]
  if (!machine) return null
  return <Slot name="project.badge" props={{ machine, project: { id: row.id, name: row.name }, ...(row.lead ? { conversation: { machine: row.lead.machine, thread: row.lead.thread.id } } : {}) }} />
}

/** How many of a project's threads are snoozed, on its machines. */
function useSnoozedIn(row: ProjectRow): number {
  const snoozed = useSnoozedAll()
  return row.machines.reduce((n, seat) => n + (snoozed[seat.id]?.filter((t) => t.project.id === row.id).length ?? 0), 0)
}

/** At the end of an unfolded project with snoozed threads: how many, to All threads' Snoozed. */
function SnoozedLink({ row, failed }: { row: ProjectRow; failed: Failed }) {
  const count = useSnoozedIn(row)
  const dispatch = useRegistry().router.dispatch
  if (!count) return null
  return (
    <li className="psb-snoozed" role="presentation">
      <button type="button" className="psb-snoozed__link" onClick={() => void dispatch('app.navigator', { snoozed: true }, { source: 'sidebar' }).catch(failed('Couldn’t open the snoozed threads'))}>
        {count} snoozed
      </button>
    </li>
  )
}

/**
 * What the rows light: the thread shown (or the draft), but none while Settings shows in its place (its own row lit
 * then). On a phone, Settings is a sheet over it all.
 */
/**
 * A project's row as the sidebar (open or collapsed) shows it: its conversation on one of its machines shown, not
 * started yet (`drafting`, that machine), the project is open, its row selected.
 */
export function useDrafted(given: ProjectRow): { row: ProjectRow; drafting: Seat | undefined } {
  const { draft: drafted } = useLit()
  const otherLeadsOf = useOtherLeads()
  const drafting = drafted && given.machines.find((seat) => {
    const draft = leadDraft(seat.id, { name: given.name, paths: [seat.path], ...(seat.conversationProfile ? { conversationProfile: seat.conversationProfile } : {}) }, otherLeadsOf(given.id, seat.id))
    return Boolean(draft && drafted.machine === draft.machine && drafted.cwd === draft.cwd && drafted.profile === draft.profile)
  })
  return { row: drafting ? { ...given, open: true } : given, drafting }
}

export function useLit() {
  const { selection, draft } = useSelection()
  const settings = useSettingsDialog()
  const narrow = useNarrow()
  const keep = useDestinations().previous.selection
  return settings.open && !narrow ? { selection: undefined, keep: undefined, draft: undefined } : { selection, keep, draft }
}

/**
 * A line's place: how far in (`--depth`, `data-depth`, which ← goes up by), and, folded, so. In a project's tree, its
 * level (`--psb-level`) and its guides (`--psb-tree`, styles.css draws them).
 */
const placed = (line: Line, tree?: TreeLine) => ({
  'data-depth': line.depth,
  ...(line.depth || tree ? { style: { ...(line.depth ? { '--depth': line.depth } : {}), ...(tree ? { '--psb-level': tree.level, '--psb-tree': guides(tree) } : {}) } as CSSProperties } : {}),
  ...(line.fold ? { 'aria-expanded': !line.folded } : {}),
})

/**
 * A tree line's guides, as backgrounds: the line down from its parent (on past it to its next sibling, or ending at it)
 * with its arm across to it, and the lines of the levels above passing by. A level's guide runs under its parent's
 * glyph: the project's icon (`--psb-tree-x`), a step (`--psb-tree-step`) in for each level.
 */
const GUIDE = 'linear-gradient(var(--psb-guide), var(--psb-guide))'
const guideAt = (level: number) => `calc(var(--psb-tree-x) + ${level - 1} * var(--psb-tree-step))`
const guides = ({ level, more, through }: TreeLine) => [
  ...through.map((k) => `${GUIDE} ${guideAt(k)} 0 / 1px 100% no-repeat`),
  `${GUIDE} ${guideAt(level)} 0 / 1px ${more ? '100%' : '50%'} no-repeat`,
  `${GUIDE} ${guideAt(level)} 50% / var(--psb-tree-arm) 1px no-repeat`,
].join(', ')

/**
 * A machine's conversation, a line of its project's on several: named after its machine ("This computer", "workbox"),
 * its chip and its word; offline, muted. Its lanes under it fold by its caret.
 */
function LeadLine({ project, seat, line, tree, selected, onOpen }: { project: string; seat: Seat; line: Line; tree?: TreeLine | undefined; selected: boolean; onOpen(): void }) {
  const { selection } = useSelection()
  const lead = line.at
  const word = wordOf({ leads: [lead], threads: seat.family }, selection)
  const held = heldClass(useHeldRow(keyOf(lead)))
  return (
    <ListItem {...threadDrop(lead, onOpen)} data-of={project} data-machine={seat.id} data-hold={keyOf(lead)} leading={<Mark />} className={`psb-other psb-lead ${seat.online ? '' : 'is-stale'} ${line.folded ? 'is-folded' : ''} ${held}`} selected={selected} onClick={onOpen}
      onKeyDown={(event) => lineKeys(event, line)} {...placed(line, tree)}
      trailing={seat.online ? <Said word={word} at={lead.thread.activeAt} short /> : <span className="psb-word psb-word--none">{seat.signIn ? 'sign in' : 'offline'}</span>}>
      <span className="psb-other__name" title={lead.thread.title}>
        <span className={`psb-other__title ${unread(lead.thread) && seat.online ? 'is-unread' : ''}`}>{seat.label}</span>
        <PinMark at={lead} />
        <BackMark thread={lead.thread} />
        <SeatMark seat={seat} />
      </span>
      <LineCaret line={line} />
    </ListItem>
  )
}

/**
 * A thread's line under its project: a lane, another thread, or one either started, a step in for each it's under.
 * Marked before its title (working, or what wants a look), its title semibold while unread, extensions' marks after it
 * (`thread.badge`); its machine's chip on a project on several (on one, the row names it, but for a lane started on
 * another machine). Muted on a machine offline.
 */
export function ThreadLine({ line, tree, seat, chip, lane, selected, onOpen }: { line: Line; tree?: TreeLine | undefined; seat: Seat | undefined; chip: boolean; lane: boolean; selected: boolean; onOpen(): void }) {
  const { thread } = line.at
  // Its machine's chip even where the project has no folder there the window has heard of.
  const machine = useMachines().find((m) => m.id === line.at.machine)
  const doing = useDoing(machine, thread)
  const swipe = useLineSwipe(line.at)
  const held = heldClass(useHeldRow(keyOf(line.at)))
  return (
    <Carded at={line.at}>
      <ListItem {...threadDrop(line.at, onOpen)} {...swipe.rowProps} className={`psb-other ${lane ? 'psb-lane' : ''} ${line.at.offline ? 'is-stale' : ''} ${line.folded ? 'is-folded' : ''} ${held} ${swipe.rowProps.className ?? ''}`} selected={selected}
        data-thread={keyOf(line.at)} data-hold={keyOf(line.at)} {...placed(line, tree)}
        leading={<Mark thread={thread} doing={doing} />}
        onKeyDown={(event) => lineKeys(event, line)} onClick={onOpen} trailing={<RowEnd machine={machine} thread={thread} doing={doing} />}>
        <span className="psb-other__name">
          <span className={`psb-other__title ${unread(thread) && !line.at.offline ? 'is-unread' : ''}`}>{thread.title}</span>
          <PinMark at={line.at} />
          <BackMark thread={thread} />
          {machine && <Slot name="thread.badge" props={{ machine, thread }} />}
          {chip && machine?.thread === undefined && <MachineMark machine={machine ?? seat} />}
        </span>
        <LineCaret line={line} />
        {swipe.actions}
      </ListItem>
    </Carded>
  )
}

/** A thread's line (or its button, collapsed) with its card, shown while it's pointed at (card.tsx); on a machine the window doesn't know, none. */
export function Carded({ at, children }: { at: At; children: ReactElement }) {
  const machine = useMachines().find((m) => m.id === at.machine)
  return machine ? <HoverCard card={<ThreadCard machine={machine} thread={at.thread} />}>{children}</HoverCard> : children
}

/**
 * On a phone, under a finger, a thread's line swipes (swipe.tsx): right, Pin (or Unpin); left, More (the thread's
 * sheet) and Archive, a full swipe's.
 */
function useLineSwipe(at: At) {
  const narrow = useNarrow()
  const finger = useCoarse()
  const { threadMenu } = useShell()
  const dispatch = useRegistry().router.dispatch
  const { pins } = useProjects()
  const pick = { machine: at.machine, thread: at.thread.id }
  const on = isPinned(pins, pick)
  const run = (id: string, params: Record<string, unknown>, options: { machine?: string } = {}) => () =>
    dispatch(id, params, { source: 'sidebar', ...options }).catch((error: unknown) => console.error(`The sidebar: ${id} on ${at.thread.title}`, error))
  return useRowSwipe({
    on: narrow && finger,
    leading: [{ id: 'pin', label: on ? 'Unpin' : 'Pin', icon: on ? PushPinSlashIcon : PushPinIcon, tone: 'pin', run: run(on ? 'thread.unpin' : 'thread.pin', pick) }],
    trailing: [
      { id: 'archive', label: 'Archive', icon: ArchiveIcon, tone: 'archive', run: run('thread.archive', { thread: at.thread.id }, { machine: at.machine }), leaves: true },
      { id: 'more', label: 'More', icon: DotsThreeIcon, tone: 'more', run: () => threadMenu(pick) },
    ],
  })
}

/** The caret that folds what a thread started, after its title, as a project's: shown on hover, and while folded. */
function LineCaret({ line }: { line: Line }) {
  if (!line.fold) return null
  const fold = line.fold
  return (
    <button type="button" tabIndex={-1} className="psb-caret" aria-expanded={!line.folded} aria-label={`${line.folded ? 'Expand' : 'Collapse'} ${line.at.thread.title}`}
      onClick={(event) => { event.stopPropagation(); setFold([fold], !line.folded) }}>
      <CaretRightIcon size={10} weight="bold" aria-hidden />
    </button>
  )
}

/**
 * A row's right-click (a long press): New thread in the project (⌘N's dialog, in its folder on the machine it runs
 * on, else the first the window reaches). Then Open on ▸ the machines with a conversation of the project, Start on ▸ those with a
 * folder of it and none yet, each in its colour, those out of reach not to be picked (`onLead`). On one machine, the
 * one item: Open conversation, or Start conversation. Then Pin project (or Unpin: yours, every window's,
 * `PROJECT_PINS`), Focus on project (or Show all projects: this window's). Then Edit project (its name and icon) and,
 * Project settings… (its default profile, and what extensions declared), on its first machine the window reaches (this computer, if it's
 * here); machines keep the project in step from there. Then Clone to ▸ the connected machines it isn't on yet (on one,
 * Clone to <it>…), from that machine (CloneProject.tsx).
 */
function RowMenu({ row, failed, onLead, children }: { row: ProjectRow; failed(doing: string): (error: unknown) => void; onLead(seat: Seat): void; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [cloneTo, setCloneTo] = useState<string>()
  const home = row.machines.find((m) => m.online)
  return (
    <>
      <ContextMenu.Root open={open} onOpenChange={setOpen}>
        <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
        <ContextMenu.Popup className="psb-row-menu">
          {open && <RowMenuItems row={row} failed={failed} onLead={onLead} onSettings={() => setSettings(true)} onClone={setCloneTo} onDelete={() => setDeleting(true)} />}
        </ContextMenu.Popup>
      </ContextMenu.Root>
      {settings && home && <RowSettingsDialog rowId={row.id} homeId={home.id} onClose={() => setSettings(false)} />}
      {cloneTo && home && <CloneProjectDialog projectId={row.id} sourceMachine={home.id} targetMachine={cloneTo} onClose={() => setCloneTo(undefined)} />}
      {deleting && home && <DeleteProjectDialog projectId={row.id} name={row.name} iconMachine={home.id} onClose={() => setDeleting(false)} />}
    </>
  )
}

/** Project settings dialog mounted only while open, keeping machine/project subscriptions out of idle rows. */
function RowSettingsDialog({ rowId, homeId, onClose }: { rowId: string; homeId: string; onClose(): void }) {
  const machine = useMachines().find((m) => m.id === homeId)
  const record = useAllProjects()[homeId]?.find((p) => p.id === rowId)
  if (!machine || !record) return null
  return <ProjectSettingsDialog machine={machine} project={record} onClose={onClose} />
}

/** The items of a project row's right-click menu: mounted only while the menu is open. */
function RowMenuItems({ row, failed, onLead, onSettings, onClone, onDelete }: {
  row: ProjectRow; failed(doing: string): (error: unknown) => void; onLead(seat: Seat): void
  onSettings(): void; onClone(machine: string): void; onDelete(): void
}) {
  const { editProject, newThread } = useShell()
  const newKeys = useShortcut('thread.new')
  const home = row.machines.find((m) => m.online)
  const runs = seatOf(row)
  const startOn = runs?.online ? runs : home
  const machines = useMachines()
  const record = useAllProjects()[home?.id ?? '']?.find((p) => p.id === row.id)
  // The machines it could be cloned onto (from `home`).
  const targets = home ? sharedOf(machines).filter((m) => isLive(m) && has(m, 'project-clone') && !row.machines.some((s) => s.id === m.id)) : []
  const focused = focusStore.use() === row.id
  const [projectPins, setProjectPins] = useAppSetting<string[]>(PROJECT_PINS)
  const togglePin = () => {
    const now = Array.isArray(projectPins) ? projectPins : []
    void setProjectPins(row.pinned ? now.filter((id) => id !== row.id) : [...now.filter((id) => id !== row.id), row.id])
      .catch(failed(`${row.pinned ? 'Unpinning' : 'Pinning'} ${row.name}`))
  }
  return (
    <>
      <Menu.Item disabled={!startOn} hint={startOn ? newKeys : 'offline'} onClick={() => startOn && newThread({ machine: startOn.id, cwd: startOn.path })}>New thread…</Menu.Item>
      <Menu.Separator />
      <Conversations seats={row.machines} onLead={onLead} />
      {row.machines.length > 0 && <Menu.Separator />}
      <Menu.Item onClick={togglePin}>{row.pinned ? 'Unpin project' : 'Pin project'}</Menu.Item>
      <Menu.Item onClick={() => setFocus(focused ? null : row.id)}>{focused ? 'Show all projects' : 'Focus on project'}</Menu.Item>
      {home && <Menu.Separator />}
      {home && <Menu.Item onClick={() => editProject({ machine: home.id, id: row.id })}>Edit project…</Menu.Item>}
      {home && record && <Menu.Item onClick={onSettings}>Project settings…</Menu.Item>}
      {targets.length === 1 && <Menu.Item data-machine={targets[0]!.id} onClick={() => onClone(targets[0]!.id)}>Clone to {targets[0]!.label}…</Menu.Item>}
      {targets.length > 1 && (
        <Menu.SubmenuRoot>
          <Menu.SubmenuTrigger>Clone to</Menu.SubmenuTrigger>
          <Menu.SubmenuPopup className="psb-lead-menu">
            {targets.map((m) => (
              <Menu.Item key={m.id} data-machine={m.id} onClick={() => onClone(m.id)}>
                <MachineDot className="psb-dot" machine={m} />{m.label}…
              </Menu.Item>
            ))}
          </Menu.SubmenuPopup>
        </Menu.SubmenuRoot>
      )}
      {home && <Menu.Separator />}
      {home && <Menu.Item className="psb-menu-danger" onClick={onDelete}>Delete project…</Menu.Item>}
    </>
  )
}

/** A seat's dot in a menu, in its machine's colour; a moon asleep. */
function SeatDot({ seat }: { seat: Seat }) {
  const machine = useMachines().find((m) => m.id === seat.id)
  return machine ? <MachineDot className="psb-dot" machine={machine} /> : <span className="psb-dot" style={machineStyle(seat.colour)} aria-hidden />
}

/** The row menu's conversations: on several machines, Open on ▸ and Start on ▸ (`RowMenu`); on one, its item alone. */
function Conversations({ seats, onLead }: { seats: readonly Seat[]; onLead(seat: Seat): void }) {
  const [only] = seats
  if (!only) return null
  if (seats.length === 1) {
    return <Menu.Item disabled={!only.online} hint={only.online ? undefined : 'offline'} onClick={() => onLead(only)}>{only.lead ? 'Open conversation' : 'Start conversation'}</Menu.Item>
  }
  const menu = (label: string, list: readonly Seat[]) => list.length > 0 && (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger>{label}</Menu.SubmenuTrigger>
      <Menu.SubmenuPopup className="psb-lead-menu">
        {list.map((seat) => (
          <Menu.Item key={seat.id} data-machine={seat.id} disabled={!seat.online} onClick={() => onLead(seat)} hint={seat.online ? undefined : 'offline'}>
            <SeatDot seat={seat} />{seat.label}
          </Menu.Item>
        ))}
      </Menu.SubmenuPopup>
    </Menu.SubmenuRoot>
  )
  return <>{menu('Open on', seats.filter((seat) => seat.lead))}{menu('Start on', seats.filter((seat) => !seat.lead))}</>
}

/** Whether a thread is pinned (the app's pins, the same as Threads'), and the way to pin or unpin it. */
function usePin(at: At | undefined, failed: (doing: string) => (error: unknown) => void) {
  const { pins } = useProjects()
  const dispatch = useRegistry().router.dispatch
  const pick = at && { machine: at.machine, thread: at.thread.id }
  const on = Boolean(pick && isPinned(pins, pick))
  const toggle = () => {
    if (!pick) return
    void dispatch(on ? 'thread.unpin' : 'thread.pin', pick, { source: 'sidebar' }).catch(failed(`${on ? 'Unpinning' : 'Pinning'} ${at.thread.title}`))
  }
  return { on, toggle }
}

/** A thread line's right-click (a long press), or its button's, collapsed: Pin (or Unpin), what extensions add (`thread.menu`), Snooze ▸ and Archive. */
export function ThreadMenu({ at, failed, children }: { at: At; failed(doing: string): (error: unknown) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    // A long press that was a swipe isn't one.
    <ContextMenu.Root open={open} onOpenChange={(next, details) => { if (next && swipedJustNow()) return details.cancel(); setOpen(next) }}>
      <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
      <ContextMenu.Popup className="psb-thread-menu">
        {open && <ThreadMenuItems at={at} failed={failed} />}
      </ContextMenu.Popup>
    </ContextMenu.Root>
  )
}

/** The items of a thread line's right-click menu: mounted only while the menu is open. */
function ThreadMenuItems({ at, failed }: { at: At; failed(doing: string): (error: unknown) => void }) {
  const pin = usePin(at, failed)
  const machine = useMachines().find((m) => m.id === at.machine)
  const dispatch = useRegistry().router.dispatch
  const archiveKeys = useShortcut('thread.archive', at.machine)
  const archive = () => void dispatch('thread.archive', { thread: at.thread.id }, { machine: at.machine, source: 'sidebar' }).catch(failed(`Archiving ${at.thread.title}`))
  const canHandoff = Boolean(machine && isWakeable(machine, at.thread) && !at.thread.hidden && !at.thread.owner && has(machine, 'thread-handoff-draft'))
  const handoff = () => void dispatch('thread.handoffSibling', { machine: at.machine, thread: at.thread.id }, { source: 'sidebar' }).catch(failed(`Handing off ${at.thread.title}`))
  return (
    <>
      <Menu.Item onClick={pin.toggle}>{pin.on ? 'Unpin' : 'Pin'}</Menu.Item>
      {canHandoff && <Menu.Item onClick={handoff}>Hand off to new thread…</Menu.Item>}
      {machine && <Slot name="thread.menu" props={{ machine, thread: at.thread }} />}
      <Menu.Separator />
      {isLive(machine, at.thread) && snoozable(machine, at.thread) && <SnoozeMenu threads={[{ machine: at.machine, thread: at.thread.id }]} source="sidebar" />}
      <Menu.Item onClick={archive} hint={archiveKeys}>Archive</Menu.Item>
    </>
  )
}

/** A pin after a pinned thread's title, where it's listed under its project (it's in Pinned too). */
function PinMark({ at }: { at: At }) {
  const { pins } = useProjects()
  return isPinned(pins, { machine: at.machine, thread: at.thread.id }) ? <PushPinIcon className="psb-pin" size={10} weight="fill" aria-label="Pinned" /> : null
}

/**
 * ← and → on a thread's line, as in a tree (Threads' the same): ← folds what it started, or (none, or folded) goes to
 * the line it's under, else its section's heading (its project's row, or Pinned's), where ← folds that; → unfolds
 * them, or goes to the first.
 */
function lineKeys(event: KeyboardEvent<HTMLLIElement>, line?: Line) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const li = event.currentTarget
  if (event.key === 'ArrowRight' && line?.fold) {
    event.preventDefault()
    if (line.folded) return setFold([line.fold], false)
    const lines = [...li.closest('section')?.querySelectorAll<HTMLElement>('[data-depth]') ?? []]
    lines[lines.indexOf(li) + 1]?.focus()
    return
  }
  if (event.key !== 'ArrowLeft') return
  event.preventDefault()
  if (line?.fold && !line.folded) return setFold([line.fold], true)
  const depth = line?.depth ?? 0
  const lines = [...li.closest('section')?.querySelectorAll<HTMLElement>('[data-depth]') ?? []]
  const above = lines.slice(0, lines.indexOf(li)).reverse().find((el) => Number(el.dataset.depth) < depth)
  ;(above ?? li.closest('section')?.querySelector<HTMLElement>('.psb-row, .psb-pinned__head'))?.focus()
}

/**
 * The pinned threads, from every project and machine, in the order they were pinned (the app's pins: Threads' Pinned
 * the same), each saying where it is; they stay listed under their projects too, in their places, a pin after them.
 * Pinned folds as a project does, by its caret, a click on its heading, or ← and →: folded, only the thread shown.
 */
function Pinned({ pinned, rows, folded }: { pinned: readonly PinnedAt[]; rows: readonly ProjectRow[]; folded: boolean }) {
  const { select } = useSelection()
  const { selection, keep } = useLit()
  const { problem, failed, dismiss } = useProblem()
  const shown = shownPinned(pinned, new Set(folded ? [PINNED] : []), keep)
  const lit = (at: At) => selection?.machine === at.machine && selection.thread === at.thread.id
  const machines = useMachines()
  const foldKeys = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    setFold([PINNED], event.key === 'ArrowLeft')
  }
  return (
    <section className={`psb-pinned ${folded ? 'is-folded' : ''}`}>
      <List>
        <ListItem className={`psb-pinned__head ${folded ? 'is-folded' : ''}`} data-drawer-keep aria-expanded={!folded} onKeyDown={foldKeys}
          leading={<PushPinIcon size={13} aria-hidden />} onClick={() => setFold([PINNED], !folded)}>
          <span className="psb-pinned__name">Pinned</span>
          <button type="button" tabIndex={-1} className="psb-caret" aria-expanded={!folded} aria-label={`${folded ? 'Expand' : 'Collapse'} Pinned`}
            onClick={(event) => { event.stopPropagation(); setFold([PINNED], !folded) }}>
            <CaretRightIcon size={10} weight="bold" aria-hidden />
          </button>
        </ListItem>
        {shown.map((at) => {
          const machine = machines.find((m) => m.id === at.machine)
          const row = rows.find((r) => r.id === at.thread.project.id)
          return (
            <PinnedRow key={`${at.machine}/${at.thread.id}`} at={at} where={row?.name ?? at.where}
              machine={machine} selected={lit(at)} failed={failed} onSelect={select} />
          )
        })}
      </List>
      <ProblemNote problem={problem} onDismiss={dismiss} />
    </section>
  )
}

/** One pinned thread's row, skipped when its thread, place, machine and selection haven't changed. */
const PinnedRow = memo(function PinnedRow({ at, where, machine, selected, failed, onSelect }: {
  at: PinnedAt; where: string; machine: MachineEntry | undefined
  selected: boolean; failed(doing: string): (error: unknown) => void; onSelect(selection: { machine: string; thread: string }): void
}) {
  const open = () => onSelect({ machine: at.machine, thread: at.thread.id })
  const held = heldClass(useHeldRow(keyOf(at)))
  const doing = useDoing(machine, at.thread)
  return (
    <ThreadMenu at={at} failed={failed}>
      <Carded at={at}>
      <ListItem className={`psb-other psb-pin-row ${at.online ? '' : 'is-stale'} ${held}`} selected={selected} data-pin={`${at.machine}/${at.thread.id}`} data-hold={keyOf(at)}
        leading={<Mark thread={at.thread} doing={doing} />}
        {...threadDrop(at, open)} onKeyDown={lineKeys} onClick={open} trailing={<RowEnd machine={machine} thread={at.thread} doing={doing} />}>
        <span className="psb-other__name">
          <span className={`psb-other__title ${unread(at.thread) && at.online ? 'is-unread' : ''}`}>{at.thread.title}</span>
          <BackMark thread={at.thread} />
          <span className="psb-other__where">{where}</span>
          {machine && machine.thread === undefined && <MachineMark machine={machine} />}
        </span>
      </ListItem>
      </Carded>
    </ThreadMenu>
  )
}, (a, b) =>
  a.at.machine === b.at.machine && a.at.thread === b.at.thread && a.at.online === b.at.online
  && a.where === b.where && a.machine === b.machine && a.selected === b.selected
  && a.failed === b.failed && a.onSelect === b.onSelect)

/**
 * The inactive projects (no thread anywhere, as last heard; not pinned), after the rest under a divider of their own:
 * "Inactive", an inline hairline, how many and a caret at the end. It folds by a click on the heading, or ← and →,
 * as Pinned does: folded, only the one open (its empty conversation shown) stays.
 */
function Inactive({ count, folded, children }: { count: number; folded: boolean; children: ReactNode }) {
  const foldKeys = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    setFold([INACTIVE], event.key === 'ArrowLeft')
  }
  return (
    <div className="psb-inactive">
      <List>
        <ListItem className={`psb-inactive__head ${folded ? 'is-folded' : ''}`} data-drawer-keep aria-expanded={!folded} onKeyDown={foldKeys}
          trailing={<><span className="psb-inactive__count">{count}</span><CaretRightIcon className="psb-inactive__caret" size={11} aria-hidden /></>}
          onClick={() => setFold([INACTIVE], !folded)}>
          <span className="psb-inactive__name">Inactive</span>
          <span className="psb-inactive__rule" aria-hidden />
        </ListItem>
      </List>
      <div className="psb-idle">{children}</div>
    </div>
  )
}

/** Before any project: what one is, New project, and the folders you've used, each to make one of. */
function Empty({ sources }: { sources: readonly Source[] }) {
  const { newProject } = useShell()
  const folders = usedFolders(sources)
  const make = (at?: { machine: string; path: string }) => newProject(at)
  return (
    <div className="psb-empty">
      <p>A project is a folder you talk to: you say what you want, it runs the threads.</p>
      <Button className="psb-empty__new" onClick={() => make()}><PlusIcon size={13} aria-hidden /> New project…</Button>
      {folders.length > 0 && (
        <>
          <div className="psb-empty__label">Folders you’ve used</div>
          <List>
            {folders.map((folder) => (
              <ListItem key={`${folder.machine}/${folder.path}`} className="psb-folder" title={folder.path}
                leading={<FolderSimpleIcon size={14} aria-hidden />} trailing="Make it a project" onClick={() => make(folder)}>
                <span className="psb-folder__name">{folder.path.split('/').filter(Boolean).at(-1) ?? folder.path}</span>
                <em className="psb-folder__where">{homely(folder.path.replace(/\/[^/]*\/?$/, '') || '/')}</em>
              </ListItem>
            ))}
          </List>
        </>
      )}
    </div>
  )
}
