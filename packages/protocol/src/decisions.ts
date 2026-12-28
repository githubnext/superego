// A project's decisions, as every half reads them: the staying, defining choices (a product decision, or a rule that
// has to hold for a reason; never an implementation detail), made by an agent (`decide`) or by the user's answer to a
// question that asked for one. The Decisions extension keeps them (extensions/decisions), each machine
// those of its own project's threads; the window draws each as the same row wherever it turns up. A question waiting on
// the user is no decision: it's an ask of whoever asked it (`superego.asks`), and only its answer may become one.
// Decided (it stands), then changed (crossed out, `to` what replaced it, or taken back by its agent, or cleared by the user).

/** A thread, by its machine's daemon id and its id there, titled as it was. */
export type DecisionThread = { machine: string; id: string; title: string }

/** (API ^5.99) One of a project's decisions. */
export type Decision = {
  /** Its own, for good: what everything refers to it by. Its number is how it's shown (`decisionName`). */
  id: string
  /** One per project on a machine. */
  number?: number
  /** What it was called before it was this project's (a conversation's `D1`), kept as names for it. */
  names?: string[]
  state: 'decided' | 'changed'
  /** What was chosen, as a sentence; of an answer, what was asked, in a line. */
  choice: string
  instead?: string
  why?: string
  /** What it's about: lanes, by their titles or ids. */
  about: string[]
  /** Who decided: an agent, or the user (their answer, or their change). */
  by: 'agent' | 'user'
  /** The thread that made it or asked what the user answered, and the thread that started that one, which hears of it. */
  thread?: DecisionThread
  parent?: { machine: string; id: string }
  at: number
  /** The revision of its list it last changed at. */
  rev: number
  /** Which wording of it this is, from 1: reworded, it's new to the user again. */
  words: number

  /** Of the user's answer: what was asked, whole, in Markdown (the question its last paragraph). */
  question?: string
  /** The user's answer, and where they gave it: on a board, or in the thread that asked. */
  answer?: { text: string; at: number; on?: 'board' | 'thread' }

  /** The ids of those it replaced. */
  replaces?: string[]
  /** Changed: what stands instead, who said so, and why it was taken back when nothing does (cleared, where the user said so). */
  to?: string
  changedBy?: 'agent' | 'user'
  taken?: string

  /** (API ^5.103) The boards, by their threads' ids, it was cleared from as it's worded now: it stands, folded away there. */
  clearedFrom?: string[]

  /** The wording the user last had on screen; whether they've opened it. */
  seen?: number
  opened?: true
  /** When the run that made it ended: whoever started it hears of it from then. */
  ended?: number
}

/** What the user calls it: `D9`. Undefined until it has a number. */
export const decisionName = (d: Pick<Decision, 'number'>): string | undefined => d.number === undefined ? undefined : `D${d.number}`

/** What a question asks, in a line: its last paragraph, as plain words. */
export const questionLine = (question: string): string =>
  question.trim().split(/\n[ \t]*\n/).at(-1)!.replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim()

/** What stands where `d` was: the last of what replaced it, itself when nothing did. */
export function currentDecision(all: readonly Decision[], d: Decision): Decision {
  let now = d
  for (const passed = new Set([d.id]); now.state === 'changed' && now.to !== undefined && !passed.has(now.to);) {
    const next = all.find((o) => o.id === now.to)
    if (!next) break
    passed.add(next.id)
    now = next
  }
  return now
}

/**
 * What an answer would replace, as it stands now: the decision `ref` names (its id, or its number, any case), or what
 * stands in its place since; nothing where that was taken back or there's none.
 */
export function standingFor(all: readonly Decision[], ref: string): Decision | undefined {
  const name = ref.trim().toLowerCase()
  const target = all.find((d) => d.id === ref.trim()) ?? all.find((d) => decisionName(d)?.toLowerCase() === name)
  const now = target && currentDecision(all, target)
  return now?.state === 'decided' ? now : undefined
}
/** One in a line, for the user: its number, and what was chosen, or asked and answered. */
export const decisionWords = (d: Decision): string => `${decisionName(d) ? `${decisionName(d)}: ` : ''}${d.choice}${d.answer ? ` → ${d.answer.text}` : ''}`
