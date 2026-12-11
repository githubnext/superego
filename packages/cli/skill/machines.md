# Other machines

A daemon reaches the machines in its `machines.json` (the list Settings → Manage machines… and `superego machines`
keep): the Mac's daemon reaches workbox, say, with no window open. A daemon half calls them through
`superego.machines`, and can start work there for a thread of its own, watch it, and move git between the two
checkouts of a project. This is what a lead's lanes on another machine are made of.

Reach is one-way in practice: the machine that reaches the other pulls (a sleeping, NATed laptop isn't reachable from a
server), so everything here is called from the reaching side.

## Calling a machine

| | |
|---|---|
| `machines.list()` | the machines this daemon reaches, by link id (`MachineEntry`: `label`, `state`, `machine: { id, hostname }` once it answered, `features`, `extensions`) |
| `machines.call(machine, method, params)` | a method or action there, by link id, as a client calls it (`thread.list`, `thread.start`, `thread.read`, `worktrees.status`), as this extension: what needs the user's consent is refused there as it would be here |
| `machines.watchThreads(machine, listener)` | (API ^5.66) its threads, followed: `listener` gets the list (hidden ones left out) at once and as it changes, and `null` while the machine can't be reached; once it's back, the list again. A watch that won't open while the machine is up is tried again (5 s, 30 s, then every 2 min), each failure among the extension's problems. Returns how to stop; stopped with the extension too |

A machine has two ids: the link's (`machines.json`, what `call` takes) and its daemon's (`entry.machine.id`), which is
stable across routes and reinstalls of the link, and what projects, windows and `parentAt` name it by. This machine is
`superego.machine`: its daemon's `id`, its `hostname`, and (API ^5.66) its `name`, what it calls itself to the others
(Settings → Remote & Access → This machine → Name; unset, its hostname's first label), for people: nothing git writes
is named by it. Check a feature in `entry.features` before relying on something newer than what the machine runs.

A thread an extension starts or sends to there is that extension's message (`MessageOrigin.by`), not the user's
(API ^5.65): a window shows whose it is, and Thread reports doesn't take it for the user taking the thread over.

## A thread there for one here

`thread.start` takes `parentAt: { machine, thread }` (API ^5.65, feature `parent-at`): the thread that starts it, on
another machine, by that machine's daemon id (`superego.machine.id` here). It's kept as `ThreadInfo.parentAt`, beside
`parent` and never in it: `parent` names a thread of the same machine, and a thread id is only unique per daemon. It
isn't checked (the machine there can't see yours); with `parent` too, or naming the machine it starts on, it's refused.

<!-- check: daemon; declare const link: string; declare const lead: string -->
```ts
const lane = await superego.machines.call(link, 'thread.start', {
  cwd: '/home/me/dev/app', title: 'Fix the dates', prompt: 'Fix the dates…',
  parentAt: { machine: superego.machine.id, thread: lead },
  without: ['thread-tools'],
}) as ThreadInfo
```

