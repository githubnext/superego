// A thread's actions as extensions add them (the `thread.menu` slot): one `ThreadMenuItem` takes the shape of where it's
// drawn, an item of the row's menu in the sidebar (Base UI's), of a header chip's menu (`HeaderChip`'s `menu`) or, on a
// phone, a row of the thread's sheet.
import { createContext, useContext, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CaretRightIcon, Menu } from '@superegotools/ui'
import { useShortcut } from './keys.ts'

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>

/**
 * Where `thread.menu` is drawn: the row's menu (the default), or the phone's sheet, which closes once a row is chosen;
 * there, what destroys something goes in `danger`, a group of its own at the end.
 */
const Shape = createContext<{ sheet: true; close(): void; danger: HTMLElement | null } | undefined>(undefined)
export const SheetMenu = ({ close, danger, children }: { close(): void; danger: HTMLElement | null; children: ReactNode }) =>
  <Shape.Provider value={{ sheet: true, close, danger }}>{children}</Shape.Provider>

/** What a header chip says of itself in the phone's sheet (`HeaderChip`'s `label` and `icon`): its row's name and icon. */
export type ChipHead = { label?: string | undefined; icon?: Icon | undefined }

/**
 * Where a header chip is drawn in the phone's sheet: its menu's items (`HeaderChip`'s `menu`) go in `rows` (and those
 * that destroy something in `danger`), the chip's page of the sheet, which its row opens; `close` closes the sheet once
 * one is chosen; `describe` takes what the chip says of itself.
 */
export const ChipRows = createContext<{ rows: HTMLElement | null; danger: HTMLElement | null; close(): void; describe(head: ChipHead): void } | undefined>(undefined)

/**
 * An action on a thread, in its row's menu or its sheet: what it says, its icon (the sheet's), and the action whose keys
 * it shows (`keys`, an action's id). `danger`: it destroys something (Detach, Delete), so a phone's sheet puts it apart,
 * at the end, in red.
 */
export function ThreadMenuItem({ icon, keys, danger, onClick, children }: { icon?: Icon; keys?: string; danger?: boolean; onClick(): void; children: ReactNode }) {
  const shape = useContext(Shape)
  const hint = useShortcut(keys ?? '')
  if (shape) {
    const row = <SheetItem id={keys ?? String(children)} icon={icon} danger={danger} onClick={() => { shape.close(); onClick() }}>{children}</SheetItem>
    return danger && shape.danger ? createPortal(row, shape.danger) : row
  }
  return <Menu.Item onClick={onClick} hint={keys ? hint : undefined}>{children}</Menu.Item>
}

/**
 * A row of the phone's sheet: its icon (a blank as wide, without), what it says, its `value` under that (the profile it
 * runs, the model), and at its end a ✓ (`checked`) or a › where it `opens` something (pointing down while what it
 * opens shows under it: `expanded`).
 */
export function SheetItem({ id, icon: Icon, value, opens, expanded, checked, disabled, danger, onClick, children }: {
  id: string; icon?: Icon | undefined; value?: ReactNode; opens?: boolean; expanded?: boolean; checked?: boolean; disabled?: boolean; danger?: boolean
  onClick(): void; children: ReactNode
}) {
  return (
    <button type="button" className={`superego-menu__item thread-sheet__item${value ? ' thread-sheet__item--two' : ''}${danger ? ' thread-sheet__item--danger' : ''}`}
      data-item={id} disabled={disabled} aria-pressed={opens ? undefined : checked} aria-expanded={opens && expanded !== undefined ? expanded : undefined} onClick={onClick}>
      <span className="superego-menu__text thread-sheet__label">
        {Icon ? <Icon size={18} aria-hidden /> : <span className="thread-sheet__blank" />}
        <span className="thread-sheet__words">
          <span className="thread-sheet__name">{children}</span>
          {value && <span className="thread-sheet__value">{value}</span>}
        </span>
      </span>
      {checked && !opens && <span className="superego-menu__check thread-sheet__end">✓</span>}
      {opens && <CaretRightIcon className="thread-sheet__end thread-sheet__chevron" size={14} aria-hidden />}
    </button>
  )
}
