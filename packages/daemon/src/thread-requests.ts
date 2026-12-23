// Asked for once (`start-once`): a thread started, replaced or handed off under a `requestId` is made once, however often
// it's asked: an answer lost with its link, a daemon stopped at any point, twice at the same moment. What was asked is
// kept in the catalogue in the very transaction that makes the thread, and its first message goes under the same id.
import { createHash } from 'node:crypto'
import type { ConversationId, Harness } from '@earendil-works/pi-durable'
import { RpcError } from '@superegotools/protocol'
import { Catalog, context } from './host.ts'

/** One asking: its id, and what was asked under it, hashed. */
export type ThreadRequest = { id: string; asked: string }

/** `value` with its keys in one order, so the same request reads the same however it was put together. */
const ordered = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(ordered)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, ordered(v)]))
      : value

export const requestOf = (id: string, what: object): ThreadRequest =>
  ({ id, asked: createHash('sha256').update(JSON.stringify(ordered(what))).digest('base64url') })

/** One at a time under each id: the next waits for what's under way, however it ends. */
export function oneAtATime() {
  const underWay = new Map<string, Promise<unknown>>()
  return async function once<T>(request: Pick<ThreadRequest, 'id'> | undefined, run: () => Promise<T>): Promise<T> {
    if (!request) return run()
    const before = underWay.get(request.id)
    const mine = (before ?? Promise.resolve()).then(run, run)
    underWay.set(request.id, mine)
    try { return await mine } finally { if (underWay.get(request.id) === mine) underWay.delete(request.id) }
  }
}

export function createThreadRequests({ harness }: { harness: Harness }) {
  const once = oneAtATime()

  /** The thread made under `request`, if one was. `conflict`, if it was asked for something else. */
  async function find(request: ThreadRequest, found?: () => void): Promise<string | undefined> {
    const kept = (await harness.snapshot(Catalog, context))?.requests
    const made = kept && Object.hasOwn(kept, request.id) ? kept[request.id] : undefined
    if (!made) return undefined
    found?.()
    if (made.asked !== request.asked) throw new RpcError('conflict', `Request ${request.id} was for something else already (thread ${made.thread})`)
    return String(made.thread)
  }

  /** The message sent to `thread` under this id, if one was. */
  const sent = (thread: string, id: string) =>
    harness.commit(async (tx) => (await tx.submissionByRequest(Number(thread) as ConversationId, id))?.id, context)

  return { once, find, sent }
}

export type ThreadRequests = ReturnType<typeof createThreadRequests>
