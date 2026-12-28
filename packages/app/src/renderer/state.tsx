// What the shell knows and shares: the machines, every connected machine's threads (one subscription each, whatever
// number of components show them), what the main area shows (the selected thread, or a draft), and the Settings
// dialog; those kept in the window across reloads; and where the window has been, to go back and forward.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { isStart, JOBS, placeKey, type Job, AUTH_REJECTED, DATA_VIEWS, INSTALLED_UIS, PROFILE_CHANGED, type ProfileChange, PROFILES_ALLOWED, PROJECTS, type Json, type ProfileRef, type Project as ProjectInfo, type ThreadPlace, type ProviderRejection, type ThreadInfo } from '@superegotools/protocol'
import { isLive, named, isReadable } from './machine-state.ts'
import { settleWaking } from './waking-panes.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { has, machine as client, useAppSetting, useHiddenThreads, useMachineList, useSnoozedThreads, useThreads as useThreadsWatch, useValue } from './client.ts'
import { asShown } from './away-threads.ts'
import { checkDataViews, warnDropped } from './data-view-check.ts'
import { clearProblem, reportProblem } from './machine-problems.ts'
import { drawsFor, uiProblemsOf, useRegistry, useRegistryVersion, type Owned } from './registry.tsx'
import type { Destination, SidebarFilter } from './extension-api.ts'
import { useImageRechecks } from './images.tsx'
import { useInstalledUis, useListedProfileUis } from './profile-ui.ts'
import { emptyHistory, replace, step, visit, type History, type Place, type ThreadDraft } from './history.ts'
import { useLocalState } from './local-state.ts'
import { focusProvider } from './provider-focus.ts'
import { useWindowEvents } from './window-events.ts'
import { Notifications } from './notifications.tsx'
import { useProjectList, type Project } from './projects.ts'
import { isPinned, PINS, pinsOf, stillListed, type Pin } from './pins.ts'
import { showSidebar, sidebarShown, sidebarStateOf, type SidebarMode, type SidebarShown } from './sidebar-mode.ts'
import { TIGHT, useMedia } from './media.ts'
import { FIRST } from './settings/tabs.ts'
import { pruneWebViews, type PaneRef } from './kept-web-views.ts'
import { settleMinimized } from './minimized-panes.ts'
import { asHeard, heardNow, readHeard, rememberHeard, type Heard } from './heard.ts'
import { handOver } from './hand-over.ts'
import { GONE_FROM_PROJECTS, withGone } from './gone.ts'

/** How long a pinned thread is missing from the lists before it's unpinned (ms): the time for both lists to say. */
const PINS_SETTLE = 1000

/** The thread the window shows: its machine's id and its own. */
export type Selection = { machine: string; thread: string }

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

/** What the main area shows: a thread (with its panes), or a thread not started yet (a draft). Kept as the window was left. */
export type Held = { thread: Selection } | { draft: ThreadDraft }

/**
 * The narrowing of the sidebar's threads in force now (extensions' `superego.sidebarFilter`, each applying to the
 * threads that have its extension): whether a thread shows, and who narrows it, by what they call it.
 */
export type Narrowing = { shows(machine: string, thread: ThreadInfo): boolean; by: { extension: string; title?: string; footer?: SidebarFilter['footer'] }[] }

type Destinations = {
  pages: Owned<Destination>[]
  active: Owned<Destination> | undefined
  previous: { selection: Selection | undefined; draft: ThreadDraft | undefined }
  open(id: string): void
  close(): void
}
const DestinationsContext = createContext<Destinations | undefined>(undefined)
export const useDestinations = () => need(useContext(DestinationsContext))

