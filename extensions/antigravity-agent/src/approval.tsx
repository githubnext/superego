// What a thread's Antigravity waits on the user for, as the thread's cards (`superego.cards`), each a permission that
// waits: drawn by the window in full at the end of the transcript, oldest first, what the call would run under its
// title, with a line above the composer about the one it answers: Allow, Deny, and "Always allow …" when Antigravity
// offers to remember it. ⌃1–⌃3 pick them, ↑ from an empty composer highlights Allow (never Always, a deliberate pick).
// ACP's answer carries no words, so what's typed in the composer denies it and goes to the thread as its next message.
import { useEffect, useRef } from 'react'
import { STATUS_WORDS, useDispatch, useValue, type Card, type MachineEntry } from '@superegotools/app/ui'
import { BLOCK_LIMITS, cardVersion, type Block, type ThreadInfo } from '@superegotools/protocol'
import { about, ANSWER, SESSION_RECOVERY_KIND, WAITING, type Approval, type Choice } from './shared.ts'

type Here = { machine: MachineEntry; thread: ThreadInfo }

const isRecovery = (approval: Approval) => approval.kind === SESSION_RECOVERY_KIND

/** The answers an approval offers, in order (⌃1, ⌃2, ⌃3), as Claude Agent's are; "Always allow …" only on purpose. */
export function choicesOf(approval: Approval): { label: string; choice: Choice; deliberate?: boolean }[] {
  if (isRecovery(approval)) return [{ label: 'Retry', choice: 'allow' }, { label: 'Start fresh', choice: 'deny', deliberate: true }]
  return [{ label: 'Allow', choice: 'allow' }, { label: 'Deny', choice: 'deny' }, ...approval.always ? [{ label: approval.always, choice: 'always' as const, deliberate: true }] : []]
}

/** What a card shows of an approval: what the call would run (its command, or its input), unless its title says it all. */
export function faceOf(approval: Approval): Block[] {
  const { preview } = approval
  if (!preview || preview === approval.title) return []
  const text = preview.length > BLOCK_LIMITS.markdown ? `${preview.slice(0, BLOCK_LIMITS.markdown - 1)}…` : preview
  if (isRecovery(approval)) return [{ type: 'markdown', text }]
  return [{ type: 'code', code: text, ...(approval.kind === 'execute' ? { language: 'bash' } : {}) }]
}

/** The thread's Antigravity's approvals waiting, as cards: none where the daemon half isn't set up. */
export function useApprovals({ machine, thread }: Here): Card[] {
  const waiting = useValue<Approval[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const on = { machine: machine.id, source: about.name }
  const answer = (approval: Approval, choice: Choice) => dispatch(ANSWER, { id: approval.id, choice }, on)
  // Remember follow-ups already sent for a waiting approval so retrying a failed deny never duplicates the message.
  const sentFollowUp = useRef(new Map<string, { text: string; requestId: string; sent: boolean }>())
  useEffect(() => {
    const live = new Set(waiting.map((a) => a.id))
    for (const id of sentFollowUp.current.keys()) {
      if (!live.has(id)) sentFollowUp.current.delete(id)
    }
  }, [waiting])
  return waiting.map((approval): Card => {
    const recovery = isRecovery(approval)
    const choices = choicesOf(approval)
    const face = faceOf(approval)
    return {
      key: approval.id, version: cardVersion([approval.title, face, approval.always]), at: approval.at,
      kind: recovery ? 'Session' : STATUS_WORDS.permission, tone: recovery ? 'problem' : 'permission', waits: true, title: approval.title, face,
      // ↑ from an empty composer lands on Allow / Retry: once, never for good or Start fresh.
      options: choices.map(({ label, deliberate }) => ({ label, ...(deliberate ? { deliberate } : {}) })), safe: 0,
      pick: (index) => answer(approval, choices[index]!.choice),
      ...(recovery ? {} : {
        reply: {
          placeholder: 'Or tell Antigravity what to do instead…',
          async send(typed) {
            let state = sentFollowUp.current.get(approval.id)
            if (!state?.sent) {
              const requestId = state && state.text === typed ? state.requestId : crypto.randomUUID()
              state = { text: typed, requestId, sent: false }
              sentFollowUp.current.set(approval.id, state)
              await dispatch('thread.send', { thread: thread.id, text: typed, requestId, whenBusy: 'followUp' }, on)
              state.sent = true
            }
            try {
              await answer(approval, 'deny')
              sentFollowUp.current.delete(approval.id)
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error)
              throw new Error(`Follow-up sent, but couldn't deny the approval: ${detail}`)
            }
          },
        },
      }),
    }
  })
}
