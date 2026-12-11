// What a thread's Claude Code waits on the user for, as the thread's asks (`superego.asks`): each approval drawn by the
// window in full at the end of the transcript, oldest first, with a line above the composer about the one it answers. A
// tool call: Allow, Deny, and "Always allow …" when Claude Code offers to remember it. A plan: Approve plan, Keep
// planning. ⌃1–⌃3 pick them, ↑ from an empty composer highlights Allow (never Always, a deliberate pick); what's typed
// in the composer denies it, saying why or what to do instead.
import { Markdown, useDispatch, useValue, type Ask, type MachineEntry } from '@superegotools/app/ui'
import type { ThreadInfo } from '@superegotools/protocol'
import { about, ANSWER, WAITING, type Approval, type Choice } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** The answers an approval offers, in order (⌃1, ⌃2, ⌃3); "Always allow …" only on purpose. */
export function choicesOf(approval: Approval): { label: string; choice: Choice; deliberate?: boolean }[] {
  if (approval.tool === 'ExitPlanMode') return [{ label: 'Approve plan', choice: 'allow' }, { label: 'Keep planning', choice: 'deny' }]
  return [{ label: 'Allow', choice: 'allow' }, { label: 'Deny', choice: 'deny' }, ...approval.always ? [{ label: approval.always, choice: 'always' as const, deliberate: true }] : []]
}

/** The thread's Claude Code's approvals waiting, as asks: none where the daemon half isn't set up. */
export function useApprovals({ machine, thread }: Here): Ask[] {
  const waiting = useValue<Approval[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (approval: Approval, choice: Choice, message?: string) =>
    dispatch(ANSWER, { id: approval.id, choice, ...(message ? { message } : {}) }, { machine: machine.id, source: about.name })
  return waiting.map((approval): Ask => {
    const plan = approval.tool === 'ExitPlanMode'
    const choices = choicesOf(approval)
    return {
      id: approval.id, at: approval.at, kind: 'permission',
      ...(approval.plan ? { context: <div className="claude-agent-approval__plan"><Markdown text={approval.plan} /></div> } : {}),
      // Its title as written (a command), not Markdown.
      question: plan ? 'Approve this plan?' : <span className="superego-selectable">{approval.title}</span>, line: plan ? 'Approve this plan?' : approval.title,
      ...(approval.reason || approval.preview ? {
        detail: (
          <>
            {approval.reason && <div className="claude-agent-approval__reason">{approval.reason}</div>}
            {approval.preview && <pre className="claude-agent-approval__preview superego-selectable">{approval.preview}</pre>}
          </>
        ),
      } : {}),
      // ↑ from an empty composer lands on the first answer (Allow, Approve plan: once, never for good).
      options: choices.map(({ label, deliberate }) => ({ label, ...(deliberate ? { deliberate } : {}) })), safe: 0,
      pick: (index) => answer(approval, choices[index]!.choice),
      reply: { placeholder: plan ? 'Or say what to change in the plan…' : 'Or tell Claude what to do instead…', send: (typed) => answer(approval, 'deny', typed) },
    }
  })
}
