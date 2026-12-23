// Asking for a thread, once: where the machine takes it (`start-once`) with an id kept until it's known the thread was
// made (message-ids.ts), so the same one asked for again is the thread the first time made.
import type { Attachment, Json, StartRefused, ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Dispatch } from './actions.tsx'
import { hasAway } from './away.tsx'
import { arrived, sending } from './message-ids.ts'
import { giveBack } from './returned.ts'
import { sayFailure } from './sidebar/state.ts'

/** Start a thread on `machine`; `key`, what's asking (its draft). `refused`: it's there, but its first message was refused, and why. */
export async function startOnce(dispatch: Dispatch, key: string, machine: MachineEntry | undefined, params: Record<string, Json>, source: string): Promise<{ thread: ThreadInfo; refused?: string }> {
  const once = params.place !== undefined || hasAway(machine, 'start-once')
  const answer = await dispatch('thread.start', once ? { ...params, requestId: sending(key, [machine?.id, params]) } : params, { machine: machine?.id ?? 'local', source }) as ThreadInfo | StartRefused
  if (once) arrived(key)
  return 'refused' in answer ? answer : { thread: answer }
}

/** The thread's there without its first message: said, and the message in its box, to send again. */
export function firstRefused({ machine, thread }: { machine: string; thread: ThreadInfo }, { prompt, attachments }: { prompt: string; attachments: Attachment[] }, why: string) {
  giveBack(machine, thread.id, [{ content: prompt, attachments }])
  sayFailure('Threads', `${thread.title} started, but its first message wasn’t sent`, new Error(why))
}
