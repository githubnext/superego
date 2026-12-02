// projects-sidebar, UI half: a sidebar of projects, a section beside Threads (a rail button of its own). You don't think
// in threads here: a project a row, in a stable order (newest first, or by name: the ··· menu). Its first line is its
// icon and name (and a laptop with a count where it's on more than one machine); its second, what its lead is doing
// and the project's word, from its unread and its board: needs you, has news, 3 lanes working, no lead yet, or, quiet,
// when it was last active. A row opens the project's lead on its first machine (this computer, where it's here) with
// Lead's board beside it; where it has none there, an empty lead conversation (a draft on the Lead profile, named after
// the project) whose first message starts it. A project made in this window's New project lands in that draft too.
// Nothing starts a lead for you. Lanes aren't listed: they're the board's. The open project's other threads sit under it, a step in, three at
// most and "N more", unread ones as the Threads list has them. + is New project; the foot, kept in view, counts the
// top-level threads outside any project and their unread, and goes to Threads; while this shows, the Threads rail
// button's dot marks only those (`useCovers`). ⌘⇧] and ⌘⇧[ go down and up it as shown: the leads, and the open
// project's threads under it. Before any project: what one is, New project, and the folders you've used, each to make
// a project of. The first project made brings the sidebar up. A row's right-click: Edit project (its name and icon),
// and Project settings… where extensions declared some.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  defineUiExtension, ProjectIcon, ProjectSettingsDialog, useAllProjects, useAllThreads, useDispatch, useMachines, useSelection, useShell,
  useValue, type SidebarSteps, type Store,
} from '@superego/app/ui'
import { PROJECT_SETTINGS, statusShape, unread, type ProjectSettingInfo, type ThreadInfo } from '@superego/protocol'
import {
  ArrowRightIcon, Button, ChatsIcon, ContextMenu, DotsThreeIcon, FolderSimpleIcon, Glyph, IconButton, LaptopIcon, List, ListItem, Menu,
  PlusIcon, StatusGlyph, type GlyphShape,
} from '@superego/ui'
import { about, BOARD, BOARD_PANE, LEAD_PROFILE, LEAD_THREAD, LIST } from './shared.ts'
import { leadDraft, otherLeads } from './draft.ts'
import {
  ago, footOf, homely, projectRows, shownOthers, sidebarSteps, usedFolders, wordOf, type At, type BoardSays,
  type ProjectRow, type Sort, type Source, type Tone, type Word,
} from './model.ts'
import './styles.css'

/** The Threads sidebar, which the foot goes to. */
const THREADS = 'threads.list'

/** The order (the ··· menu), for every window; and the open project showing all its other threads, not just a few. */
let sortStore: Store<Sort>
let moreStore: Store<string | null>

export default defineUiExtension({
  ...about,
  setup(superego) {
    sortStore = superego.store<Sort>('sort', 'created', { persist: true, shared: true })
    moreStore = superego.store<string | null>('more', null)
    superego.view(LIST, {
      title: 'Projects', icon: FolderSimpleIcon, context: 'window', fits: ['sidebar'], default: 'sidebar',
      component: ProjectsSidebar, useSteps, useCovers,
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
      if (draft) void superego.dispatch('thread.draft', draft).catch((error) => console.error(`projects-sidebar: opening ${project.name}'s lead conversation failed`, error))
    })
  },
})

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

/** What every part of the sidebar reads: the machines' projects and threads, as sources for the model. */
function useSources() {
  const machines = useMachines()
  const projects = useAllProjects()
  const threads = useAllThreads()
  const sources = useMemo(() => machines.filter((m) => m.state === 'connected')
    .map((machine): Source => ({ machine, projects: projects[machine.id], threads: threads[machine.id] })), [machines, projects, threads])
  const ready = projects.local !== undefined
  return { sources, ready }
}

/**
 * The rows as the sidebar shows them, and which project shows all its other threads (`more`): one source for the list
 * drawn and for what ⌘⇧[ and ⌘⇧] step through. Another project opened, the one showing all of them folds back.
 */
function useRows() {
  const { sources, ready } = useSources()
  const { selection } = useSelection()
  const sort = sortStore.use()
  const more = moreStore.use() ?? undefined
  const { rows, outside } = useMemo(() => projectRows(sources, selection, sort), [sources, selection?.machine, selection?.thread, sort])
  const open = rows.find((row) => row.open)?.id
  useEffect(() => { if (more !== undefined && more !== open) moreStore.set(null) }, [open, more])
  return { sources, ready, rows, outside, more }
}

/** What ⌘⇧[ and ⌘⇧] step through while this is the window's sidebar: the leads, and the open project's threads shown. */
function useSteps(): SidebarSteps {
  const { rows, more } = useRows()
  const { selection } = useSelection()
  return useMemo(() => sidebarSteps(rows, more, selection), [rows, more, selection?.machine, selection?.thread])
}

