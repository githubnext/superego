// Superego's own conversation, at the sidebar's foot (its row) and on ⌘0: opened by its agent's extension
// (`superego-agent`), whose action it is. Without that extension (off on every machine the window reaches), there's no
// row and no ⌘0.
import { useActions } from '../keys.ts'
import { useRegistry } from '../registry.tsx'
import { useMachines } from '../state.tsx'

/** The action that opens Superego's conversation (on the machine last chosen; made the first time): ⌘0. */
export const SUPEREGO_AGENT_OPEN = 'superego-agent.open'

/** Whether a thread is Superego's own conversation: its agent's extension says so in its facts. */
export const isSuperego = (thread: { facts?: Readonly<Record<string, unknown>> } | undefined) => thread?.facts?.['superego-agent'] === true

/**
 * Whether Superego's conversation can be opened now: its agent's action is there and offered (a machine the window
 * reaches has the agent on), whatever thread is shown. Its row shows only then. Drawn again as actions and machines
 * change.
 */
export function useSuperegoAgent(): boolean {
  const { router } = useRegistry()
  useActions()
  useMachines()
  return router.router.has(SUPEREGO_AGENT_OPEN) && router.offered(SUPEREGO_AGENT_OPEN, { selection: undefined })
}
