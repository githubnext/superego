// Where views go. Extensions declare views (`superego.view`): what each is, the context it needs and the places it fits,
// and where it goes by default. The shell has places and knows no extension. The app setting `app.layout` holds what
// the user changed, as `app.keys` does for shortcuts: resolving puts every view in its places, defaults first, then
// the user's changes, and on a phone (or a narrow window) the narrow ones.
import type { Json } from '@superegotools/protocol'

/**
 * A kind of place in the window. The sidebar is the core's own (its projects, Superego and Settings), not a place:
 * - `titlebar`: at the title bar's start, after back and forward
 * - `beside`: a column beside the thread
 * - `pane`: in the thread's pane menu, opened as a pane beside it
 * - `header`: right of the thread's title: a button, a badge
 */
export type Place = 'titlebar' | 'beside' | 'pane' | 'header'
export const PLACES: Place[] = ['titlebar', 'beside', 'pane', 'header']
/** The places a phone draws (the column beside the thread in its sheet): no title bar. */
export const NARROW_PLACES: Place[] = ['beside', 'pane', 'header']
/** The places that show a thread: a view drawn there gets it. */
export const THREAD_PLACES: Place[] = ['beside', 'pane', 'header']
/**
 * The places that went with the rail and the extensions' sidebars: a layout naming them (an old layout.json) has them
 * dropped as it's read (`withoutGone`), and a view that fits only those is refused.
 */
export const GONE_PLACES: readonly string[] = ['sidebar', 'rail', 'drawer']

/** Where a view goes: a place, several, or none (`false`, `null`: not placed; as a view's default, offered in the pane menu's More views). */
export type Placement = Place | Place[] | false | null

/** The app setting `LAYOUT` (shared/app-settings.ts): only what differs from the views' own defaults, by view id. Unknown ids are ignored. */
export type Layout = {
  /** Where each view goes; `null` hides it. */
  place?: Record<string, Place | Place[] | null>
  /** Order within a place: the ids listed come first, in that order; the rest after, as the views' `order` says. */
  order?: Partial<Record<Place, string[]>>
  /** On a phone or narrow window, changes on top: unset, what's above applies. */
  narrow?: Omit<Layout, 'narrow'>
}

/** What resolving needs of a view: its id, where it fits, and its defaults. */
export type Placeable = {
  id: string
  fits: Place[]
  /** Where it goes unless the layout says otherwise. */
  default?: Placement
  /** On a phone or narrow window, where it goes by default instead. Unset: as wide. */
  narrow?: Placement
  /** Order within a place, where nothing says otherwise (100 when unset; then as registered). */
  order?: number
}

/** Every place's views, in order. */
export type Placed = Record<Place, string[]>

const list = (placement: Placement | undefined): Place[] => !placement ? [] : Array.isArray(placement) ? placement : [placement]

/**
 * Where `view` goes, and whether the user said so. What the user says beats what the view says, and on a phone the
 * phone's beats the wide:
 * 1. on a phone, the user's narrow layer (when `layers`);
 * 2. the user's wide layout: hidden is hidden everywhere; places are kept on a phone if it draws any of them;
 * 3. on a phone, the view's own `narrow`;
 * 4. the view's `default`.
 */
function placesOf(view: Placeable, layout: Layout | undefined, narrow: boolean, layers = true): { places: Place[]; chosen: boolean } {
  const user = layout?.place ?? {}
  const small = narrow && layers ? layout?.narrow?.place ?? {} : {}
  if (view.id in small) return { places: list(small[view.id]), chosen: true }
  if (view.id in user) {
    const places = list(user[view.id])
    // Put where a phone has no room (the title bar), it goes where the view goes on a phone instead.
    if (!narrow || !places.length || view.narrow === undefined || places.some((p) => NARROW_PLACES.includes(p))) return { places, chosen: true }
  }
  if (narrow && view.narrow !== undefined) return { places: list(view.narrow), chosen: false }
  return { places: list(view.default), chosen: false }
}

/** `views` with one of each id: the first declared (an id declared in several scopes, a profile on two machines, is one view to place). */
const once = <V extends Placeable>(views: readonly V[]): V[] => {
  const seen = new Set<string>()
  return views.filter((view) => !seen.has(view.id) && Boolean(seen.add(view.id)))
}

/**
 * Where each view goes, place by place, in order: the views' defaults, then the user's layout; narrow: its own on top.
 * An id is placed once, however many declare it: as the first declared says.
 */