type ShellState = {
  machines: MachineEntry[]
  threads: Record<string, ThreadInfo[] | undefined>
  /** Each connected machine's providers that rejected its credentials (`auth.rejected`); undefined until it says. */
  rejections: Record<string, ProviderRejection[] | undefined>
  selection: Selection | undefined
  select(selection: Selection | undefined): void
  /** Settings opened or closed; `atTab`: at a page of its own asking (a machine's Providers), not as it was left. */
  openSettings(open?: boolean, atTab?: boolean): void
  /** Going to a page of Settings (its target, see settings/tabs.ts). */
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
  /** Every machine's threads by project, newest first (projects.ts). */
  projects: Project[]
  /** Each machine's projects (PROJECTS), by machine id: undefined, not heard (yet). */
  projectLists: Record<string, ProjectInfo[] | undefined>
  /** What each machine said when the window last heard it, before it loaded (heard.ts): for one offline since. */
  heard: Record<string, Heard>
  /** The threads pinned, in their order, as the app setting has them (listed or not). */
  pins: Pin[]
  /** How the sidebar shows (see sidebar-mode.ts). */
  sidebarShown: SidebarShown
  /** Show the sidebar `to`; left out, ⌘/'s way (open and collapsed in turn). */
  showSidebar(to?: SidebarShown): void
  /** The selected thread when it's archived (the machine's list leaves those out): fetched once it's selected. */
  archived: ThreadInfo | undefined
  /** The selected machine's threads that no list shows (extensions' own, like the Superego agent's): shown when selected. */
  hidden: ThreadInfo[] | undefined
  /** Every machine's, by machine id. */
  hiddenAll: Record<string, ThreadInfo[] | undefined>
  /** Every machine's snoozed threads (`thread-snooze`), which its list leaves out, by machine id. */
  snoozedAll: Record<string, ThreadInfo[] | undefined>
  /** Extensions' narrowing of the sidebar's threads, while one is in force. */
  narrowing: Narrowing | undefined
  /** The thread not started yet the main area shows, if one is (then no thread is selected). */
  draft: ThreadDraft | undefined
  /** Show a draft (an empty conversation). */
  openDraft(draft: ThreadDraft): void
  /** The draft shown started its thread: show that, in the draft's place (back doesn't go to the draft again). */
  draftStarted(selection: Selection): void
  /** The draft shown is `draft` now (moved to another machine): shown in its place (back doesn't go to the one it was). */
  draftMoved(draft: ThreadDraft): void
  canBack: boolean
  canForward: boolean
  go(by: -1 | 1): void
}

const Context = createContext<ShellState | undefined>(undefined)

/**
 * Parts of the shell's state that change seldom, each of its own, so what reads only them (Settings, above all) isn't
 * drawn again as threads change: the machines, Settings' own state, and the thread selected.
 */
const MachinesContext = createContext<MachineEntry[] | undefined>(undefined)
/**
 * Settings' own state: whether it's `open`; whether it was opened `atTab`, at a page of its own asking (a machine's
 * Providers), so a phone opens on that page rather than its list; the page it shows (`target`), kept from last time.
 */
type SettingsState = { open: boolean; atTab: boolean; target: string; setTarget(target: string): void; close(): void }
const SettingsContext = createContext<SettingsState | undefined>(undefined)
type SelectedThreadState = {
  selection: Selection | undefined
  /** Show a thread; undefined: none. */
  select(selection: Selection | undefined): void
  machine: MachineEntry | undefined
  thread: ThreadInfo | undefined
  hidden: boolean
  draft: ThreadDraft | undefined
}
const SelectionContext = createContext<SelectedThreadState | undefined>(undefined)
const SelectionMachineContext = createContext<{ selection: Selection | undefined } | undefined>(undefined)
/** Per-(machine, thread) store so components watching one thread ignore updates to every other thread. */
type ThreadStore = {
  get(machine: string, id: string): ThreadInfo | undefined
  subscribe(listener: () => void): () => void
}
const ThreadStoreContext = createContext<ThreadStore | undefined>(undefined)

function need<T>(state: T | undefined): T {
  if (!state) throw new Error('superego hooks need mountApp')
  return state
}
const useShellState = (): ShellState => need(useContext(Context))

/** Every machine: this computer and the configured ones, with their connection state. */
export const useMachines = () => need(useContext(MachinesContext))
/** Every machine, where the window has them (drawn in a window); none, outside one (a view drawn alone). */
export const useMachinesIfAny = (): readonly MachineEntry[] => useContext(MachinesContext) ?? []
/** The machine of the thread selected, if one is: for what follows it without the thread itself (its actions' keys). */
export const useSelectedMachine = () => need(useContext(SelectionMachineContext)).selection?.machine
/**
 * One thread by machine and id, subscribed only to that thread's reference: updates to other threads don't re-render
 * its caller (because `useThreads` / `useHiddenThreads` structurally share unchanged `ThreadInfo` references by id).
 */
