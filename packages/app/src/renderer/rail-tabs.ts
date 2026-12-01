// The rail's buttons, wide: one column of the rail's own views (Ego's) and the sidebars' buttons, in the user's order
// (the app setting `app.rail`, ids of either kind; apart from the layout, so a layout.json edited or reset is left as
// written): dragged into place, a button new to the rail added at its end as it first appears. ⌘1–⌘9 go to them by where they stand: a number goes where clicking goes and stays there
// (pressed again, its tab stays in front; ⌘/ shows and hides the sidebar). Settings has ⌘, and no number.

/** App setting: the rail's buttons, in order. */
export const RAIL_ORDER = 'app.rail'

/** How many tabs have a number. */
export const RAIL_TABS = 9

/** The action that shows the rail's `n`th tab (from 1), bound to ⌘`n` unless the user changed it. */
export const tabAction = (n: number) => `app.tab${n}`

export type RailTab = { id: string; open(): void }

/** A button in the rail: a rail view's (`rail`), or a sidebar's. */
export type RailItem<V> = { view: V; kind: 'rail' | 'sidebar' }

/**
 * The rail's buttons top to bottom: those `order` lists first, as it lists them; the rest after, the rail's own views
 * then the sidebars, as the layout puts them.
 */
export function railItems<V extends { id: string }>(rail: readonly V[], sidebars: readonly V[], order: readonly string[] = []): RailItem<V>[] {
  const items = [...rail.map((view) => ({ view, kind: 'rail' as const })), ...sidebars.map((view) => ({ view, kind: 'sidebar' as const }))]
  const rank = (item: RailItem<V>) => { const at = order.indexOf(item.view.id); return at < 0 ? order.length : at }
  return items.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map(({ item }) => item)
}

/** `order` with each id of `shown` it doesn't list added at its end, in `shown`'s order; undefined when it lists them all. */
export function withNewAtEnd(order: readonly string[] | undefined, shown: readonly string[]): string[] | undefined {
  const known = new Set(order)
  const added = shown.filter((id) => !known.has(id))
  return added.length ? [...order ?? [], ...added] : undefined
}

/** `order` with `id` moved to just before `before` (unset: to the end). */
export function moveBefore(order: readonly string[], id: string, before?: string): string[] {
  const rest = order.filter((each) => each !== id)
  const at = before === undefined ? -1 : rest.indexOf(before)
  return at < 0 ? [...rest, id] : [...rest.slice(0, at), id, ...rest.slice(at)]
}

/**
 * The tabs the numbers go to: the rail's buttons as they stand, the first nine. A sidebar's shows it; a rail view's
 * runs its `action` (none while it isn't offered: a button that draws nothing has nothing to offer, nor a number);
 * one with no action is pressed, as a click would.
 */
export function railTabs<V extends { id: string; action?: string }>(items: readonly RailItem<V>[], how: {
  offered(action: string): boolean
  run(action: string): void
  show(sidebar: V): void
  press(view: V): void
}): RailTab[] {
  return items.flatMap(({ view, kind }): RailTab[] => kind === 'sidebar' ? [{ id: view.id, open: () => how.show(view) }]
    : view.action ? (how.offered(view.action) ? [{ id: view.id, open: () => how.run(view.action!) }] : [])
      : [{ id: view.id, open: () => how.press(view) }]).slice(0, RAIL_TABS)
}
