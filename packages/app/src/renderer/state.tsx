// What the shell knows and shares: the machines, every connected machine's threads (one subscription each, whatever
// number of components show them), the section shown and what each holds (the selected thread or the space open: see
// sections.ts), and the Settings dialog; those kept in the window across reloads; and where the window has been, to go
// back and forward.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AUTH_REJECTED, DATA_VIEWS, GLOBAL_PROFILES, PROFILES_ALLOWED, PROJECTS, type Json, type ProfileRef, type Project as ProjectInfo, type ProviderRejection, type ThreadInfo } from '@superego/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { has, machine as client, useAppSetting, useHiddenThreads, useMachineList, useThreads as useThreadsWatch, useValue } from './client.ts'
import { checkDataViews, warnDropped } from './data-view-check.ts'
import { clearProblem, reportProblem } from './machine-problems.ts'
import { drawsFor, useRegistry, useRegistryVersion, type Owned } from './registry.tsx'
import type { SidebarFilter } from './extension-api.ts'
import { spaceFor } from './lookups.ts'
import { useImageRechecks } from './images.tsx'
import { useGlobalProfileUis, useListedProfileUis } from './profile-ui.ts'
import { emptyHistory, replace, step, visit, type History, type Place, type SpaceAt, type ThreadDraft } from './history.ts'
import { clear, keep, NO_SECTIONS, show, showSection as toSection, shownHeld as shownHeldIn, shownSection, type Section, type Sections } from './sections.ts'
import { useLayout, viewsIn } from './placement.tsx'
import type { Owner } from './registry.tsx'
import { useLocalState } from './local-state.ts'
import { focusProvider } from './provider-focus.ts'
import { useWindowEvents } from './window-events.ts'
import { Notifications } from './notifications.tsx'
import { freeze, narrowProjects, pinnedFirst, projectKey, stillFolded, useProjectList, wayTo, type Project, type Sidebar } from './projects.ts'
import { PINS, pinsOf, SHOW_PINNED, stillListed, type Pin } from './pins.ts'
import { sidebarIsHidden, showSidebar, type SidebarMode } from './sidebar-mode.ts'
import { TIGHT, useMedia } from './media.ts'
import { GENERAL } from './settings/tabs.ts'
import { pruneWebViews } from './kept-web-views.ts'
import { asHeard, heardNow, readHeard, rememberHeard, type Heard } from './heard.ts'

/** The thread the window shows: its machine's id and its own. */
export type Selection = { machine: string; thread: string }

/**
 * Where the New thread dialog starts: a machine and folder, and what else to start with (`options`: its extensions'
 * fields, by extension). Empty, it takes after the thread shown.
 */
/** What the New project dialog starts with: a folder on a machine (`path`), its name and icon (an emoji or an icon's name). */
export type NewProjectStart = { machine?: string; path?: string; name?: string; icon?: string }
/** A project on a machine: what Edit project changes there. */
export type ProjectAt = { machine: string; id: string }
/**
 * What the New thread dialog starts with: a machine, a folder there, a profile, model and thinking, extensions' fields;
 * and (API ^5.54) the thread's `title` (else one from its first message).
 */
export type NewThreadStart = { machine?: string; cwd?: string; profile?: string; model?: string; thinking?: string; title?: string; options?: Record<string, Json> }
export type { ThreadDraft } from './history.ts'

