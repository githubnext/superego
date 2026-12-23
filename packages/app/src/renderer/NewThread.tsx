// The New thread dialog: where first (a project, as the sidebar lists them, on one of the machines with a folder of it;
// or any folder: the machine, then a folder on it), then what to work on, in the composer a thread has (files, skills,
// mentions), then how (the profile, model and thinking; unset, the folder's default profile and that machine's
// settings), each taken from the thread shown. A thread is named from its prompt, and renamed later.
// ⌃1–⌃7 go to each field, as labelled; ⏎ in the prompt or ⌘⏎ anywhere starts it. Typing over the projects or the
// machines narrows them (type-filter.tsx). The model stays in view, what it runs on and how it's signed in beside it;
// the profile, thinking and extensions' fields are under Advanced, open while any isn't its default, else as it was
// left (`newThread.advanced`), and opened by their keys.
// A project's profile that isn't allowed yet (it runs that repo's code) can be allowed here, and started. Extensions
// add fields of their own (worktrees' checkbox), each sent as `options[<extension>]`. Another kind of agent's model
// (Claude Agent's group, where the machine has it) picks the profile that runs on it, and a profile of such a kind
// offers that kind's models alone: a thread runs on one kind for its whole life.
// A project not yet on every connected machine has + beside its machine: Clone it onto another (CloneProject.tsx;
// + <its name> where there's one), the dialog then on that machine, in the clone.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { isStart, type Attachment, type Json, type PlaceInfo, type ThreadInfo } from '@superegotools/protocol'
import { styleScope, useRegistry, type Registry } from './registry.tsx'
import { Contained } from './contained.tsx'
import { autoFocusOnOpen, Button, CaretRightIcon, Dialog, FolderSimpleIcon, MachineName, Menu, PlusIcon, SegmentedControl, Select } from '@superegotools/ui'
import { CloneProjectDialog } from './CloneProject.tsx'
import { MachineDot } from './machine-mark.tsx'
import { has, machine as client } from './client.ts'
import { atHand, resting } from './machine-state.ts'
import { PLACE, PlaceName, startMachines } from './machine-pick.tsx'
import { folderHere, usePlace, usePlaces } from './places.ts'
import { startedFrom } from './start-back.ts'
import { firstRefused, startOnce, unresolvedForm } from './start-once.ts'
import { filesKept, unkeptNote, useDraftFiles } from './prompt-state.ts'
import { NO_PROFILE, ProfileSelect } from './profile-pick.tsx'
import { readLocalState, useLocalState } from './local-state.ts'
import { useAllProjects, useAllThreads, useMachines, useSelection, type NewThreadStart } from './state.tsx'
import { choiceDigit, choiceKeys, keyLabel } from './keys.ts'
import { ComposerBox, useAttachmentReads } from './composer-box.tsx'
import { ModelPicker } from './model-picker.tsx'
import { modelsOf, NO_PICKS, StartSummary, useStartHow, type StartHow } from './start-how.tsx'
import { FolderField, recentFolders, type FolderFieldHandle } from './folder-field.tsx'
import { NoModel } from './Setup.tsx'
import { useNarrow } from './media.ts'
import { ProjectIcon } from './project-icon.tsx'
import { FilterPill, useTypeFilter, type TypeFilter } from './type-filter.tsx'
import type { ProjectRow } from './sidebar/model.ts'
import type { MachineEntry } from '../shared/bridge.ts'

/** The machine the last thread started from here was on (or the place it was started at), and its project (null: any folder). Every window's. */
type Last = { machine?: string; place?: string; project?: string | null }

/**
 * Each field's key: ⌃ and its number, in the order they're shown; one not shown skips its number (the machine where the
 * project is on one, the folder of a project).
 */
const KEYS = { project: 1, machine: 2, folder: 3, prompt: 4, profile: 5, model: 6, thinking: 7 } as const
type FieldName = keyof typeof KEYS
/** The fields under Advanced: their keys open it. */
const ADVANCED: readonly FieldName[] = ['profile', 'thinking']

/** A project a thread can start in: as the sidebar lists it, with the machines the window reaches that have a folder of it. */
type ProjectChoice = { id: string; name: string; icon?: string; seats: { machine: MachineEntry; path: string }[] }

/**
 * The projects a thread can start in, in the sidebar's order (its rows, `useSidebarModel().all`): each on the machines
 * here with a folder of it, this computer first.
 */
