// The board's questions: what the lead asked the user with board_ask, kept in its state (`State.asks`) and answered on
// the board or in its thread (`lead.answer`), each once: saved, kept, told, each step done again after a stop between. One that asked for a standing choice (`decision`) has its answer
// kept as the user's decision by the Decisions extension (`decisions.keep`), numbered there; a go-ahead, a gate's OK or
// a fact never is. The lead is told "Answered: <question> → <answer>", "(kept as D9)" when a decision came of it.
// What an earlier Lead kept elsewhere comes along once (`carry`): its own list from before decisions (`decisions`), and
// what it then put on record as the project's (Decisions' `asked`), those it cleared off its board (`off`) left there.
import { currentDecision, decisionName, decisionWords, defineAction, lit, obj, opt, RpcError, standingFor, str, union, type DaemonApi, type Decision, type Json } from 'superego'
import type { BoardAsk, DrawnAsk, Plan } from './shared.ts'

export type BoardAsksState = {
  plan?: Plan
  asks?: BoardAsk[]
  /** An earlier Lead's: its own list from before decisions, and those it cleared off its board while they were the project's. */
  decisions?: BoardAsk[]
  off?: string[]
}

/** How long an answer may be, as a decision's may. */
const ANSWER_MOST = 4_000
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Whether a question is about a gate of the plan's, which is where the graph draws it: a go-ahead for this once, never a decision. */
export const isGo = (plan: Plan | undefined, about: readonly string[]) => about.some((name) =>
  (plan?.waves ?? []).some((w) => w.lanes.some((l) => l.kind === 'gate' && (same(l.ref, name) || (l.title !== undefined && same(l.title, name))))))

/** What a question was when it was a record of the project's (its first version's), as the board keeps it. */
function fromRecord(d: Record<string, Json> & { kept?: boolean }): BoardAsk | undefined {
  if (typeof d.id !== 'string' || typeof d.question !== 'string' || typeof d.at !== 'number' || d.via !== 'lead') return undefined
  const answer = d.answer as { text?: unknown; at?: unknown; by?: unknown; on?: unknown } | undefined
  return {
    id: d.id, question: d.question, at: d.at, about: Array.isArray(d.about) ? d.about.filter((a): a is string => typeof a === 'string') : [],
    options: (Array.isArray(d.options) ? d.options : []) as BoardAsk['options'],
    ...(typeof d.call === 'string' ? { call: d.call } : {}), ...(Array.isArray(d.images) ? { images: d.images as string[] } : {}), ...(d.open ? { open: d.open as BoardAsk['open'] } : {}),
    // Asked for a standing choice: not a go-ahead, and kept as one once answered.
    ...(!d.once && (d.state === 'asked' || d.kept) ? { decision: { ...(Array.isArray(d.replaces) && typeof d.replaces[0] === 'string' ? { replaces: d.replaces[0] } : {}) } } : {}),
    ...(answer && typeof answer.text === 'string' && typeof answer.at === 'number'
      ? { answer: { text: answer.text, at: answer.at, by: answer.by === 'user' ? 'user' : 'lead', ...(answer.on === 'board' || answer.on === 'thread' ? { on: answer.on } : {}) } } : {}),
    ...(d.kept ? { kept: d.id } : {}),
  }
}

/** Whether this machine's Decisions extension is running, for a board to ask things of it. */
export const hasDecisions = (superego: DaemonApi) => superego.extensions().some((e) => e.name === 'decisions' && e.on)

