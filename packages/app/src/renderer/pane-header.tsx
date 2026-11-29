// A pane's header: what a pane kind shows beside its title in the tab at the top of its column (a count, a path,
// Refresh, an editor's modes), rather than a bar of its own under it. Drawn outside a pane (beside the thread, in a
// space), the same things are a bar at the top of what's drawn.
import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePortalAttributes } from '@superego/ui'

/**
 * In a pane: where its header things go (`at`, the tab's tools; none until the tab's drawn), and the title its tab shows.
 * Outside one: none.
 */
export const HeaderSlot = createContext<{ at: HTMLElement | null; title: string } | null>(null)

/** Shown in the pane's header, beside its title, rather than in its body; outside a pane, as a bar at the top. */
export function PaneHeader({ children }: { children: ReactNode }) {
  const head = useContext(HeaderSlot)
  // Portalled out of the pane's tree: still marked as what drew it is (a profile's), so its styles reach.
  const marked = usePortalAttributes()
  if (!head) return <div className="pane-bar">{children}</div>
  if (!head.at) return null
  return createPortal(Object.keys(marked).length ? <span className="profile-scope" {...marked}>{children}</span> : children, head.at)
}

/** The title the pane's tab shows, when this is drawn in a pane (its header beside it); outside one, none. */
export const usePaneTitle = () => useContext(HeaderSlot)?.title

/**
 * In a `PaneHeader`: a note that takes the room left, cut short to fit (a count, a path). `code`: in the monospace face;
 * `href`: a link, opened outside the app.
 */
export function PaneNote({ children, title, code, href }: { children: ReactNode; title?: string; code?: boolean; href?: string }) {
  if (href) return <a className="pane-header__note pane-header__url" title={title} href={href} target="_blank" rel="noreferrer">{children}</a>
  return code ? <code className="pane-header__note" title={title}>{children}</code> : <span className="pane-header__note" title={title}>{children}</span>
}

/** In a `PaneHeader`: a small button (Refresh, Reload). */
export const PaneButton = (props: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'type'>) => <button type="button" className="pane-header__button" {...props} />

/**
 * A file's path as its header says it: in a pane whose tab is titled with the file's name, only the folder it's in (none
 * in the thread's own folder); else all of it, as `filePath` shows it.
 */
export function headerPath(shown: string, paneTitle: string | undefined) {
  const name = shown.slice(shown.lastIndexOf('/') + 1)
  return paneTitle === name ? shown.slice(0, shown.length - name.length) : shown
}
