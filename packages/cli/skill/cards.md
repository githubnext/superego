# Cards

(API ^5.82) `superego.cards(useCards)`: what your extension puts before the user about a thread: a question, a proof
of work, an artifact, a thread that stalled. Cards take over from [asks](asks.md) (asks still work, and stand among
cards). `useCards` is a hook, drawn for each thread whose cards are wanted (the thread shown, a project's deck; it may
use any other: `useValue`, `useDispatch`), returning that thread's cards now (`Card[]`), or none.

A card's **face is data**: blocks (`Block[]`, as [data-only views](window.md#data-only-views) show: markdown, code,
images, `kv`, a table, a form), not React, so History, a phone and other machines draw it as it was. Its buttons run your own actions, as a data
view's do.

Its **lifecycle is the core's**, kept by the daemon of the thread's machine, per project (the `deck`):

- **Later**: put off until its `version` changes, or a time. Give a new `version` whenever what it shows changes.
- **Ended**: Done, Dismiss, or answered. Gone while you show it at that version; shown again at a new one.
- **History**: each ended card kept whole, its face as it was, how it ended and the answer (the last 500 per project).

Only an action that `ends`, or answering one that `waits` (an option picked, or words replied), ends a card. A reply to
one that doesn't wait, opening it or drawing it never does. Answered, drop it from what `useCards` returns too.

| `Card` | |
|---|---|
| `key`, `version` | stable across its versions (Later and Done are kept by it, with its thread and extension); changes whenever what it shows does |
| `at` | when it was made, in ms: cards and asks stand in this order, oldest first |
| `kind`, `tone?` | the word it leads with (`'Question'`, `'Proof'`, `'Artifact'`, `'Stalled'`); `'ask'`, `'proof'`, `'artifact'`, `'problem'`, `'decision'` or `'permission'` |
| `title`, `face` | what it's about, in a line (the question); what it shows (`Block[]`) |
| `waits` | it waits on the user: drawn at its thread's end with the asks, answered by the composer; a deck's "Needs you" |
| `options`, `safe`, `aside` | as an ask's: answers a button each (⌃1–⌃9, ↑/↓ ⏎ from an empty box), the one ↑ lands on, and beside the conversation (the composer stays the thread's) |
| `pick(index, from?)` | answer with an option: ends it, answered. Reject with why it couldn't, said on its card |
| `reply` | `{ placeholder, send(text, from?) }`: words. The composer's for one that `waits` (ending it, answered); elsewhere a reply that leaves it be. One that waits without a reply holds the composer, refusing words |
| `form` | `{ submit?, send(reply, from?) }`: the face is an agent's form (ask_ui's blocks, as it gave them), checked and drawn as an agent's; what's pressed or submitted there answers it with `send` (a `Reply`: the inputs' `values`, the `button`), ending it answered |
| `actions` | `{ id, label, primary?, ends?, run() }`, a button each; one that `ends` ends the card (done) once `run` resolves |

```tsx
import { defineUiExtension, useDispatch, useValue, type Card, type MachineEntry, type ThreadInfo } from 'superego/ui'

type Deploy = { id: string; at: number; target: string; commit: string }

function useDeploys({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Card[] {
  const waiting = useValue<Deploy[]>(machine, 'deploys.waiting', { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (id: string, answer: string) => dispatch('deploys.answer', { id, answer }, { machine: machine.id })
  return waiting.map((d) => ({
    key: d.id, version: d.commit, at: d.at, kind: 'Decision', tone: 'decision', waits: true, title: `Deploy ${d.commit} to ${d.target}?`,
    face: [{ type: 'kv', items: [{ label: 'Target', value: d.target }, { label: 'Commit', value: d.commit }] }],
    options: [{ label: 'Deploy' }, { label: "Don't" }], safe: 0,
    pick: (index) => answer(d.id, index === 0 ? 'yes' : 'no'),
    reply: { placeholder: 'Or tell the agent what to do instead…', send: (text) => answer(d.id, text) },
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
own `putOff(until?)`, `done()` and `dismiss()`. Its `pick`, `reply` and actions end it as they should; say where it was
answered as their `from` (`{ where: 'on [the board](thread:<id>)' }`), kept with the answer. `useAllCards()` gives
`{ open, later }` the same way for every thread in use the window reaches, in a project or none (Home's Needs you).

The app shows them too: a project's page has **On deck** (every card of the project, those waiting first, filtered by
kind, Later and History, each answered, put off, done or dismissed there), the sidebar an On deck group of the projects
with cards waiting on you, and Home's Needs you the cards waiting on you everywhere.

## The deck

Each machine keeps its threads' cards' deck in its data folder (`deck/<project>.json`), as the `deck` value by project
(`DeckState`: `later` and `ended`, by the deck's key) and these actions; the window calls them for you.

| | |
|---|---|
| `deck.later` `project key version until?` | put a card off until its version isn't `version`, or `until` (ms) |
| `deck.end` `project key how card answer?` | end it (`done`, `dismissed`, `answered`), kept in History whole (a form's answer with its `values` and `button`) |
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
