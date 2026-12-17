// A thread's queue (pi-durable's inbox): the messages waiting their turn, taken out (`stop`, `withdraw`) or sent in
// sooner (`steer`), each in one commit so none goes in meanwhile; and whose each one is (`inputOrigin`).
import { InboxDoc, type Harness, type InboxItem, type SubmissionId } from '@earendil-works/pi-durable'
import { MESSAGE_ENTRY, NOTE_ENTRY, RpcError, type MessageOrigin, type Note, type ReturnedMessage, type ThreadInfo } from '@superegotools/protocol'
import { attachmentsDir, attachmentsIn } from './attachments.ts'
import { clone, context, type Mounted } from './host.ts'
import type { createThreadHooks } from './thread-hooks.ts'

/** An origin with only what it says: no undefined keys, to keep in an entry. */
export const originOf = ({ by, from, exposure }: MessageOrigin): MessageOrigin => ({ ...(by ? { by } : {}), ...(from ? { from } : {}), ...(exposure ? { exposure } : {}) })
/** Only submitted messages and notices that woke the agent are inputs, queued or already placed.
 * `null`: an input without a known sender. Never attribute it to an earlier message. */
export function inputOrigin(entry?: { kind: string; data?: unknown }): MessageOrigin | null | undefined {
  if (entry?.kind === MESSAGE_ENTRY) return originOf((entry.data ?? {}) as MessageOrigin)
  const note = entry?.kind === NOTE_ENTRY ? entry.data as Note | undefined : undefined
  if (note?.wake) return note.by ? { by: note.by } : null
  return undefined
}

/** A message waiting its turn: not a queued write (a note), which stays to be placed as ever. */
type Queued = Exclude<InboxItem, { mode: 'write' }>
const queued = (item: InboxItem): item is Queued => item.mode !== 'write'

