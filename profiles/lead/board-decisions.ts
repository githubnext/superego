// The board's decisions: what the lead asked with board_ask. They're the project's records, kept by the Decisions
// extension (numbered, answered and drawn everywhere by it); the lead keeps only which were cleared off its board
// (`State.off`). It hears of each as it changes (`lead.decision`), and passes the user's answer on to its agent.
// Before that extension there were only the lead's own (`State.decisions`): brought along once, with their ids.
import { bool, decisionName, defineAction, obj, opt, questionLine, RpcError, str, type AskedDecision, type DaemonApi, type Decision } from 'superego'
import type { Plan } from './shared.ts'

/** What the lead kept of a decision itself, before. */
type Before = {
  id: string; question: string; options: { label: string; description?: string; image?: string }[]; about: string[]; at: number; call?: string
  images?: string[]; open?: Decision['open']; answer?: { text: string; at: number; by: 'user' | 'lead'; on?: 'board' | 'thread' }
}
export type BoardDecisionsState = { plan?: Plan; off?: string[]; decisions?: Before[] }

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
/** What the lead and the user call one: its number, or its id until it has one. */
export const named = (d: Decision) => decisionName(d) ?? d.id

/** Whether a question is about a gate of the plan's, which is where the graph draws it: a go-ahead for this once, not a rule from here on. */
export const isGo = (plan: Plan | undefined, about: readonly string[]) => about.some((name) =>
  (plan?.waves ?? []).some((w) => w.lanes.some((l) => l.kind === 'gate' && (same(l.ref, name) || (l.title !== undefined && same(l.title, name))))))