export function createBoardAsks<S extends BoardAsksState>({ superego, state, changed, relay, ownLead }: {
  superego: DaemonApi
  state: { get(leadId: string): Promise<S | undefined>; update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<void> }
  /** One of a lead's changed: its board says so. */
  changed(leadId: string): Promise<unknown>
  /** Said once under `key`, after all it's to be told already; `kept`, the decision the answer was kept as. */
  relay(leadId: string, words: string, key: string, kept?: string): Promise<void>
  ownLead(id: string): Promise<string>
}) {
  const decisionsOn = () => hasDecisions(superego)
  /** The decisions of a lead's project, for what its answers were kept as: none where they can't be read (said). */
  async function records(leadId: string): Promise<readonly Decision[]> {
    if (!decisionsOn()) return []
    try { return await superego.call('decisions.all', { thread: leadId }) as unknown as Decision[] } catch (error) {
      if (!superego.signal.aborted) superego.problem(`Reading what the board's answers were kept as failed: ${message(error)}`)
      return []
    }
  }

  const carrying = new Map<string, Promise<void>>()
  /**
   * What an earlier Lead kept elsewhere, made this one's: once, the same again after a stop between. With Decisions off,
   * its own list alone, `off` kept as the mark that what it put on record there is still to come.
   */
  function carry(leadId: string): Promise<void> {
    let now = carrying.get(leadId)
    if (!now) {
      now = (async () => {
        const s = await state.get(leadId)
        const on = decisionsOn()
        if (s?.asks && !s.decisions && (!s.off || !on)) return
        const recorded = on ? await superego.call('decisions.asked', { thread: leadId }) as unknown as (Record<string, Json> & { kept?: boolean })[] : []
        await state.update(leadId, (was) => {
          const { decisions: before = [], off = [], ...rest } = was ?? {} as S
          const had = new Set([...rest.asks ?? [], ...before].map((a) => a.id))
          const brought = recorded.flatMap((d) => { const a = fromRecord(d); return a && !had.has(a.id) && !off.includes(a.id) ? [a] : [] })
          return { ...rest, asks: [...rest.asks ?? [], ...before, ...brought], ...(on ? {} : { off }) } as S
        })
        console.log(`lead: ${leadId}'s board questions are its own again`)
      })().finally(() => carrying.delete(leadId))
      carrying.set(leadId, now)
    }
    return now
  }

  /** A lead's questions as its board draws them, open or answered: each answer's decision by its number, and what stands in its place since. */
  async function of(leadId: string): Promise<DrawnAsk[]> {
    await carry(leadId).catch((error: unknown) => { if (!superego.signal.aborted) superego.problem(`Bringing the board's questions along failed: ${message(error)}`) })
    const s = await state.get(leadId)
    const asks = [...s?.asks ?? [], ...s?.decisions ?? []]
    if (!asks.some((a) => a.kept || a.decision?.replaces)) return asks
    const all = await records(leadId)
    return asks.map((a): DrawnAsk => {
      const d = a.kept ? all.find((o) => o.id === a.kept) : undefined
      if (d) {
        const now = standingFor(all, d.id)
        return { ...a, ...(decisionName(d) ? { name: decisionName(d)! } : {}), ...(now?.id === d.id ? {} : { now: { ...(now && decisionName(now) ? { name: decisionName(now)! } : {}), choice: now ? now.answer?.text ?? now.choice : currentDecision(all, d).changedBy === 'user' ? 'cleared' : 'taken back' } }) }
      }
      const over = !a.answer && a.decision?.replaces ? standingFor(all, a.decision.replaces) : undefined
      return over ? { ...a, replacing: { id: over.id, words: decisionWords(over) } } : a
    })
  }

  /** What a lead is told of an answer kept as a decision: what stands now where that's been changed since. */
  async function supersededBy(leadId: string, kept: string): Promise<string> {
    const all = await records(leadId)
    const d = all.find((o) => o.id === kept)
    const now = d && standingFor(all, d.id)
    return d && now?.id !== d.id ? `\nIt no longer stands${now ? `: ${decisionWords(now)} does` : ''}.` : ''
  }

  /** The user's answer kept as their decision, where the question asked for one: what the lead is told of that. */
  async function keep(leadId: string, a: BoardAsk, { text, on = 'board' }: NonNullable<BoardAsk['answer']>): Promise<{ id?: string; said: string }> {
    if (!a.decision) return { said: '' }
    if (!decisionsOn()) return { said: ' It isn’t kept as a decision: Decisions isn’t running here.' }
    try {
      const d = await superego.dispatch('decisions.keep', {
        thread: leadId, call: a.call ?? a.id, question: a.question, answer: text, about: a.about, on,
        ...(a.decision.replaces ? { replaces: a.decision.replaces } : {}),
      }) as Decision
      return { id: d.id, said: ` (kept as ${decisionName(d) ?? 'a decision'})` }
    } catch (error) {
      if (!superego.signal.aborted) superego.problem(`Keeping an answer on the board as a decision failed: ${message(error)}`)
      return { said: ` It isn’t kept as a decision: ${message(error)}` }
    }
  }

  /**
   * An answer saved (`pending`), then kept as a decision where its question asked for one, then told the lead, and only
   * then no longer pending: run again (`settle`) after a stop between, each step is the same once more (kept by its
   * call, told under its key).
   */
  const settling = new Map<string, Promise<void>>()
  function finish(leadId: string, id: string): Promise<void> {
    const key = `${leadId} ${id}`
    let now = settling.get(key)
    if (!now) {
      now = (async () => {
        const a = (await state.get(leadId))?.asks?.find((o) => o.id === id)
        if (!a?.pending || !a.answer) return
        const kept = await keep(leadId, a, a.answer)
        if (kept.id && kept.id !== a.kept) await state.update(leadId, (s) => ({ ...s, asks: (s?.asks ?? []).map((o) => o.id === id ? { ...o, kept: kept.id } : o) }) as S)
        await changed(leadId)
        await relay(leadId, `Answered: ${a.question}\n→ ${a.answer.text}${kept.said}`, `answer:${id}:${a.answer.at}`, kept.id)
        await state.update(leadId, (s) => ({ ...s, asks: (s?.asks ?? []).map((o) => o.id === id ? (({ pending: _, ...rest }) => rest)(o) : o) }) as S)
      })().finally(() => settling.delete(key))
      settling.set(key, now)
    }
    return now
  }

  // The user answers a question on the board, there or in the lead's thread (`on`, the board unless said): kept as
  // answered, as their decision where it asked for one, and the lead told. The window's alone: no thread answers as the user.
  superego.action(defineAction({
    id: 'lead.answer', title: 'Answer a question on the board', expose: ['ui'],
    params: obj({ id: str(), ask: str(), text: str({ minLength: 1 }), on: opt(union([lit('board'), lit('thread')])) }),
    async run({ id: leadId, ask: id, text: given, on = 'board' }, context) {
      if (context.by || context.from) throw new RpcError('forbidden', 'Only the user answers the board’s questions')
      await ownLead(leadId)
      await carry(leadId)
      const text = given.trim()
      if (text.length > ANSWER_MOST) throw new RpcError('invalid', `An answer is too long: ${ANSWER_MOST} characters at most`)
      // The first answer is kept: one given meanwhile (another window) is refused, saying what it was.
      let asked: BoardAsk | undefined
      await state.update(leadId, (s) => {
        asked = s?.asks?.find((a) => a.id === id)
        return asked && !asked.answer ? { ...s, asks: s!.asks!.map((a) => a === asked ? { ...a, answer: { text, at: Date.now(), by: 'user', on }, pending: true } : a) } as S : s
      })
      if (!asked) throw new RpcError('not_found', 'That question is no longer on the board')
      if (asked.answer) throw new RpcError('invalid', `That question is answered already: ${asked.answer.text}`)
      await finish(leadId, id)
      return null
    },
  }))

  return {
    of, carry, supersededBy,
    /** What was answered and not yet told, after a stop between: told now. */
    async settle(leadId: string) {
      for (const a of (await state.get(leadId))?.asks ?? []) if (a.pending) await finish(leadId, a.id)
    },
    /** Put a question on the board: the one its call put there already, asked again after a restart. */
    async ask(leadId: string, a: BoardAsk): Promise<BoardAsk> {
      await carry(leadId)
      let kept = a
      await state.update(leadId, (s) => {
        const had = s?.asks?.find((o) => o.call !== undefined && o.call === a.call)
        if (had) { kept = had; return s }
        return { ...s, asks: [...s?.asks ?? [], a] } as S
      })
      return kept
    },
    /** One the lead asked that was settled elsewhere or is moot: closed, with why. */
    async close(leadId: string, id: string, note: string) {
      await state.update(leadId, (s) => ({ ...s, asks: (s?.asks ?? []).map((a) => a.id === id && !a.answer ? { ...a, answer: { text: note, at: Date.now(), by: 'lead' } } : a) }) as S)
    },
    /** What was asked about a queued lane is about its thread, once that starts. */
    async rename(leadId: string, from: string, to: string) {
      await state.update(leadId, (s) => s?.asks ? { ...s, asks: s.asks.map((a) => ({ ...a, about: a.about.map((x) => x === from ? to : x) })) } : s)
    },
    /** Take answered ones off the board: what they were kept as stays the project's. */
    async clear(leadId: string, which: (a: BoardAsk) => boolean): Promise<number> {
      let cleared = 0
      await state.update(leadId, (s) => {
        const asks = (s?.asks ?? []).filter((a) => !a.answer || !which(a))
        cleared = (s?.asks?.length ?? 0) - asks.length
        return cleared ? { ...s, asks } as S : s
      })
      return cleared
    },
  }
}
export type BoardAsks = ReturnType<typeof createBoardAsks>
