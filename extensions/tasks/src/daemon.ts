// tasks, daemon half: `task_start` and `task_finish`, for the agent to report its work as a few human-sized tasks
// ("Investigating duplicate charges") instead of a stream of reads and commands, and how to use them in its prompt.
// The tools only echo; the UI half reads the task boundaries back out of the transcript.
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension, type RunRecord } from '@superegotools/daemon'
import { about, ENDINGS, FINISH, START } from './shared.ts'

/**
 * The outcome of the last task a run finished (a call that didn't fail), if the run's last task has one: one ended by
 * the answer instead has the answer say it.
 */
export function lastOutcome(calls: RunRecord['calls']): string | undefined {
  for (const call of [...calls].reverse()) {
    if (call.failed) continue
    if (call.name === START) return undefined
    const outcome = call.name === FINISH && call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments) ? call.arguments.outcome : undefined
    if (typeof outcome === 'string' && outcome.trim()) return outcome
  }
  return undefined
}

// Reporting costs no turns of its own: each call rides along with work the agent does anyway.
const PROMPT = `Report your work as short, human-scale tasks with ${START} and ${FINISH}, never in a turn of their own: each rides with work calls, and you don't wait for its result.
- Start a task with its first tool calls, titled short by action ("Reading up on billing", "Investigating duplicate charges"). One task is open at a time.
- A task is an intent, not a tool call, reasoning step, file or command: group the related work under it; name files only where they describe it. A conversational answer needing no work gets no task.
- An open task folds in your commentary, reasoning and tool calls: don't repeat its title as a progress message.
- Moving on: finish the open task with an honest status and a short outcome, then start the next with its first tool calls, all in one turn. Never claim success without evidence.
- Ending your turn marks the last task done; finish it first only if it failed or was inconclusive. Resuming interrupted work, start a new task rather than claim the old one completed.
- Tasks need no reply: a routine automatic wake with only progress to report ends silently, with no tool called to say so.
- Reply leading with the outcome, briefly, without repeating progress or test results the tasks showed: the answer or overall result, failures, important caveats, any decision or action needed.`

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    superego.agent(defineExtension({
      name: 'tasks',
      // Neither runs sequential: one such call would make the reads called beside it run one by one.
      tools: [
        defineTool({
          name: START,
          description: `Start a task; it ends the one open, if any, as done.`,
          parameters: obj({ title: str({ minLength: 1, maxLength: 120 }) }),
          replay: 'safe',
          async execute({ title }, api) {
            return { output: [{ type: 'text', text: JSON.stringify({ task_id: api.callId, title }) }] }
          },
        }),
        defineTool({
          name: FINISH,
          description: `Finish the open task (task_id: its ${START}'s id, optional). success: goal achieved; failure: goal failed (a failed tool call alone needn't mean it); inconclusive: plans changed, abandoned, or too little evidence.`,
          parameters: obj({ task_id: opt(str({ minLength: 1 })), status: oneOf(ENDINGS), outcome: str({ minLength: 1, maxLength: 240 }) }),
          replay: 'safe',
          async execute(args) {
            return { output: [{ type: 'text', text: JSON.stringify(args) }] }
          },
        }),
      ],
      sections: [section('task_reporting', () => PROMPT)],
    }))
    // What a run did: the outcome of the last task it finished, which the prompt makes the recap.
    superego.recap(({ calls }) => lastOutcome(calls))
  },
})
