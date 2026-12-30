// Where views are drawn: the layout resolved for the window or a thread (the views' defaults and the user's layout,
// narrow on a phone), the views in a place drawn, a view moved in or out of one, and the slots behaviour fills.
import { createContext, Fragment, useContext, useMemo, type ComponentType, type ReactNode } from 'react'
import type { Json, ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { useAllThreads, useMachines, useSelection } from './state.tsx'
import { useSettings } from './client.ts'
import { useNarrow } from './media.ts'
import { APP, LAYOUT } from '../shared/app-settings.ts'
import { isLayout, PLACES, resolveLayout, THREAD_PLACES, unplacedIn, withoutGone, type Layout, type Place, type Placed } from '../shared/layout.ts'
import { Inspected, viewInfo } from './inspect.tsx'
import { Contained } from './contained.tsx'
import type { BehaviourSlot, SlotProps, View, ViewProps } from './extension-api.ts'
import { paneKind } from './lookups.ts'
import { asAwake, atHand } from './machine-state.ts'
import { parentScopeOf, scopeOf, drawnIn, useRegistry, useRegistryVersion, type On, type Owned, type Registry, type Where, styleScope } from './registry.tsx'

/**
 * Draw every component in `slot` that its thread sees (`drawnIn`), with `props`; each in its `frame`, if given, by a key
 * of its own. With a profile's that reach its threads' children (`children`), those too where its thread was started by
 * one of that profile's (`ChildSlot`).
 */
export function Slot<S extends BehaviourSlot>(props: SlotDrawn<S>) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  const { thread } = props.props as { thread?: ThreadInfo }
  const list = registry.slots[props.name] as SlotEntry<S>[]
  // Only a child, and only where some profile's reach children: what draws every other slot needn't follow every thread.
  if (thread && (thread.parent || thread.parentAt) && list.some((e) => e.children)) return <ChildSlot {...props} list={list} />
  return <Drawn {...props} entries={drawnIn(list, whereOf(props.props))} />
}

type SlotEntry<S extends BehaviourSlot> = Owned<{ component: ComponentType<SlotProps[S]>; children?: true }>
type SlotDrawn<S extends BehaviourSlot> = { name: S; props: SlotProps[S]; frame?: (key: string, drawn: ReactNode) => ReactNode }
const whereOf = (props: object): On | undefined => {
  const { machine, thread } = props as { machine?: MachineEntry; thread?: ThreadInfo }
  return machine ? { machine: machine.id, ...(thread ? { thread } : {}) } : undefined
}

/** A child thread's slot: what it sees, and the components of its parent's profile that reach children (`childSees`). */
function ChildSlot<S extends BehaviourSlot>({ list, ...props }: SlotDrawn<S> & { list: SlotEntry<S>[] }) {
  const machines = useMachines()
  const threads = useAllThreads()
  const where = whereOf(props.props) as Where
  return <Drawn {...props} entries={childSees(list, where, parentScopeOf(where, machines, threads))} />
}

/**
 * What a child thread (`where`) sees of a slot's `list`: what it sees itself (`drawnIn`), and the components of its
 * parent's profile (`parent`, its scope) that reach children, unless the child goes without their extension (its
 * `without`: for the child they're another's, whether or not their own profile can do without them).
 */
export function childSees<T extends { children?: true }>(list: Owned<T>[], where: Where, parent: string | undefined): Owned<T>[] {
  const seen = new Set(drawnIn(list, where))
  return list.filter((e) => seen.has(e) || (e.children && atHand(where.thread) && parent !== undefined && e.owner.profile === parent && !where.thread.without?.includes(e.owner.extension)))
}

function Drawn<S extends BehaviourSlot>({ name, props, frame, entries }: SlotDrawn<S> & { entries: SlotEntry<S>[] }) {
  return <>{entries.map((entry, index) => {
    const { component: Component, owner } = entry
    const key = `${owner.profile ?? ''}/${owner.extension}-${index}`
    const drawn = <Contained key={key} name={owner.extension} scope={styleScope(owner)} inline={name === 'header.chips' || name === 'thread.badge' || name === 'project.badge' || name === 'editor.bar' || name === 'composer.footer'}><Component {...props} /></Contained>
    return <Inspected key={key} info={() => ({ kind: 'slot', id: name, title: name, owner })}>{frame ? <Fragment key={key}>{frame(key, drawn)}</Fragment> : drawn}</Inspected>
  })}</>
}

/**
 * The user's layout (`app.layout`), as stored; anything not shaped as one is none. What it says of the places that went
 * with the rail (`sidebar`, `rail`, `drawer`) is dropped, said once on the console.
 */