type ShellState = {
  machines: MachineEntry[]
  threads: Record<string, ThreadInfo[] | undefined>
  /** Each connected machine's providers that rejected its credentials (`auth.rejected`); undefined until it says. */
  rejections: Record<string, ProviderRejection[] | undefined>
  selection: Selection | undefined
  select(selection: Selection | undefined): void
  settingsOpen: boolean
  /** Whether Settings was opened at a tab of its own asking (a machine's Providers), not as it was left: on a phone it
   * then opens on that tab, not on its list of them. */
  settingsAtTab: boolean
  openSettings(open?: boolean, atTab?: boolean): void
  /** The tab Settings shows (see settings/tabs.ts), kept from last time. */
  settingsTarget: string
  setSettingsTarget(target: string): void
  newThread: NewThreadStart | undefined
  openNewThread(start?: NewThreadStart | false): void
  newProject: NewProjectStart | undefined
  openNewProject(start?: NewProjectStart | false): void
  editProject: ProjectAt | undefined
  openEditProject(at: ProjectAt | false): void
  /** On a phone, the thread's sheet (thread-sheet.tsx): open or not, and for which thread (left out: the selected one). */
  threadSheet: { open: boolean; at?: Selection | undefined }
  openThreadSheet(open: boolean, at?: Selection): void
  /** Every project, in the sidebar's order; held still while `hold` says so. */
  projects: Project[]
  /** Each machine's projects (PROJECTS), by machine id: undefined, not heard (yet). */
  projectLists: Record<string, ProjectInfo[] | undefined>
  /** What each machine said when the window last heard it, before it loaded (heard.ts): for one offline since. */
  heard: Record<string, Heard>
  /** What the sidebar lists: the pinned threads, then the projects with the rest. */
  sidebar: Sidebar
  /** The threads pinned, in their order, as the app setting has them (listed or not). */
  pins: Pin[]
  /** Hold the order still (the pointer is over the sidebar), or let it follow activity again. */
  hold(held: boolean): void
  /** Fold sections or threads in the sidebar (see projects.ts's `fold`), or unfold them. */
  fold(keys: readonly string[], folded: boolean): void
  /** The thread last shown in a project, by its key. */
  lastThread: Record<string, string>
  /** Whether the sidebar is hidden (see sidebar-mode.ts). */
  sidebarHidden: boolean
  /** Show the sidebar (`open`), or hide it; left out, the other way. */
  showSidebar(open?: boolean): void
  /** The selected thread when it's archived (the machine's list leaves those out): fetched once it's selected. */
  archived: ThreadInfo | undefined
  /** The selected machine's threads that no list shows (extensions' own, like Ego's): shown when selected. */
  hidden: ThreadInfo[] | undefined
  /** Every machine's, by machine id. */
  hiddenAll: Record<string, ThreadInfo[] | undefined>
  /** The section shown (sections.ts): a sidebar's id, or none (`ALONE`); and showing one, as it was left. */
  section: string
  showSection(id: string): void
  /** The window's sections, in the rail's order. */
  sections: Section[]
  /** The sidebar a phone's drawer shows while the section shown has none: the last one shown. */
  lastSidebar: string | undefined
  /** The space the main area shows, if the section shown holds one (then no thread is selected). */
  space: SpaceAt | undefined
  /** Open a space, in its section. */
  openSpace(space: SpaceAt): void
  /** The thread not started yet the main area shows, if the section shown holds one (then no thread is selected). */
  draft: ThreadDraft | undefined
  /** Show a draft (an empty conversation), in the thread section. */
  openDraft(draft: ThreadDraft): void
  /** The draft shown started its thread: show that, in the draft's place (back doesn't go to the draft again). */
  draftStarted(selection: Selection): void
  /** The draft shown is `draft` now (moved to another machine): shown in its place (back doesn't go to the one it was). */
  draftMoved(draft: ThreadDraft): void
  /** The thread docked to each space, by `spaceKey`. */
  docked: Record<string, Selection>
  dock(space: SpaceAt, thread: Selection | undefined): void
  /** Dock `to` to every space `from` is docked to. */
  redock(from: Selection, to: Selection): void
  /** What each space says it's called now (`useSpaceTitle`), by `spaceKey`. */
  spaceTitles: Record<string, string>
  titleSpace(space: SpaceAt, title: string | undefined): void
  /** Whether spaces show their thread (docked or floating), or hide it. */
  spaceAgent: boolean
  showSpaceAgent(shown?: boolean): void
  canBack: boolean
  canForward: boolean
  go(by: -1 | 1): void
}

const Context = createContext<ShellState | undefined>(undefined)

function useShellState(): ShellState {
  const state = useContext(Context)
  if (!state) throw new Error('superego hooks need mountApp')
  return state
}

/** Every machine: this computer and the configured ones, with their connection state. */
export const useMachines = () => useShellState().machines
/** A machine's threads, newest first; undefined until known (or while it is unreachable and never was). */
export const useThreads = (machine: string) => useShellState().threads[machine]
/**
 * Every machine's threads, by machine id. A machine not connected and not heard since the window loaded: the threads
 * its projects named as its own when it last was (a project's lead there; heard.ts).
 */
export function useAllThreads(): Record<string, ThreadInfo[] | undefined> {
  const { machines, threads, heard } = useShellState()
  return useMemo(() => {
    const remembered = machines.filter((m) => m.state !== 'connected' && !threads[m.id] && heard[m.id])
    return remembered.length ? { ...threads, ...Object.fromEntries(remembered.map((m) => [m.id, heard[m.id]!.threads])) } : threads
  }, [machines, threads, heard])
}
/**
 * (API ^5.50) Every connected machine's projects (the `projects` value), by machine id: undefined until heard; none on
 * a machine from before projects. (API ^5.56) `offline`: a machine not connected too (but one switched off), with the
 * last list this window heard from it (undefined if it never did), as `useAllThreads` keeps its threads: for a list
 * that keeps showing it, greyed (its machine's `state` says which). Kept across reloads (heard.ts).
 */
