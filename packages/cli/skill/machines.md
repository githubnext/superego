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

## Machines you make

(API ^5.96. A daemon that has it announces the features `places`, starts and jobs, and `away`, machines that sleep.)

An extension that makes machines (cloud VMs, say) offers a place to start a thread, and owns the machines it adds. The
core knows nothing of clouds: it lists the place, keeps the start, shows how it goes and moves the thread over.

| | |
|---|---|
| `place({ id, label, kind, starting, failed, offer, describe, prepare, discard })` | a place in the machine menus ("New cloud VM"). `offer({ cwd, project? })`: whether it's listed for a folder; `describe`: what a thread there starts from (`note`) and the models there'll be: a catalogue one like it reported (`models: { catalog, from: 'machine' }`), or only the names of its environment's variables (`models: { env: ['OPENROUTER_API_KEY'], about? }`, never values), from which the core works them out; `prepare(start, job)`: make a machine ready, and answer its id and the folder there; `discard(id)`: a start given up, delete what it made |
| `machines.add({ …, kind, thread })` | a machine of a `kind` (`{ icon, detail?, noun }`), for one `thread` only (the start's id: it's no other thread's to pick) |
| `machines.own({ look, start, stop, started?, archive, print, delete })` | how the machines it adds with a `kind` are run, asked by the core, one thing at a time for each, with a `{ signal }` last and a time to answer in (`MachineOwner`): how one stands at its provider (`running`, `stopped`, `gone`), start it, stop it, bring home what must outlive it as its thread is archived, delete it |
| `machines.sleep(id)` | let one rest: its threads copied here, no link to it, then stopped. `busy` while a thread there works or waits on the user |
| `machines.refresh(id)` | start a sleeping one and stop it again, linked to by nothing |
| `machines.own({ …, asked? })` | (API ^5.97) answer what a process on one asks of this computer: [below](#what-a-machine-asks) |
| `machines.own({ …, pack?, slept? })` | (API ^5.98) have a sleeping one put away without being started: [below](#put-away-asleep) |
| `secrets.move(from, to)` | a secret of its own under another of its keys, declared and not set: `true` once moved, `false` when there was none |

An owned machine is reached with none of this computer's own ssh forwarded to it (its agent, ports, X11), whatever the
user's ssh config says: give any ssh or git you run to one yourself `-a -x -o ClearAllForwardings=yes` too.

Only this computer's daemon links to an owned machine; windows, phones and the command line reach it through that
(`relay.call`, and streams by a `relay` channel, `{ machine, kind, params }`). It's in
no `machines.json`, and `machines.update` and `remove` refuse it (`owned`). Its `MachineEntry`'s `state` may be `asleep` or
`waking`, and it says its `owner`, `kind`, `thread` and `sleep`. One with a `thread` belongs to it: leave it out where a
thread picks a machine.

`archive` runs for a thread's machine as that's archived, and for a kept one (no `thread`) as the user deletes it. The
core then checks every commit it names, by `checkouts`, is in a branch or tag of that folder here (commits with nowhere to
go here aren't named: `ask` whether they may be deleted), copies the conversations, and takes one last
`print` with everything there stopped: not the one `archive` answered, and it starts over. `start` puts back what that
stopped.

### Put away asleep

(API ^5.98.) A machine that's stopped doesn't change, so what must outlive it can be brought here as it goes to sleep, and
its thread archived later without starting it. All three, or it's started for its archive as ever:

- `pack(at, call)`: it's still up, nothing there works or can begin to, and its threads are copied here. Bring here what
  `archive` would, where the user sees nothing of it (git refs of your own, no branch of theirs), ask nothing, and answer with small JSON of what
  `archive` will need. It has a minute and a half; a throw is only logged, and the machine sleeps without. `call.signal`
  aborts as the user writes to it: it stays up. A machine sleeps often: fetch nothing you have.
- `stop(machine, call, pack)`: given what `pack` just answered. Look once more, with nothing of the user's running there that
  could still write, then stop it, and answer `{ sleep }`, a sign of that stop, only if it's certain nothing changed in
  between. Answer nothing otherwise, and stop it all the same.
- `slept(machine, call)`: the sign of the sleep it's in now, which another start, by anyone, makes another. Nothing where your provider can't say for certain.

`archive` then gets it as `at.pack`, the machine stopped: ask what you'd ask, by the same ids, make the branches from what's
here, and answer as ever; or `'start'`, when it takes the machine itself (files to be committed there), and it's
started and `archive` run again without. The core keeps a pack with that one sleep, asks `slept` before and after, and checks the
commits and copies as for any. Clear what you kept here once the machine is deleted.

`prepare` and `archive` are jobs (`JobHandle`): `step` and `log` say how it goes, `ask` waits for the user's answer
however long, `signal` aborts when they give it up. A job is kept on disk and its handler run again from the top after a
restart or Try again, so each takes up what's done already; a question it asked before answers at once, so put what the
answer holds for (the files' contents, hashed) in its `id`. A failure names the step and its exit code, never a command's
output, which may hold a secret.

<!-- check: daemon; import type { MachineStands, PlaceStart } from 'superego'; declare const vms: { ready(start: PlaceStart, say: (text: string) => void, signal: AbortSignal): Promise<{ target: string; home: string }>; look(link: string): Promise<MachineStands>; start(link: string): Promise<void>; stop(link: string): Promise<void>; delete(of: string): Promise<void>; print(link: string, last: boolean): Promise<string>; dirty(link: string): Promise<{ files: string[]; hash: string }>; commit(link: string): Promise<void>; fetchAll(link: string): Promise<{ commits: string[]; checkout: string; branch: string }> } -->
```ts
const kind = { icon: 'cloud', detail: 'Acme', noun: 'VM' }
superego.machines.own({
  look: (machine) => vms.look(machine), start: (machine) => vms.start(machine), stop: (machine) => vms.stop(machine), delete: (machine) => vms.delete(machine),
  print: (machine, { last }) => vms.print(machine, last),
  async archive({ machine }, job) {
    const { files, hash } = await vms.dirty(machine)
    if (files.length) {
      const choice = await job.ask({ id: `dirty:${hash}`, title: `Commit ${files.length} files before archiving?`, items: files, dialog: true, choices: [
        { id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them', style: 'danger' }, { id: 'commit', label: 'Commit and archive', style: 'primary' },
      ] })
      if (choice === 'commit') await vms.commit(machine)
    }
    job.step('Bringing its branches to this computer')
    const { commits, checkout, branch } = await vms.fetchAll(machine)
    return { print: await vms.print(machine, false), checkouts: [{ checkout, commits }], ended: { title: `${branch} is on this computer` } }
  },
})
// Last: a start that waited for this one goes on as soon as it's there.
superego.place({
  id: 'orders.vm', label: 'New cloud VM', kind, starting: 'Starting a cloud VM', failed: 'Couldn’t start a cloud VM',
  offer: ({ project }) => project ? true : undefined,
  describe: () => ({ note: 'main as it is on this computer', models: { env: ['OPENROUTER_API_KEY'], about: 'Key from the app environment' } }),
  async prepare(start, job) {
    const { target, home } = await vms.ready(start, job.step, job.signal)
    const made = superego.machines.list().find((m) => m.thread === start.id)
      ?? await superego.machines.add({ target, label: start.title, kind, thread: start.id })
    return { machine: made.id, cwd: `${home}/app` }
  },
  discard: (id) => vms.delete(id),
})
```

A thread on a machine you own sees your UI half too, from this computer, though the machine hasn't got the extension: a
quiet line in `composer.above`, say, for a setup that failed (its `machine.id` is what `machines.add` answered, to find
what you know of it by). It isn't drawn while the machine sleeps, as no extension's is.

### What a machine asks

(API ^5.97; a machine whose daemon announces `home-ask`.) A process on a machine you own may need something only this
computer has or decides: a short-lived credential, a yes. It asks its own daemon, which passes it on over the link this
computer has to it, and your `asked` answers:

```sh
superego ask-home orders.stock '{"seed":"oat"}'     # on the machine; `-` reads the JSON from stdin
```

<!-- check: daemon; import type { MachineQuestion, OwnerCall } from 'superego'; declare const stockOf: (machine: string, signal: AbortSignal) => Promise<number>; declare const allowed: (machine: string) => boolean -->
```ts
const asked = async (machine: string, { name }: MachineQuestion, { signal }: OwnerCall) => {
  if (name !== 'orders.stock') throw new RpcError('unknown', `Nothing here answers ${name}`)
  if (!allowed(machine)) throw new RpcError('off', 'Stock is off for this machine', { hint: 'Turn it on in its settings on your computer.' })
  return { left: await stockOf(machine, signal) }
}
```

- `machine` is told by the link. Decide by what you know of it here: `params` is whatever something there chose to say, so
  it may pick among what that machine may have, never add to it.
- Anything there may ask, an agent's shell too, and shows what it likes of the answer. At home nobody can, for no machine:
  `relay.call`, `machines.call` and an action can't carry it.
- Small and few: 4 KB asked, 16 KB answered, 15 s to answer in; 30 at once, then one a second, 8 waiting at a time.
- A throw is the refusal: its message, and an `RpcError`'s `hint`, are said there. The question's name may be logged; what
  goes with it, the answer and the refusal's words aren't, so don't log them either.
- This computer asleep, offline or restarting, it fails there saying so: at once when the link is gone, within some 20 s
  when it only seems up. `signal` aborts as the link goes.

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

For machines your extension makes, `owned(target)` is the test daemon at an ssh target it adds: linked to only while your
`look` says it runs, as for real (`linked(target)` hears of each link, so a test can hold that nothing reaches a stopped
one).

<!-- check: module; declare const vms: import('superego').DaemonExtension -->
```ts
import { testDaemon } from 'superego/testing'

const vm = await testDaemon()
const mac = await testDaemon({ extensions: [vms], owned: (target) => target === 'me@vm-1' ? vm : undefined })
```
