// What a thread's Claude Code waits on the user for, as the thread's cards (`superego.cards`), each a permission that
// waits: drawn by the window in full at the end of the transcript, oldest first, with a line above the composer about
// the one it answers. A tool call: Allow, Deny, and "Always allow …" when Claude Code offers to remember it; why it
// asks and what it would run or write under its title. A plan: Approve plan, Keep planning, the plan under it. ⌃1–⌃3
// pick them, ↑ from an empty composer highlights Allow (never Always, a deliberate pick); what's typed in the composer
// denies it, saying why or what to do instead.
import { STATUS_WORDS, useDispatch, useValue, type Card, type MachineEntry } from '@superegotools/app/ui'
import { BLOCK_LIMITS, cardVersion, type Block, type ThreadInfo } from '@superegotools/protocol'
import { about, ANSWER, SESSION_RECOVERY_KIND, WAITING, type Approval, type Choice } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

const isRecovery = (approval: Approval) => approval.kind === SESSION_RECOVERY_KIND

/** The answers an approval offers, in order (⌃1, ⌃2, ⌃3); "Always allow …" and "Start fresh" only on purpose. */
export function choicesOf(approval: Approval): { label: string; choice: Choice; deliberate?: boolean }[] {
  if (isRecovery(approval)) return [{ label: 'Retry', choice: 'allow' }, { label: 'Start fresh', choice: 'deny', deliberate: true }]
  if (approval.tool === 'ExitPlanMode') return [{ label: 'Approve plan', choice: 'allow' }, { label: 'Keep planning', choice: 'deny' }]
  return [{ label: 'Allow', choice: 'allow' }, { label: 'Deny', choice: 'deny' }, ...approval.always ? [{ label: approval.always, choice: 'always' as const, deliberate: true }] : []]
}

/** Text as much as a block holds: past it, cut. */
const clip = (text: string) => text.length > BLOCK_LIMITS.markdown ? `${text.slice(0, BLOCK_LIMITS.markdown - 1)}…` : text
/** Words as written, in Markdown: nothing in them taken for formatting. */
const literal = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&')

/** The language a tool's preview is in, for its code block. */
const languageOf = (tool: string) => tool === 'Bash' ? 'bash' : tool === 'Edit' || tool === 'MultiEdit' ? 'diff' : tool === 'Write' ? undefined : 'json'

/** What a card shows of an approval: the plan, a session recovery notice, or why it asks and what it would run or write. */
export function faceOf(approval: Approval): Block[] {
  if (isRecovery(approval)) return approval.preview ? [{ type: 'markdown', text: clip(approval.preview) }] : []
  if (approval.plan) return [{ type: 'markdown', text: clip(approval.plan) }]
  const language = languageOf(approval.tool)
  return [
    ...approval.reason ? [{ type: 'markdown' as const, text: clip(literal(approval.reason)) }] : [],
    ...approval.preview ? [{ type: 'code' as const, code: clip(approval.preview), ...(language ? { language } : {}) }] : [],
  ]
}

/** The thread's Claude Code's approvals waiting, as cards: none where the daemon half isn't set up. */
export function useApprovals({ machine, thread }: Here): Card[] {
  const waiting = useValue<Approval[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (approval: Approval, choice: Choice, message?: string) =>
    dispatch(ANSWER, { id: approval.id, choice, ...(message ? { message } : {}) }, { machine: machine.id, source: about.name })
  return waiting.map((approval): Card => {
    const recovery = isRecovery(approval)
    const plan = approval.tool === 'ExitPlanMode'
    const choices = choicesOf(approval)
    const face = faceOf(approval)
    const title = plan ? 'Approve this plan?' : approval.title
    return {
      key: approval.id, version: cardVersion([title, face, approval.always]), at: approval.at,
      kind: recovery ? 'Session' : STATUS_WORDS.permission, tone: recovery ? 'problem' : 'permission', waits: true, title, face,
      // ↑ from an empty composer lands on the first answer (Allow, Retry, Approve plan: once, never for good or Start fresh).
      options: choices.map(({ label, deliberate }) => ({ label, ...(deliberate ? { deliberate } : {}) })), safe: 0,
      pick: (index) => answer(approval, choices[index]!.choice),
      ...(recovery ? {} : {
        reply: { placeholder: plan ? 'Or say what to change in the plan…' : 'Or tell Claude what to do instead…', send: (typed) => answer(approval, 'deny', typed) },
      }),
    }
  })
}