export function useAllProjects({ offline = false }: { offline?: boolean } = {}): Record<string, readonly ProjectInfo[] | undefined> {
  const { machines, projectLists, heard } = useShellState()
  return useMemo(() => Object.fromEntries(machines.filter((m) => offline ? m.state !== 'disabled' : m.state === 'connected')
    .map((m) => [m.id, m.state === 'connected' ? (has(m, 'projects') ? projectLists[m.id] : []) : projectLists[m.id] ?? heard[m.id]?.projects])), [machines, projectLists, heard, offline])
}
/** A machine's threads that no list shows (extensions' own, like Ego's). */
export const useHidden = (machine: string) => useShellState().hiddenAll[machine]
/** Each machine's providers that rejected its credentials, by machine. */
export const useRejections = () => useShellState().rejections
/** The selected thread, and a way to select another (or none). */
export function useSelection() {
  const { selection, select, machines, threads, archived, hidden, draft } = useShellState()
  const machine = machines.find((m) => m.id === selection?.machine)
  const own = selection && hidden?.find((t) => t.id === selection.thread)
  const thread = selection && (threads[selection.machine]?.find((s) => s.id === selection.thread)
    ?? (archived?.id === selection.thread ? archived : undefined)
    ?? own)
  /** `hidden`: the thread is one no list shows (an extension's own, like Ego's). `draft`: a thread not started yet shown instead. */
  return { selection, select, machine, thread, hidden: Boolean(own), draft }
}
/**
 * Every project, in the sidebar's order, and the thread last shown in each; `sidebar`, what it lists: the pinned
 * threads, then the projects with the rest; `pins`, the threads pinned.
 */
export function useProjects() {
  const { projects, sidebar, pins, lastThread, hold } = useShellState()
  return { projects, sidebar, pins, lastThread, hold }
}
/** Fold sections or threads in the sidebar, by their keys (projects.ts's `fold`), or unfold them; `useProjects().sidebar.folded` has what's folded. */
export const useFold = () => useShellState().fold
/** Whether the sidebar is hidden, and a way to show or hide it (`show()` the other way). */
export function useSidebar() {
  const { sidebarHidden, showSidebar } = useShellState()
  return { hidden: sidebarHidden, show: showSidebar }
}
/** What a space is known by, for the thread docked to it. */
export const spaceKey = (space: SpaceAt) => `${space.machine}\u0000${space.project ? `${space.project}\u0000` : ''}${space.kind}\u0000${JSON.stringify(space.params)}`

/**
 * The space the main area shows, if one is open; how to open one; the thread docked to it, and whether its thread
 * shows.
 */
export function useSpace() {
  const { space, openSpace, docked, dock, redock, spaceAgent, showSpaceAgent, spaceTitles, titleSpace } = useShellState()
  return {
    space, open: openSpace,
    /** What `at` (the open one, unless given) says it's called, if it has said. */
    titleOf: (at = space) => at ? spaceTitles[spaceKey(at)] : undefined,
    setTitle: titleSpace,
    docked: space ? docked[spaceKey(space)] : undefined,
    dock: (thread: Selection | undefined) => { if (space) dock(space, thread) },
    redock,
    agentShown: spaceAgent, showAgent: showSpaceAgent,
  }
}

/**
 * The rail's sections (sections.ts): the one shown (a sidebar's id, or none: `ALONE`), showing one as it was left, the
 * window's sections in order, and the one with a sidebar last shown (a phone's drawer shows it while there's none).
 */
export function useSections() {
  const { section, showSection, sections, lastSidebar } = useShellState()
  return { section, show: showSection, list: sections, lastSidebar }
}

/** Back and forward through the threads (and Settings) this window has shown. */
export function useHistory() {
  const { canBack, canForward, go } = useShellState()
  return { canBack, canForward, back: () => go(-1), forward: () => go(1) }
}
/** On a phone, the thread's sheet: whether it's open, for which thread (undefined: the selected one), and opening it. */
export function useThreadSheet() {
  const { threadSheet, openThreadSheet } = useShellState()
  return [threadSheet, openThreadSheet] as const
}
/** The shell's own actions. */
export function useShell() {
  const { openSettings, openNewThread, openNewProject, openEditProject, openDraft, setSettingsTarget, openThreadSheet, sections, showSection, sidebarHidden, showSidebar } = useShellState()
  return {
    /**
     * Show the section `id` (a `sidebar` view's id: `threads.list`), as its rail button does: as it was left, the sidebar
     * shown if it was hidden. Throws when it isn't one of this window's sections (the user may have laid it elsewhere).
     */
    showSection: (id: string) => {
      if (!sections.some((s) => s.id === id)) throw new Error(`${id} isn't a section in this window (${sections.map((s) => s.id).join(', ') || 'it has none'})`)
      showSection(id)
      if (sidebarHidden) showSidebar(true)
    },
    /** The New project dialog, optionally starting on a machine, a folder there, a name and an icon. */
    newProject: (start: NewProjectStart = {}) => openNewProject(start),
    /** The Edit project dialog, for a project (`id`) on a machine: its name and icon. */
    editProject: (at: ProjectAt) => openEditProject(at),
    /** Settings: at a tab (its target, see settings/tabs.ts), or as it was left. */
    openSettings: (at?: string) => {
      if (at !== undefined) setSettingsTarget(at)
      openSettings(true, at !== undefined)
    },
    /** Settings, on a machine's Providers, at `provider`: to sign in to it again. */
    signIn: (machine: string, provider: string) => {
      setSettingsTarget(machine)
      focusProvider(machine, provider)
      openSettings(true, true)
    },
    /** Settings, on a machine's Providers. */
    providers: (machine: string) => {
      setSettingsTarget(machine)
      focusProvider(machine, '')
      openSettings(true, true)
    },
    /** The New thread dialog, optionally starting on a machine or folder. */
    newThread: (start: NewThreadStart = {}) => openNewThread(start),
    /**
     * (API ^5.54) An empty conversation in the main area, a thread not started yet: on `draft.machine`, in its folder,
     * with its profile, title and the rest (as the New thread dialog starts one). Its first message starts the thread,
     * shown in its place. Nothing is made until then.
     */
    draftThread: (draft: ThreadDraft) => openDraft(draft),
    /** On a phone, a thread's sheet: what its title bar holds and what can be done with it (the selected thread's, left out). */
    threadMenu: (at?: Selection) => openThreadSheet(true, at),
  }
}

