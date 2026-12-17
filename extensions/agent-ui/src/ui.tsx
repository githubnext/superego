// agent-ui, UI half: what the agent waits on, as the thread's asks (waiting.tsx); its UI in the transcript (transcript.tsx); and the `ui` pane, drawing the blocks it keeps for it (see daemon.ts), redrawn as it updates them.
import { Blocks, defineUiExtension, has, PaneMessage, usePaneScroll, useValue, type PaneProps } from '@superegotools/app/ui'
import { useReplyToThread } from './reply.ts'
import { about, ASK, ASK_USER, KIND, OPEN, PANES, SHOW, UPDATE, type ThreadPanes } from './shared.ts'
import { Asked, AskedUi, Opened, Shown } from './transcript.tsx'
import { useAgentAsks } from './waiting.tsx'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.asks(useAgentAsks)
    // Never folded away with the run's other steps: they're for the user to see (and what was asked stays, answered).
    superego.tool(ASK_USER, Asked, { fold: false })
    superego.tool(SHOW, Shown, { fold: false })
    superego.tool(ASK, AskedUi, { fold: false })
    superego.tool(OPEN, Opened)
    superego.tool(UPDATE, Opened)
    superego.pane(KIND, { title: (pane) => pane.title ?? 'UI', component: UiPane })
  },
})

function UiPane({ machine, thread, pane }: PaneProps) {
  const reply = useReplyToThread(machine, thread)
  // The thread's own scope: null until the daemon half has read it from the thread ({} when it keeps none), and
  // where nobody publishes it (agent-ui off on that machine).
  const specs = useValue<ThreadPanes>(machine, PANES, { scope: thread.id })
  const { id } = (pane.params ?? {}) as { id?: string }
  const scroll = usePaneScroll<HTMLDivElement>({ ...(id ? { sub: id } : {}) })
  if (!has(machine, `ext:${about.name}`)) return <PaneMessage>{about.title} is off on {machine.label}.</PaneMessage>
  if (!specs) return <PaneMessage>Loading…</PaneMessage>
  const spec = id ? specs[id] : undefined
  if (!spec) return <PaneMessage>This pane's UI is gone.</PaneMessage>
  return (
    <div className="agent-ui-pane" ref={scroll}>
      {/* Redrawn whole when the agent updates it: its inputs start again from what it says. */}
      <Blocks key={spec.at} machine={machine} thread={thread} blocks={spec.blocks} host={{ by: 'agent', reply: (r) => reply(spec.blocks, r) }} />
    </div>
  )
}