export function createBoardDecisions<S extends BoardDecisionsState>({ superego, state, changed, relay, ownLead }: {
  superego: DaemonApi
  state: { get(leadId: string): Promise<S | undefined>; update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<void> }
  /** One of a lead's changed: its board says so. */
  changed(leadId: string): Promise<unknown>
  /** Said once under `key`, after all it's to be told already; `decision`, the one it's the answer to. */
  relay(leadId: string, words: string, key: string, decision?: string): Promise<void>
  ownLead(id: string): Promise<string>
}) {
  /** Each lead's as last read: what its board keeps showing while they can't be. */
  const last = new Map<string, AskedDecision[]>()
  const unread = new Set<string>()

  /** Every one the lead asked, cleared off its board or not. */
  const asked = async (leadId: string) => (await superego.call('decisions.of', { thread: leadId }) as unknown as AskedDecision[])
    .flatMap((d): AskedDecision[] => d.via === 'lead' && d.question !== undefined ? [{ ...d, options: d.options ?? [] }] : [])

  async function of(leadId: string): Promise<AskedDecision[]> {
    const s = await state.get(leadId)
    try {
      await carry(leadId)
      const now = (await asked(leadId)).filter((d) => !s?.off?.includes(d.id))
      last.set(leadId, now)
      unread.delete(leadId)
      return now
    } catch (error) {
      unread.add(leadId)
      if (!superego.signal.aborted) superego.problem(`Reading the board's decisions failed: ${message(error)}`)
      // What's still the lead's own stays on its board meanwhile: nothing that waits on the user goes unseen.
      return last.get(leadId) ?? (s?.decisions ?? []).map(carried).filter((d): d is AskedDecision => Array.isArray(d.options) && typeof d.question === 'string')
    }
  }

  /** One the lead kept itself as the project's record. One it can't be made of goes as it is: the extension sets it aside. */
  function carried(d: Before): Partial<Decision> {
    try {
      const { answer } = d
      return {
        id: d.id, state: !answer ? 'asked' : answer.by === 'user' ? 'decided' : 'changed', weight: 'notable', choice: questionLine(d.question) || 'A question', question: d.question, options: d.options, about: d.about,
        by: answer?.by === 'user' ? 'user' : 'agent', at: d.at, rev: 0, words: 1,
        // Asked before there was a list of what stands, go-aheads and rules alike: none becomes a rule by being brought along.
        once: true,
        ...(d.call ? { call: d.call } : {}), ...(d.images ? { images: d.images } : {}), ...(d.open ? { open: d.open } : {}),
        ...(answer ? { answer: { ...answer, by: answer.by === 'user' ? 'user' as const : 'agent' as const }, seen: 1 } : {}), ...(answer?.by === 'lead' ? { changedBy: 'agent' as const } : {}),
      }
    } catch { return d as unknown as Partial<Decision> } // Said by the extension, with what's wrong with it.
  }
  const carrying = new Map<string, Promise<void>>()
  /** What the lead kept itself, made the project's: gone from the lead's state only once the extension has them. Again after a stop between, it's the same. */
  function carry(leadId: string): Promise<void> {
    let now = carrying.get(leadId)
    if (!now) {
      now = (async () => {
        const before = (await state.get(leadId))?.decisions
        if (!before) return
        if (before.length) await superego.dispatch('decisions.adopt', { thread: leadId, decisions: before.map(carried), before })
        await state.update(leadId, (s) => {
          if (!s) return s
          const { decisions: _, ...rest } = s
          return rest as S
        })
        if (before.length) console.log(`lead: ${leadId}'s ${before.length} board ${before.length === 1 ? 'decision is' : 'decisions are'} the project's now`)
      })().finally(() => carrying.delete(leadId))
      carrying.set(leadId, now)
    }
    return now
  }

  /** What a lead is told of one the user answered: what they said, and what stands now where that's been changed since. */
  const supersededBy = async (leadId: string, id: string) => {
    const now = (await asked(leadId)).find((d) => d.id === id)?.now
    return now ? `\nIt no longer stands: ${now.name ? `${now.name}: ` : ''}${now.choice} does.` : ''
  }
  // Decisions' alone: an answer or a change is the lead's to act on, so no one else may say there was one; and it's told as
  // the records have it, whatever was said. `change`: one made to this one since, behind its answer.
  superego.action(defineAction({
    id: 'lead.decision', title: 'Tell a lead what the user decided', expose: [], quiet: true,
    params: obj({ thread: str(), decision: str(), answered: bool(), change: opt(obj({ id: str(), key: str(), text: str() })) }),
    async run({ thread, decision, answered, change }, context) {
      if (context.by !== 'decisions' || context.from) throw new RpcError('forbidden', 'Only Decisions says what the user decided')
      await ownLead(thread)
      const d = (await asked(thread)).find((x) => x.id === decision)
      if (answered && d?.answer?.by === 'user') await relay(thread, `Decision ${named(d)}: ${d.question}\n→ ${d.answer.text}`, `answer:${d.id}:${d.answer.at}`, d.id)
      if (change && d) {
        const all = await superego.call('decisions.all', { thread }) as unknown as Decision[]
        if (!all.some((c) => c.id === change.id && c.by === 'user')) throw new RpcError('not_found', 'No such change on record')
        await relay(thread, change.text, change.key)
      }
      await changed(thread)
      return null
    },
  }))

  return {
    of, carry, supersededBy,
    /** Whether they couldn't be read, last it was tried. */
    unread: (leadId: string) => unread.has(leadId),
    /** What was asked about a queued lane is about its thread, once that starts. */
    async rename(leadId: string, from: string, to: string) {
      await superego.dispatch('decisions.about', { thread: leadId, from, to }).catch((error: unknown) => superego.problem(`Saying a decision is about a lane that started failed: ${message(error)}`))
    },
    /** Take answered ones off the lead's board: they stay the project's. */
    async clear(leadId: string, which: (d: AskedDecision) => boolean): Promise<number> {
      const ids = (await of(leadId)).filter((d) => d.answer && which(d)).map((d) => d.id)
      if (ids.length) await state.update(leadId, (s) => ({ ...s, off: [...s?.off ?? [], ...ids] }) as S)
      return ids.length
    },
  }
}
export type BoardDecisions = ReturnType<typeof createBoardDecisions>
