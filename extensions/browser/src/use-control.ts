// A Browser pane's control (control.ts) in a window: what it says now, and handing the page back.
import { useDispatch, useMachines, useValue, type MachineEntry } from '@superegotools/app/ui'
import type { Pane, ThreadInfo } from '@superegotools/protocol'
import { controlOf, HAND_BACK, KEPT, LIVE, TAKEN, type BrowserControl, type HandedBack, type Kept, type LivePages, type PageHere, type TakenPages } from './control.ts'
import { about, ASKS, type BrowserParams, type SiteAsk } from './shared.ts'

/**
 * Who has `pane`'s page and what can be done (`page`: as this window's app tells it, none where the page isn't in a view
 * of its own). `handBack` answers once the page is the user's no more, with how to tell the agent to go on, and rejects,
 * saying why, when that isn't known: then nothing goes on.
 */
export function useBrowserControl({ machine, thread, pane, page }: { machine: MachineEntry; thread: ThreadInfo; pane: Pane; page?: PageHere | undefined }): { control: BrowserControl; handBack(): Promise<HandedBack> } {
  const scope = { scope: thread.id }
  // Not while the machine is away: what was held as it went isn't known to be now.
  const connected = machine.state === 'connected' ? machine : undefined
  const live = useValue<LivePages>(connected, LIVE, scope)
  const taken = useValue<TakenPages>(connected, TAKEN, scope)
  const kept = useValue<Kept>(machine, KEPT, scope)
  const asks = useValue<SiteAsk[]>(machine, ASKS, scope) ?? []
  const computer = useMachines().find((m) => !m.remote)?.machine?.hostname
  const dispatch = useDispatch()
  return {
    control: controlOf({ pane: pane.id, url: (pane.params as BrowserParams | undefined)?.url, page, computer, live, taken, kept, asks, status: thread.status }),
    handBack: () => dispatch(HAND_BACK, { thread: thread.id, pane: pane.id }, { machine: machine.id, source: about.name }) as Promise<HandedBack>,
  }
}
