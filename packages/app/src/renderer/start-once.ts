// Asking for a thread, once: where the machine takes it (`start-once`) as an attempt of its own (attempts.ts), so one
// nobody answered is asked for again just as it was, of the machine it was asked of: one that slept then and is up now
// isn't asked itself for what this computer may be starting there already.
import { isStart, type Attachment, type Json, type StartRefused, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Dispatch } from './actions.tsx'
import { ask, begin, type Attempt } from './attempts.ts'
import { has } from './client.ts'
import { giveBack } from './returned.ts'
import { sayFailure } from './sidebar/state.ts'
import { startedFrom, type Made } from './start-back.ts'

/** A thread there is now: and on which machine. */
export type Started = { machine: string; thread: string }
type Answer = ThreadInfo | StartRefused

/** Whether it's an attempt, on record from the moment it's asked for. */
export const isOnce = (on: MachineEntry, params: Record<string, Json>) => params.place !== undefined || has(on, 'start-once')

/** It's there: what it was made of remembered, for a start given up; without its first message, that's said, and in its box. */
function there(answer: Answer, machine: string, made: Made, prompt: string, files: Attachment[]): Started {
  const thread = 'refused' in answer ? answer.thread : answer
  if (isStart(thread.id)) startedFrom(thread.id, made)
  if ('refused' in answer) {
    giveBack(machine, thread.id, [{ content: prompt, attachments: files }])
    sayFailure('Threads', `${thread.title} started, but its first message wasn’t sent`, new Error(answer.refused))
  }
  return { machine, thread: thread.id }
}

/**
 * Start a thread on `on` with `params` and `files`, asked for from `key` (its box's files at `box`); `made`, the draft it's
 * of. Nothing when nobody knows whether it did: it's listed there. Rejects when it surely didn't.
 */
export async function startOnce(dispatch: Dispatch, { key, box, on, params, files, made, source, gone }: {
  key: string; box: string; on: MachineEntry; params: Record<string, Json>; files: Attachment[]; made: Made; source: string; gone(): boolean
}): Promise<Started | undefined> {
  const prompt = String(params.prompt ?? '')
  if (!isOnce(on, params)) return there(await dispatch('thread.start', { ...params, ...(files.length ? { attachments: files } : {}) }, { machine: on.id, source }) as Answer, on.id, made, prompt, files)
  const id = begin(key, { machine: on.id, method: 'thread.start', params }, files, { box, note: made as unknown as Json })
  const asked = await ask<Answer>(dispatch, id, source, { gone })
  return asked && there(asked.answer, on.id, made, prompt, files)
}

/** Ask again for one nobody answered, as it was. */
export async function startAgain(dispatch: Dispatch, { id, call, files, note }: Attempt, machine: MachineEntry | undefined, source: string): Promise<Started | undefined> {
  // Asleep by now, it can't say whether it started the first time.
  if (machine?.state === 'asleep') await dispatch('machine.wake', { id: machine.id }, { machine: 'local', source })
  const asked = await ask<Answer>(dispatch, id, source, { again: true })
  return asked && there(asked.answer, call.machine, note as unknown as Made, String(call.params.prompt ?? ''), files)
}
