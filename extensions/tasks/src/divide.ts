// Tasks out of a run of work: each `task_start` opens one, titled; what follows belongs to it until its `task_finish`
// says how it went, or the next `task_start` or the agent's answer ends it, done. Rebuilt from the transcript every
// time, so tasks survive reloads and restarts.
import type { WorkBlock, WorkPart, WorkRun } from '@superegotools/app/ui'
import { ENDINGS, FINISH, START, type Ending } from './shared.ts'

const args = (block: WorkBlock) => (block.arguments ?? {}) as Record<string, unknown>

/** The run as tasks, with any work outside them as untitled parts; undefined when the agent reported none. */
export function divide({ blocks, active, answered, result, shown = () => false }: WorkRun): WorkPart[] | undefined {
  if (!blocks.some((b) => b.type === 'toolCall' && (b.name === START || b.name === FINISH))) return undefined
  const parts: WorkPart[] = []
  // The task going on; work outside a task, untitled.
  let open: WorkPart | undefined
  let loose: WorkPart | undefined
  // Each task by its id (its start call's, which task_finish may name: one the next start ended, too).
  const byId = new Map<string, WorkPart>()
  // A task left open is done when the next one starts or the agent answers, and was cut off when its run ends otherwise.
  const close = (status: 'success' | 'interrupted') => {
    if (open) open.status = status
    open = undefined
  }

  for (const block of blocks) {
    const failed = block.id !== undefined && result(block.id)?.isError
    if (block.type === 'toolCall' && block.name === START && !failed && typeof args(block).title === 'string') {
      close('success')
      // What the agent did just before starting (planning, a look around) belongs to the task it led to; not a call
      // shown to the user (a question, a form), which stays where it was asked.
      const plain = loose && parts.at(-1) === loose && !loose.blocks.some((b) => b.type === 'toolCall' && b.name !== undefined && shown(b.name))
      const preamble = plain ? parts.pop()!.blocks : []
      open = { title: args(block).title as string, status: 'running', blocks: preamble }
      if (block.id) byId.set(block.id, open)
      parts.push(open)
      loose = undefined
      continue
    }
    if (block.type === 'toolCall' && block.name === FINISH && !failed) {
      const { task_id: id, status, outcome } = args(block)
      if (ENDINGS.includes(status as Ending)) {
        const said = { status: status as Ending, ...(typeof outcome === 'string' ? { outcome } : {}) }
        // The task it names, else the one going on.
        const task = typeof id === 'string' && id ? byId.get(id) : open
        if (task) {
          Object.assign(task, said)
          if (task === open) open = undefined
        } else if (typeof outcome === 'string') {
          // A task started in an earlier run (before you steered, say) ends here; its outcome says what it was.
          close('interrupted')
          parts.push({ title: outcome, status: said.status, blocks: [] })
        }
        loose = undefined
        continue
      }
    }
    if (open) open.blocks.push(block)
    else {
      if (!loose) parts.push(loose = { blocks: [] })
      loose.blocks.push(block)
    }
  }
  if (!active) close(answered ? 'success' : 'interrupted')
  return parts
}
