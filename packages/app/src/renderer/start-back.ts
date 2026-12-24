// A start (a thread being made somewhere) the user gave up: "Not started", listed still, its messages held here. Shown,
// it's the draft it was started from again, its messages in the box, and once they're safe there the start is forgotten
// (taking.ts). A window that goes in between loses nothing, and puts nothing in twice.
import type { HeldMessage, ThreadInfo } from '@superegotools/protocol'
import type { Dispatch } from './actions.tsx'
import { draftId, type ThreadDraft } from './history.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { takeAllBackInto } from './taking.ts'

const shared = { shared: true }
const madeOf = (start: string) => `start.draft.${start}`

/** `model`: the one picked, by the name it was picked by (this computer may not have it). */
export type Made = { draft: ThreadDraft; model?: { value: string; label: string }; how?: { profile: string | null; model: string | null; thinking: string | null } }
/** Remember what a start was made of, as it's asked for: the draft to go back to if it's given up, and what was picked in it. */
export const startedFrom = (start: string, made: Made) => setLocalState<Made | null>(madeOf(start), made, null, shared)
const made = (start: string) => readLocalState<Made | null>(madeOf(start), null, shared)
/** What a start's model was called where it was picked, in this browser or app. */
export const pickedAs = (start: string, model: string) => { const picked = made(start)?.model; return picked?.value === model ? picked.label : undefined }
/** It became a thread, or is gone: nothing to go back to. */
export const startOver = (start: string) => { setLocalState<Made | null>(madeOf(start), null, null, shared) }

/** The draft a start goes back to: what it was made of here, else (another window's) as near as the thread says. */
export const draftOf = (thread: ThreadInfo): ThreadDraft => made(thread.id)?.draft ?? {
  machine: 'local', cwd: thread.cwd, ...(thread.profile ? { profile: thread.profile.name } : {}),
  ...(thread.chosen?.model ? { model: thread.chosen.model } : {}), ...(thread.chosen?.thinking ? { thinking: thread.chosen.thinking } : {}),
}

/** Put a start's messages back in its draft's box, then forget it (taking.ts). Rejects with what isn't safe there, the start kept. */
export async function takeStartBack(thread: ThreadInfo, messages: readonly HeldMessage[], dispatch: Dispatch): Promise<void> {
  const key = draftId(draftOf(thread))
  const how = made(thread.id)?.how
  if (how) setLocalState<typeof how | null>(`draft.how.${key}`, how, null, shared)
  await takeAllBackInto(thread.id, messages.map((m) => m.id), { words: `draft.new.${key}`, files: key }, dispatch)
}
