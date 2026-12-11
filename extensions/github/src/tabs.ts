// github, UI half: which of its pane's tabs each pull request shows, Overview or Files, by its URL: the window's own
// (kept across reloads), so the chip's "Show files changed" can open the pane on its Files.
import type { Store } from '@superegotools/app/ui'

export type Tab = 'overview' | 'files'
let tabs: Store<Record<string, Tab>> | undefined

/** Set up with the UI half (its store). */
export const keepTabs = (store: Store<Record<string, Tab>>) => { tabs = store }
/** The tab a pull request's pane shows. */
export const useTab = (url: string): Tab => tabs!.use()[url] ?? 'overview'
/** Show a tab in a pull request's pane. */
export const showTab = (url: string, tab: Tab) => {
  const { [url]: _was, ...rest } = tabs!.get()
  tabs!.set(tab === 'overview' ? rest : { ...rest, [url]: tab })
}