export function resolveLayout(views: readonly Placeable[], layout: Layout | undefined, { narrow = false }: { narrow?: boolean } = {}): Placed {
  const resolved = once(views).map((view) => {
    const { places, chosen } = placesOf(view, layout, narrow)
    return { view, chosen, places: [...new Set(places)].filter((place) => view.fits.includes(place)) }
  })
  const order = { ...layout?.order, ...(narrow ? layout?.narrow?.order : {}) }
  const placed = Object.fromEntries(PLACES.map((place) => [place, [] as string[]])) as Placed
  for (const place of PLACES) {
    const listed = order[place] ?? []
    const rank = (id: string) => { const at = listed.indexOf(id); return at < 0 ? listed.length : at }
    placed[place] = resolved.map((r, index) => ({ ...r, index })).filter((r) => r.places.includes(place))
      .sort((a, b) => rank(a.view.id) - rank(b.view.id) || (a.view.order ?? 100) - (b.view.order ?? 100) || a.index - b.index)
      .map((r) => r.view.id)
  }
  return placed
}

/**
 * The views that are nowhere, and not because the user said so: offered by their extension, not placed by default. One
 * the layout hides (`null`) isn't among them.
 */
export const unplacedIn = (views: readonly Placeable[], layout: Layout | undefined, { narrow = false }: { narrow?: boolean } = {}): string[] =>
  once(views).filter((view) => { const { places, chosen } = placesOf(view, layout, narrow); return !chosen && !places.length }).map((view) => view.id)

/** The places `view` is in now. */
export const placesNow = (views: readonly Placeable[], layout: Layout | undefined, view: string, { narrow = false }: { narrow?: boolean } = {}): Place[] =>
  Object.entries(resolveLayout(views, layout, { narrow })).filter(([, ids]) => ids.includes(view)).map(([p]) => p as Place)

type Layer = Omit<Layout, 'narrow'>

/** `layout` with `layer` as its wide (or narrow) layer, empty parts left out. */
function withLayer(layout: Layout | undefined, layer: Layer, narrow: boolean): Layout {
  const place = layer.place && Object.keys(layer.place).length ? layer.place : undefined
  const order = layer.order ? Object.fromEntries(Object.entries(layer.order).filter(([, ids]) => ids?.length)) : undefined
  const tidy: Layer = { ...(place ? { place } : {}), ...(order && Object.keys(order).length ? { order } : {}) }
  const { narrow: small, ...wide } = layout ?? {}
  if (!narrow) return { ...tidy, ...(small ? { narrow: small } : {}) }
  return { ...wide, ...(Object.keys(tidy).length ? { narrow: tidy } : {}) }
}

/**
 * The layout with `view` put in `place` (`on`) or taken out of it (unset: toggled); with `from`, taken out of that place
 * in the same change (moved). `narrow` changes the phone's layer, on top of the wide one; else the wide one (the narrow
 * one's own changes stay). Only what differs from where the view would go anyway is kept. As `layout.place` does.
 */
export function placeView(views: readonly Placeable[], layout: Layout | undefined, view: string, place: Place,
  { on, from, narrow = false }: { on?: boolean; from?: Place; narrow?: boolean } = {}): Layout {
  const found = once(views).find((v) => v.id === view)
  if (!found) return layout ?? {}
  if (from && from !== place) return placeView(views, placeView(views, layout, view, place, { on: true, narrow }), view, from, { on: false, narrow })
  const now = placesNow(views, layout, view, { narrow })
  const want = on ?? !now.includes(place)
  const next = want ? [...new Set([...now, place])] : now.filter((p) => p !== place)
  const layer: Layer = (narrow ? layout?.narrow : layout) ?? {}
  const { [view]: _old, ...others } = layer.place ?? {}
  // Where it goes with this layer saying nothing of it: the default wide, the wide layout's on a phone.
  const base = (narrow ? placesOf(found, layout, true, false).places : list(found.default)).filter((p) => found.fits.includes(p))
  const same = next.length === base.length && next.every((p) => base.includes(p))
  // Back where it goes anyway, nothing is kept.
  const kept = same ? others : { ...others, [view]: next.length === 0 ? null : next.length === 1 ? next[0]! : next }
  return withLayer(layout, { ...layer, place: kept }, narrow)
}