function useProjectChoices(all: readonly ProjectRow[], machines: readonly MachineEntry[]): ProjectChoice[] {
  return useMemo(() => all.flatMap((row): ProjectChoice[] => {
    const seats = row.machines.flatMap((seat) => {
      const machine = machines.find((m) => m.id === seat.id)
      return machine && seat.online && seat.path ? [{ machine, path: seat.path }] : []
    })
    return seats.length ? [{ id: row.id, name: row.name, ...(row.icon ? { icon: row.icon } : {}), seats }] : []
  }), [all, machines])
}

/**
 * What a thread started beside `thread` takes after it: its machine and project, profile, model, thinking, and what
 * extensions' fields take from it (a worktree or not).
 */
export function startFrom(registry: Registry, machine: string, thread: ThreadInfo): NewThreadStart {
  const options: Record<string, Json> = {}
  for (const field of registry.newThreadFields) {
    const value = field.from?.(thread)
    if (value !== undefined) options[field.name] = value
  }
  return {
    machine, cwd: thread.project.root,
    ...(thread.profile ? { profile: thread.profile.name } : {}),
    ...(thread.chosen?.model ? { model: thread.chosen.model } : {}), ...(thread.chosen?.thinking ? { thinking: thread.chosen.thinking } : {}),
    ...(Object.keys(options).length ? { options } : {}),
  }
}

/**
 * `thread.start`'s params for a thread started as `start` says (its folder, profile, model, thinking, title and
 * extensions' fields), with its first message and files: what New thread, Home and a draft (thread-draft.tsx) send.
 */
export function startParams(start: NewThreadStart, first: { prompt?: string; attachments?: Attachment[] } = {}): Record<string, Json> {
  return {
    ...(start.profile ? { profile: start.profile } : {}), ...(start.cwd ? { cwd: start.cwd } : {}),
    ...(start.model ? { model: start.model } : {}), ...(start.thinking ? { thinking: start.thinking } : {}),
    ...(start.title ? { title: start.title } : {}), ...(start.options && Object.keys(start.options).length ? { options: start.options } : {}),
    ...(first.prompt ? { prompt: first.prompt } : {}), ...(first.attachments?.length ? { attachments: first.attachments as unknown as Json } : {}),
  }
}

/** A field with its label and its key (⌃1…), which goes to it. */
function Field({ name, label, children, className = '' }: { name: FieldName; label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`new-thread__field ${className}`} data-field={name}>
      <span className="new-thread__label">{label}<kbd>{keyLabel(choiceKeys(KEYS[name]))}</kbd></span>
      {children}
    </label>
  )
}

type Failure = { kind?: string; message: string }

/** What its draft is kept by. */
const NEW = 'newThread'
/** The dialog as it was when a start was asked for: to open so again if nobody ever answered. */
type Form = { text: string; machine: string; place?: string; project: string | null; cwd?: string; title?: string; picks: StartHow; options: Record<string, Json> }

/**
 * The projects as a row of pills, one picked, and Any folder… after them (`null`): a radio group, arrow keys moving
 * along it and picking as they go. Typed over (`filter`), it narrows to the projects that match, best first, the best
 * highlighted: arrow keys move the highlight, ⏎ or Space picks it. Any folder… stays, last.
 */
function ProjectPills({ choices, value, onChange, filter }: { choices: readonly ProjectChoice[]; value: string | null; onChange(id: string | null): void; filter: TypeFilter }) {
  const shown = filter.rank(choices, (c) => c.name)
  const ids = [...shown.map((c) => c.id), null]
  /** The one arrow keys moved to while filtering (until then the best match). */
  const [moved, setMoved] = useState<string | null>()
  const current = !filter.query ? value : moved !== undefined && ids.includes(moved) ? moved : ids[0]!
  // A key that changed what's shown or highlighted takes the focus there, after it's drawn: what had it may be gone.
  const group = useRef<HTMLDivElement>(null)
  const steer = useRef(false)
  useLayoutEffect(() => {
    if (!steer.current) return
    steer.current = false
    group.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
  })
  const pick = (id: string | null) => {
    filter.clear()
    setMoved(undefined)
    onChange(id)
  }
  const pill = (id: string | null, children: ReactNode, className = '') => (
    <button key={id ?? ''} type="button" role="radio" aria-checked={value === id} tabIndex={current === id ? 0 : -1}
      className={`new-thread__project ${className}`} data-project={id ?? undefined} data-highlighted={filter.query && current === id ? '' : undefined}
      onClick={() => pick(id)}>{children}</button>
  )
  return (
    <div ref={group} className="new-thread__projects" role="radiogroup" aria-label="Project" onKeyDown={(event) => {
      if (filter.onKeyDown(event)) {
        setMoved(undefined)
        steer.current = true
        return
      }
      if (filter.query && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        steer.current = true
        pick(current)
        return
      }
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
      if (!step) return
      event.preventDefault()
      const next = ids[(ids.indexOf(current) + step + ids.length) % ids.length]!
      steer.current = true
      if (filter.query) setMoved(next)
      else onChange(next)
    }}>
      {shown.map((c) => pill(c.id, <><ProjectIcon machine={c.seats[0]!.machine.id} project={c} size={14} /><span>{c.name}</span></>))}
      {pill(null, <><FolderSimpleIcon size={14} aria-hidden /><span>Any folder…</span></>, 'new-thread__project--any')}
    </div>
  )
}

