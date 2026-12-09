import { useState, type ReactElement, type ReactNode } from 'react'
import { Tooltip as Base } from '@base-ui/react/tooltip'
import { usePortalAttributes } from './portal.tsx'

/**
 * How long the pointer rests before a tooltip shows, by its kind: a `label` names a control (an icon in a toolbar or the
 * rail) and waits, so passing over a row of them doesn't light each; a `detail` says more about something already
 * read (a diff's count, a time, a path cut short) and comes almost at once.
 */
export const TOOLTIP_DELAY = { label: 550, detail: 100 } as const
export type TooltipKind = keyof typeof TOOLTIP_DELAY

/**
 * Whether the keyboard's focus is moving by Tab: only then does a control's tooltip show on focus. Focus put somewhere
 * (a dialog's first button, a menu's trigger as it closes) shows none, so the Escape that follows closes what it's
 * meant to, not a tooltip.
 */
let tabbing = false
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (event) => { tabbing = event.key === 'Tab' }, true)
  document.addEventListener('pointerdown', () => { tabbing = false }, true)
}

/**
 * A tooltip (Base UI) on `children`, which must be one element that takes a ref (a button, say). `keys` is the
 * shortcut that does the same (⌘⇧E, Ctrl+Shift+E), drawn as keycaps at its right.
 */
export function Tooltip({ content, keys, kind = 'label', children, side = 'right' }: {
  content: ReactNode; keys?: string | undefined; kind?: TooltipKind; children: ReactElement; side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  const marked = usePortalAttributes()
  const [open, setOpen] = useState(false)
  return (
    <Base.Root open={open} onOpenChange={(next, { reason }) => { if (!next || reason !== 'trigger-focus' || tabbing) setOpen(next) }}>
      <Base.Trigger render={children} delay={TOOLTIP_DELAY[kind]} {...shortcutAttributes(keys)} />
      <Base.Portal>
        <Base.Positioner {...marked} className="superego-layer" side={side} sideOffset={8}>
          <Base.Popup className={`superego-tooltip superego-tooltip--${kind}`}>
            {keys ? <><span className="superego-tooltip__text">{content}</span><Keycaps keys={keys} /></> : content}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  )
}

/** A shortcut's keys, a cap each: "⌘⇧E" as ⌘ ⇧ E, "Ctrl+Shift+E" as Ctrl Shift E. */
export function Keycaps({ keys }: { keys: string }) {
  return <span className="superego-keycaps" aria-label={keys}>{keyParts(keys).map((key, i) => <kbd key={i} className="superego-keycap">{key}</kbd>)}</span>
}

/**
 * What marks a control as one a shortcut reaches, by that shortcut's label (⌘⇧E, Ctrl+Shift+E): `aria-keyshortcuts` for
 * assistive tech, and `data-shortcut`, which the window's hotkey hints (holding ⌘, or Ctrl) draw at its corner. Nothing
 * without one. A Tooltip with `keys` (an IconButton's) puts them on its control itself.
 */
export function shortcutAttributes(keys: string | undefined): { 'data-shortcut'?: string; 'aria-keyshortcuts'?: string } {
  return keys ? { 'data-shortcut': keys, 'aria-keyshortcuts': ariaKeyShortcuts(keys) } : {}
}

const ARIA_KEYS: Record<string, string> = {
  '⌘': 'Meta', '⌃': 'Control', '⌥': 'Alt', '⇧': 'Shift', Ctrl: 'Control', Super: 'Meta', Win: 'Meta',
  '↩': 'Enter', '⌫': 'Backspace', '⌦': 'Delete', '⇥': 'Tab', Esc: 'Escape', '↑': 'ArrowUp', '↓': 'ArrowDown', '←': 'ArrowLeft', '→': 'ArrowRight',
  'Page Up': 'PageUp', 'Page Down': 'PageDown',
}

/** A shortcut's label as `aria-keyshortcuts` spells it: ⌘⇧E as Meta+Shift+E, Ctrl+Shift+Enter as Control+Shift+Enter. */
export function ariaKeyShortcuts(keys: string): string {
  return keyParts(keys).map((key) => ARIA_KEYS[key] ?? (key === '+' ? 'Plus' : key)).join('+')
}

/** A shortcut's label split into its keys: the modifiers' glyphs one by one, then the key; or its +-joined words. */
export function keyParts(keys: string): string[] {
  if (/.\+./.test(keys)) return keys.split(/(?<=.)\+/)
  const mods = /^[⌘⌃⌥⇧]*/.exec(keys)![0]
  return [...mods, ...(keys.length > mods.length ? [keys.slice(mods.length)] : [])]
}

/**
 * Shares hover across the tooltips in it: once one shows, moving to the next shows it at once, without its fade, until
 * the pointer has been off them all for `timeout`. Around the whole window (the shell's), so the title bar, the rail and
 * the panes' bars are one group.
 */
export function TooltipProvider({ children, delay = TOOLTIP_DELAY.label, timeout = 500 }: { children: ReactNode; delay?: number; timeout?: number }) {
  return <Base.Provider delay={delay} closeDelay={0} timeout={timeout}>{children}</Base.Provider>
}
