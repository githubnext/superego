// When the app's windows come and go: the last of the user's windows closing (the menu bar item stays, or the app quits
// on Linux and Windows without it: desktop.ts's `allClosed`), the Dock's click with none open (one reopens), and the
// app quitting (its windows closing then aren't the user closing the last one). Only the user's windows count: not the
// attic, the never-shown window the agent's out-of-sight pages are drawn in (web-views.ts), which Electron's own
// `window-all-closed` and BaseWindow list would count.
export type LifecycleOptions = {
  /** How many of the user's windows are open (app-windows.ts's). */
  windowsOpen(): number
  /** The last of them closed (desktop.ts). */
  allClosed(): void
  /** Open the windows again, as they were (the Dock's click with none open). */
  reopen(): void
}

export function createLifecycle({ windowsOpen, allClosed, reopen }: LifecycleOptions) {
  let quitting = false
  return {
    /** One of the user's windows closed. */
    closed() { if (!windowsOpen() && !quitting) allClosed() },
    /** The Dock's icon clicked (macOS's `activate`). */
    activate() { if (!windowsOpen()) reopen() },
    /** The app quits (before-quit, or an update about to quit and install, which closes the windows first). */
    quitting() { quitting = true },
  }
}
