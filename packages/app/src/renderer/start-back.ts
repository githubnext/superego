// A start (a thread being made somewhere) the user gave up: "Not started", listed still, its messages held here. Shown,
// it's the draft it was started from again, its messages in the box: their words first, kept with the draft, then their
// files, and only then is the start forgotten. A window that goes in between loses nothing, and puts nothing in twice.
import type { HeldMessage, Result, ThreadInfo } from '@superegotools/protocol'
import type { Dispatch } from './actions.tsx'
import { afterTyped } from './composer-items.ts'
import { draftId, type ThreadDraft } from './history.ts'
import { readLocalState, setLocalState } from './local-state.ts'
import { setDraftFiles } from './prompt-state.ts'

const shared = { shared: true }
const madeOf = (start: string) => `start.draft.${start}`
const takenOf = (start: string) => `start.taken.${start}`

type Made = { draft: ThreadDraft; how?: { profile: string | null; model: string | null; thinking: string | null } }
/** Remember what a start was made of, as it's asked for: the draft to go back to if it's given up, and what was picked in it. */
export const startedFrom = (start: string, made: Made) => setLocalState<Made | null>(madeOf(start), made, null, shared)
const made = (start: string) => readLocalState<Made | null>(madeOf(start), null, shared)
/** It became a thread, or is gone: nothing to go back to. */
export const startOver = (start: string) => { setLocalState<Made | null>(madeOf(start), null, null, shared); setLocalState<string[]>(takenOf(start), [], [], shared) }

/** The draft a start goes back to: what it was made of here, else (another window's) as near as the thread says. */
export const draftOf = (thread: ThreadInfo): ThreadDraft => made(thread.id)?.draft ?? {
  machine: 'local', cwd: thread.cwd, ...(thread.profile ? { profile: thread.profile.name } : {}),
  ...(thread.chosen?.model ? { model: thread.chosen.model } : {}), ...(thread.chosen?.thinking ? { thinking: thread.chosen.thinking } : {}),
}

/** Put a start's messages back in its draft's box, then forget it. Rejects with what couldn't be brought back, the start kept. */
export async function takeStartBack(thread: ThreadInfo, messages: readonly HeldMessage[], dispatch: Dispatch): Promise<void> {
  const key = draftId(draftOf(thread))
  const how = made(thread.id)?.how
  if (how) setLocalState<typeof how | null>(`draft.how.${key}`, how, null, shared)
  const taken = readLocalState<string[]>(takenOf(thread.id), [], shared)
  const fresh = messages.filter((m) => !taken.includes(m.id))
  if (fresh.length) {
    const words = fresh.map((m) => m.text).filter(Boolean)
    const box = `draft.new.${key}`
    if (words.length) setLocalState(box, afterTyped(readLocalState(box, '', shared), words), '', shared)
    setLocalState(takenOf(thread.id), [...taken, ...fresh.map((m) => m.id)], [], shared)
  }
  const missing: string[] = []
  for (const m of messages) {
    if (!m.attachments?.length) continue
    const back = await dispatch('thread.withdraw', { thread: thread.id, submission: m.id }, { machine: 'local', source: 'draft' }) as Result<'thread.withdraw'>
    if (back?.returned) setDraftFiles(key, (was) => [...was, ...back.returned!.attachments])
    missing.push(...back?.returned ? back.returned.gone ?? [] : m.attachments.map((a) => a.name))
  }
  if (missing.length) throw new Error(`Couldn’t bring back ${missing.join(', ')}`)
  await dispatch('thread.forget', { thread: thread.id }, { machine: 'local', source: 'draft' })
  startOver(thread.id)
}
