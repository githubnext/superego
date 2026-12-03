# Asking the user

(API ^5.30) `superego.asks(useAsks)`: what your extension waits on the user for in a thread (a question, a permission
asked for), drawn by the window where the agent's questions are. `useAsks` is a hook, drawn for each thread shown (it
may use any other: `useValue`, `useDispatch`), returning that thread's asks now (`Ask[]`), or none. Every extension's
show in full at the end of the thread's transcript, oldest by `at` first ("2 of 3" when more wait), in a window or on
a phone; above the message box one line says which the composer answers (the oldest) and scrolls to it. Meanwhile
what's typed there answers it (`reply.send`), ⌃1–⌃9 pick its options, and from an empty box ↑/↓ move a highlight
through them that ⏎ picks. Any is answered by a click on its card.

| `Ask` | |
|---|---|
| `id`, `at` | unique among the thread's asks (its card's `data-ask`); when it was asked, in ms |
| `kind` | `'question'` (the default) or `'permission'`: the word and glyph its card leads with |
| `aside` | (API ^5.69) beside the conversation, not holding it: its card answers it, but the composer stays the thread's (what's typed is a message) and the line above it passes it by. For what a thread asks while it goes on (a lead's decision) |
| `context` | what leads up to it, above the question: Markdown (a string) or drawn |
| `question` | the question, in bold over the options: Markdown, or drawn (`<>{command}</>` for words that aren't Markdown) |
| `detail` | under the question, what it's about in full: a command, files, an address, a form (`<Blocks>`) |
| `line` | what the line above the composer says, in plain words; unset, the question's first line |
| `options` | `{ label, description?, deliberate? }`, a button each. `deliberate`: on purpose only (Always allow …): its ⌃ key or a click, passed by ↑/↓ |
| `safe` | the option ↑ from an empty box lands on: the safe answer (Allow, once); unset, the last one ↑/↓ reach |
| `pick(index, from?)` | answer with an option; reject with why it couldn't, said on its card and the line. `from`: (API ^5.69) where, when elsewhere (below) |
| `reply` | `{ placeholder, send(text, from?) }`: an answer in words, typed in the composer (`"Or tell the agent what to do instead…"`); rejecting keeps what's typed |

Answered, drop it from what `useAsks` returns: nothing of it stays unless you draw it. To keep it where it was asked
(a tool call's row), draw `<Question context question detail options picked>`, the same card answered: the option
picked marked, none pressable, `children` under it (the answer in words). Keep the answering itself the user's: an
action with `consent: true` ([Actions](daemon.md#actions-methods-and-values)) is refused to the agent and to other extensions. Agent UI's
questions and forms, Claude Agent's approvals and the browser's site and upload asks are asks.

```tsx
import { defineUiExtension, useDispatch, useValue, type Ask, type MachineEntry, type ThreadInfo } from 'superego/ui'

type Deploy = { id: string; at: number; target: string }

function useDeploys({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Ask[] {
  const waiting = useValue<Deploy[]>(machine, 'deploys.waiting', { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const answer = (id: string, answer: string, message?: string) =>
    dispatch('deploys.answer', { id, answer, ...(message ? { message } : {}) }, { machine: machine.id })
  return waiting.map((d) => ({
    id: d.id, at: d.at, kind: 'permission', question: <>Deploy to {d.target}?</>, line: `Deploy to ${d.target}?`,
    options: [{ label: 'Deploy' }, { label: "Don't" }, { label: 'Always deploy here', deliberate: true }], safe: 0,
    pick: (index) => answer(d.id, ['once', 'no', 'always'][index]!),
    reply: { placeholder: 'Or tell the agent what to do instead…', send: (text) => answer(d.id, 'no', text) },
  }))
}

export default defineUiExtension({ name: 'deploys', api: '^5.30', setup: (superego) => superego.asks(useDeploys) })
```

## Another thread's asks

(API ^5.43) `useThreadAsks(machine.id, threadId)` gives what another thread waits on the user for: every extension's asks
there, oldest first, as its transcript shows them; empty while it waits on nothing. A board of lanes shows each and
answers it with the ask's own `pick(index)` or `reply.send(text)`, saying why when one rejects. Answered, it's gone.
(API ^5.69) Say where it was answered, as their second argument (`AnsweredFrom`: `{ where }`, Markdown finishing
"Answered …", with a link back: `'on [the board](thread:<id>)'`): the ask's owner keeps it with the answer, so its thread
says "Answered on the board: Hold" rather than as if it was answered there. An ask of yours should do the same with the
`from` it's given (Agent UI's questions and forms do).

```tsx
import { useThreadAsks } from 'superego/ui'

function LaneQuestion({ machine, lane }: { machine: string; lane: string }) {
  const [ask] = useThreadAsks(machine, lane)
  if (!ask) return null
  return <div>{ask.line ?? ask.question}{ask.options?.map((o, i) => <button key={i} onClick={() => void ask.pick?.(i, { where: 'on [the board](thread:lead)' }).catch(console.error)}>{o.label}</button>)}</div>
}
```
