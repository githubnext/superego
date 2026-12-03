// projects-sidebar, UI half: a sidebar of projects, a section beside Threads (a rail button of its own). You don't think
// in threads here: a project a row, in a stable order (newest first, or by name: the ··· menu). Its first line is its
// icon and name; its second, its lead's title (on several machines, how many: the lines under it name the leads) and
// the project's word, from its unread and its leads' boards: needs you, has news, 3 lanes working, No lead yet (no lead
// anywhere), "workbox · offline" (its leads only on machines the window doesn't reach), or, quiet, when it was last active. Each machine
// with a folder of a project may have a lead of it. A row opens the lead you last opened of the project (`recentStore`),
// else this computer's, with Lead's board beside it; where there's none, an empty lead conversation (a draft on the
// Lead profile, named after the project) whose first message starts it. A project running on several machines (a lead
// or a thread on each, not a folder alone) lists a line per machine's lead under it, this computer first, each its
// machine's chip after its title; on one, the row is that machine's, its chip after the name where it isn't this
// computer. A chip is two letters in the machine's colour (two machines' told apart), its name the tooltip. A project made in this window's New
// project lands in its draft too. Nothing starts a lead for you. A lead's lanes sit under its line, a step further in
// (on one machine, the row is the lead: a step in, before its other threads), those it started on another machine too
// (`parentAt`) or in a folder of no project or another's, that machine's chip after their titles, and not among that machine's own; every project's other threads under it,
// a step in, all of them, newest first by when they started (so they don't move); a thread another started under that
// one, a step further, as Threads nests them. Unread ones as the Threads list has them. A project folds by its caret
// (or ← and →), as Threads' do: the row and its word alone, the thread shown kept in sight; so does a thread with others
// under it (a lead its lanes); folds are this window's, kept across reloads (`foldStore`).
// A machine the window doesn't reach keeps what was last heard of it: its lead line muted, "offline"; a project only
// there, greyed. + is New project; the foot, kept in view, counts the top-level threads outside any project and their
// unread, and goes to Threads; while this shows, the Threads rail button's dot marks only those (`useCovers`). Pinned,
// above the projects, lists the pinned threads (the app's pins, Threads' the same, whatever narrows Threads' list; a
// machine offline's as last heard, muted; none while Show pinned is off), each saying where it is; they stay under their projects too, in their places (a project's threads keep the order they
// started in), a pin after them. A thread's line pins or unpins from its right-click, a project's row its lead; Pinned
// folds as a project does. ⌘⇧] and ⌘⇧[ go down and up it as shown: the pinned, then each project's leads and their
// lanes, then its threads, each once; never a draft, nor a machine offline's, nor what's folded away. ⌃T (the shell's) puts the keyboard
// on the selected row: ↑ ↓ go along the rows, ⏎ opens, ← → fold (← on a thread's line goes to its heading), Esc or ⌃T
// back to the prompt. A Lead thread just started and shown is its machine's lead until Lead names it so. Before any
// project: what one is, New project, and the folders you've used, each to make a project of. The first project made
// brings the sidebar up. A row's right-click: New lead on ▸ a machine with a folder of it (its lead there, where it has
// one: on one machine, New lead or Open lead), Edit project (its name and icon), and Project settings… where extensions
// declared some. Opening a project's lead conversation as New project made it, if it fails, says so in the window.
// Projects with no threads (on any machine, as last heard: not moving as a machine comes and goes) are idle: a group of
// their own after the rest, dimmed, still opened (their empty lead conversation) and stepped through as any.
// A project pins from its row's right-click (Pin project: yours, every window's, `PROJECT_PINS`): the pinned first, in
// the order pinned, a pin after the name. Focus on project (its right-click, or the `FOCUS` action) narrows this
// window to it: its row and its pinned threads, a "Focused on" bar above them, ⌘⇧[ ⌘⇧] inside it, and Threads narrowed
// to its threads too (a `sidebarFilter`); × on the bar, Esc in the sidebar, or the action again, out of it.
// The spacing is the sidebar's custom properties (styles.css): between projects, a row's padding, the indent, a thread's line.
import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import {
  defineAction, defineUiExtension, Dialog, isPinned, ProjectIcon, ProjectSettingsDialog, SHOW_PINNED, useAllProjects, useAllThreads, useAppSetting, useDispatch, useMachines,
  useNarrow, useProjects, useSelection, useShell, useValue, type SidebarFilter, type SidebarSteps, type Store,
} from '@superego/app/ui'
import { obj, opt, PROJECT_SETTINGS, statusShape, str, unread, type ProjectSettingInfo, type ThreadInfo } from '@superego/protocol'
import {
  ArrowRightIcon, Button, CaretRightIcon, ChatsIcon, ContextMenu, DotsThreeIcon, FolderSimpleIcon, Glyph, IconButton, List, ListItem, machineStyle, Menu,
  PlusIcon, PushPinIcon, StatusGlyph, Tooltip, XIcon, type GlyphShape,
} from '@superego/ui'
import { about, BOARD, BOARD_PANE, FOCUS, LEAD_PROFILE, LEAD_THREAD, LIST, PROJECT_PINS } from './shared.ts'
import { leadDraft, otherLeads } from './draft.ts'
import {
  ago, focusOn, foldable, footOf, homely, initials, isLane, keyOf, outsideWords, PINNED, pinnedRows, projectRows, rowWord, seatOf, several, shownPinned, sidebarSteps, threadFold,
  under, usedFolders, wordOf, type At, type BoardSays, type Folded, type Line, type Picked, type PinnedAt, type ProjectRow, type Recent, type Seat, type Sort,
  type Source, type Tone, type Word,
} from './model.ts'
import './styles.css'

