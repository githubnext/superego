// What an extension draws in the window's own places, in the window's look: a chip among a thread's header chips, a mark
// on its row in the sidebar, a chip under a sent message. And what extensions say of a thread (its
// facts), read typed.
import { createContext, useContext, useLayoutEffect, type ComponentProps, type ComponentType, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton, Menu, Tooltip } from '@superegotools/ui'
import type { Json, ThreadInfo } from '@superegotools/protocol'
import { ChipRows, SheetMenu } from './thread-menu.tsx'

/**
 * In `header.chips`: a chip among those that say where a thread works (its branch, say), cut short to fit; `title` is
 * the whole of it (lines of their own after a \n), shown as soon as it's pointed at. With `menu` (`ThreadMenuItem`s),
 * pressing it opens them as a menu; on a phone, its row in the thread's sheet opens them as a page of the sheet.
 * `label` and `icon` (API ^5.90): what the chip is ("Pull request"), and its icon, for that row: its name, with what
 * the chip shows under it.
 */
export function HeaderChip({ children, title, label, icon, menu }: {
  children: ReactNode; title?: string; label?: string; icon?: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>; menu?: ReactNode
}) {
  const sheet = useContext(ChipRows)
  const describe = sheet?.describe
  useLayoutEffect(() => { describe?.({ label, icon }) }, [describe, label, icon])
  const detailed = (chip: ReactElement) => title ? <Tooltip kind="detail" side="bottom" content={title}>{chip}</Tooltip> : chip
  if (!menu || sheet) {
    return (
      <>
        {sheet ? <span className="header__chip">{children}</span> : detailed(<span className="header__chip">{children}</span>)}
        {menu && sheet?.rows && createPortal(<SheetMenu close={sheet.close} danger={sheet.danger}>{menu}</SheetMenu>, sheet.rows)}
      </>
    )
  }
  return (
    <Menu.Root>
      {detailed(<Menu.Trigger className="header__chip header__chip--menu">{children}</Menu.Trigger>)}
      <Menu.Popup>{menu}</Menu.Popup>
    </Menu.Root>
  )
}

/**
 * In `thread.badge`: a mark on a thread's row in the sidebar, an icon about 12px (`size={12}`). `label` says what it
 * means, to a screen reader and in its tooltip (`title` for a tooltip of its own). Where it's spelled out (a thread's
 * card), it's the icon and its tooltip's words, or `spelled` when given: a line of its own, in place of both.
 */
export function ThreadBadge({ children, label, title, spelled }: { children: ReactNode; label: string; title?: string; spelled?: ReactNode }) {
  if (useContext(Spelled)) return <span className="thread-badge is-spelled">{spelled ?? <>{children}<span>{title ?? label}</span></>}</span>
  return <span className="thread-badge" title={title ?? label} role="img" aria-label={label}>{children}</span>
}

/** Where a thread's marks are spelled out (a card of what it is): each its icon and what its tooltip says. */
const Spelled = createContext(false)
export const SpelledBadges = ({ children }: { children: ReactNode }) => <Spelled.Provider value>{children}</Spelled.Provider>

/** A chip like a file's under a message (a `sentWith` item, say): an icon, a name, and a tooltip. */
export const Chip = ({ icon, children, title }: { icon: ReactNode; children: ReactNode; title?: string }) => (
  <span className="attachment attachment--chip" title={title}>
    <span className="attachment__icon">{icon}</span>
    <span className="attachment__name">{children}</span>
  </span>
)

/** What an extension says of a thread (its `facts`), by the extension's name or its `about`: `factsOf<Worktree>(thread, about)`. */
export const factsOf = <T = Json>(thread: ThreadInfo, extension: string | { name: string }): T | undefined =>
  thread.facts?.[typeof extension === 'string' ? extension : extension.name] as T | undefined
