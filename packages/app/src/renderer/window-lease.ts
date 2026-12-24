// What this window shows beside a thread, told to the thread's machine (`client.view`, protocol/pane-resume.ts): the
// panes it draws, those on screen, and whether the window has the user (focused and shown). The machine asks the window
// the user is in to read or act in a pane (pane-acts.ts), not each in turn, by this window's own id (`thisWindow`: the
// desktop app's windows share one connection to each machine). Told as it settles (a thread shown, a pane opened,
// closed or brought forward, the window focused: coalesced over a moment), never as the user types or scrolls; at once
// as it loses the user (blurred, hidden: a phone put away may not run again to say so), and as it goes (it shows
// nothing then); again as the machine reconnects. A machine that doesn't take it (older) isn't told.
import { newId } from './new-id.ts'
import { isKept, isStart, type WindowView } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'

/** How long changes are gathered before they're told: a thread switch is one unmount and one mount. */
const SETTLE = 200

type Shown = { thread: string; drawn: string[]; visible: () => string[] }
/** What each machine's thread shows here now, by machine; none, no thread of its own. */
const shown = new Map<string, Shown>()
/** What each machine was last told (JSON), and how it's told. */
const told = new Map<string, string>()
const senders = new Map<string, (view: WindowView) => Promise<unknown>>()
let timer: ReturnType<typeof setTimeout> | undefined
/** Gone: the page is going away, and draws nothing from now. */
let gone = false

let id = newId()
/** This window's own id, as it tells the machines (`WindowView.window`) and they ask it (`PaneActRequest.window`): each page load its own. */
export const thisWindow = () => id

const focusedNow = () => typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()

function viewOf(machine: string): WindowView {
  const now = gone ? undefined : shown.get(machine)
  const focused = !gone && focusedNow()
  if (!now) return { window: id, focused }
  return { window: id, thread: now.thread, drawn: now.drawn, visible: now.visible(), focused }
}

function flush() {
  clearTimeout(timer)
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

/**
 * The machines as they stand now, each time that's heard (not as it's drawn: a drop and a return in one go is drawn as
 * nothing): one that went knows nothing of this window any more, and is told afresh once it's back.
 */
export function viewHeard(machines: readonly Pick<MachineEntry, 'id' | 'state'>[]) {
  for (const { id: machine, state } of machines) {
    if (state !== 'connected') told.delete(machine)
    else if (!timer && senders.has(machine) && !told.has(machine)) viewChanged()
  }
}

/** The thread shown beside its panes in this window, on `machine` (none: no longer). One that runs nowhere (a start, one kept here) has no agent to ask about them. */
export function showsThread(machine: string, view: Shown | undefined) {
  if (view && !isStart(view.thread) && !isKept(view.thread)) shown.set(machine, view)
  else shown.delete(machine)
  viewChanged()
}

if (typeof addEventListener === 'function') {
  addEventListener('focus', viewChanged)
  addEventListener('blur', flush)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); else viewChanged() })
  addEventListener('pagehide', () => { gone = true; flush() })
  addEventListener('pageshow', (event) => { if ((event as PageTransitionEvent).persisted) { gone = false; viewChanged() } })
}

/** Forget it all, as a new page would (tests). */
export function resetWindowView() {
  clearTimeout(timer)
  timer = undefined
  gone = false
  id = newId()
  shown.clear()
  told.clear()
  senders.clear()
}
