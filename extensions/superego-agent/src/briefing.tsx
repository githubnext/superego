// "Give me a briefing", at the right of Home's composer modes (ui.tsx's `Modes`), empty or talking: it sends the agent
// the ask below, from the user, answered in its conversation like any message (after its run, when it's busy).
import { useState } from 'react'
import { agentName } from '@superegotools/protocol'
import { useApp, useDispatch, type MachineEntry } from '@superegotools/app/ui'
import { SparkleIcon } from '@superegotools/ui'
import { ASK } from './shared.ts'

/** What the button asks. */
export const BRIEFING_ASK = "Give me a briefing: what needs me, what landed, what's running and what runs next, across every project and machine."

export function BriefingButton({ machine, onFailed }: { machine: MachineEntry; onFailed(message: string | undefined): void }) {
  const app = useApp()
  const dispatch = useDispatch()
  const [asking, setAsking] = useState(false)
  const ask = async () => {
    setAsking(true)
    onFailed(undefined)
    try {
      await dispatch(ASK, { prompt: BRIEFING_ASK }, { machine: machine.id, source: 'home' })
    } catch (error) {
      console.error('Asking for a briefing failed', error)
      onFailed(`Couldn't ask for a briefing: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setAsking(false)
    }
  }
  return (
    <button type="button" className="superego-agent-brief" disabled={asking} onClick={() => void ask()}
      title={`Asks ${agentName(app)} what needs you, what landed, what's running and what runs next, across every project`}>
      <SparkleIcon size={13} aria-hidden />Give me a briefing
    </button>
  )
}
