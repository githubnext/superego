// What a thread's Antigravity waits on the user for, as the thread's asks (`superego.asks`): each approval drawn by the
// window in full at the end of the transcript, oldest first, with a line above the composer about the one it answers:
// Allow, Deny, and "Always allow …" when Antigravity offers to remember it. ⌃1–⌃3 pick them, ↑ from an empty composer
// highlights Allow (never Always, a deliberate pick). ACP's answer carries no words, so what's typed in the composer
// denies it and goes to the thread as its next message.
import { useDispatch, useValue, type Ask, type MachineEntry } from '@superegotools/app/ui'
import type { ThreadInfo } from '@superegotools/protocol'
import { about, ANSWER, WAITING, type Approval, type Choice } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

/** The answers an approval offers, in order (⌃1, ⌃2, ⌃3), as Claude Agent's are; "Always allow …" only on purpose. */
export function choicesOf(approval: Approval): { label: string; choice: Choice; deliberate?: boolean }[] {
  return [{ label: 'Allow', choice: 'allow' }, { label: 'Deny', choice: 'deny' }, ...approval.always ? [{ label: approval.always, choice: 'always' as const, deliberate: true }] : []]
}

/** The thread's Antigravity's approvals waiting, as asks: none where the daemon half isn't set up. */
export function useApprovals({ machine, thread }: Here): Ask[] {
  const waiting = useValue<Approval[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const on = { machine: machine.id, source: about.name }
  const answer = (approval: Approval, choice: Choice) => dispatch(ANSWER, { id: approval.id, choice }, on)
  return waiting.map((approval): Ask => {
    const choices = choicesOf(approval)
    return {
      id: approval.id, at: approval.at, kind: 'permission',
      // Its title as written (a command), not Markdown.
      question: <span className="superego-selectable">{approval.title}</span>, line: approval.title,
      ...(approval.preview && approval.preview !== approval.title ? {
        detail: <pre className="antigravity-agent-approval__preview superego-selectable">{approval.preview}</pre>,
      } : {}),
      // ↑ from an empty composer lands on Allow: once, never for good.
      options: choices.map(({ label, deliberate }) => ({ label, ...(deliberate ? { deliberate } : {}) })), safe: 0,
      pick: (index) => answer(approval, choices[index]!.choice),
      reply: {
        placeholder: 'Or tell Antigravity what to do instead…',
        async send(typed) {
          await answer(approval, 'deny')
          await dispatch('thread.send', { thread: thread.id, text: typed, requestId: crypto.randomUUID(), whenBusy: 'followUp' }, on)
        },
      },
    }
  })
}