/** The threads whose unread this marks itself, while it shows: every project's (its row's word), not those outside. */
function useCovers() {
  const { rows } = useRows()
  return useMemo(() => rows.flatMap((row) => row.threads.map(({ machine, thread }) => ({ machine, thread: thread.id }))), [rows])
}

function ProjectsSidebar() {
  const { sources, ready, rows, outside, more } = useRows()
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
            <Row key={row.id} row={row} more={more === row.id} failed={failed} />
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

type RowProps = { row: ProjectRow; more: boolean; failed(doing: string): (error: unknown) => void }

/** A project's row: its word from its threads' unread and its lead's board (`wordOf`). */
function Row(props: RowProps) {
  const { row } = props
  const lead = row.lead
  const machine = useMachines().find((m) => m.id === lead?.machine)
  const board = useValue<BoardSays>(lead?.thread.profile?.name === LEAD_PROFILE ? machine : undefined, BOARD, lead ? { scope: lead.thread.id } : {})
  const { selection } = useSelection()
  const word = wordOf({ leads: lead ? [lead] : [], threads: row.threads }, [board], selection)
  return <ProjectLines {...props} word={word} />
}

const SHAPE: Partial<Record<Tone, GlyphShape>> = { blocked: 'question', working: 'working', done: 'done' }

/** The shapes an other thread's row marks before its title, as the Threads list does: those that want a look, and working. */
const MARKED = new Set(['working', 'done', 'question', 'permission', 'error'])

/** The two lines, and under the open project its other threads. */
function ProjectLines({ row: given, more, word, failed }: RowProps & { word: Word }) {
  const otherLeadsOf = useOtherLeads()
  const { selection, select, draft: drafted } = useSelection()
  const { draftThread } = useShell()
  const dispatch = useDispatch()
  const lit = (at: At) => selection?.machine === at.machine && selection.thread === at.thread.id
  const lead = given.lead
  const home = given.machines[0]
  const draft = !lead && home ? leadDraft(home.id, { name: given.name, paths: [home.path] }, otherLeadsOf(given.id, home.id)) : undefined
  // Its lead conversation shown, not started yet: the project is open.
  const drafting = Boolean(draft && drafted && drafted.machine === draft.machine && drafted.cwd === draft.cwd && drafted.profile === draft.profile)
  const row = drafting ? { ...given, open: true } : given
  const shape = SHAPE[word.tone]
  const open = async () => {
    if (lead) {
      select({ machine: lead.machine, thread: lead.thread.id })
      if (lead.thread.profile?.name === LEAD_PROFILE && !lead.thread.panes?.some((p) => p.kind === BOARD_PANE)) {
        await dispatch('pane.open', { thread: lead.thread.id, kind: BOARD_PANE }, { machine: lead.machine, source: 'projects-sidebar' })
      }
      return
    }
    if (draft) draftThread(draft)
  }
  const others = shownOthers(row, more, selection)
  const hidden = row.open ? row.others.length - others.length : 0
  return (
    <>
      <RowMenu row={row}>
      <ListItem data-project={row.id} className={`psb-row ${row.open ? 'is-open' : ''}`} selected={lead ? lit(lead) : drafting}
        leading={<ProjectIcon machine={row.machines[0]?.id ?? 'local'} project={row} size={16} />}
        onClick={() => void open().catch(failed(`Opening ${row.name}`))}>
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
      </RowMenu>
      {others.map((other) => (
        <ListItem key={`${other.machine}/${other.thread.id}`} className="psb-other" selected={lit(other)}
          leading={MARKED.has(statusShape(other.thread.status, other.thread.quiet)) ? <StatusGlyph status={other.thread.status} quiet={other.thread.quiet} /> : undefined}
          onClick={() => select({ machine: other.machine, thread: other.thread.id })} trailing={ago(other.thread.activeAt)}>
          <span className={`psb-other__title ${unread(other.thread) ? 'is-unread' : ''}`}>{other.thread.title}</span>
        </ListItem>
      ))}
      {hidden > 0 && <ListItem className="psb-other psb-more" onClick={() => moreStore.set(row.id)}>{hidden} more</ListItem>}
    </>
  )
}

/**
 * A row's right-click (a long press): Edit project (its name and icon) and, where extensions declared some, Project
 * settings…, on its first machine (this computer, if it's here); machines keep the project in step from there.
 */
function RowMenu({ row, children }: { row: ProjectRow; children: ReactNode }) {
  const { editProject } = useShell()
  const home = row.machines[0]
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
      <button type="button" className="psb-foot__button" onClick={() => showSection(THREADS)}>
        <ChatsIcon size={14} aria-hidden />
        <span className="psb-foot__text">
          <span className="psb-foot__count">{count} outside projects</span>
          {shape && <span className={`psb-foot__unread psb-foot__unread--${shape}`}><Glyph shape={shape} />{unread} unread</span>}
        </span>
        <ArrowRightIcon className="psb-foot__arrow" size={12} aria-hidden />
      </button>
    </div>
  )
}
