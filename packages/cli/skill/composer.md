# The composer

New here? Start with [the guide](guide.md) and the [cheat sheet](cheatsheet.md).

A UI half adds to the message box under a thread (and New thread's): words it completes as they're typed, things of
its own `@` offers, `/` commands, and how what its daemon half's `beforeSend` added to a message is drawn. Each is
registered in `setup`, on `superego.composer`.

| | |
|---|---|
| `composer.complete({ title, word, items })` | complete a word as it's typed. `word(text, caret)` finds it (`{ start, query, … }`) or nothing; the first to find one completes it, with any other that finds one starting at the same place (one menu: `/` opening the message lists the core's `/clear`, `/compact` and `/archive` beside skills). `items(word, { machine, cwd, thread }, { signal, update })` returns (or resolves to) `{ label, detail?, icon?, end?, insert, submit? }[]` (^5.79: `detail` may be drawn, `end` ends the row), best first (no `thread` in New thread). `signal` aborts once the word changes; `update(items)` (API ^5.16) offers again with what came late. `insert` replaces the word (end with a space to keep typing); `submit: true`, a command: ⏎ takes it and sends the message. ↑↓ pick, ⇥ or ⏎ take, esc leaves |
| `composer.mention({ kind, title, icon?, list \| search, href? })` | (API ^5.16) things of yours `@` offers, written `@<kind>:<id>`: [Mentions](#mentions) |
| `composer.command({ name, aliases?, detail, takes?, run })` | (API ^5.19) a command, `/<name>` opening a message: [Commands](#commands) |
| `composer.sentWith({ read, component?, words? })` | draw what `beforeSend` added to sent messages. `read(blocks, origin)` returns `{ items, blocks }`, the indexes of the blocks found, which leave the text; `origin` (API ^5.43) says how the message came ([Messages from elsewhere](#messages-from-elsewhere)). `component` gets `{ machine, thread, items }`, drawn under the message (a `<Chip icon title>` each). `words(text, items, { machine, thread })` rewrites the message's Markdown (`mentions` turns `@thread:42` into a link). Drawn even for threads now without the extension |

From components: `useComposer()` (the message box: `fill(text)` puts words in it, `send(text)` sends them now, API
^5.44); `useComposerClaim({ placeholder, submit })` (take it over while something waits on the user);
`addToComposer({ machine, thread }, { label, detail?, files })` (a chip whose files go with the next message; takes the
keyboard; API ^5.99: `words`, written at the head of the message as it's sent, such as `mentionRef(kind, id)`, for your
daemon half's `beforeSend` to read and your `sentWith` to draw as a chip again; and a third argument `{ start }`, how the
message starts where nothing's typed); `insertInComposer({ machine, thread }, text)` (API ^5.64: words, such as `mentionRef(kind, id)`, put in a
thread's draft where its caret was, from anywhere: a pane's button; takes the keyboard).

## Mentions

(API ^5.16) `superego.composer.mention(source)` adds things of yours to what `@` offers in the composer, beside threads
and files (the bundled Mentions extension draws the menu). Taken, one is written `@<kind>:<id>`, or
`@<kind>:"<id>"` when the id has a space or punctuation (`mentionRef(kind, id)` writes one; API ^5.23: the Mentions
extension's own `file`, `folder` and `thread` as `@` writes them, `@src/app.ts`, `@thread:42`). `@<kind>:` offers yours
alone, up to 10. Give a `list` (a few hundred at most: asked once per `@` word, matched locally as it's typed) or a
`search` (asked at once for a bare `@`, then 80ms after typing pauses). Each gets a `signal`, aborted as the word
changes or after 800ms: a slow source offers nothing for that word and never holds up the menu. The menu shows at most
3 of yours beside threads and files, 10 in all. A `MentionItem` is `{ id, label, detail?, icon?, keywords?, order? }`:
`keywords` match too (below the label), `order` breaks ties (higher first).

Once sent, your daemon half says what each one names (`superego.mention`, [below](#what-a-mention-names)), and the
transcript draws the mentions it named as links: `href(id)`, by default `<kind>:<id>` with the id URI-encoded
(`mentionHref`), which your `link` opens (a pane, say). `href: false` leaves them as text. A
mention your daemon half didn't name stays as typed. An app extension's sources (bundled or installed) are offered in
every thread (not one that goes without it); a project's profile's in that project's threads; any other profile's in
its own threads.

```tsx
import { defineUiExtension, type MentionItem } from 'superego/ui'

export default defineUiExtension({
  name: 'notes', api: '^5.16',
  setup(superego) {
    superego.composer.mention({
      kind: 'note', title: 'Notes',
      // Small: list them all once per word.
      async list({ machine }, { signal }) {
        const notes = await fetch('http://localhost:4000/notes', { signal }).then((r) => r.json() as Promise<{ slug: string; title: string; updated: number }[]>)
        return notes.map((n): MentionItem => ({ id: n.slug, label: n.title, order: n.updated }))
      },
    })
    superego.composer.mention({
      kind: 'canvas', title: 'Canvases',
      // Large: search as it's typed.
      search: (query, where, { signal }) => fetch(`http://localhost:4000/canvases?q=${encodeURIComponent(query)}`, { signal }).then((r) => r.json() as Promise<MentionItem[]>),
      // `@canvas:fox` links to canvas:fox, which this opens.
    })
    superego.link({ match: 'canvas:', open: (href) => console.log('open', decodeURIComponent(href.slice('canvas:'.length))) })
  },
})
```

### What a mention names

(API ^5.16) `superego.mention(kind, resolve)` says what a mention of yours names, once a message with one is sent
(`@note:roadmap`, `@canvas:"Fox & Rhino"`: your UI half offers them, `composer.mention` above).
The bundled Mentions extension asks `resolve` with `{ ref, kind, id, thread }` (the id unquoted) and tells the agent
in the block that goes with the message, a line each: `<ref> is a <kind>: <what resolve said>`, or what one is called
in place of the kind, given `mention(kind, resolve, { noun })` (API ^5.23: `'pull request'`, a few words with no colon,
comma or full stop). Say what it is and how
to read it, in a line; nothing inlined. Answer `undefined` for one that names nothing: it stays as typed, and isn't
drawn as a link. Each answer gets 2s: a slower one, or a throw, counts as nothing (logged), and never holds up the
send. `kind` is lowercase letters, digits and dashes, one resolver per kind (not `thread`, `file` or `folder`).
`mentionResolver(kind, thread)` finds the resolver a thread has, for an extension that reads mentions itself.

```ts
import { defineDaemonExtension } from 'superego'

export default defineDaemonExtension({
  name: 'notes', api: '^5.16',
  setup(superego) {
    superego.mention('note', async ({ id }) => {
      const note = await fetch(`http://localhost:4000/notes/${encodeURIComponent(id)}`).then((r) => r.ok ? r.json() as Promise<{ title: string }> : undefined)
      return note && `${JSON.stringify(note.title)}. Read it with note_read (slug: ${JSON.stringify(id)}).`
    })
  },
})
```

## Commands

(API ^5.19) `superego.composer.command({ name, aliases?, detail, takes?, run })` adds `/<name>` to the composer: a `/`
opening a message offers it beside the core's `/clear`, `/compact` and `/archive` and the skills, `detail` beside it. Sent, the
message isn't: `run(rest, { machine, thread })` runs with what follows the name, and the box is cleared. Throw to say
why it couldn't (said under the box, the words back in it). Return `{ send: text }` to send that as the message after
all, what's attached going with it: a command that can't make sense of `rest` hands it to the agent. `takes(thread)`
says which threads it's for (default: any not archived). A name is lowercase letters, digits and `-`; the core's own
(`clear`, `new`, `compact`, `archive`) can't be taken, and the first extension to take a name keeps it (a profile's goes before
the app's in its threads). A profile's commands are its threads'.

```tsx
import { defineUiExtension } from 'superego/ui'

export default defineUiExtension({
  name: 'standup', api: '^5.19',
  setup(superego) {
    superego.composer.command({
      name: 'standup', detail: 'Post a standup note for this thread',
      async run(rest, { machine, thread }) {
        // Nothing said: let the agent write one.
        if (!rest) return { send: 'Write my standup note from what we did today.' }
        await superego.dispatch('standup.post', { thread: thread.id, text: rest }, { machine: machine.id })
      },
    })
  },
})
```

## Messages from elsewhere

A message sent by an extension (`threads.send`) or from another thread (`thread_send`, a child's report) shows folded
to a line saying whose it is, "From *Lane* · finished.", opened to read it whole. The thread is `MessageOrigin.from`,
the extension `by`. Sent with `from`, the `From [its title](thread:<id>):` it starts with for the agent (as
`thread_send` signs it) isn't shown. The message a thread was started with shows whole. To draw such messages your own
way, `composer.sentWith`'s `read(blocks, origin)` (`origin`: `{}` for the user's own) takes every text block: the
message then shows as your `component` draws it, not folded.