/**
 * The machines a project's in, and the places there are besides (`places`), one picked (a segmented control; a place's
 * value is its id after `PLACE`). Typed over (`filter`), it narrows to those that
 * match, best first, and the best takes the focus: arrow keys move along them, ⏎ or Space picks one.
 */
function MachinePick({ seats, places, value, onChange, filter }: { seats: ProjectChoice['seats']; places: readonly PlaceInfo[]; value: string; onChange(id: string): void; filter: TypeFilter }) {
  const all = [
    ...seats.map(({ machine: m }) => ({ value: m.id, label: m.label, content: <MachineName machine={m} /> })),
    ...places.map((p) => ({ value: `${PLACE}${p.id}`, label: placeWords(p), disabled: Boolean(p.unavailable), content: p.unavailable ? <span title={p.unavailable}><PlaceName place={p} size={12} /></span> : <PlaceName place={p} size={12} /> })),
  ]
  const shown = filter.rank(all, (s) => s.label)
  const row = useRef<HTMLSpanElement>(null)
  const steer = useRef(false)
  const items = () => [...row.current?.querySelectorAll<HTMLElement>('.superego-segmented__item') ?? []]
  useLayoutEffect(() => {
    if (!steer.current) return
    steer.current = false
    // None matching, the row itself keeps it, for Backspace and Escape.
    ;(filter.query ? items()[0] ?? row.current : items().find((item) => item.hasAttribute('data-pressed')))?.focus()
  })
  return (
    <span ref={row} className="new-thread__machine-pick" tabIndex={-1} onKeyDown={(event) => {
      if (filter.onKeyDown(event)) { steer.current = true; return }
      if (filter.query && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        const at = items().indexOf(document.activeElement as HTMLElement)
        const seat = shown[Math.max(at, 0)]
        steer.current = true
        filter.clear()
        if (seat && !('disabled' in seat && seat.disabled)) onChange(seat.value)
      }
    }}>
      <SegmentedControl label="Machine" className="new-thread__machines" value={value} onChange={(id) => { filter.clear(); onChange(id) }}
        options={shown} />
    </span>
  )
}

/** A place in words: "New cloud VM · Cubicle". */
const placeWords = (p: PlaceInfo) => [p.label, p.kind.detail].filter(Boolean).join(' · ')

