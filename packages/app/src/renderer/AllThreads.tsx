// All threads (⌘L, or the sidebar's ⌕): every thread on every machine as one flat list over the window, newest first
// under day headers (Today, Yesterday, the weekday, then the date), each its status, its title (a project's
// conversation by its own), and at its end where it lives: its project's icon and name ("· lane" for a lane), else its
// folder, else nothing (a thread in the home folder); a machine's chip where it isn't this computer; and how long ago.
// Typing searches titles, projects and folders, best first (the projects and the threads' panes too). ⌃P, ⌃T and ⌃G
// list only projects (in the sidebar's order), threads or panes (again: everything); ⌥A adds the archived threads,
// muted, after the rest under Archived, the last put away first (asked of each machine the first time, for as long as
// it's open; each opening starts without them, unless it's opened for them: `app.navigator`'s `archived`). ⌥S (or the
// sidebar's "N snoozed") shows the snoozed threads instead, the soonest back first, each saying until when, with
// Unsnooze; opening one unsnoozes it (`app.navigator`'s `snoozed`). ⏎ opens; ⌘⏎ opens a thread beside the one shown (a thread pane), a project's
// conversation as its row does. ↑↓, ⌃J ⌃K, ⌃D ⌃U and page up and down move. Off macOS, one the window's shortcuts
// have (Ctrl+K) is theirs (ALL_THREADS_KEYS). The sidebar doesn't change. On a phone, a sheet (the Dialog's).
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArchiveIcon, autoFocusOnOpen, ClockIcon, Dialog, FolderSimpleIcon, StatusGlyph } from '@superegotools/ui'
import { threadPaneParams, unread, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { archivedWhen, listArchived, search, type ArchivedThreads } from './thread-search.ts'
import { useRegistry } from './registry.tsx'
import { paneTitle, shownPanes } from './lookups.ts'
import { useMachines, useSelection, useSnoozedAll } from './state.tsx'
import { has } from './client.ts'
import { SNOOZE, untilWords } from './snooze.tsx'
import { ProjectIcon } from './project-icon.tsx'
import { focusColumn } from './focus.ts'
import { fieldKeys, keyLabel, shortcutOf, useClaimedKeys } from './keys.ts'
import { Chip, useOpenProject, useSidebarModel } from './sidebar/Sidebar.tsx'
import { ago, homely, isLane, keyOf, type ProjectRow, type Source } from './sidebar/model.ts'
import { sayFailure } from './sidebar/state.ts'

type Kind = 'project' | 'thread' | 'pane'

/** Where a thread lives, as its row ends: its project (and whether it's a lane of it), else its folder, else nothing. */
export type Place = { project: ProjectRow; lane: boolean } | { folder: string } | Record<string, never>

/** A thread as All threads lists it: where it is, its machine, and where it lives. */
export type Listed = { machine: string; thread: ThreadInfo; place: Place; archived?: boolean }

type Row = {
  key: string
  kind: Kind
  title: string
  /** Before the title: its status, a project's icon, the archive's mark. */
  glyph?: ReactNode
  /** After it: where it lives, a pane's thread. */
  detail?: ReactNode
  /** How long ago, at its end (a snoozed thread's: until when). */
  when?: string
  /** A button of its own, at its very end: a snoozed thread's Unsnooze. */
  action?: ReactNode
  /** Browsing threads: the day it's under. */
  day?: string
  unread?: boolean
  archived?: boolean
  /** Searched: its title, and the names it sits under (its project's, its folder, a pane's thread's). */
  path: string
  /** What's shown now: the selected thread, or its pane in front. */
  current: boolean
  go(beside: boolean): void
}

/** A thread's folder as its row says it: the home folder (or the root) is nothing. */
export const folderOf = (root: string) => {
  const said = homely(root)
  return said === '~' || said === '/' ? undefined : said
}

/**
 * Every thread the machines list (`sources`, as the sidebar takes them: narrowed alike), newest first by when it was
 * last active, each with where it lives: the project whose row lists it (`rows`: a lane its conversation's, wherever it
 * works), else its folder.
 */
export function listedThreads(sources: readonly Source[], rows: readonly ProjectRow[]): Listed[] {
  const byKey = new Map(rows.flatMap((row) => row.threads.map((at) => [keyOf(at), { row, at }] as const)))
  return sources.flatMap(({ machine, threads }) => (threads ?? []).filter((t) => !t.archived).map((thread): Listed => {
    const listed = byKey.get(`${machine.id}/${thread.id}`)
    const folder = folderOf(thread.project.root)
    return { machine: machine.id, thread, place: listed ? { project: listed.row, lane: isLane(listed.at, listed.row.leads) } : folder ? { folder } : {} }
  })).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
}

const DAY = 24 * 60 * 60 * 1000

/** The day header a time goes under: Today, Yesterday, the weekday within the week, then the date (the year if not this one). */
export function dayOf(at: number, now = Date.now()): string {
  const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
  const days = Math.round((midnight(now) - midnight(at)) / DAY)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const date = new Date(at)
  if (days < 7) return date.toLocaleDateString(undefined, { weekday: 'long' })
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) })
}