export function layoutOf(value: Json | undefined): Layout | undefined {
  if (!isLayout(value)) return undefined
  const { layout, dropped } = withoutGone(value)
  const said = dropped.join(', ')
  if (dropped.length && !droppedSaid.has(said)) {
    droppedSaid.add(said)
    console.info(`The layout's rail and sidebar places are gone: left out for ${said}`)
  }
  return layout
}
const droppedSaid = new Set<string>()

/**
 * The views `where` sees (a thread's places), one of each id, as its own scope declares it: its profile's (that profile
 * on that machine) over the app's, a data view only from its machine, none of an optional extension its thread goes
 * without. Without `where` (the window's places), the app's. An id is a view's name, one in the layout whatever the
 * scope; what it is, where it fits and goes by default are its declaration's here.
 */
export function scopedViews(registry: Registry, where?: Where): Registry['views'] {
  // A data view shows a thread only from that thread's machine: another's has nothing to say of it.
  const on = (view: Registry['views'][number]) => !where || !view.machines || view.machines.includes(where.machine)
  const byId = new Map<string, Registry['views'][number]>()
  for (const view of drawnIn(registry.views, where)) {
    if (!on(view)) continue
    const had = byId.get(view.id)
    if (!had || (!had.owner.profile && view.owner.profile)) byId.set(view.id, view)
  }
  return [...byId.values()]
}

/** Where every view `where` sees goes, place by place (see `scopedViews`): resolved from those, so each is there once. */
export const placedFor = (registry: Registry, layout: Layout | undefined, { narrow = false, where }: { narrow?: boolean; where?: Where | undefined } = {}): Placed =>
  resolveLayout(scopedViews(registry, where), layout, { narrow })

/**
 * Where every view goes now for `where` (the window's, without), place by place: the views' defaults and the user's
 * layout, narrow on a phone; `unplaced`, those nowhere that the user didn't hide.
 */
export function useLayout(where?: Where): { placed: Placed; unplaced: string[]; narrow: boolean } {
  const registry = useRegistry()
  const version = useRegistryVersion(registry)
  const stored = useSettings(APP, true)?.values[LAYOUT]
  const narrow = useNarrow()
  const key = JSON.stringify(stored ?? null)
  // What it's resolved for: the machine and profile (`scopeOf`), and the extensions the thread goes without.
  const scope = where ? `${scopeOf(where) ?? where.machine}\u0000${where.thread.without?.join() ?? ''}\u0000${atHand(where.thread)}` : ''
  const resolved = useMemo(() => {
    const layout = layoutOf(stored)
    return { placed: placedFor(registry, layout, { narrow, where }), unplaced: unplacedIn(scopedViews(registry, where), layout, { narrow }) }
  }, [version, key, narrow, scope])
  return { ...resolved, narrow }
}

/** The views in `place` for `where` (see `scopedViews`), in the layout's order; `placed` resolved for the same `where`. */
export function viewsIn(registry: Registry, placed: Placed, place: Place, where?: Where) {
  const views = new Map(scopedViews(registry, where).map((view) => [view.id, view]))
  return placed[place].flatMap((id) => views.get(id) ?? [])
}

/** The thread a view is drawn for: `PlacedViews` and a view's pane say, so its hooks read and change its own scope. */
const ViewScope = createContext<Where | undefined>(undefined)
export const ViewScopeProvider = ViewScope.Provider

/** Draw the views in a place: a thread's (`machine`, `thread`), or the window's; each in its `frame`, if given (its menu). */
export function PlacedViews({ place, machine, thread, frame }: {
  place: Place; machine?: MachineEntry; thread?: ThreadInfo; frame?: (view: Registry['views'][number], drawn: ReactNode) => ReactNode
}) {
  const registry = useRegistry()
  const where = machine && thread ? { machine: machine.id, thread } : undefined
  const { placed } = useLayout(where)
  // A view that needs a thread isn't drawn without one.
  return <>{viewsIn(registry, placed, place, where).filter((view) => view.context === 'window' || where).map((view) => (
    <Fragment key={`${view.owner.profile ?? ''}/${view.id}`}><PlacedView view={view} place={place} {...(machine && thread ? { machine, thread } : {})} frame={frame} /></Fragment>
  ))}</>
}

/** One view drawn in a place, as `PlacedViews` draws each: a thread's (`machine`, `thread`), or the window's; in its `frame`, if given. */
export function PlacedView({ view, place, machine, thread, frame }: {
  view: Registry['views'][number]; place: Place; machine?: MachineEntry; thread?: ThreadInfo; frame?: (view: Registry['views'][number], drawn: ReactNode) => ReactNode
}) {
  const where = machine && thread ? { machine: machine.id, thread } : undefined
  const Component = view.component as ComponentType<ViewProps>
  const drawn = <ViewScope.Provider value={where}><Contained name={view.owner.extension} scope={styleScope(view.owner)} inline={place === 'header' || place === 'titlebar'}><Component place={place} {...(machine && thread ? { machine, thread } : {})} /></Contained></ViewScope.Provider>
  return <Inspected info={() => viewInfo(view, place)}>{frame ? frame(view, drawn) : drawn}</Inspected>
}

