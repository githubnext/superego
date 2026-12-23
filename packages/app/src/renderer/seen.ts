// Looking at a thread marks it seen (`thread.seen`), in a window that has the focus: as it's shown, when its status
// changes while shown (it finishes, or comes back from a snooze by itself), or when the window comes back to the front
// showing it. The one place the window does. A finished or failed one is seen; a question (blocked) waits for its answer
// instead. One back from a snooze by itself is seen whatever it's doing: its mark goes. And one opened while snoozed
// is no longer snoozed: opening it is attending to it. (One snoozed while it's shown, from elsewhere, stays snoozed
// until it's opened again: its title bar says so.) What fails is said in the window.
import { isAway } from '@superegotools/protocol'
import { isReadable } from './machine-state.ts'
import type { UiApi } from './extension-api.ts'
import { sayFailure } from './sidebar/state.ts'

export function registerSeen(core: UiApi) {
  /** The thread just opened (`<machine>/<thread>`), until it's looked at in a window in front. */
  let opened: string | undefined
  const look = () => {
    const { focused, visible, selection, thread, machines } = core.window
    if (!focused || !visible || !selection || thread?.id !== selection.thread) return
    // A start, and a thread kept here alone, aren't their machine's to mark.
    if (isAway(thread.id)) return
    // A machine away can't be told; it's looked at again as the window comes to the front. (Asleep, its copy is told.)
    if (!isReadable(machines.find((m) => m.id === selection.machine))) return
    const opening = opened === `${selection.machine}/${selection.thread}`
    opened = undefined
    if (!(opening && thread.snoozed) && thread.status.state !== 'done' && thread.status.state !== 'error' && !thread.unsnoozed) return
    void core.dispatch('thread.seen', { thread: selection.thread }, { machine: selection.machine, source: 'auto' })
      .catch((error: unknown) => sayFailure('Threads', `Couldn’t mark ${thread.title} seen`, error))
  }
  core.on('select', ({ selection }) => {
    opened = selection && `${selection.machine}/${selection.thread}`
    look()
  })
  core.on('focus', ({ focused }) => { if (focused) look() })
  core.on('visibility', ({ visible }) => { if (visible) look() })
  // A thread coming back from a snooze is listed again: its status is heard anew.
  core.on('thread.status', ({ machine, thread }) => {
    const { selection } = core.window
    if (selection?.machine === machine && selection.thread === thread.id) look()
  })
}
