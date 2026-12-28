// What the agent waits on: its questions (ask_user) and forms (ask_ui), oldest first, as the thread's asks
// (`superego.asks`): the window draws each in full at the end of the transcript, where the agent asked, and above the
// composer a line about the one it answers. One whose answer would replace a decision says which.
// Answered, each stays there as its call's row (transcript.tsx).
import { useDispatch, useMethod, useValue, type AnsweredFrom, type Ask, type MachineEntry } from '@superegotools/app/ui'
import { compareVersion, decisionName, decisionWords, standingFor, type Decision, type Reply, type ThreadInfo } from '@superegotools/protocol'
import { answerOf, partsOf } from './question.ts'
import { about, ANSWER, ASK_USER, WAITING, type Waiting as Entry } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** A question's Markdown as an ask's title, in a line of plain words. */
const titleOf = (markdown: string) => markdown.replace(/\*\*|__|`/g, '').replace(/\s*\n\s*/g, ' ').trim()

/** Words as Markdown shows them, its marks escaped. */
const escaped = (text: string) => text.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`)

/** The thread's agent's questions and forms waiting, as asks: none where the daemon half isn't set up. */
export function useAgentAsks({ machine, thread }: Here): Ask[] {
  const waiting = useValue<Entry[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  // One whose answer would replace a decision says which, as that stands now.
  const replaces = waiting.some((w) => w.decision?.replaces) && machine.state === 'connected' && !thread.copy
  const { data: scope } = useMethod<string>(machine.id, 'decisions.scope', { thread: thread.id }, { enabled: replaces })
  const records = useValue<Decision[]>(replaces && scope ? machine : undefined, 'decisions.records', { scope: scope ?? '' })
  const replacing = (ref: string | undefined): { type: 'markdown'; text: string }[] => {
    const over = ref && records ? standingFor(records, ref) : undefined
    return over ? [{ type: 'markdown', text: `Your answer replaces ${escaped(decisionWords(over)).replace(`${decisionName(over)}:`, `[${decisionName(over)}](decision:${over.id}):`)}` }] : []
  }
  // `from`: where it was answered, when not here (a lead's board), kept with the answer.
  // Its thread said to a machine that takes it (agent-ui 1.6).
  const mine = compareVersion(machine.extensions?.find((e) => e.name === about.name)?.version ?? '', '1.6.0') >= 0 ? { thread: thread.id } : {}
  const answer = (id: string, reply: Partial<Reply>, from?: AnsweredFrom) =>
    dispatch(ANSWER, { id, ...mine, ...reply, ...(from ? { from } : {}) }, { machine: machine.id, source: about.name })
  return waiting.map((entry): Ask => {
    if (entry.tool === ASK_USER) {
      // What leads up to it (Markdown) the face; the question itself (its last paragraph) the title. One that ends in a
      // list or code is all context: no title of its own.
      const { context, ask } = partsOf(entry.question)
      const { options } = entry
      return {
        key: entry.id, at: entry.at, kind: 'Question', tone: 'ask',
        title: titleOf(ask), face: [...(context ? [{ type: 'markdown' as const, text: context }] : []), ...replacing(entry.decision?.replaces)], options,
        pick: (index, from) => answer(entry.id, { text: options[index]!.label }, from),
        // A number typed picks that option.
        reply: { placeholder: options.length ? 'Or answer in your own words…' : 'Your answer…', send: (typed, from) => answer(entry.id, { text: answerOf(typed, options) }, from) },
      }
    }
    // A form: its blocks as the agent gave them, answering it.
    return {
      key: entry.id, at: entry.at, kind: 'Question', tone: 'ask',
      title: entry.title ?? '', face: entry.blocks,
      form: { ...(entry.submit ? { submit: entry.submit } : {}), send: (reply, from) => answer(entry.id, reply, from) },
      reply: { placeholder: 'Or answer in your own words…', send: (typed, from) => answer(entry.id, { text: typed }, from) },
    }
  })
}
