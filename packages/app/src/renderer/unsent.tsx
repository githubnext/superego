// What the user sent that nobody answered for (attempts.ts), where it was sent from: a message at its thread's end, as the
// bubble it'll be; a thread asked for, in the draft or New thread it was asked for from. Each by itself: sent again as it
// was, taken back to the box to change, or dismissed.
import { useState, type ReactNode } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { ask, dismiss, takeOff, useAttempts, type Attempt } from './attempts.ts'
import { sentFrom } from './hand-over.ts'
import { Bubble } from './job-row.tsx'
import { isReadable } from './machine-state.ts'
import { useRegistry } from './registry.tsx'
import { giveBack } from './returned.ts'
import { sayFailure } from './sidebar/state.ts'
import { startAgain, type Started } from './start-once.ts'
import { useMachines } from './state.tsx'

const wordsOf = ({ call }: Attempt) => String(call.params.text ?? call.params.prompt ?? '')

function Actions({ attempt, label, onAgain, onBack }: { attempt: Attempt; label: string; onAgain(): void; onBack(attempt: Attempt): void }) {
  const dispatch = useRegistry().router.dispatch
  const machine = useMachines().find((m) => m.id === attempt.call.machine)
  const act = (words: string, run: () => void, disabled = false) => <button type="button" className="job-row__log-button" disabled={disabled} onClick={run}>{words}</button>
  return (
    <>
      {!attempt.lost?.length && act(label, onAgain, !isReadable(machine))}
      {act('Take back', () => { const back = takeOff(attempt.id); if (back) onBack(back) })}
      {act('Dismiss', () => dismiss(attempt.id, dispatch))}
    </>
  )
}
/** What's known of it, and why. */
const said = (words: string, { why = '' }: Attempt) => `${words}: ${why.replace(/\.$/, '')}.`
const lostNote = ({ lost }: Attempt) => lost?.length ? ` ${lost.join(', ')} ${lost.length === 1 ? 'was' : 'were'} too large to keep.` : ''

/** A thread's messages nobody answered for. */
export function UnsentMessages({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const dispatch = useRegistry().router.dispatch
  const unsent = useAttempts(sentFrom({ machine: machine.id, thread: thread.id })).filter((a) => a.state !== 'going')
  return <>{unsent.map((attempt) => (
    <Bubble key={attempt.id} id={attempt.id} state="failed" text={wordsOf(attempt)} files={attempt.files.length ? attempt.files : (attempt.lost ?? []).map((name) => ({ name }))}>
      <span className="held-message__failed superego-selectable">{said(attempt.state === 'refused' ? 'Not sent' : 'May not have arrived', attempt)}{lostNote(attempt)}</span>
      <Actions attempt={attempt} label="Send again" onAgain={() => void ask(dispatch, attempt.id, 'composer', { again: true })}
        onBack={(back) => giveBack(machine.id, thread.id, [{ content: wordsOf(back), attachments: back.files }])} />
    </Bubble>
  ))}</>
}

/** Threads asked for from `from` that nobody answered for; `going`, those still on their way too: whatever asked for them was closed. */
export function UnsentStarts({ from, going = false, onStarted, onBack }: { from: string; going?: boolean; onStarted(started: Started): void; onBack(words: string, attempt: Attempt): void }) {
  const dispatch = useRegistry().router.dispatch
  const machines = useMachines()
  const [busy, setBusy] = useState<string>()
  const again = async (attempt: Attempt) => {
    setBusy(attempt.id)
    try {
      const started = await startAgain(dispatch, attempt, machines.find((m) => m.id === attempt.call.machine), 'start again')
      if (started) onStarted(started)
    } catch (error) { sayFailure('Threads', 'Couldn’t wake the machine it may have started on', error) }
    setBusy(undefined)
  }
  const row = (attempt: Attempt, foot: ReactNode) => (
    <div key={attempt.id} className="unsent-start" data-attempt={attempt.id} role="status">
      <p className="unsent-start__words superego-selectable">{wordsOf(attempt) || attempt.files.map((file) => file.name).join(', ') || String(attempt.call.params.title ?? 'New thread')}</p>
      <div className="held-message__foot">{foot}</div>
    </div>
  )
  return <>{useAttempts(from).map((attempt) => attempt.state === 'going' || busy === attempt.id
    ? (going || busy === attempt.id) && row(attempt, <span>Starting…</span>)
    : row(attempt, <>
        <span className="held-message__failed superego-selectable">{said(attempt.state === 'refused' ? 'Not started' : 'May have started', attempt)}{lostNote(attempt)}</span>
        <Actions attempt={attempt} label="Try again" onAgain={() => void again(attempt)} onBack={(back) => onBack(wordsOf(back), back)} />
      </>))}</>
}
