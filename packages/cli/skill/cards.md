# Cards

(API ^5.82) `superego.cards(useCards)`: what your extension puts before the user about a thread: a question, a
permission asked for, a proof of work, an artifact, a thread that stalled. `useCards` is a hook, drawn for each thread
whose cards are wanted (the thread shown, a project's deck; it may use any other: `useValue`, `useDispatch`), returning
that thread's cards now (`Card[]`), or none. Agent UI's questions and forms, Claude Agent's and Antigravity's
approvals, the browser's site and upload asks and the lead's decisions are cards.

(API ^5.83) Cards took the place of asks: `superego.asks` is gone, and calling it refuses ("superego.asks is gone in
5.83: use cards"), said on the extension's row in Settings → Extensions & MCP and in `superego extensions`.
`useThreadAsks` is `useThreadCards`, `AskOption` is `CardOption`; an ask is a card that `waits`.

A card's **face is data**: blocks (`Block[]`, as [data-only views](window.md#data-only-views) show: markdown, code,
images, `kv`, a table, a form), not React, so History, a phone and other machines draw it as it was. Its buttons run your own actions, as a data
view's do.

Its **lifecycle is the core's**, kept by the daemon of the thread's machine, per project (the `deck`):

- **Later**: put off until its `version` changes, or a time. Give a new `version` whenever what it shows changes:
  `cardVersion(shows)` (from `superego/ui`) makes one from what it shows (its title, face, options: any JSON), the
  same for the same and another when any of it changes. A Later is forgotten once its card moves on or is gone.
- **Ended**: Done, Dismiss, or answered. Gone while you show it at that version; shown again at a new one. One that
  `waits` ends only answered: the deck offers it no Done or Dismiss, and refuses them (`deck.end`), as they'd leave
  its thread waiting on nothing; Later puts it off elsewhere, never in its own thread.
- **History**: each ended card kept whole, its face as it was, how it ended and the answer (the last 500 per project).

Only an action that `ends` (done; answered, for one that waits), or answering one that `waits` (an option picked, or
words replied), ends a card. A reply to
one that doesn't wait, opening it or drawing it never does. Answered, drop it from what `useCards` returns too.

## Cards that wait

One that `waits` is drawn in full at the end of its thread's transcript, every extension's, oldest by `at` first ("2 of
3" when more wait), in a window or on a phone; above the message box one line says which the composer answers (the
oldest not `aside`) and scrolls to it. Meanwhile what's typed there answers it (`reply.send`), ⌃1–⌃9 pick its options,
and from an empty box ↑/↓ move a highlight through them that ⏎ picks. Any is answered by a click on its card. A failed
answer (`pick` or `reply.send` rejecting) is said on its card and the line, what's typed kept.

Answered, nothing of it stays in the transcript unless you draw it. To keep it where it was asked (a tool call's row),
draw `<Question context question detail options picked>`, the same card answered: the option picked marked, none pressable,
`children` under it (the answer in words). Keep the answering itself the user's: an action with `consent: true`
([Actions](daemon.md#actions-methods-and-values)) is refused to the agent and to other extensions.

| `Card` | |
|---|---|
| `key`, `version` | stable across its versions (Later and Done are kept by it, with its thread and extension); changes whenever what it shows does |
| `at` | when it was made, in ms: cards stand in this order, oldest first |
| `kind`, `tone?` | the word it leads with (`'Question'`, `'Proof'`, `'Artifact'`, `'Stalled'`); `'ask'`, `'proof'`, `'artifact'`, `'problem'`, `'decision'` or `'permission'` |
| `title`, `face` | what it's about, in a line (the question); what it shows (`Block[]`) |
| `waits` | it waits on the user: drawn at its thread's end, answered by the composer ([above](#cards-that-wait)); a deck's "Needs you" |
| `options` | `{ label, description?, deliberate? }` (`CardOption`), a button each (⌃1–⌃9, ↑/↓ ⏎ from an empty box). `deliberate`: on purpose only (Always allow …): its ⌃ key or a click, passed by ↑/↓ |
| `safe` | the option ↑ from an empty box lands on: the safe answer (Allow, once); unset, the last one ↑/↓ reach |
| `aside` | (API ^5.69) beside the conversation, not holding it: its card answers it, but the composer stays the thread's (what's typed is a message) and the line above it passes it by. For what a thread asks while it goes on (a lead's decision) |
| `pick(index, from?)` | answer with an option: ends it, answered. Reject with why it couldn't, said on its card |
| `reply` | `{ placeholder, send(text, from?) }`: words. The composer's for one that `waits` (ending it, answered); elsewhere a reply that leaves it be. One that waits without a reply holds the composer, refusing words |
| `form` | `{ submit?, send(reply, from?) }`: the face is an agent's form (ask_ui's blocks, as it gave them), checked and drawn as an agent's; what's pressed or submitted there answers it with `send` (a `Reply`: the inputs' `values`, the `button`), ending it answered |
| `actions` | `{ id, label, primary?, ends?, run() }`, a button each; one that `ends` ends the card once `run` resolves: done, or answered (its label) for one that waits |

```tsx
import { defineUiExtension, useDispatch, useValue, type Card, type MachineEntry, type ThreadInfo } from 'superego/ui'

type Deploy = { id: string; at: number; target: string; commit: string }

function useDeploys({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Card[] {
  const waiting = useValue<Deploy[]>(machine, 'deploys.waiting', { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (id: string, answer: string, message?: string) =>
    dispatch('deploys.answer', { id, answer, ...(message ? { message } : {}) }, { machine: machine.id })
  return waiting.map((d) => ({
    key: d.id, version: d.commit, at: d.at, kind: 'Permission', tone: 'permission', waits: true, title: `Deploy ${d.commit} to ${d.target}?`,
    face: [{ type: 'kv', items: [{ label: 'Target', value: d.target }, { label: 'Commit', value: d.commit }] }],
    options: [{ label: 'Deploy' }, { label: "Don't" }, { label: 'Always deploy here', deliberate: true }], safe: 0,
    pick: (index) => answer(d.id, ['once', 'no', 'always'][index]!),
    reply: { placeholder: 'Or tell the agent what to do instead…', send: (text) => answer(d.id, 'no', text) },
  }))
}

export default defineUiExtension({ name: 'deploys', api: '^5.82', setup: (superego) => superego.cards(useDeploys) })
```

## A thread's cards, a project's

`useThreadCards(machine.id, threadId)` gives a thread's cards, shown or not; `useProjectCards(projectId)` gives
`{ open, later }`, every extension's cards in each of the project's threads in use, on every machine the window reaches
(only live values are read: no transcripts). Each, oldest first, those ended left out, is a `DeckCard`: the card, with
`id` (the deck's key, `<thread>/<extension>/<key>`), `machine`, `thread`, `project` (the deck it's kept in: the
project's id, or `thread-<id>` for a thread in none), `extension`, `later` (`{ until? }` while put off), and the deck's
own `putOff(until?)`, `done()` and `dismiss()`. Its `pick`, `reply` and actions end it as they should, rejecting with
why they couldn't (yours to say). `done()` and `dismiss()` reject for one that `waits`; all three reject on a machine
that keeps no deck (an older Superego: "Update <machine> to keep cards"), where an answer still goes to you. A board of lanes shows each lane's that `waits` and answers it there.

(API ^5.69) Say where it was answered, as their `from` (`AnsweredFrom`: `{ where }`, Markdown finishing "Answered …",
with a link back: `'on [the board](thread:<id>)'`): kept with the answer in History, and given to the card's own
`pick` or `reply.send`, so its thread says "Answered on the board: Hold" rather than as if it was answered there. A
card of yours should do the same with the `from` it's given (Agent UI's questions and forms do). `useAllCards()` gives
`{ open, later }` the same way for every thread in use the window reaches, in a project or none (Home's Needs you).

With the Project pages extension on (experimental, off until the user turns it on), the app shows them too: a
project's page has **On deck** (every card of the project, those waiting first, filtered by kind, Later and History,
each answered, put off, done or dismissed there), the sidebar an On deck group of the projects with cards waiting on
you, and Home's Needs you the cards waiting on you everywhere. Either way, one that waits is drawn at its thread's end.

## The deck

Each machine keeps its threads' cards' deck in its data folder (`deck/<project>.json`), as the `deck` value by project
(`DeckState`: `later` and `ended`, by the deck's key) and these actions; the window calls them for you.

| | |
|---|---|
| `deck.later` `project key version until?` | put a card off until its version isn't `version`, or `until` (ms) |
| `deck.forget` `project key version` | forget it's put off at `version` (its card moved on, or is gone): the window does, as it sees that |
| `deck.end` `project key how card answer?` | end it (`done`, `dismissed`, `answered`), kept in History whole (a form's answer with its `values` and `button`); one whose `card.waits` only `answered` |
| `deck.reopen` `project key` | bring an ended or put-off card back (its History stays) |
| `deck.history` `project before? limit?` | ended cards, newest first (50 unless `limit`), those ended before `before` |

## Testing

`superego/testing`'s `fakeMachine` keeps a deck as a daemon does, in memory: draw the thread (`mountUi({ window: true,
select })`), press a card's buttons, and read `machine.deck(project)` (History oldest first).

<!-- check: skip -->
```ts
await ui.until(() => Boolean(document.querySelector('.ask[data-card="t1/deploys/d1"]')), 'the card')
// … press Deploy
expect(machine.deck('thread-t1').history[0]).toMatchObject({ how: 'answered', answer: { option: 0, label: 'Deploy' } })
```
