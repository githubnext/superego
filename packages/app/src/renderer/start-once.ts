// Asking for a thread, once: where the machine takes it (`start-once`) with an id kept until it's known the thread was
// made (message-ids.ts), so the same one asked for again is the thread the first time made. Asked again as it was the
// first time, by the same way: a machine that slept then and is up now isn't asked itself for what this computer may be
// starting there already.
import type { Attachment, Json, StartRefused, ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Dispatch } from './actions.tsx'
import { has } from './client.ts'
import { begin, cameBack, settle, unanswered, unresolved } from './message-ids.ts'
import { giveBack } from './returned.ts'
import { sayFailure } from './sidebar/state.ts'

/** How it was first asked for: on which machine, with what (its files apart), and what the asker needs to show it as it was. */
type Ask = { on: string; params: Record<string, Json>; form?: Json }

/**
 * Start a thread on `on`, with `params`. `key`, what's asking (its draft); `to`, where the user said, whatever way there
 * is now. `refused`: it's there, but its first message was refused, and why. Answers which machine it was asked of.
 */
export async function startOnce(dispatch: Dispatch, { key, to, on, params, form, source }: {
  key: string; to: string; on: MachineEntry; params: Record<string, Json>; form?: Json; source: string
}): Promise<{ thread: ThreadInfo; refused?: string; on: string }> {
  const said = (answer: ThreadInfo | StartRefused, on: string) => 'refused' in answer ? { ...answer, on } : { thread: answer, on }
  if (params.place === undefined && !has(on, 'start-once')) return said(await dispatch('thread.start', params, { machine: on.id, source }) as ThreadInfo, on.id)
  const { attachments = [], ...rest } = params
  const { place: _place, ...what } = params
  const { id, ask, repeated } = begin<Ask>(key, [to, what], { ask: { on: on.id, params: rest, ...(form !== undefined ? { form } : {}) }, draft: { text: '', files: [] }, again: 'any' })
  try {
    const answer = await dispatch('thread.start', { ...ask.params, ...((attachments as unknown[]).length ? { attachments } : {}), requestId: id }, { machine: ask.on, source })
    settle(id)
    return said(answer as ThreadInfo | StartRefused, ask.on)
  } catch (error) {
    // Asleep by now, it can't say whether it started the first time: it's asked once it's up.
    if (repeated && (error as { kind?: string }).kind === 'asleep') {
      cameBack(id)
      dispatch('machine.wake', { id: ask.on }, { machine: 'local', source }).catch((why: unknown) => sayFailure('Threads', 'Couldn’t wake the machine it may have started on', why))
      throw new Error('It may have started before its machine fell asleep. It’s being woken: try again once it’s up', { cause: error })
    }
    if (unanswered(error)) cameBack(id)
    else settle(id)
    throw error
  }
}

/** What was asked for from `key` and never answered, as its asker showed it. */
export const unresolvedForm = (key: string) => unresolved<Ask>(key)?.ask.form

/** The thread's there without its first message: said, and the message in its box, to send again. */
export function firstRefused({ machine, thread }: { machine: string; thread: ThreadInfo }, { prompt, attachments }: { prompt: string; attachments: Attachment[] }, why: string) {
  giveBack(machine, thread.id, [{ content: prompt, attachments }])
  sayFailure('Threads', `${thread.title} started, but its first message wasn’t sent`, new Error(why))
}
