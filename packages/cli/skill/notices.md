# Notices and waking the agent

How a daemon half tells the user something in a thread without a run, and wakes the thread's agent unattended. The
rest of the daemon half: [daemon.md](daemon.md).

## Notices

(API ^5.17) `superego.threads.notice(id, notice)` tells the user something in a thread without starting a run: checks
failed, a reminder came due, a process exited. It's an entry in the transcript under your extension's title, which
makes the thread unread and notifies, `text` saying why. The agent is told it with its next turn, as context rather than the user's words (`<notice from="…">`):
at once when the thread is idle, else where its run can next take it, which is when it shows.

| | |
|---|---|
| `text` | what it says: Markdown, a line or two |
| `kind`, `data` | drawn by your UI half's `entry(kind, component)` (given `data`) instead of as text |
| `actions` | buttons under it: `{ label, send }` sends the thread `send` as the user's message ("Fix it"); `{ label, action, params? }` dispatches an action on the thread's machine ("Restart"). `style`: `'primary'` or `'danger'`. One that fails says so on the notice |
| `agent` | what the agent is told instead of `text`; `false`, nothing |
| `wake` | (API ^5.18) the agent acts on it: a run starts on it (after the one going), as a message would, with no message beside it. |
| `quiet` | (API ^5.71) routine: folded to a line, never unread (nor a wake whose run says nothing) |
| `failed` | (API ^5.74) it says something failed (checks, a process, a lane): never routine, so never folded, and unread once the run it wakes ends though the agent says nothing. `threads.send`'s `failed` says the same of a message (Thread reports': a child errored) |

To wake the agent as well, give it `wake: true` (API ^5.18): its run starts on the notice, within the thread's wake
budget ([Waking the agent](#waking-the-agent)). An archived thread refuses a notice (`archived`).

**Others' words.** What the agent is told is framed as a notice (`<notice from="…">`), and a `<notice`/`</notice` in
it is defused, so it can't pass for words from outside the notice. Framing doesn't make it safe to act on, though: a
pull request's title, a review comment or a webhook's payload is written by whoever can write there, and a notice that
wakes the agent runs on it unattended. So in `agent`, and in a button's `send` (it goes as the user's message), say
what happened in your own words, with facts you control: names, counts, ids, states, who did it. Leave others' words
to a tool the agent calls, which hands them over quoted as data, not instructions (GitHub's notices name the pull
request and what happened; `pr_view` quotes its title, description and comments).

<!-- check: module -->
```ts
import { defineAction, defineDaemonExtension, obj, str } from 'superego'

export default defineDaemonExtension({
  name: 'deploys', title: 'Deploys', api: '^5.17',
  setup(superego) {
    superego.action(defineAction({
      id: 'deploys.failed', title: 'Say a deploy failed', runs: 'machine', expose: ['cli'], params: obj({ thread: str(), log: str() }),
      async run({ thread, log }) {
        await superego.threads.notice(thread, {
          text: 'The deploy **failed**.', agent: `The deploy failed. Its log ends:\n${log}`,
          actions: [{ label: 'Fix it', send: 'The deploy failed: find out why and fix it.', style: 'primary' }],
        })
        return null
      },
    }))
  },
})
```

## Waking the agent

(API ^5.21) An extension wakes a thread's agent, unattended, in one of two ways, and only these:

- **A message the user asked for**, sent by you now: `threads.send(id, text, { context, wake: true })`. Their words
  (a schedule's "check CI"), drawn as an outlined bubble with your title over it; `context`, what the agent alone is
  told with them (which schedule, which run, when to stop), after send transforms. Schedules' firings are these.
- **A notice of something that happened**: `threads.notice(id, { text, agent, wake: true })`. Your words, framed as a
  notice ([Notices](#notices)): a check failed, a process exited. GitHub's watches and Processes' reports are these.

Either counts in the thread's **wake budget**: every extension's wakes of one thread together, `WAKES_PER_HOUR` (20)
an hour at most, kept with the thread across restarts. `wake: { source, most }` also holds yours about one thing to
`most` an hour within it (GitHub: 5 about one pull request, `source` its key; Processes: 5 in all, no `source`). Past
either, a notice is still shown and told as context, without waking the agent, with a line saying why under it; a
message isn't sent. Both answer `{ woke, held? }`: `held` is that line ("The agent wasn't woken: …"), for you to say
what follows (Schedules pauses the schedule and says so). A message the user sends now through you (a button, Run
now) passes no `wake`: it's theirs, not the budget's. Either way the run starts after the one going, as a
message's does.

<!-- check: daemon -->
```ts
const { woke, held } = await superego.threads.notice('t1', {
  text: 'Checks failed on #7.', agent: 'Checks failed on acme/app#7: pr_view has which.',
  wake: { source: 'github.com/acme/app#7', most: 5 },
})
if (!woke) console.error(`not woken: ${held}`)
```
