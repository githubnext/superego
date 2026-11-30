// What the agent waits on: its questions (ask_user) and forms (ask_ui), oldest first. Each is drawn in full at the end of
// the transcript, where the agent asked (`Asking`); answered, it stays there as its call's row (transcript.tsx). Above
// the composer, one line says which the composer answers, the oldest, and takes you back to it (`Answering`).
import { useState, type ReactNode } from 'react'
import { Blocks, Markdown, STATUS_WORDS, useValue, type MachineEntry } from '@superego/app/ui'
import type { ThreadInfo } from '@superego/protocol'
import { AnsweringLine, AskCard, Options, plainLine, useAnswerKeys, useHighlight } from './inline.tsx'
import { answerOf, partsOf } from './question.ts'
import { useAnswer } from './reply.ts'
import { ASK_USER, WAITING, type Option, type Question, type Waiting as Entry } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** What the thread's agent waits on: none where the daemon half isn't set up. */
const useWaiting = ({ machine, thread }: Here) => useValue<Entry[]>(machine, WAITING, { scope: thread.id }) ?? []

/** In the transcript, after its last message: each question and form waiting, in the order asked. */
export function Asking(here: Here) {
  const waiting = useWaiting(here)
  return (
    <>
      {waiting.map((entry, index) => (
        <AskCard key={entry.id} id={entry.id} shape="question" word={STATUS_WORDS.question} place={waiting.length > 1 ? `${index + 1} of ${waiting.length}` : undefined}>
          {entry.tool === ASK_USER
            ? <QuestionAsked machine={here.machine} entry={entry} answers={index === 0} />
            : <FormAsked {...here} entry={entry} />}
        </AskCard>
      ))}
    </>
  )
}

/**
 * A question as the transcript shows it: the context the agent gave, the question itself, and the answers offered.
 * `options`: live (`pick`), or answered (`picked`). `children` under them: an answer in words, an error.
 */
export function QuestionView({ question, children, ...options }: { question: Question; children?: ReactNode } & Omit<Parameters<typeof Options>[0], 'options'>) {
  const { context, ask } = partsOf(question.question)
  return (
    <>
      {context && <div className="agent-ui-ask__context"><Markdown text={context} /></div>}
      {ask && <div className="agent-ui-ask__ask"><Markdown text={ask} /></div>}
      {question.options.length > 0 && <Options options={question.options} {...options} />}
      {children}
    </>
  )
}

/** The question the composer answers (`answers`) shows its keys and the highlight; any is answered by a click. */
function QuestionAsked({ machine, entry, answers }: { machine: MachineEntry; entry: Question & { id: string }; answers: boolean }) {
  const [error, setError] = useState<string>()
  const active = useHighlight(`${machine.id}:${entry.id}`)
  const send = useAnswer(machine, entry.id)
  const pick = (option: Option) => {
    setError(undefined)
    send({ text: option.label }).catch((e: Error) => { console.error(e); setError(e.message) })
  }
  return (
    <QuestionView question={entry} keys={answers} active={answers ? active : undefined} pick={(index) => pick(entry.options[index]!)}>
      {error && <div className="agent-ui-ask__error" role="alert">{error}</div>}
    </QuestionView>
  )
}

function FormAsked({ machine, thread, entry }: Here & { entry: Extract<Entry, { tool: 'ask_ui' }> }) {
  const answer = useAnswer(machine, entry.id)
  return (
    <>
      {entry.title && <div className="agent-ui-ask__ask">{entry.title}</div>}
      <Blocks machine={machine} thread={thread} blocks={entry.blocks} host={{ by: 'agent', reply: answer }} {...(entry.submit ? { submitLabel: entry.submit } : {})} />
    </>
  )
}

/** Above the composer, while anything waits: which one the composer answers, its words and keys going to it. */
export function Answering(here: Here) {
  const waiting = useWaiting(here)
  const first = waiting[0]
  if (!first) return null
  return first.tool === ASK_USER
    ? <AnsweringQuestion key={first.id} machine={here.machine} entry={first} count={waiting.length} />
    : <AnsweringForm key={first.id} machine={here.machine} entry={first} count={waiting.length} />
}

function AnsweringQuestion({ machine, entry, count }: { machine: MachineEntry; entry: Question & { id: string }; count: number }) {
  const [error, setError] = useState<string>()
  const send = useAnswer(machine, entry.id)
  const { options } = entry
  const answer = (text: string) => {
    setError(undefined)
    return send({ text }).catch((e: Error) => { setError(e.message); throw e })
  }
  // A number typed picks that option, as do ⌃1–⌃9, and ↑/↓ then ⏎ from an empty box.
  useAnswerKeys(`${machine.id}:${entry.id}`, options.length, {
    placeholder: options.length ? 'Or answer in your own words…' : 'Your answer…',
    submit: (typed) => answer(answerOf(typed, options)),
  }, (index) => void answer(options[index]!.label).catch((e: unknown) => console.error(e)))
  const { context, ask } = partsOf(entry.question)
  return <AnsweringLine id={entry.id} text={plainLine(ask || context)} count={count} error={error} />
}

function AnsweringForm({ machine, entry, count }: { machine: MachineEntry; entry: Extract<Entry, { tool: 'ask_ui' }>; count: number }) {
  const [error, setError] = useState<string>()
  const send = useAnswer(machine, entry.id)
  const answer = (text: string) => {
    setError(undefined)
    return send({ text }).catch((e: Error) => { setError(e.message); throw e })
  }
  useAnswerKeys(`${machine.id}:${entry.id}`, 0, { placeholder: 'Or answer in your own words…', submit: answer }, () => {})
  return <AnsweringLine id={entry.id} text={entry.title ?? 'The form above'} count={count} error={error} />
}
