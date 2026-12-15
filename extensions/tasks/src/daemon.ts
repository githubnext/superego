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
const PROMPT = `Report your work as short, human-scale tasks using ${START} and ${FINISH}. Neither needs a turn of its own: never call them alone.
Call ${START} alongside the first tool calls of the task, in the same turn, with a concise action-oriented title such as "Reading up on billing", "Investigating duplicate charges", or "Improving authentication". Don't wait for its result.
Keep exactly one task open at a time. A task follows an intent, not a tool call, reasoning step, file, or command. Group as much related work as makes sense under that intent. Mention filenames only when they meaningfully describe the task. Do not create tasks for a simple conversational answer that requires no work.
While a task is open, your commentary, reasoning, and tool calls are folded inside it. Do not repeat the title as a separate progress message.
Moving on to the next task, call ${FINISH} for the one open (its task_id is optional) with an honest status (success, failure, or inconclusive) and a short outcome, then ${START} for the next, and its first tool calls, all in one turn. Use inconclusive when changing plans, abandoning an approach, or not finding enough evidence. A failed command alone does not make the whole task a failure. Never claim success without evidence.
Tasks don't require a reply. On a routine automatic wake with only progress to report, end silently. Never call a tool just to signal silence.
Ending normally, even silently, marks the last task done; call ${FINISH} for it first only if it failed or was inconclusive. If you resume interrupted work, start a new task rather than claiming the earlier one completed.
When you reply, lead with the outcome. Keep replies short. Don't repeat progress or test results the tasks showed. Give the actual answer or overall result, including failures, important caveats and any decision or action needed.`

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    superego.agent(defineExtension({
      name: 'tasks',
      // Neither runs sequential: one such call would make the reads called beside it run one by one.
      tools: [
        defineTool({
          name: START,
          description: `Start a human-scale task, in the same turn as its first work calls (don't wait for the result). It ends the task open before it, if any, as done. One task may contain many tool calls; do not report every file or command as a task.`,
          parameters: obj({ title: str({ minLength: 1, maxLength: 120 }) }),
          replay: 'safe',
          async execute({ title }, api) {
            return { output: [{ type: 'text', text: JSON.stringify({ task_id: api.callId, title }) }] }
          },
        }),
        defineTool({
          name: FINISH,
          description: 'Finish the open task (task_id: optional, its task_start\'s id), in the same turn as the next task_start. success: goal achieved; failure: goal failed; inconclusive: changed plans, abandoned, or insufficient evidence. A failed individual tool call does not necessarily mean the task failed.',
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
