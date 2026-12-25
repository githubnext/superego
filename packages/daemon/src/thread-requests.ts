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

/**
 * How long a request is remembered: far past the longest anyone goes on asking (a start whose machine sleeps, or whose
 * home does), and not for good, as every thread a window starts has one.
 */
const REMEMBERED = 30 * 24 * 60 * 60_000
type Requests = Record<string, { thread: number; asked: string; at?: number }>
/** Those that may be asked again. One kept before it was said when counts from now. */
export const stillAsked = (requests: Requests, now = Date.now()): Requests =>
  Object.fromEntries(Object.entries(requests).filter(([, { at }]) => at === undefined || now - at < REMEMBERED).map(([id, request]) => [id, { ...request, at: request.at ?? now }]))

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

  /** What was sent to `thread` under this id says, once it's in the transcript. */
  const said = (thread: string, id: string) => harness.commit(async (tx) => {
    const entry = (await tx.submissionByRequest(Number(thread) as ConversationId, id))?.entry
    const messages = entry === undefined ? undefined : (await tx.entry(entry))?.model
    return messages?.flatMap((m) => typeof m.content === 'string' ? [m.content] : (m.content as readonly { type: string; text?: string }[]).flatMap((b) => b.type === 'text' ? [b.text ?? ''] : [])).join('\n')
  }, context)

  return { once, find, sent, said }
}

export type ThreadRequests = ReturnType<typeof createThreadRequests>