/** The Threads sidebar, which the foot goes to. */
const THREADS = 'threads.list'

/**
 * The order (the ··· menu), for every window; and the lead last opened in each project (by its id), which its row
 * opens: kept across reloads and shared by this computer's windows, not synced to other devices.
 */
let sortStore: Store<Sort>
let recentStore: Store<Record<string, Picked>>
/** The projects folded (by id), and the threads (`threadFold`), as this window was left: kept across reloads, each window its own, as Threads' folds are. */
let foldStore: Store<string[]>
/** The project this window's sidebars are focused on (its id), as the window was left: kept across reloads, each window its own. */
let focusStore: Store<string | null>
/** What went wrong away from the sidebar (opening a project's lead conversation as New project made it): said in the window. */
let failure: Store<string | null>

export default defineUiExtension({
  ...about,
  setup(superego) {
    sortStore = superego.store<Sort>('sort', 'created', { persist: true, shared: true })
    recentStore = superego.store<Record<string, Picked>>('recent', {}, { persist: true, shared: true })
    foldStore = superego.store<string[]>('folded', [], { persist: true })
    focusStore = superego.store<string | null>('focus', null, { persist: true })
    // Changed from a project's right-click, not in Settings.
    superego.appSettings({
      id: 'projects-sidebar', title: 'Projects sidebar', order: 63,
      settings: [{ key: PROJECT_PINS, title: 'Pinned projects', default: [], type: 'ids', hidden: true }],
    })
    // Focused on a project, Threads narrows to it too: the one narrowing, whichever sidebar shows.
    superego.sidebarFilter(useProjectFocus)
    // Focus on a project (by id; unsaid, the shown thread's), or leave it: focused on that one already, or unsaid while focused.
    superego.action(defineAction({
      id: FOCUS, title: 'Focus on project', params: obj({ project: opt(str()) }),
      when: (c) => Boolean(focusStore.get() || (c.selection && c.threadOf(c.selection)?.project.id)),
      run: ({ project }, c) => {
        const shown = c.selection && c.threadOf(c.selection)?.project.id
        const focused = focusStore.get()
        const to = project ?? (focused ? undefined : shown)
        if (!to && !focused) throw new Error('The thread shown isn’t in a project')
        focusStore.set(!to || to === focused ? null : to)
        return null
      },
    }))
    failure = superego.store<string | null>('failure', null)
    superego.view(LIST, {
      title: 'Projects', icon: FolderSimpleIcon, context: 'window', fits: ['sidebar'], default: 'sidebar',
      component: ProjectsSidebar, useSteps, useCovers,
    })
    // A lead opened, from here or anywhere (Threads, ⌘L, a link): the one its project's row shows and opens next. A
    // Lead thread its machine doesn't name as the project's lead is kept too, but the row only shows one that is.
    superego.on('select', ({ selection }) => {
      const thread = superego.window.thread
      if (!selection || thread?.id !== selection.thread || !thread.project.id || thread.parent || thread.parentAt || thread.profile?.name !== LEAD_PROFILE) return
      const project = thread.project.id
      const recent = recentStore.get()
      if (recent[project]?.machine === selection.machine && recent[project]?.thread === selection.thread) return
      recentStore.set({ ...recent, [project]: { machine: selection.machine, thread: selection.thread } })
    })
    // The first project made (here or on another machine, in any window): the sidebar comes up.
    superego.on('project.created', ({ first }) => {
      if (first) void superego.dispatch('section.show', { id: LIST }).catch((error) => console.error('projects-sidebar: showing the sidebar failed', error))
    })
    // A project made (or a folder added to one) in this window's New project: its empty lead conversation there, unless
    // that machine has a lead of it already.
    superego.on('project.made', ({ machine, project }) => {
      const daemon = superego.window.machines.find((m) => m.id === machine)?.machine?.id
      if (daemon && project.machineSettings?.[daemon]?.[LEAD_THREAD]) return
      const draft = leadDraft(machine, project, otherLeads(project, machine, superego.window.machines, superego.window.threads))
      if (!draft) return
      void superego.dispatch('thread.draft', draft).catch((error: unknown) => {
        console.error(`projects-sidebar: opening ${project.name}'s lead conversation failed`, error)
        failure.set(`Couldn’t open ${project.name}’s lead conversation: ${error instanceof Error ? error.message : String(error)}`)
      })
    })
    superego.slot('overlay', Failure)
  },
})