export function ShellStateProvider({ children }: { children: ReactNode }) {
  // What each machine said when the window last heard it (heard.ts): who it is, for one offline since it loaded.
  const [heard] = useState(readHeard)
  const listed = useMachineList()
  const machines = useMemo(() => listed.map((m) => asHeard(m, heard[m.id])), [listed])
  const [threads, setThreads] = useState<Record<string, ThreadInfo[] | undefined>>({})
  // The section shown and what each holds (the selected thread, the space open), and whether Settings is open: as the
  // window was left, after a reload too.
  const sectionList = useSectionList()
  const [sectionState, setSections] = useLocalState<Sections>('sections', NO_SECTIONS)
  const section = shownSection(sectionState, sectionList)
  const heldNow = shownHeldIn(sectionState, sectionList)
  const selection = heldNow && 'thread' in heldNow ? heldNow.thread : undefined
  const space = heldNow && 'space' in heldNow ? heldNow.space : undefined
  const draft = heldNow && 'draft' in heldNow ? heldNow.draft : undefined
  const [settingsOpen, setSettingsOpen] = useLocalState('settings.open', false)
  // The thread docked to each space, and whether their threads show.
  const [docked, setDocked] = useLocalState<Record<string, Selection>>('space.docked', {})
  const [spaceAgent, setSpaceAgent] = useLocalState('space.agent', true)
  const [spaceTitles, setSpaceTitles] = useLocalState<Record<string, string>>('space.titles', {})
  const [settingsTarget, setSettingsTarget] = useLocalState('settings.target', GENERAL)
  const [settingsAtTab, setSettingsAtTab] = useState(false)
  const [newThread, setNewThread] = useState<NewThreadStart>()
  const [newProject, setNewProject] = useState<NewProjectStart>()
  const [editProject, setEditProject] = useState<ProjectAt>()
  const [threadSheet, setThreadSheet] = useState<ShellState['threadSheet']>({ open: false })
  const [sidebarOpen, setSidebarOpen] = useLocalState('sidebar.open', true)
  const [sidebarShownTight, setSidebarShownTight] = useState(false)
  const tight = useMedia(TIGHT)
  useEffect(() => { if (!tight) setSidebarShownTight(false) }, [tight])
  const sidebarMode: SidebarMode = { open: sidebarOpen, shownTight: sidebarShownTight }
  const onThreads = useCallback((machine: string, list: ThreadInfo[] | undefined) => {
    setThreads((all) => all[machine] === list ? all : { ...all, [machine]: list })
  }, [])
  // Every machine's hidden threads (extensions' own, like Ego's), followed live: one is shown while it's selected, and
  // back and forward reach it, on whichever machine it is.
  const [hiddenAll, setHidden] = useState<Record<string, ThreadInfo[] | undefined>>({})
  const onHidden = useCallback((machine: string, list: ThreadInfo[] | undefined) => {
    setHidden((all) => all[machine] === list ? all : { ...all, [machine]: list })
  }, [])
  const [rejections, setRejections] = useState<Record<string, ProviderRejection[] | undefined>>({})
  const onRejections = useCallback((machine: string, list: ProviderRejection[] | undefined) => {
    setRejections((all) => all[machine] === list ? all : { ...all, [machine]: list })
  }, [])
  // Every machine's projects (PROJECTS), for what's new among them (`project.created`).
  const [projectLists, setProjectLists] = useState<Record<string, ProjectInfo[] | undefined>>({})
  const onProjects = useCallback((machine: string, list: ProjectInfo[] | undefined) => {
    setProjectLists((all) => all[machine] === list ? all : { ...all, [machine]: list })
  }, [])
  // What each machine said, kept for the next load: its projects and the threads they name as its own, once both are heard.
  const kept = useRef(heard)
  useEffect(() => {
    if (machines.length) kept.current = rememberHeard(kept.current, heardNow(machines, projectLists, threads), machines.map((m) => m.id))
  }, [machines, projectLists, threads])
  useImageRechecks(threads)
  // One order for the sidebar and everything that walks it (⌘⇧[ ⌘⇧], the navigator): held, a thread started doesn't
  // move what's under the pointer, nor out from under the next press. A sort or grouping chosen (from the list's own
  // menu, under the pointer) applies at once.
  const { projects: live, order } = useProjectList(machines, threads)
  const [held, hold] = useState(false)
  const frozen = useRef({ projects: live, order })
  if (!held || frozen.current.order !== order) frozen.current = { projects: live, order }
  const projects = useMemo(() => held ? freeze(frozen.current.projects, live) : live, [held, live])
  // Pinned threads go to the top, in the order they were pinned; one no longer listed (archived) leaves the pins.
  const [pinsValue, setPins] = useAppSetting<Pin[]>(PINS)
  const pins = useMemo(() => pinsOf(pinsValue), [pinsValue])
  // Sections and threads folded, as this window was left.
  const [folded, setFolded] = useLocalState<string[]>('sidebar.folded', [])
  // The Pinned section may be hidden: they still top their projects.
  const [showPinned] = useAppSetting<boolean>(SHOW_PINNED)
  // Extensions' narrowings of the list (`superego.sidebarFilter`), as their hooks say now (`FilterHost`): each
  // applies to the threads that have its extension. Narrowed, the Pinned section is left out.
  const registry = useRegistry()
  useRegistryVersion(registry)
  const [filters, setFilters] = useState<ReadonlyMap<FilterEntry, SidebarFilter>>(new Map())
  const onFilter = useCallback((entry: FilterEntry, filter: SidebarFilter | undefined) => setFilters((all) => {
    if (all.get(entry) === filter) return all
    const next = new Map(all)
    if (filter) next.set(entry, filter)
    else next.delete(entry)
    return next
  }), [])
  const sidebar = useMemo((): Sidebar => {
    const active = [...filters].filter(([entry]) => registry.sidebarFilters.includes(entry))
    if (active.length) {
      const narrowed = narrowProjects(projects, (machine, thread) =>
        active.every(([{ owner }, filter]) => !drawsFor(owner, { machine, thread }) || filter.shows(thread, machine)), selection)
      return {
        ...pinnedFirst(narrowed.projects, pins, folded), pinned: [],
        narrowed: {
          hidden: narrowed.hidden, shown: narrowed.shown,
          by: active.map(([{ owner }, { title, footer }]) => ({ extension: owner.extension, ...(title ? { title } : {}), ...(footer ? { footer } : {}) })),
        },
      }
    }
    const all = pinnedFirst(projects, pins, folded)
    return showPinned === false ? { ...all, pinned: [] } : all
  }, [projects, pins, folded, showPinned, filters, selection?.machine, selection?.thread, registry.version])
  const fold = useCallback((keys: readonly string[], on: boolean) => setFolded((all) =>
    on ? [...all, ...keys.filter((key) => !all.includes(key))] : all.filter((key) => !keys.includes(key))), [])
  useEffect(() => {
    const kept = stillListed(pins, machines, threads)
    if (kept.length < pins.length) void setPins(kept).catch((error) => console.error('Unpinning archived threads', error))
  }, [pins, machines, threads])
  // A fold of a thread or project no longer listed (archived) goes.
  useEffect(() => {
    const kept = stillFolded(folded, live, machines, threads)
    if (kept.length < folded.length) setFolded(kept)
  }, [folded, live, machines, threads])
  // Each project remembers the thread last shown in it: going back to the project goes back to that thread.
  const [lastThread, setLastThread] = useLocalState<Record<string, string>>('projects.last', {})
  const shown = selection && threads[selection.machine]?.find((t) => t.id === selection.thread)
  const shownKey = shown && projectKey(selection!.machine, shown.project.root)
  useEffect(() => {
    if (shownKey && lastThread[shownKey] !== shown!.id) setLastThread((last) => ({ ...last, [shownKey]: shown!.id }))
  }, [shownKey, shown?.id])
  // What the section shown holds of its own (a space, or a thread its sidebar lists: not Ego's, shown there from
  // elsewhere) is what coming back to it shows.
  useEffect(() => {
    setSections((state) => keep(state, sectionList, (h) => !('thread' in h) || Boolean(threads[h.thread.machine]?.some((t) => t.id === h.thread.thread))))
  }, [section, heldNow && JSON.stringify(heldNow), threads, sectionList])
  // Selecting a thread (from the sidebar, the navigator, a notification) unfolds the way to it, once: folded again
  // after, it stays selected, out from under the fold. The one selected as the window opens is where it was left.
  const unfoldedFor = useRef(selection && `${selection.machine}/${selection.thread}`)
  useEffect(() => {
    const key = selection && `${selection.machine}/${selection.thread}`
    if (!key || unfoldedFor.current === key || !shown) return
    unfoldedFor.current = key
    const way = wayTo(sidebar, selection!)
    if (way.length) fold(way, false)
  }, [selection?.machine, selection?.thread, shown, sidebar])
  // A selected thread that isn't in its machine's list may be archived: shown from the archived list, read only.
  // Asked again when the list changes (archiving or unarchiving moves threads between the two).
  const [archived, setArchived] = useState<ThreadInfo>()
  const list = selection ? threads[selection.machine] : undefined
  const selectedMachine = machines.find((m) => m.id === selection?.machine)
  const hidden = selection ? hiddenAll[selection.machine] : undefined
  const isHidden = Boolean(selection && hidden?.some((t) => t.id === selection.thread))
  useEffect(() => {
    if (!selection || !list || shown || isHidden || selectedMachine?.state !== 'connected') return setArchived(undefined)
    let alive = true
    void (window.superego.call(selection.machine, 'thread.list', { archived: true }) as Promise<ThreadInfo[]>)
      .then((all) => { if (alive) setArchived(all.find((t) => t.id === selection.thread)) }, () => {})
    return () => { alive = false }
  }, [selection?.machine, selection?.thread, list, Boolean(shown), isHidden, selectedMachine?.state])
  // A pane's kept web page (kept-web-views.ts) goes as the pane closes or its thread is archived; on a machine whose
  // threads aren't known (yet, or while it's away), it stays.
  useEffect(() => pruneWebViews(({ machine, thread, pane }) => {
    const found = threads[machine]?.find((t) => t.id === thread) ?? hiddenAll[machine]?.find((t) => t.id === thread)
      ?? (archived?.id === thread ? archived : undefined)
    if (found) return Boolean(found.panes?.some((p) => p.id === pane))
    return threads[machine] && hiddenAll[machine] ? false : undefined
  }), [threads, hiddenAll, archived])
  // History: every place shown is visited, whoever showed it; back and forward move along it first, so showing what
  // they went to is where history already is. Threads no longer listed (archived, deleted) are stepped over; hidden
  // ones are listed, on every machine.
  // What extensions hear of it (`superego.on`): statuses changing, the thread shown, the window's focus.
  useWindowEvents(registry, {
    machines, threads, rejections, selection, projects: projectLists,
    hidden: hiddenAll,
    shown: shown ?? (archived?.id === selection?.thread ? archived : undefined) ?? hidden?.find((t) => t.id === selection?.thread),
  })
  const [history, setHistory] = useState<History>(emptyHistory)
  const place: Place | undefined = settingsOpen ? { settings: true } : space ? { space } : draft ? { draft }
    : selection ? { thread: { machine: selection.machine, thread: selection.thread } } : undefined
  // A draft that started its thread: that thread takes its place in history.
  const replacing = useRef(false)
  useEffect(() => {
    if (!place) return
    const instead = replacing.current
    replacing.current = false
    setHistory((h) => instead ? replace(h, place) : visit(h, place))
  }, [settingsOpen, selection?.machine, selection?.thread, space && JSON.stringify(space), draft && JSON.stringify(draft)])
  const exists = (p: Place) => 'settings' in p || ('draft' in p ? machines.some((m) => m.id === p.draft.machine) : 'space' in p ? Boolean(spaceFor(registry, p.space))
    : Boolean(hiddenAll[p.thread.machine]?.some((t) => t.id === p.thread.thread)) || Boolean(threads[p.thread.machine]?.some((t) => t.id === p.thread.thread)))
  const value = useMemo<ShellState>(() => ({
    machines, threads, rejections, selection, settingsOpen, settingsAtTab, newThread, newProject, editProject, projects, projectLists, heard, sidebar, pins, hold, fold, lastThread, sidebarHidden: sidebarIsHidden(sidebarMode, tight), archived, hidden, hiddenAll,
    section, sections: sectionList, lastSidebar: sectionState.sidebar && sectionList.some((s) => s.id === sectionState.sidebar) ? sectionState.sidebar : sectionList[0]?.id,
    showSection: (id) => { setSettingsOpen(false); setNewThread(undefined); setSections((state) => toSection(state, id, sectionList)) },
    canBack: Boolean(step(history, -1, place, exists)),
    canForward: Boolean(step(history, 1, place, exists)),
    go: (by) => {
      const to = step(history, by, place, exists)
      if (!to) return
      setHistory(to.history)
      setNewThread(undefined)
      if ('settings' in to.place) return setSettingsOpen(true)
      setSettingsOpen(false)
      const held = to.place
      setSections((state) => show(state, held, sectionList))
    },
    select: (next) => {
      setSettingsOpen(false)
      setNewThread(undefined)
      setSections((state) => next ? show(state, { thread: next }, sectionList) : clear(state, sectionList))
    },
    space, docked, spaceAgent,
    openSpace: (next) => {
      setSettingsOpen(false)
      setNewThread(undefined)
      setSections((state) => show(state, { space: next }, sectionList))
    },
    draft,
    openDraft: (next) => {
      setSettingsOpen(false)
      setNewThread(undefined)
      setSections((state) => show(state, { draft: next }, sectionList))
    },
    draftStarted: (next) => {
      replacing.current = true
      setSettingsOpen(false)
      setSections((state) => show(state, { thread: next }, sectionList))
    },
    draftMoved: (next) => {
      replacing.current = true
      setSettingsOpen(false)
      setSections((state) => show(state, { draft: next }, sectionList))
    },
    dock: (at, thread) => setDocked((all) => {
      const { [spaceKey(at)]: _, ...rest } = all
      return thread ? { ...rest, [spaceKey(at)]: thread } : rest
    }),
    redock: (from, to) => setDocked((all) => Object.values(all).some((at) => at.machine === from.machine && at.thread === from.thread)
      ? Object.fromEntries(Object.entries(all).map(([key, at]) => [key, at.machine === from.machine && at.thread === from.thread ? to : at]))
      : all),
    showSpaceAgent: (shown) => setSpaceAgent((was) => shown ?? !was),
    spaceTitles,
    titleSpace: (at, title) => setSpaceTitles((all) => {
      const key = spaceKey(at)
      if (all[key] === title) return all
      const { [key]: _, ...rest } = all
      return title ? { ...rest, [key]: title } : rest
    }),
    openSettings: (open = true, atTab = false) => { setSettingsOpen(open); setSettingsAtTab(open && atTab) },
    settingsTarget,
    setSettingsTarget,
    openNewThread: (start = {}) => setNewThread(start === false ? undefined : start),
    openNewProject: (start = {}) => setNewProject(start === false ? undefined : start),
    openEditProject: (at) => setEditProject(at === false ? undefined : at),
    threadSheet,
    // Closed, it keeps its thread: the sheet still shows it as it slides away.
    openThreadSheet: (open, at) => setThreadSheet((was) => open ? { open, at } : { ...was, open }),
    showSidebar: (open) => {
      const next = showSidebar(sidebarMode, tight, open)
      setSidebarOpen(next.open)
      setSidebarShownTight(next.shownTight)
    },
  }), [machines, threads, rejections, selection, settingsOpen, settingsAtTab, settingsTarget, newThread, newProject, editProject, projects, projectLists, sidebar, pins, lastThread, sidebarOpen, sidebarShownTight, tight, archived, hidden, hiddenAll, history, threadSheet, sectionState, sectionList, space, draft, docked, spaceAgent, spaceTitles, registry.version])
  return (
    <Context.Provider value={value}>
      {machines.filter((m) => m.state !== 'disabled').map((m) => <MachineThreads key={m.id} machine={m} onThreads={onThreads} onHidden={onHidden} onRejections={onRejections} onProjects={onProjects} />)}
      {registry.sidebarFilters.map((entry) => <FilterHost key={filterKey(entry)} entry={entry} onFilter={onFilter} />)}
      <Notifications />
      {children}
    </Context.Provider>
  )
}

