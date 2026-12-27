// What both halves agree on: what it is, and the live value of suggestions, by thread.
import type { ExtensionAbout } from '@superegotools/protocol'

/** What each thread's user might send next: a scoped value by thread (`Suggested`, null for none). */
export const NEXT = 'suggestions.next'

/** A message the user might send next, as they'd type it; `skill`: the skill it runs (it opens with `$name`). */
export type Suggestion = { text: string; skill?: { name: string; description: string } }

/** The composer's command that archives the thread: a suggestion sends it as it is, and its chip shows it as a word. */
export const ARCHIVE = '/archive'

/** The composer's command that starts the thread over, in a new one like it: as `ARCHIVE`, sent as it is, shown as a word. */
export const CLEAR = '/clear'

/** What a thread's user might send next, after its last answer, or why asking failed. */
export type Suggested = { prompts: Suggestion[]; failed?: string }

/**
 * How a conversation not started yet might open (`OpeningParams` in, `Opened` out): asked of the draft's machine, which
 * reads its folder there. A method: the window asks once as a draft opens, and keeps the answer while it's open.
 */
export const OPENING = 'suggestions.opening'

/** Another conversation like the draft in its project (a lead on another machine): where, its title, what it last said. */
export type Peer = { machine: string; title: string; answer?: string }

/** What the opening ask is given: the draft's folder (on the machine asked), its profile and title, and its peers. */
export type OpeningParams = { cwd: string; profile?: string; title?: string; peers?: Peer[] }

/** Its answer: up to three first messages, none when there's nothing to say (or no model to ask). */
export type Opened = { prompts: string[] }

/**
 * The app's setting (Settings → Workspace → Prompt suggestions) letting a draft's openers use what the project's conversations on
 * other machines last said: off, only the draft's own machine's go with the ask.
 */
export const OTHER_MACHINES = 'suggestions.otherMachines'

/** The first version of this extension whose daemon half answers `suggestions.opening`. */
export const OPENING_SINCE = '^2.4'

export const about = {
  name: 'suggestions', version: '2.6.1', api: '^5.68', title: 'Prompt suggestions', group: 'agent',
  description: "After each answer, suggest what you might send next, a skill when one fits; in a new conversation, how it might open. A quick side call on the thread's machine reads the recent conversation; for a new one, its folder's branch, recent commits and open tickets, and what the project's other conversations on that machine last said (on your other machines too, if you turn that on in Settings → Workspace → Prompt suggestions).",
} satisfies ExtensionAbout
