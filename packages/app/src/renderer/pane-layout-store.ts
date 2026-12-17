// Per-thread pane layout fallback for older daemons that don't offer `pane-layout` (`pane.setLayout` / `ThreadInfo.paneLayout`):
// kept in this window by `<machine>/<thread>` so toggling one thread never changes the app default or other threads.
import { offers, type Offer, type PaneLayout, type ThreadInfo } from '@superegotools/protocol'
import { createStore } from './local-state.ts'

export const paneLayoutStore = createStore<Readonly<Record<string, PaneLayout>>>('pane.layouts', {}, { persist: true })

/** The effective pane layout for `thread`: its own choice (on the thread, or local for older daemons), else the app default. */
export function effectivePaneLayout(
  threadKey: string,
  thread: Pick<ThreadInfo, 'paneLayout'>,
  machine: Offer | undefined,
  defaultLayout: PaneLayout | undefined,
  localLayouts: Readonly<Record<string, PaneLayout>> = paneLayoutStore.get(),
): PaneLayout {
  const own = offers(machine, 'pane-layout') ? thread.paneLayout : localLayouts[threadKey]
  return own ?? defaultLayout ?? 'stack'
}