/** A failure away from the sidebar, said in the window until it's dismissed. */
function Failure() {
  const said = failure.use()
  const close = () => failure.set(null)
  if (!said) return null
  return <Dialog title="Projects" size="small" onClose={close} footer={<Button variant="primary" onClick={close}>OK</Button>}><span className="superego-selectable">{said}</span></Dialog>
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
 * threads: `focusOn`); `focus`, the project focused on, if it's listed.
 */
type Model = {
  sources: Source[]; ready: boolean; all: ProjectRow[]; rows: ProjectRow[]; pinned: PinnedAt[]; outside: At[]; folded: Folded; focus?: ProjectRow
  steps: SidebarSteps; covers: Picked[]
}

/** Whether two records hold the same values, by identity (each machine's list, as the window keeps it). */
const sameRecord = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

/** The last model worked out, and what from: the sidebar, its steps and its covers read the one. */
let last: {
  machines: unknown; projects: Record<string, unknown>; threads: unknown; selection: string; sort: Sort; recent: Recent; folds: readonly string[]; pins: string
  projectPins: unknown; focus: string | null; model: Model
} | undefined

/**
 * The sidebar's model, one for every part of it (the list drawn, what ⌘⇧[ and ⌘⇧] step through, the threads it
 * covers): the machines' projects and threads as sources, a machine the window doesn't reach with what it last heard;
 * the rows; the steps; the covers. Worked out once per change, whichever part asks first.
 */
function useModel(): Model {
  const machines = useMachines()
  const projects = useAllProjects({ offline: true })
  const threads = useAllThreads()
  const { selection } = useSelection()
  const sort = sortStore.use()
  const recent: Recent = recentStore.use()
  const folds = foldStore.use()
  // The pins (the app's, Threads' the same), as they were pinned, whatever narrows Threads' list: none while Show pinned is off.
  const { pins: threadPins } = useProjects()
  const [showPinned] = useAppSetting<boolean>(SHOW_PINNED)
  const shownPins = showPinned === false ? [] : threadPins
  const pins = shownPins.map((pin) => `${pin.machine}/${pin.thread}`).join(' ')
  const picked = selection ? `${selection.machine}/${selection.thread}` : ''
  // The projects pinned (yours, every window's), first pinned first; and the one this window is focused on.
  const [projectPins] = useAppSetting<string[]>(PROJECT_PINS)
  const focus = focusStore.use()
  if (last && last.machines === machines && sameRecord(last.projects, projects) && last.threads === threads && last.selection === picked && last.sort === sort && last.recent === recent && last.folds === folds && last.pins === pins
    && last.projectPins === projectPins && last.focus === focus) return last.model
  const sources = machines.filter((m) => m.state !== 'disabled').map((machine): Source => ({ machine, projects: projects[machine.id], threads: threads[machine.id] }))
  const { rows: all, outside } = projectRows(sources, selection, sort, recent, Array.isArray(projectPins) ? projectPins : [])
  const folded: Folded = new Set(folds)
  const { rows, pinned: pinnedAt } = focusOn(all, pinnedRows(sources, all, shownPins), focus)
  const focused = all.find((row) => row.id === focus)
  const model: Model = {
    sources, ready: projects.local !== undefined, all, rows, pinned: pinnedAt, outside, folded, ...(focused ? { focus: focused } : {}),
    steps: sidebarSteps(rows, selection, folded, pinnedAt),
    covers: rows.flatMap((row) => row.threads.map(({ machine, thread }) => ({ machine, thread: thread.id }))),
  }
  last = { machines, projects, threads, selection: picked, sort, recent, folds, pins, projectPins, focus, model }
  return model
}

/** What ⌘⇧[ and ⌘⇧] step through while this is the window's sidebar: the pinned, then each project's leads and threads (focused, its own). */
const useSteps = (): SidebarSteps => useModel().steps

/** The threads whose unread this marks itself, while it shows: every project's shown (its row's word), not those outside nor another's while focused. */
const useCovers = () => useModel().covers

/** Focus this window's sidebars on a project (by id), or leave it (null). */
const setFocus = (project: string | null) => focusStore.set(project)

/**
 * The narrowing while this window is focused on a project (`superego.sidebarFilter`): Threads shows only that project's
 * threads, its heading the project's name (the sidebar's is narrow: "Focused on" would wrap), and at its end how many it hides and a way out. It lets a focus on a project that's
 * gone (deleted, on every machine heard) go.
 */
function useProjectFocus(): SidebarFilter | undefined {
  const focus = focusStore.use()
  const projects = useAllProjects()
  const machines = useMachines()
  const known = Object.values(projects).flatMap((list) => list ?? [])
  const name = known.find((p) => p.id === focus)?.name
  const heard = machines.filter((m) => m.state === 'connected').every((m) => projects[m.id] !== undefined)
  useEffect(() => { if (focus && heard && !name) setFocus(null) }, [focus, heard, name])
  return useMemo(() => focus ? { title: name ?? 'A project', shows: (thread) => thread.project.id === focus, footer: FocusFooter } : undefined, [focus, name])
}

/** The end of Threads' list while focused on a project: how many threads it hides, and a way back to all of them. */
function FocusFooter({ hidden }: { hidden: number; shown: number }) {
  return (
    <button type="button" className="psb-focus-foot" onClick={() => setFocus(null)}>
      {hidden > 0 ? `${hidden} hidden · ` : ''}Show all projects
    </button>
  )
}

