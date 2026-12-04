// The window context its actions run with (actions.tsx's `WindowContext`), set in one place for every window that
// draws one: the app's shell, and a test's (`superego/testing`'s `mountUi`).
import type { WindowContext } from './actions.tsx'
import { focusPrompt } from './focus.ts'
import { useRegistry } from './registry.tsx'
import { useMachines, useSelection } from './state.tsx'

/** What only the window's shell gives its actions: its dialogs, sidebar and history, and the threads it shows. */
export type ShellContext = Omit<WindowContext, keyof ReturnType<typeof useStateContext> | 'dispatch'>

/**
 * Set the window's actions' context as it renders: what the shell's state has (`useStateContext`), and `shell`, the
 * rest.
 */
export function useWindowContext(shell: ShellContext): void {
  const registry = useRegistry()
  registry.router.setContext({ ...useStateContext(), ...shell })
}

/** The app, machines and selection as the shell's state has them. */
function useStateContext() {
  const registry = useRegistry()
  const machines = useMachines()
  const { selection, select } = useSelection()
  return { app: registry.app, machines, selection, select }
}

/** A window without the shell (a test's): no dialogs, sidebar or history, and no thread or app setting known. */
export const NO_SHELL: ShellContext = {
  openSettings() {}, newThread() {}, draftThread() {}, newProject() {}, editProject() {}, togglePalette() {}, toggleNavigator() {}, togglePanePicker() {}, showLog() {}, toggleInspect() {},
  threadOf: () => undefined, projects: [], sidebar: { pinned: [], projects: [], folded: [] }, steps: undefined, lastThread: {}, fold() {},
  projectsShown: () => [], openProject(id) { throw new Error(`No project ${id} in this window`) },
  appSetting: () => undefined, toggleSidebar() {}, focusSidebar() { throw new Error('This window has no sidebar') }, leaveSidebar: () => focusPrompt(), back() {}, forward() {},
}
