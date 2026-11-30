// What a thread's Claude Code waits on the user for, as agent-ui draws what its agent waits on: each approval in full at
// the end of the transcript, oldest first, and above the composer a line about the one it answers, the oldest. A tool
// call: Allow, Deny, and "Always allow …" when Claude Code offers to remember it. A plan: Approve plan, Keep planning.
// ⌃1–⌃3 pick them, as for a question's options, and ↑ from an empty composer highlights Allow (never Always); what's typed in the composer denies it, saying why or what to do instead.
import { useState } from 'react'
import { Markdown, STATUS_WORDS, useDispatch, useValue, type MachineEntry } from '@superego/app/ui'
import type { ThreadInfo } from '@superego/protocol'
import { AnsweringLine, AskCard, Options, useAnswerKeys, useHighlight } from '@superego/agent-ui/inline'
import { about, ANSWER, WAITING, type Approval, type Choice } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** What the thread's Claude Code waits on: none where the daemon half isn't set up. */
const useWaiting = ({ machine, thread }: Here) => useValue<Approval[]>(machine, WAITING, { scope: thread.id }) ?? []

/** The answers an approval offers, in order (⌃1, ⌃2, ⌃3). */
export function choicesOf(approval: Approval): { label: string; choice: Choice }[] {
  if (approval.tool === 'ExitPlanMode') return [{ label: 'Approve plan', choice: 'allow' }, { label: 'Keep planning', choice: 'deny' }]
  return [{ label: 'Allow', choice: 'allow' }, { label: 'Deny', choice: 'deny' }, ...approval.always ? [{ label: approval.always, choice: 'always' as const }] : []]
}

/**
 * ↑ from an empty composer lands on the first answer (Allow, Approve plan: once, never for good), and ↑/↓ go through
 * the first two only: "Always allow …" is ⌃3 or a click, never ↑⏎ out of the habit of recalling the last message.
 */
const ARROWS = { first: 0, reach: 2 }

/** Answer an approval: its error, if it fails, for where it was answered to say. */
function useAnswerApproval(machine: MachineEntry, approval: Approval) {
  const dispatch = useDispatch()
  const [error, setError] = useState<string>()
  const answer = (choice: Choice, message?: string) => {
    setError(undefined)
    return dispatch(ANSWER, { id: approval.id, choice, ...(message ? { message } : {}) }, { machine: machine.id, source: about.name })
      .catch((e: Error) => { setError(e.message); throw e })
  }
  const pick = (index: number) => void answer(choicesOf(approval)[index]!.choice).catch((e: unknown) => console.error(e))
  return { answer, pick, error }
}

/** In the transcript, after its last message: each approval waiting, in the order asked. */
export function Approvals(here: Here) {
  const waiting = useWaiting(here)
  return (
    <>
      {waiting.map((approval, index) => (
        <AskCard key={approval.id} id={approval.id} shape="permission" word={STATUS_WORDS.permission} place={waiting.length > 1 ? `${index + 1} of ${waiting.length}` : undefined}>
          <ApprovalAsked machine={here.machine} approval={approval} answers={index === 0} />
        </AskCard>
      ))}
    </>
  )
}

function ApprovalAsked({ machine, approval, answers }: { machine: MachineEntry; approval: Approval; answers: boolean }) {
  const { pick, error } = useAnswerApproval(machine, approval)
  const active = useHighlight(`${machine.id}:${approval.id}`)
  const plan = approval.tool === 'ExitPlanMode'
  return (
    <>
      {approval.plan && <div className="claude-agent-approval__plan"><Markdown text={approval.plan} /></div>}
      <div className="claude-agent-approval__title superego-selectable">{plan ? 'Approve this plan?' : approval.title}</div>
      {approval.reason && <div className="claude-agent-approval__reason">{approval.reason}</div>}
      {approval.preview && <pre className="claude-agent-approval__preview superego-selectable">{approval.preview}</pre>}
      <Options options={choicesOf(approval)} keys={answers} active={answers ? active : undefined} pick={pick} />
      {error && <div className="claude-agent-approval__error" role="alert">{error}</div>}
    </>
  )
}

/** Above the composer, while Claude Code waits: which approval the composer answers, its words and keys going to it. */
export function Approving(here: Here) {
  const waiting = useWaiting(here)
  const first = waiting[0]
  if (!first) return null
  return <ApprovingOne key={first.id} machine={here.machine} approval={first} count={waiting.length} />
}

function ApprovingOne({ machine, approval, count }: { machine: MachineEntry; approval: Approval; count: number }) {
  const { answer, pick, error } = useAnswerApproval(machine, approval)
  const plan = approval.tool === 'ExitPlanMode'
  useAnswerKeys(`${machine.id}:${approval.id}`, choicesOf(approval).length, {
    placeholder: plan ? 'Or say what to change in the plan…' : 'Or tell Claude what to do instead…',
    submit: (typed) => answer('deny', typed),
  }, pick, ARROWS)
  return <AnsweringLine id={approval.id} text={plan ? 'Approve this plan?' : approval.title} count={count} error={error} />
}
