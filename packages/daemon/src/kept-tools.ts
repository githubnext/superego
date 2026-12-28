// A call under way finishes with the tool it began with. A thread's agent is set up anew at each message, also while a
// call is parked, and a parked call finds its tool again as it wakes: an extension the thread now goes without (turned
// off meanwhile, say) stays in its agent for those calls alone, until their round ends. Nothing new is offered or run
// from it: the model isn't asked before then, and a call of the round that hadn't begun is refused. Not for another
// kind of agent's turn (a runner's): it holds its tools itself, and has no rounds here to end.
//
// Kept parts go first in the agent's stored extensions, before this module's own part, so what's kept is read from
// there alone, over restarts, and the parts the thread has now come after and win.
import { AgentDoc, configure, defineExtension, GenerationTask, hook, LiveDoc, ToolTask, type AgentChange, type ConversationId, type Extension, type Harness, type Registry } from '@earendil-works/pi-durable'
import { context } from './host.ts'

const MARK = 'kept-tools'

export function createKeptTools(harness: Harness, registry: Registry) {
  const gives = (part: Extension | undefined, tool: string) => Boolean(part?.tools?.some((t) => t.name === tool))
  registry.install(defineExtension({
    name: MARK,
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, context) {
          const parts = (await api.agent(context)).extensions
          const now = parts.slice(parts.findIndex((p) => p.name === MARK) + 1)
          return parts.some((p) => gives(p, call.name)) && !now.some((p) => gives(p, call.name)) ? { block: `${call.name} is no longer available in this thread` } : undefined
        },
      }),
      // The round's results are in, and the model isn't asked yet.
      hook(GenerationTask, {
        async afterTools(_assistant, _results, api) {
          await harness.commit(async (tx) => {
            const { extensions } = await tx.doc(AgentDoc, api.conversationId)
            if (Array.isArray(extensions)) await configure(tx, api.conversationId, { extensions: extensions.slice(extensions.indexOf(MARK) + 1).map((name) => ({ name })) })
          }, context)
          return undefined
        },
      }),
    ],
  }))

  /** Set a conversation's agent up as `change` says, keeping the parts its calls under way need that `change` leaves out. */
  return (id: ConversationId, change: AgentChange & { extensions: readonly Extension[] }) => harness.commit(async (tx) => {
    const live = await tx.doc(LiveDoc, id)
    const calls = change.runner ? [] : [...live.tools ?? [], ...live.nestedTools ?? []]
    const missing = calls.filter((slot) => slot.status !== 'pending' && slot.status !== 'done' && !change.extensions.some((part) => gives(part, slot.name)))
    const { extensions: before } = await tx.doc(AgentDoc, id)
    const installed = registry.snapshot()
    const kept = missing.length && Array.isArray(before)
      ? before.filter((name) => missing.some((slot) => gives(installed.extension(name), slot.name))) : []
    await configure(tx, id, { ...change, extensions: kept.length ? [...kept, MARK].map((name) => ({ name })).concat(change.extensions) : change.extensions })
  }, context)
}
