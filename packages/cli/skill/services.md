# Calling the bundled extensions

New here? Start with [the guide](guide.md) and the [cheat sheet](cheatsheet.md).

A daemon half can use what the bundled extensions do, through `superego.dispatch` (their actions) and `superego.call`
(their methods), as any extension's: [Processes](#processes) for commands that outlive the daemon, and
[Worktrees](#worktrees) for a thread's own git worktree.

## Processes

(API ^5.18) The bundled Processes extension runs commands that outlive the daemon, and shows them in the Processes
pane; call it with `superego.dispatch` (actions) and `superego.call` (methods). A process belongs to a thread
(`{ thread }`, stopped as it's archived), a folder (`{ folder }`, shared by the threads there, stopped with the last
of them: a folder's dev server, say) or the machine (`{ machine: true }`). Each answers a `ProcessInfo`
(Processes' type, not exported from `'superego'`): `id`, `name`, `owner`, `command`, `cwd`, `kind`, `state` (`idle`, `starting`, `running`,
`stopping`, `exited`, `failed`, `lost`), `pid`, `run` (how many times it ran), `exitCode`, `error`, … The pane shows
one an extension started by its command, tagged with the extension's name.

(API ^5.36) A process is a `server` or a `task`, its `kind`. A server is meant to stay up (a dev server, a watcher):
the user is offered Stop and Restart while it's up, and Restart once it dies. A task runs to completion (a build, a
test run, a script): Stop while it runs, and once it's done its result, with only a quiet Run again in the pane.
Unless `notify` says otherwise, a task's end wakes its thread, and only a server's failure does. Say which; left out,
it's a server when given `ready` or `keep` (or once a run prints where it serves, its `url`), else a task.

| | |
|---|---|
| `processes.start` | start one: `command`, and whose it is (`thread`, `folder` or `owner`); `name` (unique among its owner's), `cwd` (relative to the thread's folder, or the folder), `env`, `kind` (`'server'` or `'task'`), `ready` (text or `/regex/` in its output that says it's up: `starting` till then), `grace` (ms between SIGTERM and SIGKILL), `notify` (`exit`, `failure`, `never`: when its owner thread is woken by its end, by its kind unless given; a folder's wakes the thread last active there), `restart: 'on-failure'`, `keep` (started again after the machine restarts, if it was running), (1.5) `restartAction` (below). One of that name running: `ifRunning` `'error'` (`busy`), `'keep'` or `'restart'` |
| `processes.define` | the same, without starting it: an idle one to start later, or a known one's next run changed |
| `processes.restart`, `processes.stop`, `processes.remove` | by `id`, or `name` and its owner; `remove` forgets one that ended, and its output |
| `processes.list` | `{ thread }` (its own and its folder's), `{ folder }` or `{ all: true }`: `ProcessInfo[]`; (1.3) a running one's `url`, where its server is: the first web address on the machine or its network its run printed (`http://localhost:5173/`) |
| `processes.read` | `{ id, since?, lines?, plain?, own? }`: its output (ANSI colours kept unless `plain`) from a byte position, or its last `lines`; `own`, without the line Processes adds as a run ends ("exited with 1"): `{ text, from, end, start, first }` |
| `processes.wait` | `{ id, for, timeout }`: `for` is `'ready'`, `'exit'`, or text or `/regex/` in this run's output; `timeout` in seconds (600 at most): `{ outcome: 'matched' \| 'ready' \| 'exited' \| 'timeout', process, tail }` |

(API ^5.37) A process an extension keeps for a command of its own (a folder's dev server, restarted with ⌃R) names
that action as its `restartAction`: wherever the window offers its Start or Restart (the chip's menu, the pane, a
report), it shows the action's keys and runs it with `{ thread }`, the thread it's offered in, as its keys would
(while that action is there; else Processes restarts it). Only an extension may give one, and only an action of its
own (`<name>.…`): from the command line, an agent's shell or for another's action, `start` and `define` are refused
with `forbidden`.
`processes.restart` and the agent's `process_restart` still restart it themselves. While Processes is switched off on
the machine, `processes.start`, `define` and `restart` are refused with `unavailable` ("Processes is switched off on
this machine: turn it on in Settings → Extensions & MCP."): say that, not that what you asked for was wrong.

<!-- check: daemon -->
```ts
const dev = await superego.dispatch('processes.start', {
  folder: '/src/app', name: 'preview', command: 'npm run preview', kind: 'server', ready: 'Local:', ifRunning: 'keep',
}) as { id: string }
await superego.call('processes.wait', { id: dev.id, for: 'ready', timeout: 60 })
```

## Worktrees

The bundled Worktrees extension gives a thread a git worktree of its own (`options: { worktrees: true }`, from the
checkout's HEAD; Worktrees 1.3, `{ worktrees: { base: '<ref>' } }`, from that ref, refused if it isn't there), and as the
thread is archived removes it, deleting its branch once that's merged into the main branch. A squash or rebase merge on
a forge leaves the branch looking unmerged: the extension that knows (GitHub, for a pull request it says is merged)
tells it with `superego.dispatch('worktrees.merged', { thread, commit })`, the merged head, and archiving then deletes
the branch when its tip is that commit or comes before it (an archived thread's kept branch at once). Only an extension
may: from the command line, a window or a thread it's refused with `forbidden`, as it would have unmerged work
deleted on someone's word. Say it only for a merge you've seen.

A thread's worktree is its fact `facts.worktrees` (`Worktree` from 'superego'). How it stands now, merged worked out as
archiving does it, is the method `worktrees.status` (`WorktreeStatus`; null for a thread without one):

<!-- check: daemon; declare const id: string; type WorktreeStatus = import('superego').WorktreeStatus -->
```ts
const status = await superego.call('worktrees.status', { thread: id }) as WorktreeStatus | null
// { branch, path, removed, merged, ahead, tip?, problem?, changes: { files: [{ path, added, removed }], added, removed, more? } }
```

Started from a ref, that ref stands for its main branch: what it's `ahead` of and `merged` into (a lead's main mirrored
from another machine: [machines](machines.md#git-between-the-checkouts)). For good: gone since, the status says so in
`problem` (Worktrees 1.4), `ahead` 0 and `merged` false, never measured against another branch. `tip` is its branch's
newest commit.
