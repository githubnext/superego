// Extension notices and wake-budgeted unattended wakes (`threads.notice`, `threads.send` with `wake`).
import { randomUUID } from 'node:crypto'
import type { UserMessage } from '@earendil-works/pi-ai'
import { NOTE_ENTRY, RpcError, WAKES_PER_HOUR, type Json, type Note } from '@superegotools/protocol'
import type { ThreadNotice as NoticeInput, WakeBudget, Woken } from './extension.ts'
import { clone, context, type Mounted, type ThreadMeta } from './host.ts'
import { isArchived } from './thread-archive.ts'

const HOUR = 3_600_000

/**
 * A notice as its thread's agent is told it (`threads.notice`): whose it is, and that it isn't the user's words. Its
 * text may carry others' words (a process's output, a pull request's title): a `<notice` or `</notice` tag in it is
 * defused (`&lt;`), so it can't close the wrapper and read as from outside it, nor open one of its own.
 */
export const noticeForAgent = (from: string, text: string) => {
  const by = from.replace(/["<>\r\n]/g, (c) => c === '"' ? "'" : ' ')
  return `<notice from="${by}">\n${text.replace(/<(?=\s*\/?\s*notice\b)/gi, '&lt;')}\n</notice>\n(A notice ${by} showed the user in this thread, not a message from them.)`
}

export function createThreadNotices({
  get,
  updateMeta,
  ready,
  input,
  write: writing,
}: {
  get(id: string): Promise<Mounted>
  updateMeta(id: string, edit: (meta: ThreadMeta) => void): Promise<void>
  ready(id: string, m: Mounted, doing: string): Promise<void>
  input<A extends unknown[], R>(run: (id: string, ...args: A) => Promise<R>): (thread: string, ...args: A) => Promise<R>
  write<R>(run: () => Promise<R>): Promise<R>
}) {
  /** Each thread's wakes, one at a time: a wake is counted against its budget, and done, before the next is weighed. */
  const waking = new Map<string, Promise<unknown>>()

  /**
   * Wake thread `id` with `run` (an extension's unattended wake, `by` it), within its wake budget: every extension's
   * wakes of it `WAKES_PER_HOUR` an hour at most, and `budget.most` an hour of `by`'s about `budget.source`. Counted
   * once `run` went (kept with the thread, so a restart doesn't reset it); past either, not run, saying why.
   */
  function budgeted(id: string, by: { name: string; title: string }, budget: true | WakeBudget, run: () => Promise<void>): Promise<Woken> {
    const { source, most } = budget === true ? {} : budget
    const turn = (waking.get(id) ?? Promise.resolve()).then(async (): Promise<Woken> => {
      const now = Date.now()
      const recent = ((await get(id)).meta.woke ?? []).filter((w) => now - w.at < HOUR)
      const times = (n: number) => n === 1 ? 'once' : `${n} times`
      if (recent.length >= WAKES_PER_HOUR) return { woke: false, held: `The agent wasn't woken: extensions woke it ${times(WAKES_PER_HOUR)} in the last hour, the most they may.` }
      if (most !== undefined && recent.filter((w) => w.by === by.name && w.source === source).length >= most) {
        return { woke: false, held: `The agent wasn't woken: ${by.title} woke it ${times(most)}${source === undefined ? '' : ' about this'} in the last hour, the most it may.` }
      }
      await run()
      await updateMeta(id, (meta) => { meta.woke = [...recent, { at: now, by: by.name, ...(source !== undefined ? { source } : {}) }] })
      return { woke: true }
    })
    const settled = turn.catch(() => undefined)
    waking.set(id, settled)
    void settled.then(() => { if (waking.get(id) === settled) waking.delete(id) })
    return turn
  }

  /**
   * An extension's notice in a thread (`threads.notice`): a note that says whose it is, and, unless `agent` is false,
   * tells the agent of it (`agent`, else its text) as a user-role message nobody sent: placed at once when the thread is
   * idle, else where its run can next take it (between tool calls, or as it ends). It starts no run, and, as the
   * thread's newest entry, makes it done (unread) with the notice's text for what it says.
   */
  async function notice(id: string, by: { name: string; title: string }, { agent, wake, ...said }: NoticeInput, requestId?: string): Promise<Woken> {
    if (!said.text.trim()) throw new RpcError('invalid', 'A notice needs text')
    const m = await get(id)
    if (isArchived(m.meta)) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to tell it something.' })
    const told = agent === false ? undefined : (agent ?? said.text).trim()
    const write = async (held?: string) => {
      const data: Note = { ...said, by: by.name, ...(held ? { held } : {}) }
      const model: UserMessage[] | undefined = told ? [{ role: 'user', content: [{ type: 'text', text: noticeForAgent(by.title, told) }], timestamp: Date.now() }] : undefined
      await writing(() => m.conversation.submit({ type: 'write', ...(requestId ? { requestId } : {}), entry: { kind: NOTE_ENTRY, data: clone(data) as Json, ...(model ? { model } : {}) } }, context))
    }
    if (!wake) { await write(); return { woke: false } }
    // One that wakes the agent is its input: a run on it starts (after the one going), as a message's would. Past the
    // thread's wake budget, it's shown (and told) as any notice is, saying why it didn't wake it.
    if (!told) throw new RpcError('invalid', 'A notice that wakes the agent tells it something')
    await ready(id, m, 'wake it')
    const woken = await budgeted(id, by, wake, async () => {
      const data: Note = { ...said, by: by.name, wake: true }
      await m.conversation.submit({ type: 'input', content: [{ type: 'text', text: noticeForAgent(by.title, told) }], requestId: requestId ?? randomUUID(), whenBusy: 'followUp', entry: { kind: NOTE_ENTRY, data: clone(data) as Json } }, context)
    })
    if (woken.held) await write(woken.held)
    return woken
  }
  const wakeNotice = input(notice)

  return { notice, wakeNotice, budgeted }
}