/**
 * The scope a view's placement is read and changed in: the scope its place is drawn in. A thread's places (`beside`,
 * `pane`, `header`) are that thread's (`where`); the window's places are the window's, whatever thread asks.
 */
export const placeScope = (place: Place, where: Where | undefined): Where | undefined => THREAD_PLACES.includes(place) ? where : undefined

/**
 * Where every view is now, each place as it's drawn: a thread's places for `where`, else for the thread the asking
 * view is drawn for, else the selected thread's (the window's column beside is its); the window's places for the window.
 * `where` is that thread, to change them in (`layout.place`'s `machine` and `thread`).
 */
export function usePlaced(where?: Where): { placed: Placed; narrow: boolean; where: Where | undefined } {
  const drawnFor = useContext(ViewScope)
  const { selection, machine, thread } = useSelection()
  const scope = where ?? drawnFor ?? (selection && machine && thread ? { machine: machine.id, thread } : undefined)
  const inThread = useLayout(scope)
  const inWindow = useLayout()
  const placed = useMemo(() => Object.fromEntries(PLACES.map((p) => [p, (THREAD_PLACES.includes(p) ? inThread : inWindow).placed[p]])) as Placed, [inThread.placed, inWindow.placed])
  return { placed, narrow: inWindow.narrow, where: scope }
}

/** `layout.place`'s params for the thread `where` (see `usePlaced`): its place is changed as it's drawn there. */
export const placingIn = (where: Where | undefined) => where ? { machine: where.machine, thread: where.thread.id } : {}

/**
 * Whether `view` is in `place` now, and a way to put it there or take it out (toggled, unless `on` is given): as the
 * place is drawn (see `usePlaced`: for `where`, the thread the view is drawn for, or the selected one). The layout
 * keeps it by id: put in a thread's place, it's there in every thread that has the view.
 */
export function usePlacement(view: string, place: Place, where?: Where): [boolean, (on?: boolean) => void] {
  const registry = useRegistry()
  const { placed, narrow, where: scope } = usePlaced(where)
  // The layer it's seen in: on a phone, the narrow one.
  const toggle = (on?: boolean) => void registry.router.dispatch('layout.place', {
    view, place, ...(on === undefined ? {} : { on }), ...(narrow ? { narrow } : {}), ...placingIn(scope),
  }, { source: 'layout' }).catch((error) => console.error(error))
  return [placed[place].includes(view), toggle]
}

export type PaneOffer = { kind: string; title: string; icon?: View['icon'] }
/** A view not placed anywhere, offered from the pane menu's More views: opened as a pane, or, one that isn't a pane, shown beside the thread. */
export type MoreOffer = PaneOffer & { opens: 'pane' | 'beside' }

/** The panes a thread's menu offers: the views the layout puts in `pane` that it has a kind of, in order; each with an icon, the view's or else its kind's. */
export function paneMenu(registry: Registry, placed: Placed, where: Where): PaneOffer[] {
  return viewsIn(registry, placed, 'pane', where).flatMap(({ id, title, icon }) => {
    const kind = paneKind(registry, id, where)
    if (!kind) return []
    const shown = icon ?? kind.icon
    return [{ kind: id, title, ...(shown ? { icon: shown } : {}) }]
  })
}

/** What a thread's More views offers: of the `unplaced` views, those that can be a pane or go beside the thread. */
export function moreViews(registry: Registry, unplaced: readonly string[], where: Where): MoreOffer[] {
  return scopedViews(registry, where).filter((view) => unplaced.includes(view.id)).flatMap(({ id, title, icon, fits }): MoreOffer[] => {
    const kind = paneKind(registry, id, where)
    const opens = kind ? 'pane' : fits.includes('beside') ? 'beside' : undefined
    const shown = icon ?? kind?.icon
    return opens ? [{ kind: id, title, opens, ...(shown ? { icon: shown } : {}) }] : []
  })
}

/**
 * The pane menu of a thread, wherever it's offered (the title bar, ⌘⇧P, the mat, a phone's sheet), and the thread as it's
 * worked out for: its machine at rest, what it has awake (`asAwake`). Picking one wakes it (`pane.open`, actions.tsx).
 * `more`: the views placed nowhere, for the menus' More views.
 */
export function usePaneMenu(machine: MachineEntry | undefined, thread: ThreadInfo): { kinds: PaneOffer[]; more: MoreOffer[]; thread: ThreadInfo } {
  const registry = useRegistry()
  const awake = asAwake(machine, thread)
  const where = { machine: machine?.id ?? '', thread: awake }
  const { placed, unplaced } = useLayout(where)
  return { kinds: paneMenu(registry, placed, where), more: moreViews(registry, unplaced, where), thread: awake }
}