/**
 * The window's sections (sections.ts): its sidebars, in the rail's order; one whose extension (or profile) declares
 * spaces holds those, any other holds threads.
 */
function useSectionList(): Section[] {
  const registry = useRegistry()
  const { placed } = useLayout()
  const sidebars = viewsIn(registry, placed, 'sidebar')
  const key = sidebars.map((view) => view.id).join('\u0000')
  return useMemo(() => sidebars.map((view) => {
    const kinds = registry.spaces.filter((space) => sameOwner(space.owner, view.owner)).map((space) => space.kind)
    return kinds.length ? { id: view.id, owns: (at: SpaceAt) => kinds.includes(at.kind) } : { id: view.id }
  }), [key, registry.version])
}

/** Whether two things are the same extension's: of one profile, if a profile's. */
const sameOwner = (a: Owner, b: Owner) => a.extension === b.extension && a.profile === b.profile && a.global === b.global && !a.data && !b.data

type FilterEntry = Owned<{ use: () => SidebarFilter | undefined }>
/** Each narrowing's own key: one set up again (its extension reloaded) is another, its hook drawn afresh. */
const filterKeys = new WeakMap<FilterEntry, number>()
let filterCount = 0
const filterKey = (entry: FilterEntry) => { if (!filterKeys.has(entry)) filterKeys.set(entry, ++filterCount); return filterKeys.get(entry)! }