export function useThread(machine: string | undefined, id: string | undefined): ThreadInfo | undefined {
  const store = need(useContext(ThreadStoreContext))
  const get = () => (machine !== undefined && id !== undefined ? store.get(machine, id) : undefined)
  return useSyncExternalStore(store.subscribe, get, get)
}
/** A machine's threads, newest first; undefined until known (or while it is unreachable and never was). */
export const useThreads = (machine: string) => useShellState().threads[machine]
/**
 * Every machine's threads, by machine id. A machine not connected and not heard since the window loaded: the threads
 * its projects named as its own when it last was (a project's lead there; heard.ts).
 */
export function useAllThreads(): Record<string, ThreadInfo[] | undefined> {
  const { machines, threads, heard } = useShellState()
  return useMemo(() => {
    const remembered = machines.filter((m) => !isReadable(m) && !threads[m.id] && heard[m.id])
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
  return useMemo(() => Object.fromEntries(machines.filter((m) => offline ? m.state !== 'disabled' : isReadable(m))
    .map((m) => [m.id, isReadable(m) ? (has(m, 'projects') ? projectLists[m.id] : []) : projectLists[m.id] ?? heard[m.id]?.projects])), [machines, projectLists, heard, offline])
}
/** A machine's threads that no list shows (extensions' own, like the Superego agent's). */
export const useHidden = (machine: string) => useShellState().hiddenAll[machine]
/** Every machine's snoozed threads, by machine id: undefined for one not heard, or without snoozing. */
export const useSnoozedAll = () => useShellState().snoozedAll
/** Each machine's providers that rejected its credentials, by machine. */
export const useRejections = () => useShellState().rejections
/** The selected thread, and a way to select another (or none). */
export function useSelection() {
  return need(useContext(SelectionContext))
}
/**
 * Every machine's threads by project, newest first (projects.ts); `pins`, the threads pinned. What it gave before 5.75
 * (`sidebar`, `lastThread`, `hold`) refuses with a word on what to do instead (gone.ts).
 */
export function useProjects() {
  const { projects, pins } = useShellState()
  return withGone({ projects, pins }, GONE_FROM_PROJECTS, 'useProjects()')
}
/** Extensions' narrowing of the sidebar's threads (`superego.sidebarFilter`), while one is in force. */
export const useNarrowing = () => useShellState().narrowing
/** How the sidebar shows (open, collapsed, hidden), and a way to change it (`show()`: ⌘/'s way). */
export function useSidebar() {
  const { sidebarShown, showSidebar } = useShellState()
  return { shown: sidebarShown, hidden: sidebarShown === 'hidden', show: showSidebar }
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
  const { openSettings, openNewThread, openNewProject, openEditProject, openDraft, setSettingsTarget, openThreadSheet } = useShellState()
  return {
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

type ThreadSources = {
  threads: Record<string, ThreadInfo[] | undefined>
  hiddenAll: Record<string, ThreadInfo[] | undefined>
  snoozedAll: Record<string, ThreadInfo[] | undefined>
  archived: ThreadInfo | undefined
}

/** Look up a thread across a machine's listed, snoozed, hidden and currently-fetched archived threads. */
function findThread({ threads, hiddenAll, snoozedAll, archived }: ThreadSources, machine: string, id: string): ThreadInfo | undefined {
  return threads[machine]?.find((t) => t.id === id)
    ?? snoozedAll[machine]?.find((t) => t.id === id)
    ?? hiddenAll[machine]?.find((t) => t.id === id)
    ?? (archived?.id === id ? archived : undefined)
}

/** The title of the thread a machine belongs to: there, or a start's, here. */
const titleIn = (threads: Record<string, ThreadInfo[] | undefined>, m: MachineEntry) =>
  (threads[m.id]?.find((t) => t.id === m.thread) ?? threads.local?.find((t) => t.id === m.thread))?.title ?? ''

/** Replace one machine's entry in a per-machine map only when its reference changed. */
const setByMachine = <T,>(machine: string, list: T) => (all: Record<string, T>) =>
  all[machine] === list ? all : { ...all, [machine]: list }

export function ShellStateProvider({ children }: { children: ReactNode }) {
  // What each machine said when the window last heard it (heard.ts): who it is, for one offline since it loaded.
  const [heard] = useState(readHeard)
  const listed = useMachineList()
  const [heardThreads, setThreads] = useState<Record<string, ThreadInfo[] | undefined>>({})
  // A thread's own machine is called what the thread is: again only as such a title changes, not with every thread.
  const titles = listed.filter((m) => m.thread !== undefined).map((m) => titleIn(heardThreads, m)).join('\0')
  const machines = useMemo(() => named(listed.map((m) => asHeard(m, heard[m.id])), (id, thread) => heardThreads[id]?.find((t) => t.id === thread)?.title), [listed, titles])
  // The lists as shown: a job's question or failure is its thread's, and a start goes as what it became is listed (away-threads.ts).
  const home = machines.find((m) => m.id === 'local')
  const jobs = useValue<Record<string, Job>>(has(home, 'away') ? home : undefined, JOBS)
  const [handed, setHanded] = useState<ReadonlySet<string>>(new Set())
  /** The starts this window has had as they were being made: each stays until what it became is listed. */
  const waited = useRef(new Set<string>())
  const { threads, moved, arriving } = useMemo(() => {
    for (const { id, movedTo } of heardThreads.local ?? []) if (isStart(id) && !movedTo) waited.current.add(placeKey({ machine: 'local', thread: id }))
    return asShown(heardThreads, jobs ?? {}, handed, waited.current)
  }, [heardThreads, jobs, handed])
  // What the main area shows (the selected thread, or a draft), and whether Settings is open: as the window was left,
  // after a reload too.
  const [held, keep] = useLocalState<Held | null>('shown', null)
  // Destinations are transient. Keep the return place on disk, but don't mark a covered thread read or route actions to it.
  const registry = useRegistry()
  useRegistryVersion(registry)
  // What an extension here owns, its UI draws for too.
  useEffect(() => registry.setMachineOwners(Object.fromEntries(machines.flatMap((m) => m.owner ? [[m.id, m.owner]] : []))), [registry, machines])
  const pages = useMemo(() => registry.destinations.filter(({ owner }) => !owner.optional ||
    machines.some((m) => isLive(m) && has(m, `ext:${owner.extension}`))), [registry.version, machines])
  const [requested, request] = useState<Owned<Destination>>()
  const active = requested && pages.includes(requested) ? requested : undefined
  useEffect(() => { if (requested && !active) request(undefined) }, [requested, active])
  const previous = useMemo(() => {
    const at = held && 'thread' in held ? held.thread : undefined
    return { selection: at && (moved.get(placeKey(at)) ?? at), draft: held && 'draft' in held ? held.draft : undefined }
  }, [held, moved])
  // A start shown became a thread: that one, in its place (back doesn't go to the start again).
  const replacing = useRef(false)
  useEffect(() => {
    const at = held && 'thread' in held ? held.thread : undefined
    if (!at || !previous.selection || at === previous.selection) return
    replacing.current = true
    keep({ thread: previous.selection })
  }, [held, previous])
  const setHeld = useCallback((next: Held | null) => { request(undefined); keep(next) }, [keep])
  const { selection, draft } = active ? {} : previous
  const [settingsOpen, setSettingsOpen] = useLocalState('settings.open', false)
  const [settingsTarget, setSettingsTarget] = useLocalState('settings.target', FIRST)
  const [settingsAtTab, setSettingsAtTab] = useState(false)
  const openSettings = useCallback((open = true, atTab = false) => { setSettingsOpen(open); setSettingsAtTab(open && atTab) }, [setSettingsOpen])
  const settingsState = useMemo<SettingsState>(() => ({
    open: settingsOpen, atTab: settingsAtTab, target: settingsTarget, setTarget: setSettingsTarget, close: () => openSettings(false),
  }), [settingsOpen, settingsAtTab, settingsTarget, setSettingsTarget, openSettings])
  const [newThread, setNewThread] = useState<NewThreadStart>()
  const [newProject, setNewProject] = useState<NewProjectStart>()
  const [editProject, setEditProject] = useState<ProjectAt>()
  const destinations = useMemo<Destinations>(() => ({
    pages, active, previous,
    open(id) {
      setSettingsOpen(false)
      setNewThread(undefined)
      request(pages.find((page) => page.id === id))
    },
    close: () => request(undefined),
  }), [pages, active, previous, setSettingsOpen])
  const select = useCallback((next: Selection | undefined) => {
    setSettingsOpen(false)
    setNewThread(undefined)
    setHeld(next ? { thread: { machine: next.machine, thread: next.thread } } : null)
  }, [setSettingsOpen, setHeld])
  const [threadSheet, setThreadSheet] = useState<ShellState['threadSheet']>({ open: false })
  const [sidebarKept, setSidebarKept] = useLocalState<SidebarShown>('sidebar', 'open')
  const [sidebarOpenTight, setSidebarOpenTight] = useState(false)
  const tight = useMedia(TIGHT)
  useEffect(() => { if (!tight) setSidebarOpenTight(false) }, [tight])
  const sidebarMode: SidebarMode = { state: sidebarStateOf(sidebarKept), openTight: sidebarOpenTight }
  const onThreads = useCallback((machine: string, list: ThreadInfo[] | undefined) => setThreads(setByMachine(machine, list)), [])
  // Every machine's hidden threads (extensions' own, like the Superego agent's), followed live: one is shown while it's selected, and
  // back and forward reach it, on whichever machine it is.
  const [hiddenAll, setHidden] = useState<Record<string, ThreadInfo[] | undefined>>({})
  const onHidden = useCallback((machine: string, list: ThreadInfo[] | undefined) => setHidden(setByMachine(machine, list)), [])
  // Every machine's snoozed threads, followed live: the Snoozed list, and one shown while it's selected.
  const [snoozedAll, setSnoozed] = useState<Record<string, ThreadInfo[] | undefined>>({})
  const onSnoozed = useCallback((machine: string, list: ThreadInfo[] | undefined) => setSnoozed(setByMachine(machine, list)), [])
  const [rejections, setRejections] = useState<Record<string, ProviderRejection[] | undefined>>({})
  const onRejections = useCallback((machine: string, list: ProviderRejection[] | undefined) => setRejections(setByMachine(machine, list)), [])
  // Every machine's projects (PROJECTS), for what's new among them (`project.created`).
  const [projectLists, setProjectLists] = useState<Record<string, ProjectInfo[] | undefined>>({})
  const onProjects = useCallback((machine: string, list: ProjectInfo[] | undefined) => setProjectLists(setByMachine(machine, list)), [])
  // What each machine said, kept for the next load: its projects and the threads they name as its own, once both are heard.
  const kept = useRef(heard)
  useEffect(() => {
    if (machines.length) kept.current = rememberHeard(kept.current, heardNow(machines, projectLists, threads), machines.map((m) => m.id))
  }, [machines, projectLists, threads])
  useImageRechecks(threads)
  const projects = useProjectList(machines, threads)
  // The pinned threads, in the order they were pinned; one no longer listed (archived) leaves the pins.
  const [pinsValue, setPins] = useAppSetting<Pin[]>(PINS)
  const pins = useMemo(() => pinsOf(pinsValue), [pinsValue])
  // A start that became a thread: what's typed to it and its pin go to that one, before anything's drawn of it there.
  useLayoutEffect(() => {
    if (!arriving.length) return
    for (const { start, to } of arriving) handOver(start, to)
    const pinned = arriving.filter(({ start }) => isPinned(pins, start))
    if (pinned.length) void setPins(pins.map((pin) => pinned.find(({ start }) => start.machine === pin.machine && start.thread === pin.thread)?.to ?? pin)).catch((error) => console.error('Moving a start’s pin to its thread', error))
    setHanded((was) => new Set([...was, ...arriving.map(({ start }) => placeKey(start))]))
  }, [arriving])
  // Extensions' narrowings of the list (`superego.sidebarFilter`), as their hooks say now (`FilterHost`): each
  // applies to the threads that have its extension. Narrowed, the Pinned section is left out.
  const [filters, setFilters] = useState<ReadonlyMap<FilterEntry, SidebarFilter>>(new Map())
  const onFilter = useCallback((entry: FilterEntry, filter: SidebarFilter | undefined) => setFilters((all) => {
    if (all.get(entry) === filter) return all
    const next = new Map(all)
    if (filter) next.set(entry, filter)
    else next.delete(entry)
    return next
  }), [])
  const narrowing = useMemo((): Narrowing | undefined => {
    const active = [...filters].filter(([entry]) => registry.sidebarFilters.includes(entry))
    if (!active.length) return undefined
    return {
      shows: (machine, thread) => active.every(([{ owner }, filter]) => !drawsFor(owner, { machine, thread }) || filter.shows(thread, machine)),
      by: active.map(([{ owner }, { title, footer }]) => ({ extension: owner.extension, ...(title ? { title } : {}), ...(footer ? { footer } : {}) })),
    }
  }, [filters, registry.version])
  // Once the lists settle: a thread snoozed leaves one list a moment before the snoozed list has it.
  useEffect(() => {
    if (stillListed(pins, machines, threads, snoozedAll).length === pins.length) return
    const later = setTimeout(() => {
      const kept = stillListed(pins, machines, threads, snoozedAll)
      if (kept.length < pins.length) void setPins(kept).catch((error) => console.error('Unpinning archived threads', error))
    }, PINS_SETTLE)
    return () => clearTimeout(later)
  }, [pins, machines, threads, snoozedAll])
  // A snoozed thread selected (opened by its id, a link to it) shows as itself.
  const shown = selection && (threads[selection.machine]?.find((t) => t.id === selection.thread) ?? snoozedAll[selection.machine]?.find((t) => t.id === selection.thread))
  // A selected thread that isn't in its machine's list may be archived: shown from the archived list, read only.
  // Asked again when the list changes (archiving or unarchiving moves threads between the two).
  const [archived, setArchived] = useState<ThreadInfo>()
  /** The thread shown, by its place, when its machine has it in no list. */
  const [missing, setMissing] = useState<string>()
  const list = selection ? threads[selection.machine] : undefined
  const selectedMachine = machines.find((m) => m.id === selection?.machine)
  const hidden = selection ? hiddenAll[selection.machine] : undefined
  const isHidden = Boolean(selection && hidden?.find((t) => t.id === selection.thread))
  const sources: ThreadSources = { threads, hiddenAll, snoozedAll, archived }
  const selectedThread = selection && findThread(sources, selection.machine, selection.thread)
  const selectionMachineState = useMemo(() => ({ selection }), [selection])
  const selectionState = useMemo<SelectedThreadState>(() => ({
    selection, select, machine: selectedMachine, thread: selectedThread, hidden: isHidden, draft,
  }), [selection, select, selectedMachine, selectedThread, isHidden, draft])

  // Fine-grained thread store for `useThread(machine, id)`: holds latest threads/hidden/archived maps in a ref and
  // notifies listeners after commit; `useSyncExternalStore` skips re-renders whenever the selected thread's reference
  // is unchanged (preserved by `keepSameById`).
  const storeData = useRef<ThreadSources>(sources)
  storeData.current = sources
  const storeListeners = useRef(new Set<() => void>())
  const threadStore = useMemo<ThreadStore>(() => ({
    get: (machine, id) => findThread(storeData.current, machine, id),
    subscribe(listener) {
      storeListeners.current.add(listener)
      return () => { storeListeners.current.delete(listener) }
    },
  }), [])
  useEffect(() => {
    for (const listener of storeListeners.current) listener()
  }, [threads, hiddenAll, snoozedAll, archived])
  useEffect(() => {
    setMissing(undefined)
    if (!selection || !list || shown || isHidden || !isReadable(selectedMachine)) return setArchived(undefined)
    let alive = true
    void (window.superego.call(selection.machine, 'thread.list', { archived: true }) as Promise<ThreadInfo[]>)
      .then((all) => {
        if (!alive) return
        const found = all.find((t) => t.id === selection.thread)
        setArchived(found)
        if (!found) setMissing(placeKey(selection))
      }, (error: unknown) => console.error(`Listing ${selection.machine}'s archived threads for the one shown failed`, error))
    return () => { alive = false }
  }, [selection?.machine, selection?.thread, list, Boolean(shown), isHidden, selectedMachine?.state])
  // The thread shown isn't on its machine any more, or that machine isn't here: this computer knows where it is now (a
  // start's thread, the copy kept of one whose machine went), and it's shown in its place, what's typed to it with it.
  const lost = selection && (missing === placeKey(selection) || (machines.length > 0 && !selectedMachine)) ? placeKey(selection) : undefined
  const knows = has(home, 'away')
  useEffect(() => {
    if (!lost || !selection || !knows) return
    let alive = true
    void (window.superego.call('local', 'thread.where', { machine: selection.machine, thread: selection.thread }) as Promise<ThreadPlace | null>).then((to) => {
      if (!alive || !to) return
      handOver(selection, to)
      replacing.current = true
      keep({ thread: to })
    }, (error: unknown) => console.error(`Asking where thread ${selection.thread} is now failed`, error))
    return () => { alive = false }
  }, [lost, knows])
  // A pane picked asleep takes its place as its thread has it (waking-panes.ts).
  useEffect(() => settleWaking(threads), [threads])
  // A pane's kept web page (kept-web-views.ts) goes as the pane closes or its thread is archived; on a machine whose
  // threads aren't known (yet, or while it's away), it stays. So does its being minimized here.
  useEffect(() => {
    const open = ({ machine, thread, pane }: PaneRef) => {
      const found = findThread(sources, machine, thread)
      if (found) return Boolean(found.panes?.some((p) => p.id === pane))
      return threads[machine] && hiddenAll[machine] ? false : undefined
    }
    settleMinimized(threads, open)
    pruneWebViews(open)
  }, [threads, hiddenAll, snoozedAll, archived])
  // History: every place shown is visited, whoever showed it; back and forward move along it first, so showing what
  // they went to is where history already is. Threads no longer listed (archived, deleted) are stepped over; hidden
  // ones are listed, on every machine.
  // What extensions hear of it (`superego.on`): statuses changing, the thread shown, the window's focus.
  useWindowEvents(registry, {
    machines, threads, rejections, selection, projects: projectLists,
    hidden: hiddenAll,
    shown: selectedThread,
  })
  const [history, setHistory] = useState<History>(emptyHistory)
  const place: Place | undefined = settingsOpen ? { settings: true } : active ? { destination: active.id } : draft ? { draft }
    : selection ? { thread: { machine: selection.machine, thread: selection.thread } } : undefined
  // A draft that started its thread: that thread takes its place in history.
  useEffect(() => {
    if (!place) return
    const instead = replacing.current
    replacing.current = false
    setHistory((h) => instead ? replace(h, place) : visit(h, place))
  }, [settingsOpen, active, selection?.machine, selection?.thread, draft && JSON.stringify(draft)])
  const exists = (p: Place) => {
    if ('settings' in p) return true
    if ('destination' in p) return pages.some((page) => page.id === p.destination)
    if ('draft' in p) return machines.some((m) => m.id === p.draft.machine)
    return Boolean(hiddenAll[p.thread.machine]?.some((t) => t.id === p.thread.thread))
      || Boolean(threads[p.thread.machine]?.some((t) => t.id === p.thread.thread))
  }
  const value = useMemo<ShellState>(() => ({
    machines, threads, rejections, selection, newThread, newProject, editProject, projects, projectLists, heard, pins, sidebarShown: sidebarShown(sidebarMode, tight), archived, hidden, hiddenAll, snoozedAll, narrowing,
    canBack: Boolean(step(history, -1, place, exists)),
    canForward: Boolean(step(history, 1, place, exists)),
    go: (by) => {
      const to = step(history, by, place, exists)
      if (!to) return
      setHistory(to.history)
      setNewThread(undefined)
      if ('settings' in to.place) return setSettingsOpen(true)
      setSettingsOpen(false)
      if ('destination' in to.place) return destinations.open(to.place.destination)
      setHeld(to.place)
    },
    select,
    draft,
    openDraft: (next) => {
      setSettingsOpen(false)
      setNewThread(undefined)
      setHeld({ draft: next })
    },
    draftStarted: (next) => {
      replacing.current = true
      setSettingsOpen(false)
      setHeld({ thread: next })
    },
    draftMoved: (next) => {
      replacing.current = true
      setSettingsOpen(false)
      setHeld({ draft: next })
    },
    openSettings,
    setSettingsTarget,
    openNewThread: (start = {}) => setNewThread(start === false ? undefined : start),
    openNewProject: (start = {}) => setNewProject(start === false ? undefined : start),
    openEditProject: (at) => setEditProject(at === false ? undefined : at),
    threadSheet,
    // Closed, it keeps its thread: the sheet still shows it as it slides away.
    openThreadSheet: (open, at) => setThreadSheet((was) => open ? { open, at } : { ...was, open }),
    showSidebar: (to) => {
      const next = showSidebar(sidebarMode, tight, to)
      setSidebarKept(next.state)
      setSidebarOpenTight(next.openTight)
    },
  }), [machines, threads, rejections, selection, settingsOpen, newThread, newProject, editProject, projects, projectLists, pins, sidebarKept, sidebarOpenTight, tight, archived, hidden, hiddenAll, snoozedAll, narrowing, history, threadSheet, destinations, draft, registry.version])
  return (
    <MachinesContext.Provider value={machines}><SettingsContext.Provider value={settingsState}><ThreadStoreContext.Provider value={threadStore}><SelectionMachineContext.Provider value={selectionMachineState}><SelectionContext.Provider value={selectionState}>
    <Context.Provider value={value}>
      {machines.filter((m) => m.state !== 'disabled').map((m) => <MachineThreads key={m.id} machine={m} onThreads={onThreads} onHidden={onHidden} onSnoozed={onSnoozed} onRejections={onRejections} onProjects={onProjects} />)}
      {registry.sidebarFilters.map((entry) => <FilterHost key={filterKey(entry)} entry={entry} onFilter={onFilter} />)}
      <Notifications />
      <DestinationsContext.Provider value={destinations}>{children}</DestinationsContext.Provider>
    </Context.Provider>
    </SelectionContext.Provider></SelectionMachineContext.Provider></ThreadStoreContext.Provider></SettingsContext.Provider></MachinesContext.Provider>
  )
}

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
function MachineThreads({ machine, onThreads, onHidden, onSnoozed, onRejections, onProjects }: {
  machine: MachineEntry; onThreads(machine: string, list: ThreadInfo[] | undefined): void; onHidden(machine: string, list: ThreadInfo[] | undefined): void
  onSnoozed(machine: string, list: ThreadInfo[] | undefined): void
  onRejections(machine: string, list: ProviderRejection[] | undefined): void
  onProjects(machine: string, list: ProjectInfo[] | undefined): void
}) {
  const connected = isLive(machine)
  // Its lists are followed asleep too, from the copies here; what's asked of it or run for it waits until it's up.
  const listed = isReadable(machine)
  // What it offers, to follow as it changes: its features and extensions, each at its version.
  const offered = JSON.stringify([machine.features, machine.extensions])
  const threads = useThreadsWatch(machine.id, listed)
  const hidden = useHiddenThreads(machine.id, listed)
  useEffect(() => { if (hidden) onHidden(machine.id, hidden) }, [hidden])
  const snoozed = useSnoozedThreads(machine, listed)
  useEffect(() => { if (snoozed) onSnoozed(machine.id, snoozed) }, [snoozed])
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
  useListedProfileUis(machine.id, connected, threads, useValue<unknown>(machine, PROFILES_ALLOWED), useValue<ProfileChange>(machine, PROFILE_CHANGED)?.revision)
  // Its installed extensions' UI, as the app's: their views and panes are there whatever threads there are.
  useInstalledUis(machine.id, connected, useValue<ProfileRef[]>(machine, INSTALLED_UIS))
  // The window's extensions, told to the machine: one whose work is all here is known there too (Settings, `without`).
  useEffect(() => {
    if (!connected) return
    const what = "Telling it this window's extensions"
    void client(machine.id).call('extension.declare', { extensions }).then(() => clearProblem(machine.id, what), (error) => reportProblem(machine.id, what, error))
  }, [machine.state, machine.machine?.id])
  // What's wrong with its extensions' UI here (Settings says it), told to it too: for `superego extensions`.
  useRegistryVersion(registry)
  const problems = JSON.stringify(uiProblemsOf(registry, machine.id, (machine.extensions ?? []).map((e) => e.name)))
  useEffect(() => {
    if (!connected || !has(machine, 'ui-problems')) return
    const what = "Telling it what's wrong with its extensions' UI here"
    void client(machine.id).call('extension.uiProblems', JSON.parse(problems)).then(() => clearProblem(machine.id, what), (error) => reportProblem(machine.id, what, error))
  }, [machine.state, machine.machine?.id, problems])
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
  const { open, atTab, close } = need(useContext(SettingsContext))
  return { open, atTab, close }
}

/** For Settings: the tab it shows (its target, see settings/tabs.ts), as kept, and going to another. */
export function useSettingsTarget(): [string, (target: string) => void] {
  const { target, setTarget } = need(useContext(SettingsContext))
  return [target, setTarget]
}
