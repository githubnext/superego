// What scripted turns are made of (seed.mjs's, and a clip's own in `<name>.turns.mjs`): a turn for a thread (by text
// from its first message, as replay.ts finds it), its text and tool calls; and `gated`, a command that waits for the
// clip to let it go on. Tool calls run for real in the thread's folder, so their results look like real ones.

export const text = (t) => ({ type: 'text', text: t })
let ids = 0
export const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
export const turn = (thread, content) => ({ thread, content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })
/** The answer to a side call (`superego.complete`, such as a canvas's variants) whose prompt holds `prompt` (replay.ts's `side`). */
export const side = (prompt, content) => ({ ...turn(prompt, content), side: true })
/** A task the agent reports (extensions/tasks): `finish` names the last one started. */
let task
export const start = (title) => (task = call('task_start', { title }))
export const finish = (outcome) => call('task_finish', { task_id: task.id, status: 'success', outcome })
/** A commit of everything, as an agent makes one. */
export const commit = (message) => `git add -A && git commit -qm ${JSON.stringify(message)} && git log --oneline -1`

/**
 * A command that waits until the clip lets it go on (`c.gate(name)`), then runs the example project's tests: what a
 * turn that should be at work for a while on camera runs. Shows as `npm test`.
 */
export const gated = (name) => `npm test --silent -- ${name}`