/** Fold projects (by id) or threads (`threadFold`), or unfold them. */
const setFold = (ids: readonly string[], on: boolean) => foldStore.set(on
  ? [...foldStore.get(), ...ids.filter((id) => !foldStore.get().includes(id))]
  : foldStore.get().filter((id) => !ids.includes(id)))

function ProjectsSidebar() {
  const { sources, ready, all, rows, pinned, outside, folded, focus } = useModel()
  const focusing = focusStore.use()
  // A fold of a project no longer listed (deleted), or a thread (archived), goes, once every machine has said what it has.
  const heard = ready && sources.every((s) => s.projects !== undefined && s.threads !== undefined)
  useEffect(() => {
    if (!heard) return
    const listed = new Set([PINNED, ...all.flatMap((row) => [row.id, ...row.threads.map(threadFold)])])
    const gone = [...folded].filter((id) => !listed.has(id))
    if (gone.length) setFold(gone, false)
  }, [heard, all, folded])
  const sort = sortStore.use()
  const [problem, setProblem] = useState<string>()
  const failed = (doing: string) => (error: unknown) => {
    console.error(`projects-sidebar: ${doing}`, error)
    setProblem(`${doing}: ${error instanceof Error ? error.message : String(error)}`)
  }
  // On a phone, in the drawer: its own sizes (styles.css), as Threads has there.
  const narrow = useNarrow()
  return (
    // Esc, focused on a project: out of it first (the shell's Esc, back to the prompt, the next one).
    <div className={`psb ${narrow ? 'is-narrow' : ''}`} data-focus-scope onKeyDown={(event) => {
      if (event.key !== 'Escape' || !focusing || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      event.preventDefault()
      setFocus(null)
    }}>
      <Head sort={sort} onSort={(next) => sortStore.set(next)} onProblem={setProblem} />
      {problem && <div className="psb__problem superego-selectable" role="alert">{problem}</div>}
      {focusing && <FocusBar row={focus} />}
      {ready && pinned.length > 0 && <Pinned pinned={pinned} rows={all} folded={folded.has(PINNED)} />}
      {!ready ? null : all.length === 0 ? <Empty sources={sources} /> : (
        <div className="psb-list">
          {rows.filter((row) => !row.idle || row.pinned).map((row) => (
            <Row key={row.id} row={row} folds={folded} folded={folded.has(row.id)} failed={failed} />
          ))}
          {rows.some((row) => row.idle && !row.pinned) && (
            <div className="psb-idle">
              {rows.filter((row) => row.idle && !row.pinned).map((row) => (
                <Row key={row.id} row={row} folds={folded} folded={folded.has(row.id)} failed={failed} />
              ))}
            </div>
          )}
        </div>
      )}
      {!focusing && <Foot outside={outside} />}
    </div>
  )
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

/** "Projects", the ··· menu (the order, Show pinned) and + (New project). */
function Head({ sort, onSort, onProblem }: { sort: Sort; onSort(sort: Sort): void; onProblem(problem: string): void }) {
  const { newProject } = useShell()
  // Show pinned: the app's setting, as Threads' menu has it (the same, both ways).
  const [showPinned, setShowPinned] = useAppSetting<boolean>(SHOW_PINNED)
  return (
    <div className="psb__head">
      <span>Projects</span>
      <span className="psb__actions">
        <Menu.Root>
          <Menu.Trigger render={<IconButton label="Projects options" />}><DotsThreeIcon size={16} weight="bold" aria-hidden /></Menu.Trigger>
          <Menu.Popup>
            <Menu.Group>
              <Menu.GroupLabel>Sort</Menu.GroupLabel>
              <Menu.RadioGroup value={sort} onValueChange={(value) => onSort(value as Sort)}>
                <Menu.RadioItem value="created">Newest first</Menu.RadioItem>
                <Menu.RadioItem value="name">Alphabetical</Menu.RadioItem>
              </Menu.RadioGroup>
            </Menu.Group>
            <Menu.Separator />
            <Menu.CheckboxItem checked={showPinned !== false} onCheckedChange={(checked) => void setShowPinned(checked).catch((error: unknown) => {
              console.error('projects-sidebar: turning Show pinned', checked ? 'on' : 'off', 'failed', error)
              onProblem(`Couldn’t ${checked ? 'show' : 'hide'} the pinned: ${error instanceof Error ? error.message : String(error)}`)
            })}>Show pinned</Menu.CheckboxItem>
          </Menu.Popup>
        </Menu.Root>
        <IconButton label="New project…" className="psb__new" onClick={() => newProject()}>
          <PlusIcon size={14} aria-hidden />
        </IconButton>
      </span>
    </div>
  )
}

/** `folds`: everything folded (the row's, its threads'); `folded`, the row is. */
type RowProps = { row: ProjectRow; folds: Folded; folded: boolean; failed(doing: string): (error: unknown) => void }

/** Boards by their lead (`machine/thread`). */
type Boards = Record<string, BoardSays | null | undefined>

/**
 * A project's row: its word from its threads' unread and its leads' boards (`wordOf`), the most pressing across them;
 * one only on machines the window doesn't reach, greyed, says so.
 */
function Row(props: RowProps) {
  const { row } = props
  const [boards, setBoards] = useState<Boards>({})
  const { selection } = useSelection()
  // A machine offline's threads say what they did when last heard: not what the project's doing now.
  const word = rowWord(row, (lead) => boards[keyOf(lead)], selection)
  return (
    <>
      {row.leads.map((lead) => (
        <LeadBoard key={keyOf(lead)} lead={lead} onBoard={(board) => setBoards((all) => all[keyOf(lead)] === board ? all : { ...all, [keyOf(lead)]: board })} />
      ))}
      <ProjectLines {...props} word={word} boards={boards} />
    </>
  )
}

/** A lead's board (Lead's `lead.board`), heard on its machine and handed up: a row has a lead per machine. */
function LeadBoard({ lead, onBoard }: { lead: At; onBoard(board: BoardSays | null | undefined): void }) {
  const machine = useMachines().find((m) => m.id === lead.machine)
  const board = useValue<BoardSays>(lead.thread.profile?.name === LEAD_PROFILE ? machine : undefined, BOARD, { scope: lead.thread.id })
  useEffect(() => { onBoard(board) }, [board])
  return null
}

const SHAPE: Partial<Record<Tone, GlyphShape>> = { blocked: 'question', working: 'working', done: 'done' }

/** The shapes an other thread's row marks before its title, as the Threads list does: those that want a look, and working. */
const MARKED = new Set(['working', 'done', 'question', 'permission', 'error'])

/**
 * What a thread's line marks before its title (`MARKED`), in a column every line keeps, marked or not (a lead's too),
 * as Threads keeps its status column: titles one above another line up, a lane's a step in from its lead's.
 */
function Mark({ thread }: { thread?: ThreadInfo }) {
  return thread && MARKED.has(statusShape(thread.status, thread.quiet)) ? <StatusGlyph status={thread.status} quiet={thread.quiet} /> : null
}

/**
 * A machine, after what's on it: a chip of two letters (told apart from the window's other machines', `initials`) in its
 * colour (the muted text's, without one), its whole name a tooltip; none for this computer (what isn't named is here).
 */
function Chip({ seat }: { seat: Pick<Seat, 'id' | 'label' | 'colour'> | undefined }) {
  const labels = useMachines().map((m) => m.label)
  return seat && seat.id !== 'local'
    ? <Tooltip content={seat.label} side="top"><span className="psb-chip" role="img" aria-label={seat.label} data-machine={seat.id} style={machineStyle(seat.colour)}>{initials(seat.label, labels)}</span></Tooltip>
    : null
}

/** A word as a row says it: its glyph and its text; quiet, how long ago (`at`). */
function Said({ word, at, short }: { word: Word; at: number; short?: boolean }) {
  const shape = SHAPE[word.tone]
  if (word.tone === 'idle') return <span className="psb-row__ago">{ago(at)}</span>
  // A lead's own line says its lanes briefly: "2 lanes".
  const text = short ? word.text.replace(/ working$/, '') : word.text
  return <span className={`psb-word psb-word--${word.tone}`}>{shape && <Glyph shape={shape} />}{text}</span>
}

/**
 * The two lines, and under them a line per machine's lead where it runs on several, then its other threads; folded,
 * the row alone (and the thread shown, if it's one of those).
 */
function ProjectLines({ row: given, folds, folded, word, boards, failed }: RowProps & { word: Word; boards: Boards }) {
  const { selection, select, draft: drafted } = useSelection()
  const { draftThread } = useShell()
  const narrow = useNarrow()
  const dispatch = useDispatch()
  const lit = (at: At) => selection?.machine === at.machine && selection.thread === at.thread.id
  const otherLeadsOf = useOtherLeads()
  const draftOn = (seat: Seat) => leadDraft(seat.id, { name: given.name, paths: [seat.path] }, otherLeadsOf(given.id, seat.id))
  // Its lead conversation on one of its machines shown, not started yet: the project is open, its row selected.
  const drafting = given.machines.find((seat) => {
    const draft = draftOn(seat)
    return Boolean(draft && drafted && drafted.machine === draft.machine && drafted.cwd === draft.cwd && drafted.profile === draft.profile)
  })
  const row = drafting ? { ...given, open: true } : given
  const lines = several(row)
  const lead = row.lead
  const seat = seatOf(row)
  const machineOf = (machine: string) => row.machines.find((m) => m.id === machine)
  // Where there's no lead: the empty lead conversation where the row runs (on several, the first machine the window reaches).
  const home = lines ? row.machines.find((m) => m.online) : seat?.online ? seat : undefined
  const openLead = async (at: At) => {
    select({ machine: at.machine, thread: at.thread.id })
    if (machineOf(at.machine)?.online && at.thread.profile?.name === LEAD_PROFILE && !at.thread.panes?.some((p) => p.kind === BOARD_PANE)) {
      await dispatch('pane.open', { thread: at.thread.id, kind: BOARD_PANE }, { machine: at.machine, source: 'projects-sidebar' })
    }
  }
  const open = async () => {
    if (lead) return openLead(lead)
    const draft = home && draftOn(home)
    if (draft) draftThread(draft)
  }
  // New lead on a machine (the row's menu): its lead there, if it has one; else its empty lead conversation there.
  const leadOn = async (seat: Seat) => {
    if (seat.lead) return openLead(seat.lead)
    const draft = draftOn(seat)
    if (!draft) throw new Error(`${row.name} has no folder on ${seat.label}`)
    draftThread(draft)
  }
  const shown = under(row, folds, selection)
  const canFold = foldable(row)
  // ← and → on the row: fold it, unfold it.
  const foldKeys = (event: KeyboardEvent<HTMLLIElement>) => {
    if (!canFold || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    setFold([row.id], event.key === 'ArrowLeft')
  }
  return (
    <section className={`psb-project ${folded ? 'is-folded' : ''} ${row.open ? 'is-open' : ''}`} data-of={row.id}>
      <List>
        <RowMenu row={row} failed={failed} onLead={(seat) => void leadOn(seat).catch(failed(`Opening ${row.name}'s lead on ${seat.label}`))}>
          <ListItem data-project={row.id} className={`psb-row ${row.open ? 'is-open' : ''} ${row.offline ? 'is-stale' : ''} ${folded ? 'is-folded' : ''}`}
            selected={Boolean(drafting) || (!lines && Boolean(lead && lit(lead)))}
            {...(canFold ? { 'aria-expanded': !folded } : {})} onKeyDown={foldKeys}
            leading={<ProjectIcon machine={(row.machines.find((m) => m.online) ?? row.machines[0])?.id ?? 'local'} project={row} size={narrow ? 22 : 16} />}
            onClick={() => void open().catch(failed(`Opening ${row.name}`))}>
            <span className="psb-row__name">
              <span className="psb-row__title">{row.name}</span>
              {row.pinned && <PushPinIcon className="psb-pin" size={10} weight="fill" aria-label="Pinned project" />}
              {!lines && <Chip seat={seat} />}
            </span>
            <span className="psb-row__line">
              {lines
                ? <span className="psb-row__work">{row.running.length} machines</span>
                : lead && <span className="psb-row__work">{lead.thread.title}</span>}
              {!lines && lead && <PinMark at={lead} />}
              <Said word={word} at={row.activeAt} />
            </span>
            {canFold && (
              <button type="button" tabIndex={-1} className="psb-caret" aria-expanded={!folded} aria-label={`${folded ? 'Expand' : 'Collapse'} ${row.name}`}
                onClick={(event) => { event.stopPropagation(); setFold([row.id], !folded) }}>
                <CaretRightIcon size={10} weight="bold" aria-hidden />
              </button>
            )}
          </ListItem>
        </RowMenu>
        {shown.map((line) => {
          // A machine whose projects aren't heard yet has no seat: its thread's line is drawn without one.
          const seat = machineOf(line.at.machine)
          // On one machine the row names it; a lane its lead started on another says where it runs.
          return (
            <ThreadMenu key={keyOf(line.at)} at={line.at} failed={failed}>
              {line.lead && seat
                ? <LeadLine project={row.id} seat={seat} line={line} board={boards[keyOf(line.at)]} selected={lit(line.at)}
                    onOpen={() => void openLead(line.at).catch(failed(`Opening ${row.name}'s lead on ${seat.label}`))} />
                : <ThreadLine line={line} seat={seat} chip={lines || line.at.machine !== seatOf(row)?.id} selected={lit(line.at)}
                    lane={isLane(line.at, row.leads)}
                    after={!lines && line.at === row.others[0] && shown[0]?.at !== line.at}
                    onOpen={() => select({ machine: line.at.machine, thread: line.at.thread.id })} />}
            </ThreadMenu>
          )
        })}
      </List>
    </section>
  )
}

/** A line's place: how far in (`--depth`, `data-depth`, which ← goes up by), and, folded, so. */
const placed = (line: Line) => ({
  'data-depth': line.depth, ...(line.depth ? { style: { '--depth': line.depth } as CSSProperties } : {}),
  ...(line.fold ? { 'aria-expanded': !line.folded } : {}),
})

/** A machine's lead, a line of its project's on several: its title, its machine and its word; offline, muted. Its lanes under it fold by its caret. */
function LeadLine({ project, seat, line, board, selected, onOpen }: { project: string; seat: Seat; line: Line; board: BoardSays | null | undefined; selected: boolean; onOpen(): void }) {
  const { selection } = useSelection()
  const lead = line.at
  const word = wordOf({ leads: [lead], threads: seat.family }, [board], selection)
  return (
    <ListItem data-of={project} data-machine={seat.id} leading={<Mark />} className={`psb-other psb-lead ${seat.online ? '' : 'is-stale'} ${line.folded ? 'is-folded' : ''}`} selected={selected} onClick={onOpen}
      onKeyDown={(event) => lineKeys(event, line)} {...placed(line)}
      trailing={seat.online ? <Said word={word} at={lead.thread.activeAt} short /> : <span className="psb-word psb-word--none">offline</span>}>
      <span className="psb-other__name">
        <span className={`psb-other__title ${unread(lead.thread) && seat.online ? 'is-unread' : ''}`}>{lead.thread.title}</span>
        <PinMark at={lead} />
        <Chip seat={seat} />
      </span>
      <LineCaret line={line} />
    </ListItem>
  )
}

/**
 * A thread's line under its project: a lead's lane, another thread, or one either started, a step in for each it's
 * under. Marked before its title as the Threads list marks a row (working, or what wants a look), its title semibold
 * while unread; its machine's chip on a project on several (on one, the row names it, but for a lane its lead started on
 * another machine). Muted on a machine offline.
 * `after`: the first of a project's other threads after its lead's lanes, on one machine, set apart from them.
 */
function ThreadLine({ line, seat, chip, lane, after, selected, onOpen }: { line: Line; seat: Seat | undefined; chip: boolean; lane: boolean; after: boolean; selected: boolean; onOpen(): void }) {
  const { thread } = line.at
  // Its machine's chip even where the project has no folder there the window has heard of.
  const machine = useMachines().find((m) => m.id === line.at.machine)
  const named = seat ?? (machine && { id: machine.id, label: machine.label, ...(machine.colour !== undefined ? { colour: machine.colour } : {}) })
  return (
    <ListItem className={`psb-other ${lane ? 'psb-lane' : ''} ${after ? 'is-after-lanes' : ''} ${seat?.online === false ? 'is-stale' : ''} ${line.folded ? 'is-folded' : ''}`} selected={selected}
      data-thread={keyOf(line.at)} {...placed(line)}
      leading={<Mark thread={thread} />}
      onKeyDown={(event) => lineKeys(event, line)} onClick={onOpen} trailing={ago(thread.activeAt)}>
      <span className="psb-other__name">
        <span className={`psb-other__title ${unread(thread) && seat?.online !== false ? 'is-unread' : ''}`}>{thread.title}</span>
        <PinMark at={line.at} />
        {chip && <Chip seat={named} />}
      </span>
      <LineCaret line={line} />
    </ListItem>
  )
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
 * A row's right-click (a long press): New lead on ▸, each machine with a folder of the project (as a draft's machine chip
 * lists them), in its colour, those out of reach not to be picked; one that has a lead says so, and opens it (`onLead`).
 * On one machine, the one item: New lead, or Open lead. Then Pin project (or Unpin: yours, every window's, `PROJECT_PINS`), Focus on project
 * (or Show all projects: this window's); on one machine, the row is its lead: Pin lead (or Unpin), as its line's would on
 * several. Then Edit project (its name and icon) and, where extensions declared some, Project settings…, on its first
 * machine the window reaches (this computer, if it's here); machines keep the project in step from there.
 */
function RowMenu({ row, failed, onLead, children }: { row: ProjectRow; failed(doing: string): (error: unknown) => void; onLead(seat: Seat): void; children: ReactNode }) {
  const { editProject } = useShell()
  const home = row.machines.find((m) => m.online)
  const machine = useMachines().find((m) => m.id === home?.id)
  const record = useAllProjects()[home?.id ?? '']?.find((p) => p.id === row.id)
  const declared = useValue<ProjectSettingInfo[]>(machine, PROJECT_SETTINGS)
  const [settings, setSettings] = useState(false)
  const lead = several(row) ? undefined : row.lead
  const pin = usePin(lead, failed)
  const focused = focusStore.use() === row.id
  const [projectPins, setProjectPins] = useAppSetting<string[]>(PROJECT_PINS)
  const togglePin = () => {
    const now = Array.isArray(projectPins) ? projectPins : []
    void setProjectPins(row.pinned ? now.filter((id) => id !== row.id) : [...now.filter((id) => id !== row.id), row.id])
      .catch(failed(`${row.pinned ? 'Unpinning' : 'Pinning'} ${row.name}`))
  }
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
        <ContextMenu.Popup className="psb-row-menu">
          <NewLead seats={row.machines} onLead={onLead} />
          {row.machines.length > 0 && <Menu.Separator />}
          <Menu.Item onClick={togglePin}>{row.pinned ? 'Unpin project' : 'Pin project'}</Menu.Item>
          <Menu.Item onClick={() => setFocus(focused ? null : row.id)}>{focused ? 'Show all projects' : 'Focus on project'}</Menu.Item>
          {lead && <Menu.Item onClick={pin.toggle}>{pin.on ? 'Unpin lead' : 'Pin lead'}</Menu.Item>}
          {home && <Menu.Separator />}
          {home && <Menu.Item onClick={() => editProject({ machine: home.id, id: row.id })}>Edit project…</Menu.Item>}
          {home && Array.isArray(declared) && declared.length > 0 && record && <Menu.Item onClick={() => setSettings(true)}>Project settings…</Menu.Item>}
        </ContextMenu.Popup>
      </ContextMenu.Root>
      {settings && machine && record && <ProjectSettingsDialog machine={machine} project={record} onClose={() => setSettings(false)} />}
    </>
  )
}

/** The row menu's New lead: on several machines a submenu of them (`RowMenu`); on one, its item alone. */
function NewLead({ seats, onLead }: { seats: readonly Seat[]; onLead(seat: Seat): void }) {
  const [only] = seats
  if (!only) return null
  if (seats.length === 1) {
    return <Menu.Item disabled={!only.online} hint={only.online ? undefined : 'offline'} onClick={() => onLead(only)}>{only.lead ? 'Open lead' : 'New lead'}</Menu.Item>
  }
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger>New lead on</Menu.SubmenuTrigger>
      <Menu.SubmenuPopup className="psb-lead-menu">
        {seats.map((seat) => (
          <Menu.Item key={seat.id} data-machine={seat.id} disabled={!seat.online} onClick={() => onLead(seat)}
            hint={!seat.online ? 'offline' : seat.lead ? <>has a lead<span className="superego-menu__check" aria-hidden>✓</span></> : undefined}>
            <span className="psb-dot" style={machineStyle(seat.colour)} aria-hidden />{seat.label}
          </Menu.Item>
        ))}
      </Menu.SubmenuPopup>
    </Menu.SubmenuRoot>
  )
}

/** Whether a thread is pinned (the app's pins, the same as Threads'), and the way to pin or unpin it. */
function usePin(at: At | undefined, failed: (doing: string) => (error: unknown) => void) {
  const { pins } = useProjects()
  const dispatch = useDispatch()
  const pick = at && { machine: at.machine, thread: at.thread.id }
  const on = Boolean(pick && isPinned(pins, pick))
  const toggle = () => {
    if (!pick) return
    void dispatch(on ? 'thread.unpin' : 'thread.pin', pick, { source: 'projects-sidebar' }).catch(failed(`${on ? 'Unpinning' : 'Pinning'} ${at.thread.title}`))
  }
  return { on, toggle }
}

/** A thread line's right-click (a long press): Pin, or Unpin. */
function ThreadMenu({ at, failed, children }: { at: At; failed(doing: string): (error: unknown) => void; children: ReactNode }) {
  const pin = usePin(at, failed)
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
      <ContextMenu.Popup className="psb-thread-menu">
        <Menu.Item onClick={pin.toggle}>{pin.on ? 'Unpin' : 'Pin'}</Menu.Item>
      </ContextMenu.Popup>
    </ContextMenu.Root>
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
  const { selection, select } = useSelection()
  const [problem, setProblem] = useState<string>()
  const failed = (doing: string) => (error: unknown) => {
    console.error(`projects-sidebar: ${doing}`, error)
    setProblem(`${doing}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const shown = shownPinned(pinned, new Set(folded ? [PINNED] : []), selection)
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
        <ListItem className={`psb-pinned__head ${folded ? 'is-folded' : ''}`} aria-expanded={!folded} onKeyDown={foldKeys}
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
            <ThreadMenu key={`${at.machine}/${at.thread.id}`} at={at} failed={failed}>
              <ListItem className={`psb-other psb-pin-row ${at.online ? '' : 'is-stale'}`} selected={lit(at)} data-pin={`${at.machine}/${at.thread.id}`}
                leading={<Mark thread={at.thread} />}
                onKeyDown={lineKeys} onClick={() => select({ machine: at.machine, thread: at.thread.id })} trailing={ago(at.thread.activeAt)}>
                <span className="psb-other__name">
                  <span className={`psb-other__title ${unread(at.thread) && at.online ? 'is-unread' : ''}`}>{at.thread.title}</span>
                  <span className="psb-other__where">{row?.name ?? at.where}</span>
                  {machine && <Chip seat={{ id: machine.id, label: machine.label, ...(machine.colour !== undefined ? { colour: machine.colour } : {}) }} />}
                </span>
              </ListItem>
            </ThreadMenu>
          )
        })}
      </List>
      {problem && <div className="psb__problem superego-selectable" role="alert">{problem}</div>}
    </section>
  )
}

/** Before any project: what one is, New project, and the folders you've used, each to make one of. */
function Empty({ sources }: { sources: readonly Source[] }) {
  const { newProject } = useShell()
  const folders = usedFolders(sources)
  const make = (at?: { machine: string; path: string }) => newProject(at)
  return (
    <div className="psb-empty">
      <p>A project is a folder with a lead: you say what you want, it runs the threads.</p>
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

/**
 * The foot, kept in view: the top-level threads outside any project and how many of them are unread, marked as the
 * most pressing one is; and a way to them (Threads).
 */
function Foot({ outside }: { outside: readonly At[] }) {
  const { showSection } = useShell()
  const { selection } = useSelection()
  const { count, unread, shape } = footOf(outside, selection)
  if (!count) return null
  return (
    <div className="psb-foot">
      <button type="button" className="psb-foot__button" title={outsideWords(count)} onClick={() => showSection(THREADS)}>
        <ChatsIcon size={14} aria-hidden />
        <span className="psb-foot__text">
          <span className="psb-foot__count">{outsideWords(count)}</span>
          {shape && <span className={`psb-foot__unread psb-foot__unread--${shape}`}><Glyph shape={shape} />{unread} unread</span>}
        </span>
        <ArrowRightIcon className="psb-foot__arrow" size={12} aria-hidden />
      </button>
    </div>
  )
}
