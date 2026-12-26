# Asks

(API ^5.87) `superego.asks(useAsks)`: what your extension waits on the user for in a thread: a question, a form, a
permission request. `useAsks` runs for each thread whose asks a view requests (the thread shown, a lead's board
watching its lanes). It can call other hooks (`useValue`, `useDispatch`) and returns that thread's asks now
(`Ask[]`), or none. Agent UI's questions and forms, Claude Agent's and Antigravity's approvals, the browser's site and
upload asks and the lead's board questions are asks. One whose answer the asker keeps as a decision (ask_user's
`decision`) is still an ask until it's answered: only then is it a decision, numbered.

An ask's **face is data**: blocks (`Block[]`, as [data-only views](window.md#data-only-views) show: markdown, code,
images, `kv`, a table, a form), not React, so a phone and other machines draw it the same. Its buttons run your own
actions, as a data view's do.

Each is drawn in full at the end of its thread's transcript, every extension's, oldest by `at` first ("2 of 3" when
more wait), in a window or on a phone; above the message box one line says which the composer answers (the oldest not
`aside`) and scrolls to it. Meanwhile what's typed there answers it (`reply.send`), ⌃1–⌃9 pick its options, and from
an empty box ↑/↓ move a highlight through them that ⏎ picks. Any is answered by a click on it. A failed answer (`pick`
or `reply.send` rejecting) is said on it and the line, what's typed kept. Answered, drop it from what `useAsks`
returns: it's shown for as long as you give it.

Answered, nothing of it stays in the transcript unless you draw it. To keep it where it was asked (a tool call's row),
draw `<Question context question detail options picked>`, the same question answered: the option picked marked, none
pressable, `children` under it (the answer in words). Keep the answering itself the user's: an action with
`consent: true` ([Actions](daemon.md#actions-methods-and-values)) is refused to the agent and to other extensions.

| `Ask` | |
|---|---|
| `key` | stable while it waits: unique among your asks in the thread |
| `at` | when it was made, in ms: asks stand in this order, oldest first |
| `kind`, `tone?` | the word it leads with (`'Question'`, `'Permission'`, `'Decision'`); `'ask'`, `'problem'`, `'decision'` or `'permission'` (`AskTone`) |
| `title`, `face` | what it's about, in a line (the question); what it shows (`Block[]`) |
| `options` | `{ label, description?, deliberate? }` (`AskOption`), a button each (⌃1–⌃9, ↑/↓ ⏎ from an empty box). `deliberate`: on purpose only (Always allow …): its ⌃ key or a click, passed by ↑/↓ |
| `safe` | the option ↑ from an empty box lands on: the safe answer (Allow, once); unset, the last one ↑/↓ reach |
| `aside` | (API ^5.69) beside the conversation, not holding it: it answers itself, but the composer stays the thread's (what's typed is a message) and the line above it passes it by. For what a thread asks while it goes on (a lead's board question) |
| `pick(index, from?)` | answer with an option. Reject with why it couldn't, said on it |
| `reply` | `{ placeholder, send(text, from?) }`: words, the composer's. Without a reply it holds the composer, refusing words |
| `form` | `{ submit?, send(reply, from?) }`: the face is an agent's form (ask_ui's blocks, as it gave them), checked and drawn as an agent's; what's pressed or submitted there answers it with `send` (a `Reply`: the inputs' `values`, the `button`) |
| `actions` | `{ id, label, primary?, run() }` (`AskAction`), a button each, besides answering it (Show details) |

```tsx
import { defineUiExtension, useDispatch, useValue, type Ask, type MachineEntry, type ThreadInfo } from 'superego/ui'

type Deploy = { id: string; at: number; target: string; commit: string }

function useDeploys({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Ask[] {
  const waiting = useValue<Deploy[]>(machine, 'deploys.waiting', { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (id: string, answer: string, message?: string) =>
    dispatch('deploys.answer', { id, answer, ...(message ? { message } : {}) }, { machine: machine.id })
  return waiting.map((d) => ({
    key: d.id, at: d.at, kind: 'Permission', tone: 'permission', title: `Deploy ${d.commit} to ${d.target}?`,
    face: [{ type: 'kv', items: [{ label: 'Target', value: d.target }, { label: 'Commit', value: d.commit }] }],
    options: [{ label: 'Deploy' }, { label: "Don't" }, { label: 'Always deploy here', deliberate: true }], safe: 0,
    pick: (index) => answer(d.id, ['once', 'no', 'always'][index]!),
    reply: { placeholder: 'Or tell the agent what to do instead…', send: (text) => answer(d.id, 'no', text) },
  }))
}

export default defineUiExtension({ name: 'deploys', api: '^5.87', setup: (superego) => superego.asks(useDeploys) })
```

## Another thread's asks

`useThreadAsks(machine.id, threadId)` gives what a thread waits on the user for, shown or not: every extension's asks
there, oldest first, each a `ThreadAsk` (the ask, with its `machine`, `thread` and `extension`). Answer one with its
own `pick`, `reply.send` or `form.send`, which reject with why they couldn't (yours to say). A board of lanes shows
each lane's and answers it there.

(API ^5.69) Say where it was answered, as their `from` (`AnsweredFrom`: `{ where }`, Markdown finishing "Answered …",
with a link back: `'on [the board](thread:<id>)'`), given to the ask's own `pick` or `reply.send`, so its thread says
"Answered on the board: Hold" rather than as if it was answered there. An ask of yours should keep the `from` it's
given with the answer (Agent UI's questions and forms do).

## Testing

Draw the thread with `superego/testing` (`mountUi({ window: true, select })`), press its options, and check what your
extension was told; change the live value it reads (`machine.setValue`) and it's gone.

<!-- check: skip -->
```ts
await ui.until(() => Boolean(document.querySelector('.ask[data-ask="d1"]')), 'the ask')
// … press Deploy
expect(machine.calls).toContainEqual({ method: 'action.run', params: { id: 'deploys.answer', params: { id: 'd1', answer: 'once' } } })
```
