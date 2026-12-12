// What the agent waits on: its questions (ask_user) and forms (ask_ui), oldest first, as the thread's cards
// (`superego.cards`), each waiting on the user: the window draws each in full at the end of the transcript, where the
// agent asked, and above the composer a line about the one it answers. Answered, each stays there as its call's row
// (transcript.tsx), and in the deck's History.
import { useDispatch, useValue, type AnsweredFrom, type Card, type MachineEntry } from '@superegotools/app/ui'
import { cardVersion, type Reply, type ThreadInfo } from '@superegotools/protocol'
import { answerOf, partsOf } from './question.ts'
import { about, ANSWER, ASK_USER, WAITING, type Waiting as Entry } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** A question's Markdown as a card's title, in a line of plain words. */
const titleOf = (markdown: string) => markdown.replace(/\*\*|__|`/g, '').replace(/\s*\n\s*/g, ' ').trim()

/** The thread's agent's questions and forms waiting, as cards: none where the daemon half isn't set up. */
export function useAgentCards({ machine, thread }: Here): Card[] {
  const waiting = useValue<Entry[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  // `from`: where it was answered, when not here (a lead's board), kept with the answer.
  const answer = (id: string, reply: Partial<Reply>, from?: AnsweredFrom) =>
    dispatch(ANSWER, { id, ...reply, ...(from ? { from } : {}) }, { machine: machine.id, source: about.name })
  return waiting.map((entry): Card => {
    if (entry.tool === ASK_USER) {
      // What leads up to it (Markdown) the face; the question itself (its last paragraph) the title. One that ends in a
      // list or code is all context: no title of its own.
      const { context, ask } = partsOf(entry.question)
      const { options } = entry
      return {
        key: entry.id, version: cardVersion([entry.question, options]), at: entry.at, kind: 'Question', tone: 'ask', waits: true,
        title: titleOf(ask), face: context ? [{ type: 'markdown', text: context }] : [], options,
        pick: (index, from) => answer(entry.id, { text: options[index]!.label }, from),
        // A number typed picks that option.
        reply: { placeholder: options.length ? 'Or answer in your own words…' : 'Your answer…', send: (typed, from) => answer(entry.id, { text: answerOf(typed, options) }, from) },
      }
    }
    // A form: its blocks as the agent gave them, answering it.
    return {
      key: entry.id, version: cardVersion([entry.title, entry.blocks, entry.submit]), at: entry.at, kind: 'Question', tone: 'ask', waits: true,
      title: entry.title ?? '', face: entry.blocks,
      form: { ...(entry.submit ? { submit: entry.submit } : {}), send: (reply, from) => answer(entry.id, reply, from) },
      reply: { placeholder: 'Or answer in your own words…', send: (typed, from) => answer(entry.id, { text: typed }, from) },
    }
  })
}
