// What this window shows beside a thread, told to the thread's machine (`client.view`, protocol/pane-resume.ts): the
// panes it draws, those on screen, and whether the window has the user (focused and shown). The machine asks the window
// the user is in to read or act in a pane (pane-acts.ts), not each in turn. Told as it settles (a thread shown, a pane
// opened, closed or brought forward, the window focused, blurred or hidden: coalesced over a moment), never as the user
// types or scrolls; again as the machine reconnects. A machine that doesn't take it (older) isn't told.
import type { WindowView } from '@superegotools/protocol'

/** How long changes are gathered before they're told: a thread switch is one unmount and one mount. */
const SETTLE = 200

type Shown = { thread: string; drawn: string[]; visible: () => string[] }
/** What each machine's thread shows here now, by machine; none, no thread of its own. */
const shown = new Map<string, Shown>()
/** What each machine was last told (JSON), and how it's told. */
const told = new Map<string, string>()
const senders = new Map<string, (view: WindowView) => Promise<unknown>>()
let timer: ReturnType<typeof setTimeout> | undefined

const focusedNow = () => typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()

function viewOf(machine: string): WindowView {
  const now = shown.get(machine)
  const focused = focusedNow()
  if (!now) return { focused }
  return { thread: now.thread, drawn: now.drawn, visible: now.visible(), focused }
}

function flush() {
  timer = undefined
  for (const [machine, send] of senders) {
    const view = viewOf(machine)
    const json = JSON.stringify(view)
    if (told.get(machine) === json) continue
    told.set(machine, json)
    send(view).catch((error: Error) => {
      // Told again with the next change, or as it reconnects.
      if (told.get(machine) === json) told.delete(machine)
      console.warn(`Telling ${machine} what this window shows:`, error.message)
    })
  }
}

/** Gather what changed, and tell it once it's settled. */
export function viewChanged() {
  clearTimeout(timer)
  timer = setTimeout(flush, SETTLE)
}

/**
 * `machine` takes `client.view` (`send` tells it), or no longer (none: it's gone, or disconnected): told afresh as it
 * comes back.
 */
export function viewTo(machine: string, send: ((view: WindowView) => Promise<unknown>) | undefined) {
  told.delete(machine)
  if (send) senders.set(machine, send)
  else senders.delete(machine)
  if (send) viewChanged()
}

/** The thread shown beside its panes in this window, on `machine` (none: no longer). */
export function showsThread(machine: string, view: Shown | undefined) {
  if (view) shown.set(machine, view)
  else shown.delete(machine)
  viewChanged()
}

if (typeof addEventListener === 'function') {
  addEventListener('focus', viewChanged)
  addEventListener('blur', viewChanged)
  document.addEventListener('visibilitychange', viewChanged)
}

/** Forget it all (tests). */
export function resetWindowView() {
  clearTimeout(timer)
  timer = undefined
  shown.clear()
  told.clear()
  senders.clear()
}