/** Whether `value` is shaped as a layout (ids and places aren't checked: unknown ones are ignored). */
export function isLayout(value: Json | undefined, nested = false): value is Layout & Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { place, order, narrow, ...rest } = value as Record<string, Json>
  if (Object.keys(rest).length) return false
  const strings = (v: Json) => typeof v === 'string' || Array.isArray(v) && v.every((s) => typeof s === 'string')
  if (place !== undefined && (!place || typeof place !== 'object' || Array.isArray(place) || !Object.values(place).every((p) => p === null || strings(p)))) return false
  if (order !== undefined && (!order || typeof order !== 'object' || Array.isArray(order) || !Object.values(order).every((ids) => Array.isArray(ids) && strings(ids)))) return false
  if (narrow !== undefined && (nested || !isLayout(narrow, true))) return false
  return true
}

/** A view as the layout's checks need it: enough to list it, and to check a layout naming it. */
export type LayoutView = { id: string; title: string; fits: Place[]; default?: Placement; narrow?: Placement }

/** Whether a line is a comment: layout.json's are whole lines starting with `//`. */
export const isComment = (line: string) => line.trim().startsWith('//')

/**
 * `layout` without the places that went with the rail (`GONE_PLACES`): a view put there is left where it goes by
 * default; an order of one is dropped. What it dropped, by view id or place, is in `dropped`.
 */
export function withoutGone(layout: Layout): { layout: Layout; dropped: string[] } {
  const dropped: string[] = []
  const layer = (l: Omit<Layout, 'narrow'>): Omit<Layout, 'narrow'> => {
    const place = Object.fromEntries(Object.entries(l.place ?? {}).flatMap(([id, placed]): [string, Place | Place[] | null][] => {
      if (placed === null) return [[id, null]]
      const all = Array.isArray(placed) ? placed : [placed]
      const kept = all.filter((p) => !GONE_PLACES.includes(p))
      if (kept.length === all.length) return [[id, placed]]
      dropped.push(id)
      return kept.length ? [[id, kept.length === 1 ? kept[0]! : kept]] : []
    }))
    const order = Object.fromEntries(Object.entries(l.order ?? {}).filter(([p]) => !GONE_PLACES.includes(p) || void dropped.push(p)))
    return { ...(Object.keys(place).length ? { place } : {}), ...(Object.keys(order).length ? { order } : {}) }
  }
  const { narrow, ...wide } = layout
  const small = narrow && layer(narrow)
  const out: Layout = { ...layer(wide), ...(small && Object.keys(small).length ? { narrow: small } : {}) }
  return { layout: out, dropped: [...new Set(dropped)] }
}

/**
 * The layout `text` holds (its comment lines left out), or what's wrong with it. The places that went with the rail
 * (`GONE_PLACES`) are dropped from it, not a problem (`withoutGone`). With `views`, the places it puts the
 * views it knows are checked against where they fit, and the ids it names that aren't among them are noted
 * (`missing`): applied all the same, as an extension switched off or a machine away comes back.
 */
export function parseLayout(text: string, views?: readonly LayoutView[]): { layout: Layout; missing?: string[] } | { problem: string } {
  const json = text.split('\n').map((line) => isComment(line) ? '' : line).join('\n')
  if (!json.trim()) return { layout: {} }
  let value: Json
  try { value = JSON.parse(json) } catch (error) { return { problem: `Not JSON: ${(error as Error).message}` } }
  if (!isLayout(value)) return { problem: 'Not a layout: an object of "place", "order" and "narrow", with view ids and place names' }
  const layout = withoutGone(value).layout
  const problems: string[] = []
  const missing = new Set<string>()
  const byId = new Map(views?.map((v) => [v.id, v]))
  const known = (id: string) => !views || byId.has(id) || void missing.add(id)
  const knownPlace = (place: string) => (PLACES as string[]).includes(place) || void problems.push(`no place "${place}"`)
  for (const layer of [layout, layout.narrow ?? {}]) {
    for (const [id, placed] of Object.entries(layer.place ?? {})) {
      const places = placed === null ? [] : Array.isArray(placed) ? placed : [placed]
      const view = known(id) ? byId.get(id) : undefined
      for (const place of places) if (knownPlace(place) && view && !view.fits.includes(place)) problems.push(`${id} doesn't fit "${place}" (only ${view.fits.join(', ')})`)
    }
    for (const [place, ids] of Object.entries(layer.order ?? {})) {
      knownPlace(place)
      for (const id of ids ?? []) known(id)
    }
  }
  if (problems.length) return { problem: [...new Set(problems)].join('; ') }
  return { layout, ...(missing.size ? { missing: [...missing] } : {}) }
}