/** `projects`: the sidebar's rows (`useSidebarModel().all`), the projects to pick from in its order. */
export function NewThreadDialog({ start: asked, projects = [], onClose }: { start: NewThreadStart; projects?: readonly ProjectRow[]; onClose(): void }) {
  const machines = startMachines(useMachines())
  const threads = useAllThreads()
  const { select, selection, thread: shown } = useSelection()
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
  const [last, setLast] = useLocalState<Last>('newThread', {}, { shared: true })
  // It starts like the thread shown: asked for nothing in particular (⌘N, the title bar's button), or for its project
  // (the sidebar's + on its project). Asked for another, it starts there; with no thread shown, as last time.
  // First, one asked for and never answered: as it was, its words still in the box, so asked for again it's the same one.
  const [before] = useState(() => {
    const form = asked.machine || asked.cwd ? undefined : unresolvedForm(NEW) as Form | undefined
    return form && form.text === readLocalState('newThread.draft', '', { shared: true }) ? form : undefined
  })
  const [start] = useState((): NewThreadStart => {
    if (before) return { machine: before.machine, ...(before.cwd ? { cwd: before.cwd } : {}), ...(before.title ? { title: before.title } : {}), options: before.options }
    if (!selection || !shown) return asked
    // On a machine of its own, or not a thread of a machine's: only its project is another's to start in, on a machine that has it.
    if (!machines.some((m) => m.id === selection.machine) || !atHand(shown)) {
      const seat = projects.find((row) => row.id === shown.project.id)?.machines.find((m) => m.online && machines.some((on) => on.id === m.id))
      return asked.machine || asked.cwd || !seat ? asked : { machine: seat.id, cwd: seat.path }
    }
    const like = startFrom(registry, selection.machine, shown)
    return !asked.machine && !asked.cwd ? like : asked.machine === like.machine && asked.cwd === like.cwd ? { ...like, ...asked } : asked
  })
  const [machineId, setMachineId] = useState(start.machine && machines.some((m) => m.id === start.machine) ? start.machine
    : machines.some((m) => m.id === last.machine) ? last.machine! : 'local')

  // The project picked (null: any folder). Until one is, the one it started in (any folder where its folder is none's),
  // else the last one picked, else the first listed: worked out again as the projects are heard.
  const choices = useProjectChoices(projects, machines)
  const [projectPicked, setProjectPicked] = useState<string | null | undefined>(before?.project)
  /** What's typed over the projects and over the machines, narrowing each. */
  const projectFilter = useTypeFilter()
  const machineFilter = useTypeFilter()
  const auto = () => {
    if (start.cwd) return choices.find((c) => c.seats.some((s) => s.machine.id === start.machine && s.path === start.cwd))?.id ?? null
    if (last.project === null) return null
    return (choices.find((c) => c.id === last.project) ?? choices.find((c) => c.seats.some((s) => s.machine.id === machineId)) ?? choices[0])?.id ?? null
  }
  const wanted = projectPicked === undefined ? auto() : projectPicked
  const project = choices.find((c) => c.id === wanted)
  // In a project, on the machine picked where it has a folder there, else its first; anywhere else, the machine picked.
  const seat = project && (project.seats.find((s) => s.machine.id === machineId) ?? project.seats[0])
  const machine = seat?.machine ?? machines.find((m) => m.id === machineId) ?? machines[0]
  // The connected machines the project could be cloned onto (those without a folder of it), and the one picked.
  const row = project && projects.find((r) => r.id === project.id)
  const cloneTargets = seat ? machines.filter((m) => has(m, 'project-clone') && !row?.machines.some((s) => s.id === m.id)) : []
  const [cloneTo, setCloneTo] = useState<string>()
  // The places to start besides the machines, from the project's folder on this computer (or the folder typed there).
  const everywhere = useAllProjects({ offline: true })

  // The folders each machine's threads worked in, archived ones too (asked for once a machine is picked).
  const [archived, setArchived] = useState<Record<string, ThreadInfo[] | Failure>>({})
  useEffect(() => {
    if (!machine || archived[machine.id]) return
    const id = machine.id
    client(id).call('thread.list', { archived: true }).then(
      (list) => setArchived((was) => ({ ...was, [id]: list })),
      (error: Error) => {
        console.error(`Listing ${id}'s archived threads for their folders failed`, error)
        setArchived((was) => ({ ...was, [id]: { message: `Folders of archived threads aren't listed: ${error.message}` } }))
      })
  }, [machine?.id])
  const folders = useMemo(() => {
    if (!machine) return []
    const old = archived[machine.id]
    return recentFolders([...threads[machine.id] ?? [], ...Array.isArray(old) ? old : []])
  }, [threads, archived, machine?.id])
  const archivedProblem = machine && !Array.isArray(archived[machine.id]) ? archived[machine.id] as Failure | undefined : undefined

  // The folder typed or picked; until then, the one it started in, else the machine's last (filled in as its threads
  // are listed: the dialog can open before the window has them).
  const [chosen, setCwd] = useState(start.machine === machineId && start.cwd ? start.cwd : undefined)
  const cwd = seat ? seat.path : chosen ?? folders[0] ?? ''
  const here = folderHere({ machine: machine?.id ?? 'local', cwd: cwd.trim() || undefined }, everywhere)
  const { places, error: placesFailed } = usePlaces(here)
  /** The place picked: until one is, or a machine, the last one a thread was started at, where nothing was asked for. */
  const [placePicked, setPlacePicked] = useState<string | null | undefined>(before && (before.place ?? null))
  const placeId = placePicked === undefined ? (!start.machine ? last.place : undefined) : placePicked ?? undefined
  const place = usePlace(places.some((p) => p.id === placeId && !p.unavailable) ? placeId : undefined, here, places)
  const [draft, setDraft] = useLocalState('newThread.draft', '', { shared: true })
  const reads = useAttachmentReads()
  // Kept as the prompt is, however it's closed.
  const [files, setFiles] = useDraftFiles(NEW)
  const [error, setError] = useState<Failure>()
  /** The profile, model and thinking picked (start-how.tsx). */
  const [picks, setPicks] = useState<StartHow>(before?.picks ?? NO_PICKS)
  const [busy, setBusy] = useState(false)
  const narrow = useNarrow()
  /** What extensions' fields are set to, by extension. */
  const [options, setOptions] = useState<Record<string, Json>>(start.options ?? {})
  // Those the machine picked has (an optional one may be off there).
  // (At a place, there's no machine yet to have any.)
  const fields = place ? [] : registry.newThreadFields.filter((f) => has(machine, `ext:${f.name}`))
  const fieldOptions = Object.fromEntries(fields.flatMap((f) => options[f.name] === undefined ? [] : [[f.name, options[f.name]!]]))
  const prompt = useRef<HTMLTextAreaElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const folderField = useRef<FolderFieldHandle>(null)
  // Advanced: open while what's under it isn't the default (`held`, below), else as it was left, or opened by a key
  // to one of its fields (`peeked`, for this time).
  const [leftOpen, setLeftOpen] = useLocalState('newThread.advanced', false, { shared: true })
  const [peeked, setPeeked] = useState(false)
  /** A field under Advanced its key went to while it was shut, to focus once it's drawn. */
  const going = useRef<FieldName | undefined>(undefined)
  /** Go to a field, as its key does: the folder with its list open; one under Advanced opening it. */
  const focus = (name: FieldName) => {
    if (name === 'folder') return folderField.current?.open()
    if (ADVANCED.includes(name) && !advanced) {
      going.current = name
      setPeeked(true)
      return
    }
    body.current?.querySelector<HTMLElement>(`[data-field="${name}"] :is(input:not([type=file]), select, textarea, [role=combobox], [role=radio][aria-checked=true], [aria-pressed=true]):not(:disabled)`)?.focus()
  }
  useLayoutEffect(() => {
    const name = going.current
    going.current = undefined
    if (name) focus(name)
  })
  // It opens where it's still to be decided: with a folder already (the thread shown's, the project the sidebar's +
  // was for, or a project picked for it), what to work on there; else the machine (where there's a choice), then the
  // folder. Under a finger none takes it (no keyboard over the dialog).
  const [first] = useState<FieldName | null>(() => !autoFocusOnOpen() ? null : start.cwd || project ? 'prompt' : machines.length > 1 ? 'machine' : 'folder')

  /** The machine and folder the profile was last set for. */
  const pickedIn = useRef<string | undefined>(undefined)
  const how = useStartHow({
    machine: place ? machines.find((m) => m.id === 'local') : machine, cwd: place && here ? here.cwd : cwd, place, how: picks, setHow: setPicks, source: 'new thread', onError: (message) => setError({ message }),
    // On the machine it started on, the model and thinking it started with, where that machine has them.
    onModels(c, id) {
      const from = id === start.machine && [...c.models, ...(c.agents ?? []).flatMap((a) => a.models)].find((m) => m.value === start.model)
      if (from) setPicks((was) => ({ ...was, model: from.value, ...start.thinking && from.thinking.includes(start.thinking) ? { thinking: start.thinking } : {} }))
    },
    onProfiles(found, said, agentProfiles) {
      if (!machine) return
      // Once per folder (not as a default's picked meanwhile): the profile it started with, while the folder is the
      // one it started in (any, when it named none); as the default, when that's the one.
      const where = `${machine.id}\n${cwd.trim()}`
      if (pickedIn.current === where) return
      pickedIn.current = where
      const keep = start.profile && start.profile !== said?.profile && (start.cwd === undefined || cwd.trim() === start.cwd) && found.some((p) => p.name === start.profile)
      // Else what's picked already, while there's one of that name here (another kind's, made as it starts).
      setPicks((was) => ({ ...was, profile: keep ? start.profile!
        : was.profile === null || was.profile === NO_PROFILE || found.some((p) => p.name === was.profile) || agentProfiles.includes(was.profile) ? was.profile : null }))
    },
  })
  const { models, modelsFailed, profiles: profileList, profilesFailed, fallback, shownProfile, picked, pickedKind, levels, defaultLabel } = how
  /** Something under Advanced isn't its default (a profile or thinking picked, an extension's field set): it stays open. */
  const held = picks.profile !== null || picks.thinking !== null || Object.keys(fieldOptions).length > 0
  const advanced = held || leftOpen || peeked

  // Clear an earlier start failure once the user changes machine, folder, or picks.
  useEffect(() => { setError(undefined) }, [machine?.id, place?.id, cwd, picks.profile, picks.model, picks.thinking])

  /** A machine, or a place (`PLACE` and its id). */
  const pickMachine = (id: string) => {
    if (id.startsWith(PLACE)) {
      setPlacePicked(id.slice(PLACE.length))
      setPicks((was) => ({ ...was, model: null, thinking: null }))
      return
    }
    setPlacePicked(null)
    // One that sleeps is woken as it's picked, to be up by the time it's written to.
    if (machines.find((m) => m.id === id)?.state === 'asleep') void dispatch('machine.wake', { id }, { machine: 'local', source: 'new thread' }).catch((e: Error) => { console.error(`Waking ${id} failed`, e); setError(e) })
    if (id === machine?.id && !place) return
    setMachineId(id)
    // Each machine has its own models; what was picked on another doesn't carry over.
    setPicks((was) => ({ ...was, model: null, thinking: null }))
    // Nor the folder: it's that machine's last (or its folder of the project).
    setCwd(undefined)
  }
  /** A project (null: any folder), on the machine it's on already where it has a folder there. */
  const pickProject = (id: string | null) => {
    setProjectPicked(id)
    machineFilter.clear()
    const next = choices.find((c) => c.id === id)
    if (next && machine && !next.seats.some((s) => s.machine.id === machine.id)) pickMachine(next.seats[0]!.machine.id)
    else if (machine) setMachineId(machine.id)
    if (!next) setCwd(undefined)
  }

  const create = async ({ allow = false } = {}) => {
    if (reads.blocked() || !machine || busy || how.blocked) return
    // What the box holds now: a keypress straight after typing can come before the typing's render.
    const text = (prompt.current?.value ?? draft).trim()
    setBusy(true)
    setError(undefined)
    try {
      if (allow && picked) await dispatch('profile.allow', { ...(cwd.trim() ? { cwd: cwd.trim() } : {}), name: picked.name }, { machine: machine.id, source: 'new thread' })
      // At a place, or on a machine that sleeps, the start is this computer's until it's a thread there.
      const at = place?.id ?? (resting(machine) ? machine.id : undefined)
      const folder = place && here ? here.cwd : cwd.trim()
      const title = start.title && machine.id === start.machine ? { title: start.title } : {}
      const form: Form = { text: prompt.current?.value ?? draft, machine: machine.id, project: project?.id ?? null, ...(place ? { place: place.id } : {}), ...(cwd.trim() ? { cwd: cwd.trim() } : {}), ...title, picks, options: fieldOptions }
      const { thread: created, refused, on } = await startOnce(dispatch, {
        key: NEW, to: place ? `${PLACE}${place.id}` : machine.id, on: at ? machines.find((m) => m.id === 'local')! : machine, form, source: 'new thread',
        params: {
          ...how.params,
          ...startParams({ ...(folder ? { cwd: folder } : {}), ...title, options: fieldOptions }, { prompt: text, attachments: files }),
          ...(at ? { place: at } : {}),
        },
      })
      if (isStart(created.id)) startedFrom(created.id, { draft: { machine: place ? 'local' : machine.id, ...(folder ? { cwd: folder } : {}), ...title, ...(place ? { place: place.id } : {}) }, how: picks })
      if (refused !== undefined) firstRefused({ machine: on, thread: created }, { prompt: text, attachments: files }, refused)
      setLast({ machine: machine.id, project: project?.id ?? null, ...(place ? { place: place.id } : {}) })
      setDraft('')
      setFiles([])
      onClose()
      select({ machine: on, thread: created.id })
    } catch (e) {
      setError(unkeptNote(NEW) ? { message: `${(e as Failure).message}${unkeptNote(NEW)}` } : e as Failure)
      how.refresh()
      setBusy(false)
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const digit = choiceDigit(event)
    const field = (Object.keys(KEYS) as FieldName[]).find((name) => KEYS[name] === digit)
    if (field) {
      event.preventDefault()
      focus(field)
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void create() }
  }

  return (
    // On a phone, Start at the bar's trailing edge, as iOS puts a sheet's confirming action, and no foot.
    // The prompt and its files are kept as a draft however it's closed; with files too large to, a phone's swipe asks
    // before going.
    <Dialog onClose={onClose} title="New thread" size="medium" flush className="new-thread" unsaved={reads.pending || !filesKept(NEW)}
      actions={narrow && <Button variant="primary" className="new-thread__start" disabled={!machine || busy || reads.pending || how.blocked} onClick={() => void create()}>Start</Button>}>
      <div ref={body} className="new-thread__body" onKeyDown={onKeyDown}>
        {!machine ? <p className="new-thread__note">No machine is connected.</p> : <>
          {choices.length > 0 && (
            <div className="new-thread__field" data-field="project">
              <span className="new-thread__label" onClick={() => focus('project')}>Project<kbd>{keyLabel(choiceKeys(KEYS.project))}</kbd>
                <FilterPill query={projectFilter.query} none={!projectFilter.rank(choices, (c) => c.name).length} /></span>
              <ProjectPills choices={choices} value={project?.id ?? null} onChange={pickProject} filter={projectFilter} />
              {seat && (
                <div className="new-thread__seat" data-field="machine">
                  {project!.seats.length > 1 || places.length > 0 ? <>
                    <MachinePick seats={project!.seats} places={places} value={place ? `${PLACE}${place.id}` : seat.machine.id} onChange={pickMachine} filter={machineFilter} />
                    <kbd>{keyLabel(choiceKeys(KEYS.machine))}</kbd>
                    <FilterPill query={machineFilter.query} none={!machineFilter.rank([...project!.seats.map((s) => s.machine.label), ...places.map(placeWords)], (label) => label).length} />
                  </> : <MachineName className="new-thread__machine" machine={seat.machine} />}
                  {cloneTargets.length === 1 && (
                    <Button variant="ghost" className="new-thread__clone" title={`Clone ${project!.name} to ${cloneTargets[0]!.label}`}
                      aria-label={`Clone to ${cloneTargets[0]!.label}`} onClick={() => setCloneTo(cloneTargets[0]!.id)}>
                      <PlusIcon size={11} aria-hidden />{cloneTargets[0]!.label}
                    </Button>
                  )}
                  {cloneTargets.length > 1 && (
                    <Menu.Root>
                      <Menu.Trigger className="superego-button superego-button--ghost new-thread__clone"><PlusIcon size={11} aria-hidden />Clone to…</Menu.Trigger>
                      <Menu.Popup className="machine-menu">
                        {cloneTargets.map((m) => (
                          <Menu.Item key={m.id} data-machine={m.id} onClick={() => setCloneTo(m.id)}>
                            <MachineDot machine={m} />{m.label}
                          </Menu.Item>
                        ))}
                      </Menu.Popup>
                    </Menu.Root>
                  )}
                  {place
                    ? <span className="new-thread__path new-thread__from superego-selectable" title={place.description?.note}>{place.description?.note}</span>
                    : <span className="new-thread__path superego-selectable" title={seat.path}><bdi>{seat.path}</bdi></span>}
                </div>
              )}
            </div>
          )}
          {!seat && <div className="new-thread__where">
            <Field name="machine" label="Machine">
              <Select aria-label="Machine" autoFocus={first === 'machine'} options={[...machines.map((m) => ({ value: m.id, label: m.label })), ...places.filter((p) => !p.unavailable).map((p) => ({ value: `${PLACE}${p.id}`, label: placeWords(p) }))]} value={place ? `${PLACE}${place.id}` : machine.id}
                onChange={(value) => { if (value) pickMachine(value) }} />
            </Field>
            <Field name="folder" label="Folder" className="new-thread__folder">
              <FolderField ref={folderField} value={cwd} onChange={setCwd} folders={folders} problem={archivedProblem?.message} autoFocus={first === 'folder'} machine={machine} browse />
            </Field>
          </div>}

          <div className="new-thread__field" data-field="prompt">
            <span className="new-thread__label" onClick={() => focus('prompt')}>Prompt<kbd>{keyLabel(choiceKeys(KEYS.prompt))}</kbd></span>
            <ComposerBox reads={reads} className="new-thread__composer" where={{ machine, cwd: cwd.trim() }} text={draft} setText={setDraft} files={files} setFiles={setFiles}
              inputRef={prompt} aria-label="Prompt" autoFocus={first === 'prompt'} placeholder="What should it work on? (optional)" disabled={busy}
              onError={(message) => setError({ message })}
              onKeyDown={(event) => {
                // ⏎ starts it, as the composer sends; with nothing to send, only ⌘⏎ (or Start) does.
                if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                  event.preventDefault()
                  if (event.currentTarget.value.trim() || files.length) void create()
                }
              }} />
          </div>

          <div className="new-thread__model">
            <Field name="model" label="Model">
              <ModelPicker label="Model" fit catalog={models} value={picks.model} nullLabel={defaultLabel}
                nullShown={how.unavailable && !picks.model ? 'Unavailable' : undefined}
                placeholder={how.modelsAsked ? 'Unavailable' : 'Loading…'}
                agents={pickedKind ? { only: pickedKind } : 'all'} {...machine.id === 'local' ? {} : { where: `on ${machine.label}` }} onChange={how.pickModel} {...modelsOf(how, Boolean(place))} />
            </Field>
            <StartSummary start={how} stacked className="new-thread__summary" />
          </div>

          <div className="new-thread__advanced" data-open={advanced ? '' : undefined}>
            <button type="button" className="new-thread__disclosure" aria-expanded={advanced} disabled={held}
              onClick={() => { setLeftOpen(!advanced); setPeeked(false) }}>
              <CaretRightIcon size={11} aria-hidden className="new-thread__caret" />Advanced
              {!advanced && ADVANCED.map((name) => <kbd key={name}>{keyLabel(choiceKeys(KEYS[name]))}</kbd>)}
            </button>
            {advanced && <div className="new-thread__advanced-body">
              <div className="new-thread__how">
                <Field name="profile" label="Profile">
                  {profileList
                    ? <ProfileSelect profiles={profileList} fallback={fallback} value={shownProfile} onChange={how.pickProfile} />
                    : <Select aria-label="Profile" options={[]} value={null} nullLabel={how.profilesAsked ? 'Unavailable' : 'Loading…'} disabled onChange={() => {}} />}
                </Field>
                <Field name="thinking" label="Thinking">
                  <Select aria-label="Thinking" options={levels.map((l) => ({ value: l, label: l }))} value={picks.thinking} disabled={!levels.length}
                    nullLabel={how.thinkingLabel} onChange={how.pickThinking} />
                </Field>
              </div>
              {fields.map(({ name, component: Extra, owner }) => (
                <Contained key={name} name={name} scope={styleScope(owner)}><Extra machine={machine} cwd={cwd.trim()} value={options[name]}
                  onChange={(value) => setOptions(({ [name]: _was, ...rest }) => value === undefined ? rest : { ...rest, [name]: value })} /></Contained>
              ))}
            </div>}
          </div>
          {place?.error && <p className="new-thread__problem">Couldn't ask what {place.info?.label ?? 'it'} starts with: {place.error.message}</p>}
          {placesFailed && <p className="new-thread__problem">Couldn't list the other places to start: {placesFailed.message}</p>}
          {profilesFailed && <p className="new-thread__problem">Couldn't list the profiles here: {profilesFailed.message}</p>}
          {modelsFailed && <p className="new-thread__problem">Couldn't list {machine.label}'s models: {modelsFailed.message}</p>}
          {how.resolveError && <p className="new-thread__problem">Couldn't check how this thread will start: {how.resolveError.message}</p>}
        </>}
        {picked && !picked.allowed && !error && (
          <p className="new-thread__note">The {picked.name} profile runs this project's own code. Starting will ask to allow it.</p>
        )}
        {!error && how.blocked && how.unavailable && (
          <div className="new-thread__error" role="alert">
            {how.unavailable.kind === 'no_model' && machine ? <NoModel machine={machine} before={onClose} />
              : how.unavailable.kind === 'model_unavailable' && machine ? <NoModel machine={machine} before={onClose} said={how.unavailable.message} />
              : <p>{how.unavailable.message}{how.unavailable.hint ? ` ${how.unavailable.hint}` : ''}</p>}
          </div>
        )}
        {error && (
          <div className="new-thread__error" role="alert">
            {error.kind === 'no_model' && machine ? <NoModel machine={machine} before={onClose} />
              : error.kind === 'model_unavailable' && machine ? <NoModel machine={machine} before={onClose} said={error.message} />
              : <p>{error.message}</p>}
            {error.kind === 'profile_not_allowed' && <Button disabled={reads.pending} onClick={() => void create({ allow: true })}>Allow and start</Button>}
          </div>
        )}
      </div>
      {/* Outside the body: its keys (⌘⏎, ⌃digits) aren't this dialog's. */}
      {cloneTo && project && seat && (
        <CloneProjectDialog projectId={project.id} sourceMachine={seat.machine.id} targetMachine={cloneTo} onClose={() => setCloneTo(undefined)}
          onCloned={({ machine: on }) => { setProjectPicked(project.id); pickMachine(on) }} />
      )}
      {!narrow && (
        <footer className="new-thread__foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!machine || busy || reads.pending || how.blocked} onClick={() => void create()}>Start <kbd>{keyLabel('mod+enter')}</kbd></Button>
        </footer>
      )}
    </Dialog>
  )
}
