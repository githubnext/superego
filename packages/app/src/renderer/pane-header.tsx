// A pane's header: what a pane kind shows beside its title in the tab at the top of its column (a count, a path,
// Refresh, an editor's modes), rather than a bar of its own under it. Drawn outside a pane (beside the thread, in a
// space), the same things are a bar at the top of what's drawn.
//
// Short of room, a pane's header gives way as the title bar does (overflow.tsx): its title keeps PANE_TITLE_KEPT, its
// notes give their room first, then its items (`PaneAction`, `PaneItem`, `PaneTabs`) go to the ··· in their order
// (`priority`, the lowest first; of the same, the last in the header first), one that may shrinking to its icon first;
// then its @ and maximize; then the title. Close stays. A pane's own toolbar under its tab (`PaneToolbar`) gives way the
// same way.
import { createContext, useContext, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { KeyboardIcon, Menu, SegmentedControl, Tooltip, usePortalAttributes, type Icon, type SegmentedOption } from '@superegotools/ui'
import { useShortcut } from './keys.ts'
import { Overflow, OverflowMenu, OverflowProvider, OverflowRow, useOverflowItem } from './overflow.tsx'

/**
 * In a pane: where its header things go (`at`, the tab's tools; none until the tab's drawn), and the title its tab shows.
 * Outside one: none.
 */
export const HeaderSlot = createContext<{ at: HTMLElement | null; title: string } | null>(null)

/** Shown in the pane's header, beside its title, rather than in its body; outside a pane, as a bar at the top. */
export function PaneHeader({ children, keyboard }: {
  children?: ReactNode
  /** The pane's content has the keyboard, not the app. Mark its tab while that's true. */
  keyboard?: boolean
}) {
  const head = useContext(HeaderSlot)
  // Portalled out of the pane's tree: still marked as what drew it is (a profile's), so its styles reach.
  const marked = usePortalAttributes()
  // Outside a pane, a bar of its own: its items as they are (it gives way to none of the window's bars).
  if (!head && children == null) return null
  if (!head) return <OverflowProvider value={null}><div className="pane-bar">{children}</div></OverflowProvider>
  if (!head.at) return null
  const items = (
    <>
      {keyboard && <span className="pane-header__keyboard" role="img" aria-label="Keyboard focus"><KeyboardIcon size={17} weight="bold" /></span>}
      {children}
    </>
  )
  return createPortal(Object.keys(marked).length ? <span className="profile-scope" {...marked}>{items}</span> : items, head.at)
}

/** The title the pane's tab shows, when this is drawn in a pane (its header beside it); outside one, none. */
export const usePaneTitle = () => useContext(HeaderSlot)?.title

/**
 * In a `PaneHeader`: a note that takes the room left, cut short to fit (a count, a path). `code`: in the monospace face;
 * `href`: a link, opened outside the app.
 */
export function PaneNote({ children, title, code, href }: { children: ReactNode; title?: string; code?: boolean; href?: string }) {
  // Short of room, its room goes first (data-keep: it keeps none of it); its words in a box of their own, gone once
  // there's too little of it to read (app.css).
  const text = <span className="pane-header__note-text">{children}</span>
  if (href) return <a className="pane-header__note pane-header__url" data-keep="0" title={title} href={href} target="_blank" rel="noreferrer">{text}</a>
  return code ? <code className="pane-header__note" data-keep="0" title={title}>{text}</code> : <span className="pane-header__note" data-keep="0" title={title}>{text}</span>
}

/** A small button in a pane's body (Reconnect). Not for a header, where it'd never give way short of room: a `PaneAction`. */
export const PaneButton = (props: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'type'>) => <button type="button" className="pane-header__button" {...props} />

/**
 * Where a pane's header item goes in its order, short of room: the lowest first. An item's default is `item`; a pane's
 * @ (Add to message) and maximize go last, after every item; its close stays.
 */
export const PANE_PRIORITY = { item: 50, mention: 90, maximize: 95 } as const

/** How an item of a pane's header gives way, short of room, and how it shows in the ··· once it's gone. */
export type PaneItemProps = {
  /** What it is: its row's words in the ··· (and a button's tooltip). */
  label: string
  /** Its row's glyph (a Phosphor icon: `ArrowClockwiseIcon`). */
  icon?: Icon | undefined
  /** An action's id: its keys show on its row (and a button's tooltip). */
  shortcut?: string | undefined
  /** Lower goes to the ··· first (default `PANE_PRIORITY.item`, 50); of the same, the last in the header first. */
  priority?: number | undefined
}

/**
 * In a `PaneHeader` (or a `PaneToolbar`): anything (a menu's trigger, an icon button, a group of them) as one item that
 * gives way. Gone, its row clicks its first control where it stands, hidden at the header's end (so its menu opens
 * from the ···), unless `onSelect` says what choosing it does, or `menu` gives rows of its own in its place
 * (`Menu.Item`s, a `Menu.RadioGroup`). Outside a pane, drawn as it is.
 */
export function PaneItem({ label, icon, shortcut, priority = PANE_PRIORITY.item, onSelect, menu, className = '', children }: PaneItemProps & {
  onSelect?: (() => void) | undefined; menu?: ReactNode; className?: string; children: ReactNode
}) {
  const keys = useShortcut(shortcut ?? '')
  const ref = useOverflowItem(useId(), {
    priority, row: <OverflowRow icon={icon}>{label}</OverflowRow>, hint: keys,
    ...(onSelect ? { select: onSelect } : {}), ...(menu !== undefined ? { menu } : {}),
  })
  return <span ref={ref} className={`pane-item ${className}`}>{children}</span>
}

/**
 * In a `PaneHeader` (or a `PaneToolbar`): a button that gives way (Refresh, Open on GitHub), its label in words.
 * `shrink`: short of room, it shrinks to its `icon` before it goes (`true`: just before; a number: at that priority, so
 * buttons can shrink before any goes); `iconOnly`: it's always its icon (its label its tooltip). Gone, it's a row of
 * the ···: its icon, label and shortcut.
 */
export function PaneAction({ label, icon: Glyph, shortcut, keys: own, priority = PANE_PRIORITY.item, shrink = false, iconOnly = false, onClick, disabled, pressed, className = '' }: PaneItemProps & {
  onClick(): void
  /** Its keys as shown (`keyLabel('mod+s')`), when they're not an action's (`shortcut`): a key the pane takes itself. */
  keys?: string
  /** Short of room, shrink to its icon before it goes (needs `icon`): just before (`true`), or at this priority. */
  shrink?: boolean | number
  /** Its icon alone, always (needs `icon`). */
  iconOnly?: boolean
  disabled?: boolean
  /** A toggle: whether it's on. */
  pressed?: boolean
  className?: string
}) {
  const keys = useShortcut(shortcut ?? '') ?? own
  const glyph = Glyph && (shrink !== false || iconOnly)
  const ref = useOverflowItem(useId(), {
    priority, row: <OverflowRow icon={Glyph}>{label}</OverflowRow>, hint: keys,
    ...(glyph && shrink !== false && !iconOnly ? { compactAt: shrink === true ? priority : Math.min(shrink, priority) } : {}),
  })
  const button = (
    <button ref={ref} type="button" className={`pane-header__button pane-action ${glyph ? 'has-icon' : ''} ${iconOnly && Glyph ? 'is-icon' : ''} ${className}`}
      aria-label={label} disabled={disabled} aria-pressed={pressed} onClick={onClick}>
      {glyph && <Glyph size={13} aria-hidden />}
      {!(iconOnly && Glyph) && <span className="overflow-part">{label}</span>}
    </button>
  )
  // Its label as a tooltip once it can be its icon alone, its shortcut as keycaps; never words repeating words shown.
  return glyph || keys ? <Tooltip content={label} keys={keys} side="bottom">{button}</Tooltip> : button
}

/**
 * In a `PaneHeader`: a segmented control (Overview | Files) that gives way as one item; gone, its choices are radio
 * rows of the ···. Its default priority keeps it after the header's buttons (60).
 */
export function PaneTabs<T extends string>({ label, options, value, onChange, priority = 60, className = '' }: {
  /** What it chooses (Show): its name, and its group's in the ···. */
  label: string
  /** Its choices; what's chosen is `value`, of which they're typed (`'log' | 'stats'`). */
  options: SegmentedOption<NoInfer<T>>[]; value: T; onChange(value: NoInfer<T>): void
  priority?: number; className?: string
}) {
  const menu = (
    <>
      <Menu.GroupLabel>{label}</Menu.GroupLabel>
      <Menu.RadioGroup value={value} onValueChange={(next: T) => { if (next !== value) onChange(next) }}>
        {options.map((o) => <Menu.RadioItem key={o.value} value={o.value} disabled={o.disabled ?? false} closeOnClick>{o.label}</Menu.RadioItem>)}
      </Menu.RadioGroup>
    </>
  )
  return (
    <PaneItem label={label} priority={priority} menu={menu} className="pane-tabs">
      <SegmentedControl label={label} className={className} options={options} value={value} onChange={onChange} />
    </PaneItem>
  )
}

/**
 * A bar of a pane's own under its tab (the Browser pane's, with its address): its items (`PaneAction`, `PaneItem`) give
 * way as its header's do, to a ··· at its end. What keeps its room until they've all gone says how much with `data-keep`
 * (px of its natural width; `0`: none, a note that takes the room left): `<span data-keep="160">…address…</span>`.
 */
export function PaneToolbar({ className = '', label = 'More', children }: { className?: string; label?: string; children: ReactNode }) {
  const [overflow] = useState(() => new Overflow({ name: 'A pane\'s toolbar' }))
  return (
    <OverflowProvider value={overflow}>
      <div ref={overflow.setBar} className={`pane-toolbar overflow-bar ${className}`}>
        {children}
        <OverflowMenu className="pane-toolbar__more" buttonClassName="pane-toolbar__more-button" label={label} size={16} />
      </div>
    </OverflowProvider>
  )
}

/**
 * A file's path as its header says it: in a pane whose tab is titled with the file's name, only the folder it's in (none
 * in the thread's own folder); else all of it, as `filePath` shows it.
 */
export function headerPath(shown: string, paneTitle: string | undefined) {
  const name = shown.slice(shown.lastIndexOf('/') + 1)
  return paneTitle === name ? shown.slice(0, shown.length - name.length) : shown
}