There, Thread reports keeps it working for that parent from its start until the user writes to it themselves: it's
quiet (its finishing isn't unread there, since its parent hears), and its agent is told its answer is relayed, so it
puts the outcome first. Nothing is sent from there: no parent there to send to, and the reaching machine may not be
reachable. Your side pulls instead, and says it still hears its threads there as it does: `thread-reports.claim`
(`{ threads }` → `{ taken }`), whose answer lists those the user has taken over by writing to them, no longer yours to
report. One not claimed for three days (your lead archived, your machine gone for good) is let go there: an ordinary
thread, unread once it finishes, until it's claimed again. Read it as it stands (`thread.read` or `thread.list` there) when
`machines.watchThreads` says it changed, and tell your own thread what happened. Thread reports' words are yours to
reuse (API ^5.66, from 'superego'):

- `describeReport(thread, answer, how?, link?, rest?)`: `{ alone, named }`, "Finished.\n\n<first lines>", "Waiting on
  a question: …", "Errored (…)."; `answer` an async getter of its last answer; `link`, how it's named in `named` (a
  thread elsewhere in words: a link names a thread of the reader's machine); `rest`, where the rest of a cut answer is.
- `reportExcerpt(answer, rest?)`: an answer's first lines, saying when there's more.

<!-- check: daemon; import { describeReport } from 'superego'; declare const link: string; declare const lead: string -->
```ts
const stop = superego.machines.watchThreads(link, async (threads) => {
  const lane = threads?.find((t) => t.parentAt?.thread === lead && t.status.state === 'done')
  if (!lane) return
  const { text } = await superego.machines.call(link, 'thread.lastAnswer', { thread: lane.id }) as { text: string | null }
  const { named } = await describeReport(lane, async () => text ?? undefined, {}, `"${lane.title}" (on box)`)
  await superego.threads.notice(lead, { text: named, wake: true })
})
```

`thread.activity` (feature `thread-activity`) is the tool call it's in now, `{ activity: ThreadActivity | null }`: what
`superego.threads.activity` says for a thread of this machine's.

## git between the checkouts

`superego.machines.git` (API ^5.65) moves git between this machine's checkout of a project and the one there, over the
machine's own ssh (its link's login). The folder there is always one that machine says is the project's (`project.get`
there); `here` and `there` pick among a project's folders. A machine reached `via` a command has no ssh for git:
refused (`unsupported`); one not connected now, `disconnected`; a project with no folder there, `not_found` with how to
add one (`superego project path add <dir> -m <machine>`); git failing, `git_failed` with what it said.

| | |
|---|---|
| `git.mirror(machine, { project, here?, there? })` | this machine's main branch (the branch its checkout is on: committed work, pushed or not) copied into the checkout there as `refs/superego/mirrors/<this machine's daemon id>/main` (API ^5.67), forced. `{ path, branch, commit, ref }`. By the daemon's id, never its name: a rename doesn't move it, and it's no remote's (`origin`) or other machine's; a full refname, so no branch there of the same short name stands in for it. Nothing checked out there moves; nothing goes to any remote |
| `git.fetch(machine, { project, branch, here?, there? })` | a branch of the checkout there fetched (forced) into a ref of this fetch's own here, `refs/superego/lanes/<its daemon id>/<branch>@<attempt>` (API ^5.67): `{ path, ref, commit }`. To land it, fast-forward main onto `ref`, then drop the ref; one a daemon ending left behind is swept before its next first fetch |

Mirror again whenever main moves, so work there can rebase onto `ref`. A worktree there starts from the mirror
with Worktrees' `base` ([services](services.md#worktrees)):

<!-- check: daemon; declare const link: string; declare const lead: string; type WorktreeStatus = import('superego').WorktreeStatus -->
```ts
const mirror = await superego.machines.git.mirror(link, { project: 'acme' })
const lane = await superego.machines.call(link, 'thread.start', {
  cwd: mirror.path, title: 'Fix the dates', parentAt: { machine: superego.machine.id, thread: lead },
  options: { worktrees: { base: mirror.ref } },
}) as ThreadInfo
const status = await superego.machines.call(link, 'worktrees.status', { thread: lane.id }) as WorktreeStatus
const landed = await superego.machines.git.fetch(link, { project: 'acme', branch: status.branch })
```

## Testing

`testDaemon({ reaches: [{ label, daemon }] })` links a test daemon to others, as the Mac's reaches workbox: before it
answers, and again across either's `restart`. `reached(label)` is the link id. git reaches their folders directly, on
this computer.

<!-- check: module; declare const lead: import('superego').DaemonExtension -->
```ts
import { say, testDaemon } from 'superego/testing'

const box = await testDaemon({ model: [say('Fixed.')] })
const mac = await testDaemon({ extensions: [lead], reaches: [{ label: 'box', daemon: box }] })
const link = mac.reached('box')
```