export function createThreadInbox({
  harness,
  dataDir,
  get,
  info,
  note,
  tellLater,
}: {
  harness: Harness
  dataDir: string
  get(id: string): Promise<Mounted>
  info(id: string, m: Mounted): ThreadInfo
  note(id: string, text: string): Promise<void>
  tellLater: ReturnType<typeof createThreadHooks>['tellLater']
}) {
  /**
   * Stop a thread (`thread.stop`): its run, and what waits its turn. The queue is taken out first, in one commit, so
   * none of it goes in meanwhile. The user's messages (a window's, the command line's: no `by` or `from`) come back,
   * in order, to be written again: they're the user's to send or not. Others' are withdrawn: said in the transcript,
   * and told to the extensions (`stopped`), so the sender hears it (thread-reports' report to a parent).
   */
  async function stop(id: string): Promise<{ returned: ReturnedMessage[] }> {
    const m = await get(id)
    const taken = await m.conversation.commit(async (tx) => {
      const items = (await tx.doc(InboxDoc, m.conversation.id)).items
      const inputs: Queued[] = []
      for (let index = 0; index < items.length;) {
        const item = items[index]!
        if (!queued(item)) { index++; continue }
        inputs.push(clone(item))
        tx.settleSubmission(item.id, { status: 'unanswered', reason: 'aborted' })
        items.splice(index, 1)
      }
      return inputs
    }, context)
    await m.conversation.abort(context)
    const returned: ReturnedMessage[] = []
    const withdrawn: MessageOrigin[] = []
    for (const item of taken) {
      const back = await yoursBack(id, item)
      if (back) returned.push(back)
      else withdrawn.push(inputOrigin(item.entry) ?? {})
    }
    if (withdrawn.length) {
      await note(id, `Stopped: ${await withdrawnFrom(withdrawn)} withdrawn.`)
      tellLater('stopped', id, { withdrawn })
    }
    return { returned }
  }
  /**
   * A waiting message taken out of the queue, given back to be written again (`ReturnedMessage`) if it's the user's own
   * (no `by` or `from`); undefined for another thread's or an extension's.
   */
  async function yoursBack(id: string, item: Queued): Promise<ReturnedMessage | undefined> {
    const origin = inputOrigin(item.entry)
    if (!origin || origin.by || origin.from) return undefined
    const content = item.content as ReturnedMessage['content']
    const { attachments, gone } = await attachmentsIn(attachmentsDir(dataDir, id), content)
    // Its images' pixels are in its attachments: not twice.
    const words = typeof content === 'string' ? content : content.map((block) => block.type === 'image' ? { type: 'image', mimeType: block.mimeType } : block)
    return { content: words, attachments, ...(gone.length ? { gone } : {}) }
  }
  /** Parse a submission id from RPC input, or reject as `invalid`. */
  function submissionIdOf(submission: string): SubmissionId {
    const sid = Number(submission) as SubmissionId
    if (!Number.isInteger(sid)) throw new RpcError('invalid', `No message ${submission} in this thread`)
    return sid
  }
  /** Status of a submission no longer in the inbox: `placed` or `settled`, else `not_found`. */
  async function settledSubmissionStatus(m: Mounted, sid: SubmissionId, submission: string): Promise<'placed' | 'settled'> {
    const record = await (await harness.submission(sid, context))?.status(context)
    if (!record || record.conversationId !== m.conversation.id) throw new RpcError('not_found', `No message ${submission} in this thread`)
    return record.status === 'placed' ? 'placed' : 'settled'
  }
  /**
   * Take back a message waiting its turn (`thread.withdraw`), out of the queue in one commit so it can't be placed
   * meanwhile: `withdrawn`, with it given back to write again when it's the user's own (`returned`); or what became of
   * it first, `placed` (gone in already) or `settled` (taken back, or done).
   */
  async function withdraw(id: string, submission: string): Promise<{ status: 'withdrawn' | 'placed' | 'settled'; returned?: ReturnedMessage }> {
    const m = await get(id)
    const sid = submissionIdOf(submission)
    const taken = await m.conversation.commit(async (tx) => {
      const items = (await tx.doc(InboxDoc, m.conversation.id)).items
      const index = items.findIndex((item) => item.id === sid)
      const found = items[index]
      if (!found || !queued(found)) return undefined
      const item = clone(found)
      tx.settleSubmission(item.id, { status: 'unanswered', reason: 'aborted' })
      items.splice(index, 1)
      return item
    }, context)
    if (!taken) return { status: await settledSubmissionStatus(m, sid, submission) }
    const returned = await yoursBack(id, taken)
    return { status: 'withdrawn', ...(returned ? { returned } : {}) }
  }
  /**
   * Promote a follow-up waiting in the inbox to a steer (`thread.steer`), in one commit so it can't be placed
   * meanwhile: `steers`, or what became of it first (`placed` or `settled`).
   */
  async function steer(id: string, submission: string): Promise<{ status: 'steers' | 'placed' | 'settled' }> {
    const m = await get(id)
    const sid = submissionIdOf(submission)
    const steers = await m.conversation.commit(async (tx) => {
      const item = (await tx.doc(InboxDoc, m.conversation.id)).items.find((i) => i.id === sid)
      if (!item || !queued(item)) return false
      item.mode = 'steer'
      return true
    }, context)
    if (steers) return { status: 'steers' }
    return { status: await settledSubmissionStatus(m, sid, submission) }
  }
  /** Who the messages withdrawn at a stop came from, as a transcript says it: "2 queued messages from Lead and 1 from …". */
  async function withdrawnFrom(withdrawn: MessageOrigin[]) {
    const counts = new Map<string, number>()
    for (const { by, from } of withdrawn) {
      // A thread gone since is named by its id.
      const sender = from ? await get(from).then((m) => info(from, m).title, () => `thread ${from}`) : by ? `the ${by} extension` : 'Superego'
      counts.set(sender, (counts.get(sender) ?? 0) + 1)
    }
    const parts = [...counts].map(([sender, n], index) => `${n}${index ? '' : ` queued message${n === 1 ? '' : 's'}`} from ${sender}`)
    return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!
  }

  return { stop, withdraw, steer }
}
