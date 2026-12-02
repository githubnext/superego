// projects-sidebar, UI half: a sidebar of projects, a section beside Threads (a rail button of its own). You don't think
// in threads here: a project a row, in a stable order (newest first, or by name: the ··· menu). Its first line is its
// icon and name (and a laptop with a count where it's on more than one machine); its second, what its lead is doing
// and the lead's word: needs you, 3 lanes working, has news, no lead yet, or, quiet, when it was last active. "Needs
// you" and "has news" stay said until the project is opened, as unread does. A row opens the project's lead with
// Lead's board beside it, and starts one where there's none. Lanes aren't listed: they're the board's. The open
// project's other threads sit under it, a step in, three at most and "N more". + is New project; the foot, kept in
// view, counts the threads outside any project and goes to Threads. Before any project: what one is, New project,
// and the folders you've used, each to make a project of.
//
// What the window's core is still getting (switching sections, project icons, New project, a first project made)
// comes from window-pieces.tsx, stand-ins until it lands.
import { useEffect, useMemo, useState } from 'react'
import {
  defineUiExtension, RailButton, useAllThreads, useDispatch, useLocalState, useMachines, useRailShortcut, useSelection,
  useThreadAsks, useValue, type MachineEntry, type SidebarRailProps,
} from '@superego/app/ui'
import { PROJECTS, type Project, type ThreadInfo } from '@superego/protocol'
import {
  ArrowRightIcon, Button, ChatsIcon, DotsThreeIcon, FolderSimpleIcon, Glyph, IconButton, LaptopIcon, List, ListItem, Menu,
  PlusIcon, type GlyphShape,
} from '@superego/ui'
import { about, BOARD, BOARD_PANE, LEAD_PROFILE, LIST, START_LEAD } from './shared.ts'
import {
  ago, homely, keep, projectRows, shown, toneOf, usedFolders, type At, type BoardSays, type Kept, type ProjectRow,
  type Sort, type Source, type Tone, type Word,
} from './model.ts'
import { ProjectIcon, useFirstProject, useNewProject, useShowSection } from './window-pieces.tsx'
import './styles.css'

/** The Threads sidebar, which the foot goes to. */
const THREADS = 'threads.list'
/** The other threads an open project shows before "N more". */
const OTHERS = 3

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.view(LIST, {
      title: 'Projects', icon: FolderSimpleIcon, context: 'window', fits: ['sidebar'], default: 'sidebar',
      component: ProjectsSidebar, railButton: ProjectsRail,
    })
  },
})

/** Each connected machine's projects (the core's `projects` value), by machine id: undefined until heard. */
function useMachineProjects(machines: readonly MachineEntry[]) {
  const [heard, setHeard] = useState<Record<string, readonly Project[] | undefined>>({})
  const report = (machine: string, projects: readonly Project[] | undefined) =>
    setHeard((was) => was[machine] === projects ? was : { ...was, [machine]: projects })
  const watchers = machines.map((machine) => <ProjectsOf key={machine.id} machine={machine} report={report} />)
  return { heard, watchers }
}

/** Watches one machine's projects for `useMachineProjects`. A machine without projects (an older one) has none. */
function ProjectsOf({ machine, report }: { machine: MachineEntry; report(machine: string, projects: readonly Project[] | undefined): void }) {
  const value = useValue<Project[]>(machine, PROJECTS)
  useEffect(() => report(machine.id, value === null ? [] : Array.isArray(value) ? value : undefined), [value])
  return null
}

/** What every part of the sidebar reads: the machines' projects and threads, as sources for the model. */
function useSources() {
  const machines = useMachines().filter((m) => m.state === 'connected')
  const { heard, watchers } = useMachineProjects(machines)
  const threads = useAllThreads()
  const sources: Source[] = machines.map((machine) => ({ machine, projects: heard[machine.id], threads: threads[machine.id] }))
  const ready = machines.some((m) => m.id === 'local') && heard.local !== undefined
  return { sources, watchers, ready }
}

