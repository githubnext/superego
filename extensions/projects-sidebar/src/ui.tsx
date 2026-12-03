// projects-sidebar, UI half: a sidebar of projects, a section beside Threads (a rail button of its own). You don't think
// in threads here: a project a row, in a stable order (newest first, or by name: the ··· menu). Its first line is its
// icon and name; its second, its lead's title (on several machines, how many: the lines under it name the leads) and
// the project's word, from its unread and its leads' boards: needs you, has news, 3 lanes working, new (no lead anywhere
// yet), "workbox · offline" (its leads only on machines the window doesn't reach), or, quiet, when it was last active. Each machine
// with a folder of a project may have a lead of it. A row opens the lead you last opened of the project (`recentStore`),
// else this computer's, with Lead's board beside it; where there's none, an empty lead conversation (a draft on the
// Lead profile, named after the project) whose first message starts it. A project on several machines lists a line per
// machine under it, this computer first: its lead and that lead's word, or a muted "Lead" opening that machine's empty
// lead conversation. A project made in this window's New project lands in its draft too. Nothing starts a lead for you.
// Lanes aren't listed: they're the board's. Every project's other threads sit under it, a step in, all of them, newest
// first by when they started (so they don't move), unread ones as the Threads list has them, another machine's named.
// A machine the window doesn't reach keeps what was last heard of it: its lead line muted, "offline"; a project only
// there, greyed, its machine named. + is New project; the foot, kept in view, counts the top-level threads outside any
// project and their unread, and goes to Threads; while this shows, the Threads rail button's dot marks only those
// (`useCovers`). ⌘⇧] and ⌘⇧[ go down and up it as shown: each project's leads, then its threads; never a draft, nor a
// machine offline's. A Lead thread just started and shown is its machine's lead until Lead names it so. Before
// any project: what one is, New project, and the folders you've used, each to make a project of. The first project made
// brings the sidebar up. A row's right-click: Edit project (its name and icon), and Project settings… where extensions
// declared some. Opening a project's lead conversation as New project made it, if it fails, says so in the window.
import { useEffect, useState, type ReactNode } from 'react'
import {
  defineUiExtension, Dialog, ProjectIcon, ProjectSettingsDialog, useAllProjects, useAllThreads, useDispatch, useMachines, useSelection, useShell,
  useValue, type SidebarSteps, type Store,
} from '@superego/app/ui'
import { PROJECT_SETTINGS, statusShape, unread, type ProjectSettingInfo } from '@superego/protocol'
import {
  ArrowRightIcon, Button, ChatsIcon, ContextMenu, DotsThreeIcon, FolderSimpleIcon, Glyph, IconButton, List, ListItem, MachineName, Menu,
  PlusIcon, StatusGlyph, type GlyphShape,
} from '@superego/ui'
import { about, BOARD, BOARD_PANE, LEAD_PROFILE, LEAD_THREAD, LIST } from './shared.ts'
import { leadDraft, otherLeads } from './draft.ts'
import {
  ago, footOf, homely, outsideWords, projectRows, rowWord, several, sidebarSteps, usedFolders, wordOf, type At, type BoardSays,
  type Picked, type ProjectRow, type Recent, type Seat, type Sort, type Source, type Tone, type Word,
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
/** What went wrong away from the sidebar (opening a project's lead conversation as New project made it): said in the window. */
let failure: Store<string | null>

export default defineUiExtension({
  ...about,
  setup(superego) {
    sortStore = superego.store<Sort>('sort', 'created', { persist: true, shared: true })
    recentStore = superego.store<Record<string, Picked>>('recent', {}, { persist: true, shared: true })
    failure = superego.store<string | null>('failure', null)
    superego.view(LIST, {
      title: 'Projects', icon: FolderSimpleIcon, context: 'window', fits: ['sidebar'], default: 'sidebar',
      component: ProjectsSidebar, useSteps, useCovers,
    })
    // A lead opened, from here or anywhere (Threads, ⌘L, a link): the one its project's row shows and opens next. A
    // Lead thread its machine doesn't name as the project's lead is kept too, but the row only shows one that is.
    superego.on('select', ({ selection }) => {
      const thread = superego.window.thread
      if (!selection || thread?.id !== selection.thread || !thread.project.id || thread.parent || thread.profile?.name !== LEAD_PROFILE) return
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

type Model = { sources: Source[]; ready: boolean; rows: ProjectRow[]; outside: At[]; steps: SidebarSteps; covers: Picked[] }

/** Whether two records hold the same values, by identity (each machine's list, as the window keeps it). */
const sameRecord = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

/** The last model worked out, and what from: the sidebar, its steps and its covers read the one. */
let last: { machines: unknown; projects: Record<string, unknown>; threads: unknown; selection: string; sort: Sort; recent: Recent; model: Model } | undefined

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
  const picked = selection ? `${selection.machine}/${selection.thread}` : ''
  if (last && last.machines === machines && sameRecord(last.projects, projects) && last.threads === threads && last.selection === picked && last.sort === sort && last.recent === recent) return last.model
  const sources = machines.filter((m) => m.state !== 'disabled').map((machine): Source => ({ machine, projects: projects[machine.id], threads: threads[machine.id] }))
  const { rows, outside } = projectRows(sources, selection, sort, recent)
  const model: Model = {
    sources, ready: projects.local !== undefined, rows, outside, steps: sidebarSteps(rows, selection),
    covers: rows.flatMap((row) => row.threads.map(({ machine, thread }) => ({ machine, thread: thread.id }))),
  }
  last = { machines, projects, threads, selection: picked, sort, recent, model }
  return model
}

/** What ⌘⇧[ and ⌘⇧] step through while this is the window's sidebar: each project's leads and threads. */
const useSteps = (): SidebarSteps => useModel().steps

/** The threads whose unread this marks itself, while it shows: every project's (its row's word), not those outside. */
const useCovers = () => useModel().covers

function ProjectsSidebar() {
  const { sources, ready, rows, outside } = useModel()
  const sort = sortStore.use()
  const [problem, setProblem] = useState<string>()
  const failed = (doing: string) => (error: unknown) => {
    console.error(`projects-sidebar: ${doing}`, error)
    setProblem(`${doing}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return (
    <div className="psb" data-focus-scope>
      <Head sort={sort} onSort={(next) => sortStore.set(next)} />
      {problem && <div className="psb__problem superego-selectable" role="alert">{problem}</div>}
      {!ready ? null : rows.length === 0 ? <Empty sources={sources} /> : (
        <List className="psb-list">
          {rows.map((row) => (
            <Row key={row.id} row={row} failed={failed} />
          ))}
        </List>
      )}
      <Foot outside={outside} />
    </div>
  )
}

/** "Projects", the ··· menu (the order) and + (New project). */
function Head({ sort, onSort }: { sort: Sort; onSort(sort: Sort): void }) {
  const { newProject } = useShell()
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
          </Menu.Popup>
        </Menu.Root>
        <IconButton label="New project…" className="psb__new" onClick={() => newProject()}>
          <PlusIcon size={14} aria-hidden />
        </IconButton>
      </span>
    </div>
  )
}

type RowProps = { row: ProjectRow; failed(doing: string): (error: unknown) => void }

/** Boards by their lead (`machine/thread`). */
type Boards = Record<string, BoardSays | null | undefined>
const keyOf = (at: At) => `${at.machine}/${at.thread.id}`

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

/** A machine's name as a chip, in its colour: where it isn't this computer (the lines without one are here). */
const Chip = ({ seat }: { seat: Pick<Seat, 'id' | 'label' | 'colour'> | undefined }) => seat && seat.id !== 'local' ? <MachineName className="psb-chip" machine={seat} /> : null

/** A word as a row says it: its glyph and its text; quiet, how long ago (`at`). */
function Said({ word, at, short }: { word: Word; at: number; short?: boolean }) {
  const shape = SHAPE[word.tone]
  if (word.tone === 'idle') return <span className="psb-row__ago">{ago(at)}</span>
  // A lead's own line says its lanes briefly: "2 lanes".
  const text = short ? word.text.replace(/ working$/, '') : word.text
  return <span className={`psb-word psb-word--${word.tone}`}>{shape && <Glyph shape={shape} />}{text}</span>
}

/** The two lines, and under them a line per machine where it's on several, then its other threads. */
function ProjectLines({ row: given, word, boards, failed }: RowProps & { word: Word; boards: Boards }) {
  const { selection, select, draft: drafted } = useSelection()
  const { draftThread } = useShell()
  const dispatch = useDispatch()
  const lit = (at: At) => selection?.machine === at.machine && selection.thread === at.thread.id
  const otherLeadsOf = useOtherLeads()
  const draftOn = (seat: Seat) => leadDraft(seat.id, { name: given.name, paths: [seat.path] }, otherLeadsOf(given.id, seat.id))
  // Its lead conversation on one of its machines shown, not started yet: the project is open.
  const drafting = given.machines.find((seat) => {
    const draft = draftOn(seat)
    return Boolean(draft && drafted && drafted.machine === draft.machine && drafted.cwd === draft.cwd && drafted.profile === draft.profile)
  })
  const row = drafting ? { ...given, open: true } : given
  const lines = several(row)
  const lead = row.lead
  const seatOf = (machine: string) => row.machines.find((m) => m.id === machine)
  // Where there's no lead anywhere: this computer's empty lead conversation (the first machine the window reaches).
  const home = row.machines.find((m) => m.online)
  const openLead = async (at: At) => {
    select({ machine: at.machine, thread: at.thread.id })
    if (seatOf(at.machine)?.online && at.thread.profile?.name === LEAD_PROFILE && !at.thread.panes?.some((p) => p.kind === BOARD_PANE)) {
      await dispatch('pane.open', { thread: at.thread.id, kind: BOARD_PANE }, { machine: at.machine, source: 'projects-sidebar' })
    }
  }
  const openDraft = (seat: Seat | undefined) => {
    const draft = seat && draftOn(seat)
    if (draft) draftThread(draft)
  }
  const open = async () => {
    if (lead) return openLead(lead)
    if (home) openDraft(home)
  }
  return (
    <>
      <RowMenu row={row}>
      <ListItem data-project={row.id} className={`psb-row ${row.open ? 'is-open' : ''} ${row.offline ? 'is-stale' : ''}`}
        selected={lines ? false : lead ? lit(lead) : Boolean(drafting)}
        leading={<ProjectIcon machine={(row.machines.find((m) => m.online) ?? row.machines[0])?.id ?? 'local'} project={row} size={16} />}
        onClick={() => void open().catch(failed(`Opening ${row.name}`))}>
        <span className="psb-row__name">
          <span className="psb-row__title">{row.name}</span>
        </span>
        <span className="psb-row__line">
          {lines
            ? <span className="psb-row__work">{row.machines.length} machines</span>
            : lead && <span className="psb-row__work">{lead.thread.title}</span>}
          <Said word={word} at={row.activeAt} />
        </span>
      </ListItem>
      </RowMenu>
      {lines && row.machines.map((seat) => seat.lead
        ? <LeadLine key={seat.id} project={row.id} seat={seat} lead={seat.lead} board={boards[keyOf(seat.lead)]} selected={lit(seat.lead)}
            onOpen={() => void openLead(seat.lead!).catch(failed(`Opening ${row.name}'s lead on ${seat.label}`))} />
        : (
          <ListItem key={seat.id} data-of={row.id} data-machine={seat.id} className={`psb-other psb-lead is-none ${seat.online ? '' : 'is-stale'}`} selected={drafting === seat}
            title={seat.online ? `Lead ${row.name} on ${seat.label}` : undefined}
            {...(seat.online ? { onClick: () => openDraft(seat) } : {})}
            trailing={seat.online ? undefined : 'offline'}>
            <span className="psb-other__title"><Chip seat={seat} />Lead</span>
          </ListItem>
        ))}
      {row.others.map((other) => (
        <ListItem key={`${other.machine}/${other.thread.id}`} className={`psb-other ${seatOf(other.machine)?.online === false ? 'is-stale' : ''}`} selected={lit(other)}
          leading={MARKED.has(statusShape(other.thread.status, other.thread.quiet)) ? <StatusGlyph status={other.thread.status} quiet={other.thread.quiet} /> : undefined}
          onClick={() => select({ machine: other.machine, thread: other.thread.id })} trailing={ago(other.thread.activeAt)}>
          <span className={`psb-other__title ${unread(other.thread) ? 'is-unread' : ''}`}>
            {several(row) && <Chip seat={seatOf(other.machine)} />}{other.thread.title}
          </span>
        </ListItem>
      ))}
    </>
  )
}

/** A machine's lead, a line of its open project's: its machine, its title and its word; offline, muted. */
function LeadLine({ project, seat, lead, board, selected, onOpen }: { project: string; seat: Seat; lead: At; board: BoardSays | null | undefined; selected: boolean; onOpen(): void }) {
  const { selection } = useSelection()
  const word = wordOf({ leads: [lead], threads: seat.family }, [board], selection)
  return (
    <ListItem data-of={project} data-machine={seat.id} className={`psb-other psb-lead ${seat.online ? '' : 'is-stale'}`} selected={selected} onClick={onOpen}
      trailing={seat.online ? <Said word={word} at={lead.thread.activeAt} short /> : <span className="psb-word psb-word--none">offline</span>}>
      <span className={`psb-other__title ${unread(lead.thread) && seat.online ? 'is-unread' : ''}`}><Chip seat={seat} />{lead.thread.title}</span>
    </ListItem>
  )
}

/**
 * A row's right-click (a long press): Edit project (its name and icon) and, where extensions declared some, Project
 * settings…, on its first machine the window reaches (this computer, if it's here); machines keep the project in step
 * from there. Only on machines offline: none.
 */
function RowMenu({ row, children }: { row: ProjectRow; children: ReactNode }) {
  const { editProject } = useShell()
  const home = row.machines.find((m) => m.online)
  const machine = useMachines().find((m) => m.id === home?.id)
  const record = useAllProjects()[home?.id ?? '']?.find((p) => p.id === row.id)
  const declared = useValue<ProjectSettingInfo[]>(machine, PROJECT_SETTINGS)
  const [settings, setSettings] = useState(false)
  if (!home) return <>{children}</>
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
        <ContextMenu.Popup className="psb-row-menu">
          <Menu.Item onClick={() => editProject({ machine: home.id, id: row.id })}>Edit project…</Menu.Item>
          {Array.isArray(declared) && declared.length > 0 && record && <Menu.Item onClick={() => setSettings(true)}>Project settings…</Menu.Item>}
        </ContextMenu.Popup>
      </ContextMenu.Root>
      {settings && machine && record && <ProjectSettingsDialog machine={machine} project={record} onClose={() => setSettings(false)} />}
    </>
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
