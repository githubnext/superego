// A project's decisions, as every half reads them: a question put to the user and a choice made are one record, kept
// under one number. The Decisions extension keeps them (extensions/decisions), each machine those of its own project's
// threads; Lead's board draws those it asked; the window draws each as the same row wherever it turns up.
// Asked (it waits on the user), then decided (it stands, by the user or an agent), then changed (crossed out, `to` what
// replaced it, or taken back).

import type { Json } from './settings.ts'

/** `direction`: it changes where the project goes, or goes against what the user said. `notable`: the user will notice it. */
export type DecisionWeight = 'direction' | 'notable'
export const DECISION_WEIGHTS: readonly DecisionWeight[] = ['direction', 'notable']

/** An answer offered to a question: `image`, what it looks like (a whole path on the asking thread's machine). */
export type DecisionOption = { label: string; description?: string; image?: string }

/** A pane a question links to (a mockup's page, a file): its kind, and that kind's params. */
export type DecisionOpen = { label: string; kind: string; params?: { [key: string]: Json } }

/** A thread, by its machine's daemon id and its id there, titled as it was. */
export type DecisionThread = { machine: string; id: string; title: string }

/** (API ^5.99) One of a project's decisions. */
export type Decision = {
  /** Its own, for good: what everything refers to it by. Its number is how it's shown (`decisionName`). */
  id: string
  /** One per project on a machine. (An older Lead's questions have none.) */
  number?: number
  /** What it was called before it was this project's (a conversation's `D1`), kept as names for it. */
  names?: string[]
  state: 'asked' | 'decided' | 'changed'
  weight: DecisionWeight
  /** What was chosen, as a sentence; of a question, what it asks, in a line. */
  choice: string
  instead?: string
  why?: string
  /** What it's about: lanes, by their titles or ids. */
  about: string[]
  /** Who decided. A question is the agent's until it's answered. */
  by: 'agent' | 'user'
  /** The thread that made or asked it, and the thread that started that one, which hears of it. */
  thread?: DecisionThread
  parent?: { machine: string; id: string }
  at: number
  /** The revision of its list it last changed at. */
  rev: number
  /** Which wording of it this is, from 1: reworded, it's new to the user again. */
  words: number

  /** A question's: whole, in Markdown (the question its last paragraph), and what it shows. */
  question?: string
  options?: DecisionOption[]
  images?: string[]
  open?: DecisionOpen
  /** The tool call that asked, and the extension that asked it, which hears the answer. */
  call?: string
  via?: string
  /** A go-ahead for one occasion ("Push now?"), not how things are from here on. */
  once?: true
  /** The answer: the user's, or an agent's that closed the question. `on`: where the user gave it. */
  answer?: { text: string; at: number; by: 'user' | 'agent'; on?: 'board' | 'thread' | 'pane' }

  /** The ids of those it replaced, or would once answered. */
  replaces?: string[]
  /** An open question's: what its answer would replace as it was asked, by its id and wording. Answered over another, it's asked again. */
  over?: { id: string; words: number }
  /** Changed: what stands instead, who said so, and why it was taken back when nothing does. */
  to?: string
  changedBy?: 'agent' | 'user'
  taken?: string

  /** The wording the user last had on screen; whether they've opened it. */
  seen?: number
  opened?: true
  /** When the run that made it ended: whoever started it hears of it from then. */
  ended?: number
}

/** A question on record: asked by an agent, open or answered. */
export type AskedDecision = Decision & {
  question: string; options: DecisionOption[]
  /** Changed since it was answered: what stands instead. */
  now?: { name?: string; choice: string }
  /** Open: what an answer would replace, as it stands now. */
  replacing?: { id: string; words: string }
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

/** What the answer to an open question would replace, as it stands now: nothing, where that was taken back. */
export function replacedBy(all: readonly Decision[], d: Decision): Decision | undefined {
  const target = d.state === 'asked' && d.replaces ? all.find((o) => o.id === d.replaces![0]) : undefined
  const now = target && currentDecision(all, target)
  return now?.state === 'decided' ? now : undefined
}
/** One in a line, for the user: its number, and what was chosen, or asked and answered. */
export const decisionWords = (d: Decision): string => `${decisionName(d) ? `${decisionName(d)}: ` : ''}${d.choice}${d.answer ? ` → ${d.answer.text}` : ''}`
