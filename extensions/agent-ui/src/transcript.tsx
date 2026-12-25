// The agent's UI in the transcript. ask_user and ask_ui: nothing while they wait (they're drawn in full at the
// transcript's end then, waiting.tsx), then the question with the answer it got, or the form locked on it. show_ui: its
// blocks, live for good (what's pressed is the user's next message). open_ui and update_ui: a line that opens the pane
// again.
import { Blocks, Markdown, Question, useDispatch, useMethod, useValue, type MachineEntry, type ToolCallProps } from '@superegotools/app/ui'
import { currentDecision, decisionName, type Decision, type ThreadInfo } from '@superegotools/protocol'
import { partsOf } from './question.ts'
import { useReplyToThread } from './reply.ts'
import { about, KIND, UPDATE, WAITING, type AskDetails, type From, type QuestionDetails, type Spec, type Waiting } from './shared.ts'

/** A question as the kit draws it: what leads up to it, and the question itself. */
const partsAsked = (text: string) => {
  const { context, ask } = partsOf(text)
  return { context, question: ask }
}

/** A failed call's message, its first line. */
const failure = (text: string) => text.split('\n')[0]

/** Whether the call waits on the user: drawn at the transcript's end meanwhile, not here. */
const useWaits = (machine: MachineEntry, thread: ThreadInfo, id: string) =>
  Boolean(useValue<Waiting[]>(machine, WAITING, { scope: thread.id })?.some((w) => w.id === id))

export function Asked({ machine, thread, call, result, live }: ToolCallProps) {
  const waits = useWaits(machine, thread, call.id)
  const details = (result?.details ?? live?.details) as QuestionDetails | undefined
  const question = details ?? { question: String(call.arguments.question ?? ''), options: [] }
  if (waits) return null
  if (!result) return <div className="agent-ui-note"><span className="agent-ui-note__q">? {partsOf(question.question).ask}</span> asking…</div>
  const answer = details?.answer
  const picked = answer === undefined ? -1 : question.options.findIndex((o) => o.label === answer)
  return (
    <section className="agent-ui-asked">
      <Question {...partsAsked(question.question)} options={question.options} picked={picked < 0 ? undefined : picked}>
        {details?.from && answer !== undefined
          ? <AnsweredThere from={details.from} answer={answer} />
          : picked < 0 && <div className="agent-ui-asked__answer">{answer !== undefined ? <>→ {answer}</> : result.isError ? failure(result.text) : 'Not answered'}</div>}
      </Question>
      {details?.decision && <OnRecord machine={machine} thread={thread} id={details.decision} />}
    </section>
  )
}

/** The decision a question became, by its number, and what stands where it was changed since. */
function OnRecord({ machine, thread, id }: { machine: MachineEntry; thread: ThreadInfo; id: string }) {
  const { data: scope } = useMethod<string>(machine.id, 'decisions.scope', { thread: thread.id }, { enabled: machine.state === 'connected' && !thread.copy })
  const all = useValue<Decision[]>(scope && machine.state === 'connected' && !thread.copy ? machine : undefined, 'decisions.records', { scope: scope ?? '' })
  const d = all?.find((o) => o.id === id)
  if (!d) return null
  const now = currentDecision(all!, d)
  const link = (o: Decision) => `[${decisionName(o) ?? 'a decision'}](decision:${o.id})`
  return <div className="agent-ui-asked__answer"><Markdown text={`On record as ${link(d)}${now !== d ? `, now ${link(now)}: ${plain(now.answer?.text ?? now.choice)}` : ''}`} compact /></div>
}

/** Words as Markdown shows them, its marks escaped. */
const plain = (text: string) => text.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`)

/** Answered elsewhere: where (its link back), and what, "Answered on the board: Hold". */
function AnsweredThere({ from, answer }: { from: From; answer?: string }) {
  return (
    <div className="agent-ui-asked__answer agent-ui-asked__from">
      <Markdown text={`Answered ${from.where}${answer !== undefined ? `: ${plain(answer)}` : ''}`} compact />
    </div>
  )
}

/** What the call drew: its details once it ran, else its arguments (a call still streaming in, or one that failed). */
function specOf({ call, result, live }: ToolCallProps): Spec | undefined {
  const details = (result?.details ?? live?.details) as Spec | undefined
  if (Array.isArray(details?.blocks)) return details
  const args = call.arguments as Partial<Spec>
  return Array.isArray(args.blocks) ? { blocks: args.blocks, ...(typeof args.title === 'string' ? { title: args.title } : {}) } : undefined
}

export function Shown(props: ToolCallProps) {
  const { machine, thread, result } = props
  const reply = useReplyToThread(machine, thread)
  const spec = specOf(props)
  if (result?.isError || !spec) return <div className="agent-ui-note">{result?.isError ? failure(result.text) : 'drawing…'}</div>
  // Done drawing, it stays live: pressing something later is the user's next message.
  return (
    <section className="agent-ui-blocks">
      {spec.title && <h3 className="agent-ui-blocks__title">{spec.title}</h3>}
      <Blocks key={props.call.id} machine={machine} thread={thread} blocks={spec.blocks} host={result ? { by: 'agent', reply: (r) => reply(spec.blocks, r) } : { by: 'agent' }} />
    </section>
  )
}

export function AskedUi(props: ToolCallProps) {
  const { machine, thread, call, result } = props
  const waits = useWaits(machine, thread, call.id)
  const details = (result?.details ?? props.live?.details) as AskDetails | undefined
  const spec = specOf(props)
  if (waits) return null
  if (details?.answer && spec) {
    return (
      <section className="agent-ui-blocks is-answered">
        {spec.title && <h3 className="agent-ui-blocks__title">{spec.title}</h3>}
        <Blocks machine={machine} thread={thread} blocks={spec.blocks} host={{ by: 'agent' }} answer={details.answer} {...(spec.submit ? { submitLabel: spec.submit } : {})} />
        {details.from && <AnsweredThere from={details.from} {...(details.answer.text !== undefined ? { answer: details.answer.text } : {})} />}
      </section>
    )
  }
  return (
    <div className="agent-ui-note">
      <span className="agent-ui-note__q">? {spec?.title ?? 'A question'}</span>{' '}
      {result ? (result.isError ? failure(result.text) : 'not answered') : 'asking…'}
    </div>
  )
}

export function Opened({ machine, thread, call, result }: ToolCallProps) {
  const dispatch = useDispatch()
  const details = result?.details as { id?: string; title?: string } | undefined
  const title = details?.title ?? String(call.arguments.title ?? call.arguments.id ?? 'UI')
  if (result?.isError) return <div className="agent-ui-note">▤ {title}: {failure(result.text)}</div>
  const id = details?.id
  const open = () => void dispatch('pane.open', { thread: thread.id, kind: KIND, title, params: { id } }, { machine: machine.id, source: about.name })
  return (
    <div className="agent-ui-note">
      ▤ {call.name === UPDATE ? 'updated' : 'opened'}{' '}
      {id ? <button type="button" className="agent-ui-note__link" onClick={open}>{title}</button> : <span>{title}…</span>}
    </div>
  )
}
