// The decisions scene's script (test/decisions.mjs, run by `test/look.sh <dir> decisions`): the mockup's own, a lane that
// makes two choices on its way and a lead that asks one, on a project with six decided before (`before`, its records as
// kept). `node decisions.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const FIRST = 'How should VMs reach GitHub?'
export const REQUEST = 'Yes, build the GitHub App version'
export const BRIEF = 'Build GitHub access for VMs through the App.'
const HOUR = 3_600_000

/** What was decided before, as the mockup has it: D2 to D8. */
export function before(now, machine) {
  const made = (number, choice, instead, why, ago, more = {}) => ({
    id: `before-${number}`, number, state: 'decided', weight: 'notable', choice, instead, why, about: [], by: 'agent', at: now - ago, rev: number, words: 1, seen: 1, ...more,
    ...(more.thread ? { thread: { machine, id: String(number), title: more.thread } } : {}),
  })
  return [
    made(2, 'Two kinds of VM: for one thread, or kept', 'only temporary ones', 'You asked for both.', 30 * HOUR, { by: 'user' }),
    made(3, 'Only this computer connects to a cloud VM', 'each app connecting by itself', 'Any connection wakes a VM. One connection means nothing else can wake it by accident.', 28 * HOUR, { weight: 'direction', thread: 'The contract' }),
    made(4, 'Opening a sleeping thread doesn’t wake its VM', 'waking it as you look', 'Waking costs money. Writing, or opening a pane, wakes it.', 26 * HOUR, { thread: 'Core: machines' }),
    made(6, 'GitHub access goes through an App of your own', 'a token stored on the VM', 'You chose this after comparing with how Amp does it.', 3 * HOUR, { by: 'user', weight: 'direction' }),
    { ...made(8, 'A message lost in sending stays in the thread', 'going back in the box', 'Two lost messages used to merge into one. This changes every thread, not only cloud ones.', HOUR, { weight: 'direction', thread: 'The window' }), seen: undefined },
  ]
}

const call = (name, args) => ({ type: 'toolCall', id: `call-${Math.random().toString(36).slice(2)}`, name, arguments: args })
const turns = [
  { thread: BRIEF.slice(0, 30), stopReason: 'toolUse', content: [
    call('task_start', { title: 'Writing the App’s setup' }),
    call('decide', { choice: 'Pull requests from a VM come from the App’s bot', instead: 'you', why: 'A token that acts as you can’t be limited as tightly to one repository. Commits still carry your name.', weight: 'notable' }),
  ] },
  { thread: BRIEF.slice(0, 30), stopReason: 'toolUse', content: [
    call('task_finish', { status: 'success', outcome: 'Connects through GitHub’s own form' }), call('task_start', { title: 'Testing a push from a VM' }),
    call('decide', { choice: 'VMs can read a repository’s build logs', instead: 'only pass or fail', why: 'An agent fixing a failed check needs the log. The logs can contain more than the check itself.', weight: 'notable' }),
    call('bash', { command: 'echo pushed' }),
  ] },
  { thread: BRIEF.slice(0, 30), stopReason: 'stop', content: [{ type: 'text', text: 'GitHub access is built and tested against a stand-in.' }] },
  { thread: FIRST.slice(0, 30), stopReason: 'stop', content: [{ type: 'text', text: 'Through a GitHub App of your own: a VM then never holds a token of yours, and you can take its access back in one place.' }] },
  { thread: FIRST.slice(0, 30), stopReason: 'toolUse', content: [
    call('board_plan', { title: 'GitHub for VMs', waves: [{ lanes: ['GitHub for VMs'] }, { lanes: [{ ref: 'Turn access on', kind: 'gate' }] }] }),
    call('board_ask', { question: 'A push to master deploys to production.\n\nProtect 10er’s master branch before VMs can push?', options: ['Protect it first', 'Turn access on right away'] }),
  ] },
  { thread: FIRST.slice(0, 30), stopReason: 'stop', content: [{ type: 'text', text: 'GitHub access is built and tested against a stand-in. Two choices along the way that you might have made differently: [D9](decision:D9) and [D10](decision:D10). One question for you is on [the board](pane:lead-board).' }] },
  { thread: FIRST.slice(0, 30), stopReason: 'stop', content: [{ type: 'text', text: 'Done: D9 no longer stands. I’ve sent the change to GitHub for VMs.' }] },
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(process.argv[2], turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
}