/** An extension's narrowing of the sidebar: its hook, drawn here, says what's in force; gone with the extension. */
function FilterHost({ entry, onFilter }: { entry: FilterEntry; onFilter(entry: FilterEntry, filter: SidebarFilter | undefined): void }) {
  const filter = entry.use()
  useEffect(() => { onFilter(entry, filter) }, [entry, filter])
  useEffect(() => () => onFilter(entry, undefined), [entry])
  return null
}

/** One threads subscription per machine, kept while it is connected; the last list stays while it isn't. */
function MachineThreads({ machine, onThreads, onHidden, onRejections, onProjects }: {
  machine: MachineEntry; onThreads(machine: string, list: ThreadInfo[] | undefined): void; onHidden(machine: string, list: ThreadInfo[] | undefined): void
  onRejections(machine: string, list: ProviderRejection[] | undefined): void
  onProjects(machine: string, list: ProjectInfo[] | undefined): void
}) {
  const connected = machine.state === 'connected'
  // What it offers, to follow as it changes: its features and extensions, each at its version.
  const offered = JSON.stringify([machine.features, machine.extensions])
  const threads = useThreadsWatch(machine.id, connected)
  const hidden = useHiddenThreads(machine.id, connected)
  useEffect(() => { if (hidden) onHidden(machine.id, hidden) }, [hidden])
  const rejected = useValue<ProviderRejection[]>(machine, AUTH_REJECTED)
  useEffect(() => { onRejections(machine.id, rejected ?? undefined) }, [rejected])
  // Its projects, for what's new among them (`project.created`).
  const projectList = useValue<ProjectInfo[]>(has(machine, 'projects') ? machine : undefined, PROJECTS)
  useEffect(() => { onProjects(machine.id, Array.isArray(projectList) ? projectList : undefined) }, [projectList])
  // What the machine offers, for the palette and for routing thread actions.
  const registry = useRegistry()
  const { router, extensions } = registry
  // Its data views, but those of extensions switched off there; gone with it.
  // Checked here, not taken on the machine's word: only what can be a view of one of its extensions (data-view-check.ts).
  const views = useValue<unknown>(machine, DATA_VIEWS)
  const on = useMemo(() => {
    const { views: on, dropped } = checkDataViews(views, (extension) => has(machine, `ext:${extension}`))
    warnDropped(machine.id, 'view.list', dropped)
    return on
  }, [views, offered])
  useEffect(() => { registry.setDataViews(machine.id, on) }, [JSON.stringify(on)])
  useEffect(() => () => registry.setDataViews(machine.id, []), [])
  // Its extensions at their versions: the UI halves draw for its threads only where they speak with them.
  useEffect(() => { registry.setMachineExtensions(machine.id, machine.extensions ?? []) }, [offered])
  useEffect(() => () => registry.setMachineExtensions(machine.id, []), [])
  // Again when what it offers changes: a profile's extensions bring actions of their own.
  useEffect(() => { if (connected) void router.load(machine.id) }, [machine.state, machine.machine?.id, offered])
  useEffect(() => { if (threads) onThreads(machine.id, threads) }, [threads])
  // Its listed threads' profiles' UI, loaded before any of them is shown: their marks in the sidebar, say.
  useListedProfileUis(machine.id, connected, threads, useValue<unknown>(machine, PROFILES_ALLOWED))
  // Its global profiles' UI, as the app's: their sidebars and spaces are there whatever threads there are.
  useGlobalProfileUis(machine.id, connected, useValue<ProfileRef[]>(machine, GLOBAL_PROFILES))
  // The window's extensions, told to the machine: one whose work is all here is known there too (Settings, `without`).
  useEffect(() => {
    if (!connected) return
    const what = "Telling it this window's extensions"
    void client(machine.id).call('extension.declare', { extensions }).then(() => clearProblem(machine.id, what), (error) => reportProblem(machine.id, what, error))
  }, [machine.state, machine.machine?.id])
  return null
}

