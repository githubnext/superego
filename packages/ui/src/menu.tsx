// Menus (Base UI): portalled and positioned, so a menu opened from a scrolling sidebar is never cut off; arrow keys,
// type-ahead, Escape and focus return work as in any native menu. Styled through Base UI's data attributes. As a native
// menu, it opens as the pointer goes down on its trigger (not on the click after), so a press, drag to an item and release
// picks it; a submenu opens once the pointer rests on its item (100ms), and stays open while the pointer heads for it
// across the items between (Base UI's safe polygon). Keep a trigger uncontrolled, or opened from `onOpenChange`: opened
// from an `onClick`, it waits for the release.
import type { ComponentProps, ReactNode } from 'react'
import { Menu as Base } from '@base-ui/react/menu'
import { ContextMenu as BaseContext } from '@base-ui/react/context-menu'
import { usePortalAttributes } from './portal.tsx'
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight'

/** The menu's surface: portal, positioner and popup in one. */
function Popup({ children, side = 'bottom', align = 'start', className = '' }: {
  children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right'; align?: 'start' | 'center' | 'end'; className?: string
}) {
  const marked = usePortalAttributes()
  return (
    <Base.Portal>
      <Base.Positioner {...marked} className="superego-layer" side={side} align={align} sideOffset={6}>
        <Base.Popup className={`superego-menu ${className}`}>{children}</Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  )
}

/** A choice of one: a check marks the current. */
function RadioItem({ children, hint, ...props }: ComponentProps<typeof Base.RadioItem> & { hint?: ReactNode }) {
  return (
    <Base.RadioItem className="superego-menu__item" {...props}>
      <span className="superego-menu__text">{children as ReactNode}</span>
      <span className="superego-menu__hint">{hint}<Base.RadioItemIndicator className="superego-menu__check">✓</Base.RadioItemIndicator></span>
    </Base.RadioItem>
  )
}

function CheckboxItem({ children, hint, ...props }: ComponentProps<typeof Base.CheckboxItem> & { hint?: ReactNode }) {
  return (
    <Base.CheckboxItem className="superego-menu__item" {...props}>
      <span className="superego-menu__text">{children as ReactNode}</span>
      <span className="superego-menu__hint">{hint}<Base.CheckboxItemIndicator className="superego-menu__check">✓</Base.CheckboxItemIndicator></span>
    </Base.CheckboxItem>
  )
}

/**
 * An item; with `contextPopup` (a `ContextMenu.Popup`), a menu of its own on a right-click or a long press. That menu's
 * root goes inside the item, around the element it draws: a `ContextMenu.Root` is a menu root, so an item inside one
 * would belong to it, not to the menu it's shown in, and never be highlighted there.
 */
function Item({ children, hint, contextPopup, className, ...props }: ComponentProps<typeof Base.Item> & { hint?: ReactNode; contextPopup?: ReactNode }) {
  const cls = className ? (typeof className === 'function' ? (state: Parameters<typeof className>[0]) => `superego-menu__item ${className(state) ?? ''}` : `superego-menu__item ${className}`) : 'superego-menu__item'
  const content = <><span className="superego-menu__text">{children as ReactNode}</span>{hint && <span className="superego-menu__hint">{hint}</span>}</>
  if (!contextPopup) return <Base.Item className={cls} {...props}>{content}</Base.Item>
  return (
    <Base.Item className={cls} {...props}
      render={(item) => <BaseContext.Root><BaseContext.Trigger render={<div {...item} />} />{contextPopup}</BaseContext.Root>}>
      {content}
    </Base.Item>
  )
}

/** An item that opens a menu of its own beside it (in a `SubmenuRoot`, with its `Popup` after). */
function SubmenuTrigger({ children, ...props }: ComponentProps<typeof Base.SubmenuTrigger>) {
  return (
    <Base.SubmenuTrigger className="superego-menu__item" {...props}>
      <span className="superego-menu__text">{children as ReactNode}</span>
      <CaretRightIcon className="superego-menu__hint" size={11} aria-hidden />
    </Base.SubmenuTrigger>
  )
}

/** A submenu's surface: beside the item that opens it. */
function SubmenuPopup({ children, className = '' }: { children: ReactNode; className?: string }) {
  const marked = usePortalAttributes()
  return (
    <Base.Portal>
      <Base.Positioner {...marked} className="superego-layer" side="right" align="start" sideOffset={2} alignOffset={-5}>
        <Base.Popup className={`superego-menu ${className}`}>{children}</Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  )
}

const GroupLabel = (props: ComponentProps<typeof Base.GroupLabel>) => <Base.GroupLabel className="superego-menu__label" {...props} />
const Separator = () => <Base.Separator className="superego-menu__separator" />

/** A dropdown menu, Base UI's styled: `<Menu.Root><Menu.Trigger>…</Menu.Trigger><Menu.Popup><Menu.Item>…`. */
export const Menu = {
  Root: Base.Root, Trigger: Base.Trigger, Popup, Item, Group: Base.Group, GroupLabel, RadioGroup: Base.RadioGroup, RadioItem, CheckboxItem, Separator,
  SubmenuRoot: Base.SubmenuRoot, SubmenuTrigger, SubmenuPopup,
}

/**
 * A context menu's surface: where the pointer was (or the long press). `finalFocus`, where the focus goes as it closes
 * (Base UI's: back to what was right-clicked, unless it says otherwise).
 */
function ContextPopup({ children, className = '', finalFocus }: {
  children: ReactNode; className?: string; finalFocus?: ComponentProps<typeof BaseContext.Popup>['finalFocus']
}) {
  const marked = usePortalAttributes()
  return (
    <BaseContext.Portal>
      <BaseContext.Positioner {...marked} className="superego-layer">
        <BaseContext.Popup className={`superego-menu ${className}`} {...(finalFocus !== undefined ? { finalFocus } : {})}>{children}</BaseContext.Popup>
      </BaseContext.Positioner>
    </BaseContext.Portal>
  )
}

/**
 * A menu opened by a right-click or a long press on what's inside its `Trigger`: the same items as `Menu`'s. The trigger
 * adds no box of its own (`display: contents`), so wrapping a button keeps the layout it's in.
 */
export const ContextMenu = {
  Root: BaseContext.Root,
  Trigger: (props: Omit<ComponentProps<typeof BaseContext.Trigger>, 'render'>) => <BaseContext.Trigger render={<span className="superego-context" />} {...props} />,
  Popup: ContextPopup,
}
