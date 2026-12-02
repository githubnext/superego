// Asking a model how a conversation not started yet (a draft: an empty lead conversation, say) might open: where it'll
// work in (the folder's branch and what isn't committed or pushed, its recent commits, its open tk tickets) and the
// threads like it elsewhere in the project (their titles and last answers) in, three short first messages out at most.
import { ARCHIVE, type Peer } from './shared.ts'
import { promptsOf, stateLine, type ThreadState } from './suggest.ts'

/** How the folder stands, as the daemon found it: each part absent when unknown. */
export type FolderState = Pick<ThreadState, 'branch' | 'uncommitted' | 'unpushed'> & {
  /** Its newest commits' subjects, newest first. */
  commits?: string[]
  /** Its open tk tickets (`.tickets/`), each in a line: "[in progress] Fix the date parser". */
  tickets?: string[]
}

/** What the draft is: where it works, the profile it starts on and its title. */
export type Opening = { cwd: string; profile?: string; title?: string }

/** At most this many openers. */
export const OPENERS = 3
/** A peer's last answer, as the model reads it: cut to this many characters. */
const ANSWER = 600

export const OPENING_SYSTEM = `You suggest how a user might open a new conversation with their coding agent: the first message they'd send it.
You get where it will work (its folder: the git branch, what isn't committed or pushed, the recent commits, open tickets) and, when there are any, the project's other conversations like it (on other machines, say): their titles and what they last said.

Suggest up to ${OPENERS} first messages, each a different direction, concrete to what's there: a ticket to take on, unfinished work to land, the next step the recent commits point to. Leave what another conversation is already on to it. Each is the user's own words, short, 2 to 8 words: "Take on the date parser ticket", "Land the uncommitted fix", "Profile the indexer". No greetings, no questions, no ids or paths unless needed. With nothing to go on, suggest none.

Reply with JSON only: {"suggestions": ["..."]}`

/** A text in one line, cut at a word to `limit` characters. */
const line = (text: string, limit: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= limit ? flat : `${flat.slice(0, limit).replace(/\s+\S*$/, '')}…`
}

/** What the model is asked: the draft, its folder's state and its peers. */
export function openingRequestOf(opening: Opening, state: FolderState | undefined, peers: readonly Peer[] = []): { systemPrompt: string; prompt: string } {
  const parts: string[] = []
  const what = [opening.title && `"${line(opening.title, 80)}"`, opening.profile && `on the ${opening.profile} profile`].filter(Boolean).join(', ')
  parts.push(`A new conversation${what ? ` (${what})` : ''}, in ${opening.cwd}.`)
  const git = stateLine(state)
  if (state?.branch !== undefined) parts.push(`Git: on ${state.branch}${git ? `; ${git}` : ''}.`)
  if (state?.commits?.length) parts.push(`Recent commits, newest first:\n${state.commits.map((c) => `- ${line(c, 120)}`).join('\n')}`)
  if (state?.tickets?.length) parts.push(`Open tickets:\n${state.tickets.map((t) => `- ${line(t, 120)}`).join('\n')}`)
  if (peers.length) {
    parts.push(`The project's other conversations like it:\n${peers.map((p) => `- On ${p.machine}, "${line(p.title, 80)}"${p.answer ? `, last said: ${line(p.answer, ANSWER)}` : ''}`).join('\n')}`)
  }
  return { systemPrompt: OPENING_SYSTEM, prompt: `${parts.join('\n\n')}\n\nThe user's likely first messages, as JSON:` }
}

/** The openers in a model's reply: its JSON's messages, short and distinct, no composer commands, `OPENERS` at most. */
export const openersOf = (reply: string): string[] =>
  promptsOf(reply).filter((p) => p !== ARCHIVE && !/^[/$]/.test(p)).slice(0, OPENERS)