/**
 * For the shell: the draft shown (a thread not started yet), saying it started its thread (`selection`), and moving it
 * (another machine: it's another draft, in its place).
 */
export function useDraft() {
  const { draft, draftStarted, draftMoved } = useShellState()
  return { draft, started: draftStarted, moved: draftMoved }
}

/** For the shell: whether the New thread dialog is open, where it starts, and closing it. */
export function useNewThreadDialog() {
  const { newThread, openNewThread } = useShellState()
  return { start: newThread, close: () => openNewThread(false) }
}

export function useNewProjectDialog() {
  const { newProject, openNewProject } = useShellState()
  return { start: newProject, close: () => openNewProject(false) }
}

/** For the shell: the project the Edit project dialog is open for, if it is, and closing it. */
export function useEditProjectDialog() {
  const { editProject, openEditProject } = useShellState()
  return { at: editProject, close: () => openEditProject(false) }
}

/** For the shell: whether Settings is open (a pane beside the rail; a dialog on a phone), and closing it. */
export function useSettingsDialog() {
  const { settingsOpen, settingsAtTab, openSettings } = useShellState()
  return { open: settingsOpen, atTab: settingsAtTab, close: () => openSettings(false) }
}

/** For Settings: the tab it shows (its target, see settings/tabs.ts), as kept, and going to another. */
export function useSettingsTarget(): [string, (target: string) => void] {
  const { settingsTarget, setSettingsTarget } = useShellState()
  return [settingsTarget, setSettingsTarget]
}
