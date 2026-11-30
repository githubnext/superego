// What the agent waits on: its questions (ask_user) and forms (ask_ui), oldest first, as the thread's asks
// (`superego.asks`): the window draws each in full at the end of the transcript, where the agent asked, and above the
// composer a line about the one it answers. Answered, each stays there as its call's row (transcript.tsx).
import { Blocks, useDispatch, useValue, type Ask, type MachineEntry } from '@superego/app/ui'
import type { Reply, ThreadInfo } from '@superego/protocol'
import { answerOf, partsOf } from './question.ts'
import { about, ANSWER, ASK_USER, WAITING, type Waiting as Entry } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** The thread's agent's questions and forms waiting, as asks: none where the daemon half isn't set up. */
export function useAgentAsks({ machine, thread }: Here): Ask[] {
  const waiting = useValue<Entry[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (id: string, reply: Partial<Reply>) => dispatch(ANSWER, { id, ...reply }, { machine: machine.id, source: about.name })
  return waiting.map((entry): Ask => {
    if (entry.tool === ASK_USER) {
      const { context, ask } = partsOf(entry.question)
      const { options } = entry
      return {
        id: entry.id, at: entry.at, context, question: ask, options,
        ...(ask ? {} : { line: context }),
        pick: (index) => answer(entry.id, { text: options[index]!.label }),
        // A number typed picks that option.
        reply: { placeholder: options.length ? 'Or answer in your own words…' : 'Your answer…', send: (typed) => answer(entry.id, { text: answerOf(typed, options) }) },
      }
    }
    return {
      id: entry.id, at: entry.at, ...(entry.title ? { question: entry.title } : {}),
      detail: <Blocks machine={machine} thread={thread} blocks={entry.blocks} host={{ by: 'agent', reply: (reply) => answer(entry.id, reply) }} {...(entry.submit ? { submitLabel: entry.submit } : {})} />,
      reply: { placeholder: 'Or answer in your own words…', send: (typed) => answer(entry.id, { text: typed }) },
    }
  })
}