function ProjectsSidebar() {
  const { sources, watchers, ready } = useSources()
  const { selection } = useSelection()
  const [sort, setSort] = useLocalState<Sort>('projects-sidebar.sort', 'created', { shared: true })
  const [kept, setKept] = useLocalState<Kept>('projects-sidebar.kept', {}, { shared: true })
  const [problem, setProblem] = useState<string>()
  const { rows, outside } = useMemo(() => projectRows(sources, selection, sort), [sources, selection?.machine, selection?.thread, sort])
  const failed = (doing: string) => (error: unknown) => {
    console.error(`projects-sidebar: ${doing}`, error)
    setProblem(`${doing}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return (
    <div className="psb" data-focus-scope>
      {watchers}
      <Head sort={sort} onSort={setSort} failed={failed} />
      {problem && <div className="psb__problem superego-selectable" role="alert">{problem}</div>}
      {!ready ? null : rows.length === 0 ? <Empty sources={sources} failed={failed} /> : (
        <List className="psb-list">
          {rows.map((row) => (
            <Row key={row.id} row={row} kept={kept[row.id]} failed={failed} onSaid={(tone) => setKept((was) => keep(was, row.id, row.open, tone))} />
          ))}
        </List>
      )}
      <Foot outside={outside} />
    </div>
  )
}

/** "Projects", the ··· menu (the order) and + (New project). */
function Head({ sort, onSort, failed }: { sort: Sort; onSort(sort: Sort): void; failed(doing: string): (error: unknown) => void }) {
  const newProject = useNewProject()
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
        <IconButton label="New project…" className="psb__new" onClick={() => void Promise.resolve(newProject()).catch(failed('Making a project'))}>
          <PlusIcon size={14} aria-hidden />
        </IconButton>
      </span>
    </div>
  )
}

type RowProps = { row: ProjectRow; kept: Kept[string] | undefined; failed(doing: string): (error: unknown) => void; onSaid(tone: Tone): void }

/** A project's row: with a lead, what it says; without, "no lead yet". */
function Row(props: RowProps) {
  return props.row.lead ? <LedRow {...props} lead={props.row.lead} /> : <ProjectLines {...props} word={{ tone: 'none', text: 'no lead yet' }} />
}

/** A project with a lead: its word from the lead's thread, its lanes, its asks and its board. */
function LedRow(props: RowProps & { lead: At }) {
  const { row, lead, kept, onSaid } = props
  const machine = useMachines().find((m) => m.id === lead.machine)
  const asks = useThreadAsks(lead.machine, lead.thread.id)
  const board = useValue<BoardSays>(lead.thread.profile?.name === LEAD_PROFILE ? machine : undefined, BOARD, { scope: lead.thread.id })
  const word = toneOf(lead.thread, row.lanes, asks.length, board)
  useEffect(() => onSaid(word.tone), [word.tone, row.open])
  return <ProjectLines {...props} word={shown(word, kept)} />
}

const SHAPE: Partial<Record<Tone, GlyphShape>> = { blocked: 'question', working: 'working', done: 'done' }

/** The two lines, and under the open project its other threads. */
function ProjectLines({ row, word, failed }: RowProps & { word: Word }) {
  const { selection, select } = useSelection()
  const dispatch = useDispatch()
  const [more, setMore] = useState(false)
  const lit = (at: At) => selection?.machine === at.machine && selection.thread === at.thread.id
  const lead = row.lead
  const shape = SHAPE[word.tone]
  const open = async () => {
    if (lead) {
      select({ machine: lead.machine, thread: lead.thread.id })
      if (lead.thread.profile?.name === LEAD_PROFILE && !lead.thread.panes?.some((p) => p.kind === BOARD_PANE)) {
        await dispatch('pane.open', { thread: lead.thread.id, kind: BOARD_PANE }, { machine: lead.machine, source: 'projects-sidebar' })
      }
      return
    }
    const home = row.machines[0]
    if (!home) return
    const thread = await dispatch(START_LEAD, { id: row.id }, { machine: home.id, source: 'projects-sidebar' }) as ThreadInfo
    select({ machine: home.id, thread: thread.id })
  }
  const others = row.open ? (more ? row.others : row.others.slice(0, OTHERS)) : []
  const hidden = row.open && !more ? row.others.length - others.length : 0
  useEffect(() => { if (!row.open) setMore(false) }, [row.open])
  return (
    <>
      <ListItem data-project={row.id} className={`psb-row ${row.open ? 'is-open' : ''}`} selected={Boolean(lead && lit(lead))}
        leading={<ProjectIcon machine={row.machines[0]?.id ?? 'local'} project={row} size={16} />}
        onClick={() => void open().catch(failed(lead ? `Opening ${row.name}` : `Starting ${row.name}'s lead`))}>
        <span className="psb-row__name">
          <span className="psb-row__title">{row.name}</span>
          {row.machines.length > 1 && (
            <em className="psb-row__where" title={`On ${row.machines.map((m) => m.label).join(', ')}`}>
              <LaptopIcon size={12} aria-hidden />{row.machines.length}
            </em>
          )}
        </span>
        <span className="psb-row__line">
          {lead && <span className="psb-row__work">{lead.thread.title}</span>}
          {word.tone === 'idle'
            ? <span className="psb-row__ago">{ago(row.activeAt)}</span>
            : <span className={`psb-word psb-word--${word.tone}`}>{shape && <Glyph shape={shape} />}{word.text}</span>}
        </span>
      </ListItem>
      {others.map((other) => (
        <ListItem key={`${other.machine}/${other.thread.id}`} className="psb-other" selected={lit(other)}
          onClick={() => select({ machine: other.machine, thread: other.thread.id })} trailing={ago(other.thread.activeAt)}>
          <span className="psb-other__title">{other.thread.title}</span>
        </ListItem>
      ))}
      {hidden > 0 && <ListItem className="psb-other psb-more" onClick={() => setMore(true)}>{hidden} more</ListItem>}
    </>
  )
}

/** Before any project: what one is, New project, and the folders you've used, each to make one of. */
function Empty({ sources, failed }: { sources: readonly Source[]; failed(doing: string): (error: unknown) => void }) {
  const newProject = useNewProject()
  const folders = usedFolders(sources)
  const make = (at?: { machine: string; path: string }) => void Promise.resolve(newProject(at)).catch(failed('Making a project'))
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

/** The foot, kept in view: the threads outside any project, and a way to them (Threads). */
function Foot({ outside }: { outside: number }) {
  const showSection = useShowSection()
  if (!outside) return null
  return (
    <div className="psb-foot">
      <button type="button" className="psb-foot__button" onClick={() => showSection(THREADS)}>
        <ChatsIcon size={14} aria-hidden />
        <span>{outside} non-project {outside === 1 ? 'thread' : 'threads'} open</span>
        <ArrowRightIcon className="psb-foot__arrow" size={12} aria-hidden />
      </button>
    </div>
  )
}

/** Projects' rail button; it also brings the sidebar up the first time a project is made. */
function ProjectsRail({ open, sidebarHidden, show }: SidebarRailProps) {
  const { sources, watchers } = useSources()
  const keys = useRailShortcut()
  const shownNow = open && !sidebarHidden
  const counted = sources.every((s) => s.projects !== undefined) && sources.length > 0
  const count = counted ? new Set(sources.flatMap((s) => (s.projects ?? []).map((p) => p.id))).size : undefined
  useFirstProject(count, () => show(true))
  return (
    <>
      {watchers}
      <RailButton label="Projects" keys={keys} on={shownNow} onClick={() => show(!shownNow)}>
        <FolderSimpleIcon size={18} aria-hidden />
      </RailButton>
    </>
  )
}
