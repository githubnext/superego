// What both halves agree on: the tools' names, the live values, the actions, the setting, and what a project's records
// say about themselves (what's new, what stands, how one is named in a message).
import { currentDecision, decisionName, type Decision, type ExtensionAbout } from '@superegotools/protocol'

export const DECIDE = 'decide'
export const FIX = 'decision_fix'
export const PANE = 'decisions'

/** Each scope's records (`Decision[]`), by scope: a project's id, or the conversation's outside one (`scopeOfThread`). */
export const RECORDS = 'decisions.records'
/** What the user hasn't seen, counted by weight, by project (`Fresh`): the count on a project's row. */
export const FRESH = 'decisions.fresh'
export type Fresh = Record<string, { direction: number; notable: number }>
/** A notice in the thread that started another: what that one decided (`Made`). */
export const MADE = 'decisions.made'
/** `said`: each as it was then, for where the records aren't at hand. */
export type Made = { scope: string; ids: string[]; said: { choice: string; instead?: string }[] }

export const ACTIONS = {
  /** The user's: answer what's asked, and that they've had one on screen, or opened it. */
  answer: 'decisions.answer', seen: 'decisions.seen', opened: 'decisions.opened', change: 'decisions.change',
  list: 'decisions.list',
  /** Other extensions': put a question on record, say it was answered where it was asked, close it, say what it's about by another name, bring old ones along. */
  ask: 'decisions.ask', answered: 'decisions.answered', close: 'decisions.close', about: 'decisions.about', adopt: 'decisions.adopt',
} as const

/** Which decisions get the user's attention (an app setting): both weights, or `direction` alone, the rest folded. */
export const SHOW = 'decisions.show'
export type Show = 'balanced' | 'few'

/** How a message names one: `@decision:D9`. */
export const MENTION = 'decision'
/** What Change… starts a message with: sent with a decision pointed at, it's changed to what follows. */
export const INSTEAD = 'Do this instead: '

export const about = {
  name: 'decisions', version: '1.0.0', api: '^5.99', title: 'Decisions', group: 'agent', required: true, core: true, load: 'always',
  description: 'Keep the few choices worth knowing: agents record them, you see each as a small row, and change one by pointing at it.',
  panes: {
    [PANE]: {
      about: "the project's decisions: the user's to answer, new, standing and changed. Params: { id? }, one to show",
      shares: ['id'], key: [], instead: '`superego do decisions.list` lists what it shows',
    },
  },
} satisfies ExtensionAbout

/** The scope of a thread in no project: the conversation's, by its top thread. A project's id has no dot. */
export const conversationScope = (thread: string) => `t.${thread}`
export const isConversation = (scope: string) => scope.startsWith('t.')

/** Made by an agent and not on the user's screen since it was made or reworded. */
export const isNew = (d: Decision) => d.state === 'decided' && d.by === 'agent' && (d.seen ?? 0) < d.words

/** Whether it's shown open, or folded with the rest. What waits on the user always is. */
export const isShown = (d: Decision, show: Show) => d.state === 'asked' || show === 'balanced' || d.weight === 'direction'

/** How it's written in a message: by its id, whatever it's called by then. */
export const refOf = (d: Decision) => `@${MENTION}:${d.id}`

/** The decisions a message points at, as written, in order, each once. */
export const refsIn = (text: string): string[] =>
  [...new Set([...text.matchAll(/(?:^|\s)@decision:([\w-]+)/g)].map((m) => m[1]!))]

/** Those a message opens with: what it's about, and all that a change changes. */
export const leadingRefs = (text: string): string[] => refsIn(/^(?:\s*@decision:[\w-]+)+/.exec(text)?.[0] ?? '')

/** A message's words without the references it opens with: those are drawn as chips. */
export const withoutLeadingRefs = (text: string) => text.replace(/^(?:\s*@decision:[\w-]+)+\s*/, '')

/** The one a reference names: by its id, its number (any case), or what it was called before, where only one was. */
export function named(decisions: readonly Decision[], ref: string): Decision | undefined {
  const name = ref.trim().replace(/^@decision:/, '')
  const is = (other: string | undefined) => other?.toLowerCase() === name.toLowerCase()
  const before = decisions.filter((d) => d.names?.some(is))
  return decisions.find((d) => d.id === name) ?? decisions.find((d) => is(decisionName(d))) ?? (before.length === 1 ? before[0] : undefined)
}

/** Newest first; a question by when it was answered. */
const when = (d: Decision) => d.answer?.at ?? d.at
export const newestFirst = (a: Decision, b: Decision) => when(b) - when(a) || (b.number ?? Infinity) - (a.number ?? Infinity) || (a.id < b.id ? 1 : -1)

/** What it says after what was chosen: what it was instead of, what was answered, or what stands now. */
export function aside(d: Decision, all: readonly Decision[]): string | undefined {
  if (d.state === 'changed') {
    const now = currentDecision(all, d)
    return now !== d ? `now ${decisionName(now) ?? now.answer?.text ?? now.choice}` : d.answer?.by === 'agent' ? `closed: ${d.answer.text}` : `taken back${d.taken ? `: ${d.taken}` : ''}`
  }
  if (d.answer) return d.answer.text
  if (d.instead) return `instead of ${d.instead}`
  const was = all.filter((o) => d.replaces?.includes(o.id)).map((o) => decisionName(o) ?? o.choice)
  return was.length ? `replaces ${was.join(' and ')}` : undefined
}

/** Whether an id could be taken for a number (`D9`): none may, or a reference to one would find the other. */
export const isLikeNumber = (id: string) => /^d\d+$/i.test(id)
