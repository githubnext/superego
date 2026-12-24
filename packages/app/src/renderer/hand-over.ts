// What this window has of a thread that's somewhere else now (a start become a thread, one whose machine went): what's
// typed to it and not sent, files too, goes with it, put after whatever's there already.
import type { ThreadPlace } from '@superegotools/protocol'
import { afterTyped } from './composer-items.ts'
import { moveAttempts } from './attempts.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { draftFiles, setDraftFiles } from './prompt-state.ts'
import { startOver } from './start-back.ts'
import { threadTarget } from './sidebar/drop.ts'

const shared = { shared: true }
const typed = (at: ThreadPlace) => `draft.${at.machine}.${at.thread}`

/** What a thread's composer sends from (attempts.ts). */
export const sentFrom = (at: ThreadPlace) => `thread.${at.machine}.${at.thread}`

export function handOver(from: ThreadPlace, to: ThreadPlace) {
  const text = readLocalState(typed(from), '', shared)
  if (text) {
    setLocalState(typed(to), afterTyped(readLocalState(typed(to), '', shared), [text]), '', shared)
    setLocalState(typed(from), '', '', shared)
  }
  const files = draftFiles(threadTarget(from.machine, from.thread))
  if (files.length) {
    setDraftFiles(threadTarget(to.machine, to.thread), (was) => [...was, ...files])
    setDraftFiles(threadTarget(from.machine, from.thread), [])
  }
  // What's on its way to it, or not known to have arrived, too: it's that one's, still the same message.
  moveAttempts(sentFrom(from), sentFrom(to), to)
  startOver(from.thread)
}