/**
 * What one of All threads' own keys does: moves the lit row `by` (as ↓↑ and page down and up do), lists one kind
 * (`only`; again: all), all of them again, or the archived threads too.
 */
export type AllThreadsKey = { by: number } | { only: Kind } | 'all' | 'archived' | 'snoozed'

/**
 * All threads' own ⌃ keys in its field: ⌃J/⌃K and ⌃D/⌃U move one and ten, a filter's one kind, ⌃A all. Bound where
 * the window's shortcuts leave them (`fieldKeys`: off macOS, Ctrl+K is the palette's).
 */
export const ALL_THREADS_KEYS: Readonly<Record<string, AllThreadsKey>> = {
  'ctrl+j': { by: 1 }, 'ctrl+k': { by: -1 }, 'ctrl+d': { by: 10 }, 'ctrl+u': { by: -10 },
  'ctrl+p': { only: 'project' }, 'ctrl+t': { only: 'thread' }, 'ctrl+g': { only: 'pane' }, 'ctrl+a': 'all',
}

/** A kind All threads can list alone: its chip, and its key (`ALL_THREADS_KEYS`, else ⌥ and its letter: `ALT_KEYS`). */
export type Filter = { kind: Kind; label: string; keys?: string }
const FILTERS: Filter[] = [{ kind: 'project', label: 'Projects' }, { kind: 'thread', label: 'Threads' }, { kind: 'pane', label: 'Panes' }]

/**
 * ⌥ and a filter's letter, by the key's place (⌥ changes what it types: π), as ⌥A is the archived threads': each filter
 * has a key that works, even where the window's shortcuts take its ⌃ one (off macOS, Ctrl+P and Ctrl+T).
 */
const ALT_KEYS: Readonly<Record<string, AllThreadsKey>> = { KeyP: { only: 'project' }, KeyT: { only: 'thread' }, KeyG: { only: 'pane' }, KeyA: 'archived', KeyS: 'snoozed' }

/** All threads' filters, each with the key that works for it here: its ⌃ one where it's bound (`taken`, as `allThreadsKey`), else ⌥ and its letter. */
export function allThreadsFilters(taken: ReadonlySet<string>): Filter[] {
  const bound = [...fieldKeys(ALL_THREADS_KEYS, taken)]
  const its = (kind: Kind) => ([, does]: [string, AllThreadsKey]) => typeof does === 'object' && 'only' in does && does.only === kind
  return FILTERS.map((filter) => {
    const keys = bound.find(its(filter.kind))?.[0] ?? `alt+${Object.entries(ALT_KEYS).find(its(filter.kind))![0].slice(3).toLowerCase()}`
    return { ...filter, keys }
  })
}

/**
 * What a key in All threads' field does beyond ↑↓, page up and down: one of its own (`ALL_THREADS_KEYS`), unless the
 * window's shortcuts claim it (`taken`, `claimed`: mod wins), or ⌥ and a filter's letter (`ALT_KEYS`; ⌥A, the archived
 * threads too; ⌥S, the snoozed instead).
 */
export function allThreadsKey(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, taken: ReadonlySet<string>): AllThreadsKey | undefined {
  // By the key's place: ⌥ changes what it types (å).
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) return ALT_KEYS[event.code]
  const pressed = shortcutOf(event)
  return pressed ? fieldKeys(ALL_THREADS_KEYS, taken).get(pressed) : undefined
}

/** Where a thread lives, as its row ends: its project's icon and name ("· lane"), else its folder; and its machine's chip. */
function Where({ place, machine }: { place: Place; machine: MachineEntry | undefined }) {
  const chip = machine && machine.id !== 'local' ? <Chip seat={{ id: machine.id, label: machine.label, ...(machine.colour !== undefined ? { colour: machine.colour } : {}) }} /> : null
  if ('project' in place) {
    const { project } = place
    const on = (project.machines.find((m) => m.online) ?? project.machines[0])?.id ?? 'local'
    return <span className="all-threads__where"><ProjectIcon machine={on} project={project} size={12} /><span className="all-threads__place">{project.name}{place.lane ? ' · lane' : ''}</span>{chip}</span>
  }
  if ('folder' in place) return <span className="all-threads__where"><FolderSimpleIcon size={11} aria-hidden /><span className="all-threads__place">{place.folder}</span>{chip}</span>
  return chip ? <span className="all-threads__where">{chip}</span> : null
}

const placeWords = (place: Place) => 'project' in place ? `${place.project.name}${place.lane ? ' lane' : ''}` : 'folder' in place ? place.folder : ''

/**
 * The snoozed threads, the soonest back first, those snoozed until needed after (the last snoozed first), each where it
 * lives (as `listedThreads`).
 */
export function snoozedThreads(snoozed: Readonly<Record<string, readonly ThreadInfo[] | undefined>>, rows: readonly ProjectRow[]): Listed[] {
  const until = (t: ThreadInfo) => t.snoozed?.until ?? Infinity
  return Object.entries(snoozed).flatMap(([machine, threads]) => (threads ?? []).filter((t) => t.snoozed).map((thread): Listed => {
    const folder = folderOf(thread.project.root)
    const project = rows.find((row) => row.id === thread.project.id)
    return { machine, thread, place: project ? { project, lane: false } : folder ? { folder } : {} }
  })).sort((a, b) => until(a.thread) - until(b.thread) || b.thread.snoozed!.at - a.thread.snoozed!.at)
}

export function AllThreads({ archived: archivedAtFirst = false, snoozed: snoozedAtFirst = false, onClose }: { archived?: boolean; snoozed?: boolean; onClose(): void }) {
  const registry = useRegistry()
  const machines = useMachines()
  const model = useSidebarModel()
  const openProject = useOpenProject()
  const { selection } = useSelection()
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState<Kind>()
  const [withArchived, setWithArchived] = useState(archivedAtFirst)
  const [archived, setArchived] = useState<ArchivedThreads>()
  // The snoozed threads instead of the rest (⌥S), live.
  const [snoozing, setSnoozing] = useState(snoozedAtFirst)
  const snoozedAll = useSnoozedAll()
  const snoozes = machines.some((m) => has(m, SNOOZE))
  const dispatch = registry.router.dispatch
  const claimed = useClaimedKeys()
  const filters = useMemo(() => allThreadsFilters(claimed), [claimed])
  // Asked the first time they're shown, then kept while it's open.
  const asked = useRef(false)
  useEffect(() => {
    if (!withArchived || asked.current) return
    asked.current = true
    void listArchived(machines).then(setArchived)
  }, [withArchived])

  const rows = useMemo(() => {
    const now = Date.now()
    const machineOf = (id: string) => machines.find((m) => m.id === id)
    // Picked: it closes, and goes there; a thread beside the one shown, as a thread pane in it (⌘⏎). Closed, it can't
    // say what failed: the window does (`sayFailure`).
    const go = (doing: string, fn: () => Promise<unknown> | void) => {
      onClose()
      void Promise.resolve().then(fn).catch((error: unknown) => sayFailure('All threads', doing, error))
    }
    const show = (machine: string, thread: string, beside: boolean) => {
      const params = beside && selection && !(selection.machine === machine && selection.thread === thread)
        ? threadPaneParams(machines, selection.machine, machine, thread) : undefined
      return params
        ? dispatch('pane.open', { thread: selection!.thread, kind: 'thread', params }, { machine: selection!.machine, source: 'all threads' })
        : dispatch('thread.select', { machine, thread }, { source: 'all threads' })
    }
    const listed = listedThreads(model.sources, model.all)
    const gone = (withArchived ? archived?.threads ?? [] : []).map(({ machine, thread }): Listed => {
      const folder = folderOf(thread.project.root)
      const project = model.all.find((row) => row.id === thread.project.id)
      return { machine: machine.id, thread, archived: true, place: project ? { project, lane: false } : folder ? { folder } : {} }
    })
    const threadRows = [...listed, ...gone].map(({ machine, thread, place, archived: isArchived }): Row => ({
      key: `${isArchived ? 'archived:' : ''}${machine}/${thread.id}`, kind: 'thread', title: thread.title,
      glyph: isArchived ? <ArchiveIcon size={13} aria-label="Archived" /> : <StatusGlyph status={thread.status} quiet={thread.quiet} />,
      detail: <Where place={place} machine={machineOf(machine)} />, when: ago(isArchived ? archivedWhen(thread) : thread.activeAt, now),
      day: isArchived ? 'Archived' : dayOf(thread.activeAt, now),
      unread: !isArchived && unread(thread), ...(isArchived ? { archived: true } : {}),
      path: `${placeWords(place)} ${thread.title}`, current: selection?.machine === machine && selection.thread === thread.id && !thread.pane,
      go: (beside) => go(`Couldn’t open ${thread.title}`, () => show(machine, thread.id, beside)),
    }))
    const projectRows = model.all.map((project): Row => {
      const on = (project.machines.find((m) => m.online) ?? project.machines[0])?.id ?? 'local'
      return {
        key: `project:${project.id}`, kind: 'project', title: project.name, glyph: <ProjectIcon machine={on} project={project} size={14} />,
        path: project.name, current: false, when: ago(project.activeAt, now),
        go: () => go(`Couldn’t open ${project.name}`, () => openProject(project)),
      }
    })
    const paneRows = listed.flatMap(({ machine, thread, place }) => {
      const entry = machineOf(machine)
      if (!entry) return []
      const at = { machine, thread }
      return shownPanes(registry, at).map((pane): Row => ({
        key: `${machine}/${thread.id}/${pane.id}`, kind: 'pane', title: paneTitle(registry, pane, at), detail: <span className="all-threads__where"><span className="all-threads__place">{thread.title}</span></span>,
        path: `${placeWords(place)} ${thread.title} ${paneTitle(registry, pane, at)}`, current: selection?.machine === machine && selection.thread === thread.id && thread.pane === pane.id,
        go: () => go(`Couldn’t show ${paneTitle(registry, pane, at)}`, async () => {
          await dispatch('thread.select', { machine, thread: thread.id }, { source: 'all threads' })
          await dispatch('pane.focus', { thread: thread.id, pane: pane.id }, { machine, source: 'all threads' })
          focusColumn(pane.id)
        }),
      }))
    })
    // Opened, a snoozed thread is unsnoozed: it's back in its list.
    const unsnooze = (machine: string, thread: ThreadInfo) => dispatch('thread.unsnooze', { thread: thread.id }, { machine, source: 'all threads' })
    const snoozedRows = snoozedThreads(snoozedAll, model.all).map(({ machine, thread, place }): Row => ({
      key: `snoozed:${machine}/${thread.id}`, kind: 'thread', title: thread.title,
      glyph: <StatusGlyph status={thread.status} quiet={thread.quiet} />,
      detail: <Where place={place} machine={machineOf(machine)} />, when: untilWords(thread.snoozed!, now),
      action: (
        <button type="button" className="all-threads__unsnooze" onMouseDown={(e) => e.preventDefault()}
          onClick={(event) => {
            event.stopPropagation()
            void unsnooze(machine, thread).catch((error: unknown) => sayFailure('All threads', `Couldn’t unsnooze ${thread.title}`, error))
          }}>Unsnooze</button>
      ),
      path: `${placeWords(place)} ${thread.title}`, current: selection?.machine === machine && selection.thread === thread.id,
      go: (beside) => go(`Couldn’t open ${thread.title}`, async () => { await unsnooze(machine, thread); await show(machine, thread.id, beside) }),
    }))
    return { threads: threadRows, projects: projectRows, panes: paneRows, snoozed: snoozedRows }
  }, [model, machines, selection?.machine, selection?.thread, withArchived, archived, snoozedAll])

  // Browsing, the threads by day (or one kind alone); searching, every kind that matches, best first (the archived after).
  const shown = useMemo(() => {
    if (snoozing) return query.trim() ? search(rows.snoozed, query) : rows.snoozed
    const kept = only === 'project' ? rows.projects : only === 'pane' ? rows.panes : only === 'thread' ? rows.threads
      : query.trim() ? [...rows.threads, ...rows.projects, ...rows.panes] : rows.threads
    return query.trim() ? search(kept, query) : kept
  }, [rows, query, only, snoozing])

  const [active, setActive] = useState(() => Math.max(0, rows.threads.findIndex((r) => r.current)))
  useEffect(() => { setActive(query ? 0 : Math.max(0, shown.findIndex((r) => r.current))) }, [query, only, snoozing])
  const list = useRef<HTMLUListElement>(null)
  // The box is a combobox and the lit row its active descendant, as in the palette: a screen reader follows along.
  const listId = useId()
  const optionId = (index: number) => `${listId}-${index}`
  useEffect(() => { list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }) }, [active])

  const filterTo = (kind: Kind) => { setSnoozing(false); setOnly((was) => was === kind ? undefined : kind) }
  // From the snoozed, back to the rest, with the archived.
  const toggleArchived = () => { setWithArchived((was) => snoozing || !was); setSnoozing(false) }
  const toggleSnoozed = () => { setOnly(undefined); setSnoozing((was) => !was) }
  const move = (to: number) => setActive(Math.max(0, Math.min(shown.length - 1, to)))
  const onKeyDown = (event: KeyboardEvent) => {
    const does = allThreadsKey(event, claimed)
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'PageDown' ? 10 : event.key === 'PageUp' ? -10
      : typeof does === 'object' && 'by' in does ? does.by : 0
    if (by) { event.preventDefault(); move(active + by) }
    else if (event.key === 'Home' && !query) { event.preventDefault(); move(0) }
    else if (event.key === 'End' && !query) { event.preventDefault(); move(shown.length - 1) }
    else if (does) {
      event.preventDefault()
      if (does === 'archived') toggleArchived()
      else if (does === 'snoozed') { if (snoozes) toggleSnoozed() }
      else if (does === 'all') { setOnly(undefined); setSnoozing(false); setQuery('') }
      else if ('only' in does) filterTo(does.only)
    } else if (event.key === 'Enter') { event.preventDefault(); shown[active]?.go(event.metaKey || event.ctrlKey) }
  }

  // Browsing the threads, the day over each day's run (Archived over the archived); searching, Archived still, as they
  // come after the rest.
  const heading = (row: Row, index: number): ReactNode => {
    if (!row.day || (query.trim() && !row.archived)) return null
    return shown[index - 1]?.day !== row.day ? <li className="palette__group" role="presentation">{row.day}</li> : null
  }
  // A filter's chip: clicked, it toggles as its key does, the focus left in the field.
  const chip = (label: string, keys: string | undefined, on: boolean, toggle: () => void, icon?: ReactNode) => (
    <button type="button" className={`navigator__chip ${on ? 'is-on' : ''}`} aria-pressed={on}
      onMouseDown={(e) => e.preventDefault()} onClick={toggle}>{icon}{label}{keys && <kbd>{keyLabel(keys)}</kbd>}</button>
  )
  const none = snoozing ? query.trim() ? 'Nothing matches' : 'Nothing snoozed'
    : withArchived && !archived ? 'Listing archived threads…' : query.trim() ? 'Nothing matches' : 'No threads yet'

  return (
    <Dialog onClose={onClose} size="medium" flush className="palette navigator all-threads" label="All threads">
      <input className="superego-dialog__search palette__input" autoFocus={autoFocusOnOpen()} value={query} onKeyDown={onKeyDown}
        role="combobox" aria-expanded aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={shown[active] ? optionId(active) : undefined}
        placeholder={snoozing ? 'Snoozed threads' : only === 'project' ? 'Projects' : only === 'pane' ? 'Panes' : only === 'thread' ? 'Threads' : 'All threads: search titles, projects, folders'}
        onChange={(e) => setQuery(e.target.value)} />
      <ul className="palette__list" role="listbox" id={listId} aria-label="All threads" ref={list}>
        {shown.map((row, index) => (
          <Fragment key={row.key}>
            {heading(row, index)}
            <li id={optionId(index)} role="option" aria-selected={index === active}
              className={`navigator__row navigator__row--${row.kind} ${index === active ? 'is-active' : ''} ${row.current ? 'is-current' : ''} ${row.archived ? 'is-archived' : ''} ${row.action ? 'is-snoozed' : ''}`}
              onMouseMove={() => setActive(index)} onClick={(event) => row.go(event.metaKey || event.ctrlKey)}>
              <span className="palette__glyph">{row.glyph}</span>
              <span className={`palette__title ${row.unread ? 'is-unread' : ''}`}>{row.title}</span>
              {row.detail && <span className="palette__detail">{row.detail}</span>}
              {row.when !== undefined && <span className="all-threads__ago">{row.when}</span>}
              {row.action}
            </li>
          </Fragment>
        ))}
        {shown.length === 0 && <li className="palette__none" role="presentation">{none}</li>}
        {withArchived && !snoozing && archived?.failed.map(({ machine, message }) => (
          <li key={`failed:${machine.id}`} className="navigator__failed superego-selectable" role="presentation">Couldn’t list {machine.label}’s archived threads: {message}</li>
        ))}
      </ul>
      <div className="navigator__foot">
        {filters.map(({ kind, label, keys }) => <Fragment key={kind}>{chip(label, keys, only === kind, () => filterTo(kind))}</Fragment>)}
        <span className="navigator__hint">{keyLabel('enter')} open · {keyLabel('mod+enter')} beside</span>
        {snoozes && chip('Snoozed', 'alt+s', snoozing, toggleSnoozed, <ClockIcon size={12} aria-hidden />)}
        {chip('Archived', 'alt+a', withArchived && !snoozing, toggleArchived, <ArchiveIcon size={12} aria-hidden />)}
      </div>
    </Dialog>
  )
}
