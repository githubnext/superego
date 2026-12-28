# The UI half

New here? Start with [the guide](guide.md) and the [cheat sheet](cheatsheet.md).

A profile's UI runs in the window, in that profile's threads on the machine it came from: panes, views beside a
thread, slots, and how its tool calls look. List modules in the profile's `ui`; each default-exports
`defineUiExtension`. What a module registers goes when the profile's files change and the window reloads them.

## When the UI loads

The window loads a profile's UI as soon as it lists one of its threads (sidebar or All threads), not when one is opened,
so its marks, slots, tool rows and pane kinds are there from the start.

- Archived and hidden threads don't count.
- A project's own allowed profiles load as soon as the project is listed, whatever its threads run, so its mention
  sources are there; and again when one of them is allowed (`profile.allow`).
- It loads once per profile per machine, and loads the profile's daemon half too.
- Another machine's profile loads this way only if its UI was allowed here before; otherwise when a thread of it is
  opened, which asks.
- It stays loaded until the window reloads, and shows only on its own threads.
- After an edit, run `superego extension reload` to refresh an open pane without switching windows or sending
  a message. The command reports the daemon's result; check the pane for UI errors or missing approval.

## A first module

```tsx
// .superego/profiles/support/ui/order.tsx
import { defineUiExtension, PaneHeader, PaneMessage, PaneNote, FileTextIcon, useMethod, type PaneProps } from 'superego/ui'

function OrderPane({ machine, thread, pane }: PaneProps) {
  const { id } = (pane.params ?? {}) as { id?: string }
  // A read: the daemon half's method (superego.method), not an action; again as the thread moves on.
  const { data: order, error } = useMethod<any>(machine.id, 'orders.find', { number: id }, { enabled: Boolean(id), refresh: thread.activeAt })
  if (error) return <PaneMessage>{error.message}</PaneMessage>
  if (!order) return <PaneMessage>Loading…</PaneMessage>
  return <div className="order-pane"><PaneHeader><PaneNote>{order.status}</PaneNote></PaneHeader><h2>Order {id}</h2>…</div>
}

export default defineUiExtension({
  name: 'support-ui',
  setup(superego) {
    superego.pane('order', { title: (pane) => `Order ${(pane.params as any)?.id ?? ''}`, icon: FileTextIcon, component: OrderPane })
    // A row: "Found order 1234 · shipped", folded open to what the tool said.
    superego.tool('find_order', {
      icon: FileTextIcon, verbs: ['Found', 'Finding', 'Couldn’t find'],
      subject: ({ call }) => `order ${call.arguments.number}`,
      meta: ({ result }) => (result?.details as { status?: string } | undefined)?.status,
      phrase: (count) => count === 1 ? 'found an order' : `found ${count} orders`,
    })
  },
})
```

Then in `profile.ts`: `ui: ['./ui/order.tsx'], panes: { order: 'an order, with its lines. Params: { id }' }` (or
`panes` in a daemon half's `defineDaemonExtension`). The agent opens it with
`pane_open({ kind: 'order', params: { id: '1234' } })`; you with
`superego do pane.open --params '{"thread":"<thread>","kind":"order","params":{"id":"1234"}}'`.

## What a module can import

- `'react'`, `'react/jsx-runtime'`, `'react-dom'`, `'react-dom/client'`: the window's own (React 19).
- `'superego/ui'`: the stable surface. `'superego/unstable'`: the window's workings (`useRegistry`, `Slot`, …),
  which change with it.
- Files by relative path (`'./chart.ts'`), `.js` too: vendor a library as one ESM bundle with React external
  (`esbuild --bundle --format=esm --external:react --external:react-dom …`). Outside the profile's folder too
  (`'../default/run/ui.tsx'`, another profile's UI): the daemon serves the window only files a listed one imports.

Nothing else: no npm packages, no CSS imports. The daemon compiles TSX and TS without type-checking;
`superego extension test` checks.

## The setup API

| | |
|---|---|
| `pane(kind, { title, component, icon?, file?, menu?, opens?, fallback?, folders?, urls?, defaultWidth?, preload?, conversation? })` | a kind of pane. `title`: a string or `(pane) => string`. `component` gets `{ machine, thread, pane }` (`pane.params`: what it was opened with). `icon`: a Phosphor icon for its tab. `file: true`: its title is a file name. `menu: true`: in the pane menu (needs no params). `opens: (path) => boolean`: files named in a thread open in it, ahead of the editor (`/\.csv$/.test(path)`); `fallback: true`: any file no kind `opens`; `folders: true`: folders (`params.path`, `''` for the thread's own); `urls: true`: web pages opened beside (`params.url`). `defaultWidth` (API ^5.29): how wide its panes start ([Pane widths](window.md#pane-widths)). `preload({ machine, thread })` (API ^5.34): as the pane picker points at it, fetch what it shows without params (`preloadMethod`). `conversation: true` (API ^5.75): opened beside a project's conversation as its row opens it, unless open already (Lead's board); a profile's kind only in its own threads. |
| `view(id, { title, icon?, context, fits, default?, component, order? })` | a view `<name>.<view>` the layout places. A profile's fits `beside`, `pane` (the pane menu; also a pane kind of its id) or `header`. `context: 'thread'`: `component` gets `{ place, machine, thread }`. `default`: a place, several, or none (offered only). The user can move or hide it, so don't assume where it is ([window.md](window.md#views-and-the-layout)) |
| `slot(slot, component, { order?, children? })` | a component in a [slot](#slots); `children` (API ^5.72), in the threads your threads started too |
| `asks(useAsks)` | (API ^5.87) what waits on the user in a thread (a question, a permission), its face as blocks, drawn at its end, the composer answering it: [Asks](asks.md) |
| `paneSuggestion(useSuggestion, { order? })` | (API ^5.28) a pane to lead with on the mat: [Suggesting a pane](window.md#suggesting-a-pane) |
| `tool(name, row, { fold? })` | how a tool's calls look: [Tool rows](#tool-rows) |
| `tool(name, component, { fold? })` | draw a tool's calls yourself: [Tool rows](#tool-rows) |
| `link({ match, open, render?, target?, scheme? })` | claim links: [Links](window.md#links) |
| `on(event, listener)`, `window` | hear the window, and read it as it is now: [Hearing the window](window.md#hearing-the-window) |
| `style(css)` | CSS scoped to what this profile draws ([Styling](#styling)); returns a remover |
| `theme({ id, name, appearance, syntax?, terminal?, ui?, accent? })` | (API ^5.5) a theme ([Themes](#themes)) |
| `store(key, initial, { persist?, shared? })` | window state: `get()`, `set(next)`, `subscribe`, `use()`. Kept as `<name>.<key>` (`'<name>.<key>'` is the same store). `persist`: across reloads, this window only; `shared`: every window of this device. Neither syncs: what must follow a thread to other devices goes to the daemon half. A key naming a thread names its machine too (thread ids are per machine) |
| `action(defineAction({ id, title, keys?, when?, params?, run }))` | a window action: [Window actions](#window-actions) |
| `composer.complete`, `.mention`, `.command`, `.sentWith` | the message box: completions, `@` mentions, `/` commands, what a send transform added: [composer](composer.md) |
| `entry(kind, component)` | transcript entries of a kind it writes, and the daemon half's notices of that `kind` (API ^5.17: `entry.data` is the notice's `data`; [Notices](notices.md#notices)) |
| `codeBlock(languages, component)` | (API ^5.14) draw fenced code blocks of a language yourself: [Code blocks](#code-blocks) |
| `settings(ui, component)` | drawn below the daemon half's settings section that names `ui` |
| `appSetting(key)` | an app setting now, outside React (`useAppSetting` in components) |
| `dispatch(id, params, { machine })` | run an action outside React |
| `signal` | aborted at teardown (files changed, revoked). `setup` may also return a cleanup. Registering after throws |
| `sidebarFilter`, `appSettings`, `newThreadField`, `work` | the app's extensions only (bundled or installed): [Narrowing the sidebar](#narrowing-the-sidebar), [bundled](bundled.md) |
| `destination(page)` | (API ^5.84; the app's extensions only) add a [sidebar destination](#sidebar-destinations) |

Each component draws apart: one that throws shows "<name> failed to draw" with Retry, in its place. What a profile's UI
can't do (the title bar, the app's slots, narrowing the sidebar, app settings): [How far a profile's UI
reaches](profiles.md#how-far-a-profiles-ui-reaches).

### Window actions

`superego.action(defineAction({ id, title, keys?, when?, params?, run }))`, with `defineAction` from `'superego/ui'`:
an action that runs in the window, `<name>.<action>`. `keys` (`'mod+shift+b'`) binds it, and ⌘K offers it, while
`when(context)` holds (`(c) => Boolean(c.selection)`); dispatching it from code runs it regardless. A profile's is
offered only while one of its threads is shown, and runs as that one's. `run(params, context)` gets the window's
context (`WindowContext`): `selection` and `select`, `machines`, `threadOf(selection)`, `projects`, `appSetting(key)`,
`dispatch`, and the window's own moves (`newThread`, `draftThread`, `newProject`, `editProject`, `openSettings(at)`,
`togglePalette`, `toggleSidebar`, `focusSidebar`, `leaveSidebar`, `projectsShown`, `openProject(id)`, `projectShown`,
`back`, `forward`). `useShortcut(id)` labels its keys.

<!-- check: ui -->
```ts
const open = superego.store<boolean>('open', false)
superego.action(defineAction({
  id: 'builds.toggle', title: 'Show or hide the build log', keys: 'mod+shift+l', when: (c) => Boolean(c.selection),
  run: () => open.set(!open.get()),
}))
```

### Tool rows

`tool(name, { icon?, verbs?, verb?, subject?, stat?, meta?, body?, phrase?, file?, weight?, done? }, { fold? })` describes a
row; what's left out (or returns `undefined`) is the default: its name, its `command`/`path`/`pattern`, its output.

| | |
|---|---|
| `verbs` | done, working, failed: `['Read', 'Reading', 'Read failed']`; `verb(call)`: a call's own |
| `subject` | what it acted on: text (mono) or a node (`<ThreadRef machine id />`; `row__arg` cuts it as text is); `null`: none |
| `stat` | `{ added, removed }` lines |
| `meta` | a little more at the end, cut first when narrow |
| `body` | what it opens to; `null`: nothing |
| `phrase(count)` | what `count` calls did (`read 2 files`) |
| `file(args)` | the file a lone call was about |
| `weight` | which kind leads a run's line |
| `done: { verb, what(call) }` | (API ^5.71) a call that went well on the line a stretch of routine turns folds to (`Landed Docs, Icons`): its verb, and what (a name, a link); `undefined`: not named |
| `fold: false` | show calls open under their run, not folded in (as `images` does); a turn with one is never folded as routine |
| `group: { after, component }` | (API ^5.24; with `fold: false`) once a run shows more than `after` such calls, `component` draws them together (`{ machine, thread, calls }`), as the browser's filmstrip does |

The functions get the call and its `state` (`idle`, `working`, `done`, `error`).

`tool(name, Component, { fold? })` draws calls whole. It gets `{ machine, thread, call: { id, name, arguments },
result?: { text, isError, details, images? }, live?: { status, output, details } }`. `text` is the output then a failed
call's error, as the user should read it (not the model's `<harness>` wrapper). `images` are `ImageItem`s (`entry`,
`mimeType`, `width`, `height`; no pixels): read one with `call(machine.id, 'image.read', { thread: thread.id, image:
{ entry: entry.id, message: entry.message, block: entry.block }, thumbnail: true })` → `{ data, mimeType }`, base64
(leave out `thumbnail` for the whole).

`tool('mcp__*', …)`: a name ending in `*` is a prefix, for tools without a row of their own; the longest wins, and its
tools count as one kind in a run's line.

If two modules draw the same tool, the first stays (with a console warning); a profile's own wins over a bundled
extension's in its threads.

### Slots

Each gets `{ machine, thread }`; the editor's also `path` and `open(path)`.

A profile's slots draw in its own threads. With `children: true` (API ^5.72) one draws in the threads they started too
(a child's `parent`, or its `parentAt` on another machine the window reaches), whatever profile those run: Lead's Land
offer, above a lane's composer. `{ machine, thread }` are the child's; find the parent's machine by its daemon id
(`useMachines().find((m) => m.machine?.id === thread.parentAt.machine)`) to call your daemon half there.

| Slot | |
|---|---|
| `header.chips` | among the chips saying where a thread works (a branch): a `<HeaderChip title menu?>`. `menu` (API ^5.17): `<ThreadMenuItem>` items, a menu from the chip, and on a phone a page of the thread's sheet its row opens. `label` and `icon` (API ^5.90): what the chip is ("Pull request") and its icon, the sheet row's name over what the chip shows |
| `thread.badge` | after a thread's title in the sidebar: a `<ThreadBadge label>` around a 12px icon, or nothing ([below](#a-mark-in-the-sidebar)) |
| `thread.menu` | (API ^5.13) a thread's row menu in the sidebar (right-click), and on a phone its sheet: `<ThreadMenuItem icon keys danger? onClick>` items, which take either shape (`keys`: an action's id, for its shortcut; `danger`, API ^5.90: it destroys something, apart at the end of the sheet in red) |
| `sidebar.heading` | (API ^5.13; the app's extensions only, no thread: `{}`) in the sidebar's head, before ⌕, ··· and +: a small `<IconButton>`. The phone's drawer has it too |
| `composer.above` | above the message box: notices, suggestions (it may claim the composer: `useComposerClaim`). For what waits on the user, an ask instead ([Asks](asks.md)) |
| `composer.footer` | (API ^5.89) in the composer's footer row, at its right end (after Queue and Stop while the agent works): small ghost buttons, `<Button variant="ghost" className="dock__action">` |
| `draft.below` | (API ^5.55) under the composer of a thread not started yet ([Drafts](window.md#drafts)): `{ machine, draft }`, no thread. `useComposer()` is the draft's: `send` starts the thread with it |
| `details.section` | in thread details (⌘I), after the core's: an `<h5>` and what you know of the thread |
| `editor.side`, `editor.bar` | beside a file in the editor, and in its header (in a pane, its tab) |
| `home.section`, `thread.lead` | (API ^5.35) Superego's page, [Home](window.md#home): a section of it (the app's: `{ machines }`); the head of a transcript |
| `project.settings` | (API ^5.97; the app's extensions only) among a project's settings, after those declared: `{ machine, project }`. A row of your own, for a switch that needs an action of yours to change (a consent one: `project.update` is an agent's to run too), or words that depend on the project: `<div className="setting project-setting">` with a `setting__label` and a `setting__control` |
| `project.badge` | (API ^5.99; the app's extensions only) at the end of a project's name's line in the sidebar: `{ machine, project: { id, name }, conversation? }`. A count in a few words, or nothing. Unread's "3 for you": what the project's threads ask of you |
| `board.section` | (API ^5.99) a section of a board of lanes, after its lanes: `{ machine, thread }` (`thread` the board's). Lead's board draws it (`Slot` from 'superego/unstable'); Decisions' lists the project's standing decisions there, under Direction, those cleared off that board folded away |
| `overlay` | (the app's extensions only) over everything: a dialog of your own. Mark its surface `data-superego-overlay` (the kit's popovers and dialogs already are) so a web page in a pane steps aside |
| `onboarding` | (API ^5.9; the app's extensions only) in first-run setup, among what was found: `{ machine, use }`. Draw a `SetupRow`; call `use({ label, detail, model })` when ready (`model`: `<kind>/<model>`, made the machine's default). Claude Agent's finds Claude Code |
| `welcome` | (API ^5.10; the app's extensions only) in first-run setup, after the model: `{ machine }`, the machine it sets up. A line on what yours offers and a way to it. The Superego agent's says what to ask it for |

### Sidebar destinations

(API ^5.84) An app extension (bundled or installed), not a profile extension, can add a row to the sidebar footer.
Selecting it opens a window-wide page in the main area. Give it a unique `id`. The app supplies the title and back
navigation. The optional `count` component can read live data and return a number or `null` for no badge.

```tsx
import { defineUiExtension, type Destination } from 'superego/ui'

const queue: Destination = {
  id: 'builds.queue', label: 'Build queue', icon: '▤',
  component: ({ close }) => <button onClick={close}>Done</button>,
}

export default defineUiExtension({
  name: 'builds', api: '^5.84',
  setup(superego) { superego.destination(queue) },
})
```

### Narrowing the sidebar

(API ^5.13; the app's extensions, bundled or installed, not a profile's) `superego.sidebarFilter(useFilter)`: `useFilter` is a hook, drawn for as long as the extension is set up,
that returns the narrowing in force now, or `undefined` for none: `{ shows(thread, machine), title?, footer? }`. The
sidebar shows only the projects' threads each narrowing lets through (of those that have your extension); a project's
conversation still heads its row, and the thread shown always stays. ⌘⇧[ and ⌘⇧] and ⌃T follow it. Meanwhile the head
says `title`, the Pinned section is left out, and the projects end with your `footer` (`{ hidden, shown }`, counts of
their threads), or a quiet "N hidden". The bundled `focus` extension is one.

```tsx
import { defineUiExtension, useAppSetting, type SidebarFilter } from 'superego/ui'

// The same narrowing while nothing changes: a new one each draw would narrow the list again each time.
const BUSY: SidebarFilter = { title: 'Busy', shows: (thread) => thread.status.state === 'working' }
const useBusy = () => useAppSetting<boolean>('busy.on')[0] ? BUSY : undefined

export default defineUiExtension({ name: 'busy', setup: (superego) => superego.sidebarFilter(useBusy) })
```

### Keys in the sidebar

(API ^5.62) ⌃T and Esc in the sidebar are the window's (the `focus.sidebar` action): ⌃T puts the keyboard on its
selected row, and ⌃T or Esc there gives it back to the prompt. A window action does the same with its context's
`focusSidebar()` and `leaveSidebar()`, and reads what the sidebar lists with `projectsShown()`, `openProject(id)` and
`projectShown()` ([Window actions](#window-actions)).

### Code blocks

(API ^5.14) `superego.codeBlock(languages, component)` draws fenced code blocks tagged with one of `languages` (a tag
or a list, any case) wherever Markdown is: messages, rendered files, `<Markdown>`. `component` gets `{ language, code,
compact, streaming }`: the tag lowercased, the source without its last newline, whether the Markdown is set compact (a
preview, a fold), and whether the message is still streaming in (its source half-written: wait quietly rather than
show an error). A thread's profile's go first, then the app's; a block no one claims, or in a thread that goes without
your extension, is drawn as code. The bundled `mermaid` extension draws ```` ```mermaid ```` blocks as diagrams.

```tsx
import { defineUiExtension, type CodeBlockProps } from 'superego/ui'

function Csv({ code, streaming }: CodeBlockProps) {
  const rows = code.split('\n').map((line) => line.split(','))
  if (streaming) return <pre>{code}</pre>
  return <table><tbody>{rows.map((cells, i) => <tr key={i}>{cells.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>
}

export default defineUiExtension({ name: 'csv', api: '^5.14', setup: (superego) => superego.codeBlock('csv', Csv) })
```

### A mark in the sidebar

The daemon half keeps what it found in the thread's `state`, publishes it with `facts`; each `ThreadInfo` carries it
as `thread.facts.<name>` (`factsOf<T>(thread, name)`), and a `thread.badge` slot draws it. The daemon half is in
[Watching tool calls](daemon.md#watching-tool-calls):

```tsx
// ui/db.tsx; in profile.ts: extensions: ['./db.ts'], ui: ['./ui/db.tsx']
import { defineUiExtension, factsOf, TableIcon, ThreadBadge, type SlotProps } from 'superego/ui'

function DbMark({ thread }: SlotProps['thread.badge']) {
  const db = factsOf<{ why: string }>(thread, 'db')
  if (!db) return null
  return <ThreadBadge label="touched the database" title={db.why}><TableIcon size={12} aria-hidden /></ThreadBadge>
}

export default defineUiExtension({ name: 'db', setup: (superego) => superego.slot('thread.badge', DbMark) })
```

It shows before the thread is opened, since [the UI loads](#when-the-ui-loads) when the window lists it. A thread's
card (its row pointed at) spells each mark out: its icon and its tooltip's words, or what its `spelled` prop draws in
their place (API ^5.17: a line of its own; a window from before draws the icon and words).

### Inside a pane

| | |
|---|---|
| `<PaneHeader>` | small things beside the pane's title: a `<PaneNote>` (a count, a path; `code`, `href`), `<PaneAction>`s, `<PaneItem>`s, `<PaneTabs>`, giving way short of room ([how](window.md#a-panes-header)); `<PaneToolbar>`, a bar of its own |
| `<PaneMessage>` | stands in while there's nothing to show (Loading…, an error) |
| `useTabNote(note, key)` | a note on its tab (Changes: `<DiffSizeStat size />`) |
| `useTabGlyph(glyph, key)` | a glyph in place of its kind's (`<Glyph shape="working" quiet />`); null for its kind's |
| `usePaneMention({ kind, id, title? })` | (API ^5.23) what it shows, as a mention: [A pane's mention](#a-panes-mention) |
| `usePaneActs({ read, reveal, … })` | (API ^5.93) what the agent's `pane_read` and `pane_act` do in it, and your keys through the same handlers: [Read and acted in](window.md#read-and-acted-in) |
| `usePaneResume({ version, ready, capture, restore, scroller })` | (API ^5.95) where it was left, come back to on any device: [Where a pane was left](window.md#where-a-pane-was-left) |
| `data-focus` | on what takes the keys (with `tabIndex`): going to the pane focuses it, and so does drawing it after (once loaded) while the pane holds the focus. Without one, the pane itself |

#### A pane's mention

(API ^5.23) A pane that shows one thing (a file, a pull request, a process) says what it is with
`usePaneMention({ kind, id, title? })` (`PaneMention`; undefined while it shows none). Its header then has Add to
message (an @, after what `PaneHeader` puts there, the same place in every pane, desktop and phone): it puts the
mention in the thread's composer where its caret was left, as `@` would (`@<kind>:<id>`, a space either side), and
gives the composer the keyboard. `title` says what it is on the button (default: the pane's title). The kind is yours
([Mentions](composer.md#mentions): your daemon half's `superego.mention` tells the agent what it names), or the Mentions
extension's `file` or `folder` (`id`: its path in the thread's folder, or a whole one in it; outside it, no button)
or `thread` (its id). Call it on every render, before any early return; outside a pane (a view beside the thread) it does nothing.

```tsx
import { usePaneMention, type PaneProps } from 'superego/ui'

function NotePane({ pane }: PaneProps) {
  const slug = (pane.params as { slug?: string }).slug
  usePaneMention(slug ? { kind: 'note', id: slug } : undefined)
  return <article>{slug}</article>
}
```

### Selecting text

Selection is off by default, as in a native app: a pane, view or slot isn't a web page, and its labels, titles, rows
and controls aren't for copying. Turn it on only for what's there to be read or copied (a description, a log, output,
code, a path, an error): `superego-selectable` on it, or on a box around it (`<pre className="board-log
superego-selectable">`). Buttons, `summary`, labels and elements with a control's role (`button`, `tab`, `option`,
`menuitem`, `switch`, …) in it stay unselectable, so clicking or dragging them doesn't select. A row you click with
`onClick` isn't one: keep it out of the box, or give it `user-select: none`. `Markdown`, tool rows' bodies, notices and
`PaneMessage` are selectable already.

**A web page:** `<WebView src partition="browser" title sandbox onEvent ref>` shows one as Browser does: a browser tab
on the desktop (own cookies), a frame in a browser (`sandbox` is the frame's); `hasWebViews()` says which.

- `ref`: `go(-1)`, `reload()`, `stop()`, `load(url)`, `focus()`; `run(fn, ...args)` runs a self-contained function in
  the page (`(window, ...args) => …`, only its source goes; on the desktop in the app's own world, framed only on the
  window's origin) and returns its result; `capture(rect)` a PNG of part of the page (not framed).
- `onEvent`: where it is, `state.loading`, `state.progress`, a file it saved, what it was refused, and `state.dialog`
  (`PageDialog`: the page's `alert`, `confirm`, `prompt` or asking to stay, which no native sheet shows on the desktop:
  draw it and answer with `ref.answerDialog(id, { accept, value? })`, or the page waits).
- `onOpenWindow(url)` (API ^5.102): the page opens a web page in a new window (`target="_blank"`). Unset, it opens in
  the user's browser.
- `drivingControls={{ onStop }}` (API ^5.104): on the desktop, Take over and Stop float over the page while the agent
  drives it: the app's own, above the page, and in the window for the keyboard and screen readers. Take over is done for
  you; stop the thread in `onStop`. Leave it unset while the pane says it another way. Framed, there are none.
- `onEvent`'s `access` (API ^5.104): the site the page is on, and whether the agent may use it there.
- Focused, the pane keeps the keyboard until Return (or a click) passes it in; `onWaiting(waiting)` says when, for a
  hint.

**Minimizing a pane** (API ^5.104), in this window alone: `minimizePane({ machine: machine.id, thread: thread.id, pane:
pane.id })` takes it out of the thread's row, still open. `useMinimizedPanes(machine.id, thread.id)` are the ids of those
minimized: draw what stands for yours (a card in `composer.above`), or nothing in the thread leads back to it.
`expandPane(…)`, or the user going to it (`pane.focus`), puts it back with the focus; the agent using it doesn't. Its
component goes, but its `WebView`'s page stays live: `useKeptPage(…)` is that page (`state`, `driving`, `access`,
`drive('take')`), undefined while the window keeps none: one the agent opened out of sight isn't in it until its pane is
drawn. Its `driving` is null when nobody has the page, undefined until that's said.

## From 'superego/ui'

**Talking to the daemon:**

| | |
|---|---|
| `call(machine.id, 'orders.find', params)` | a read: a daemon half's method (or any protocol method); a promise |
| `useMethod(machine.id, method, params, { enabled, refresh, throttleMs })` | a method's answer in a component, with `error`, `loading`, `refetch`; called again as `params` or `refresh` change (`refresh` at most every `throttleMs`, default 1000), stale answers dropped; kept for the window, shown at once while asked again |
| `preloadMethod(machine.id, method, params)` (API ^5.34) | fetch an answer ahead for the next `useMethod` to show at once (a pane kind's `preload`) |
| `useDispatch()` → `dispatch(id, params, { machine: machine.id })` | run an action (a daemon half's, or `pane.open`, `thread.send`); a promise |
| `useValue<T>(machine, key, { scope? })` | a live value, kept current: undefined until it arrives, null while nothing publishes it. One subscription however many components watch |
| `has(machine, 'ext:x@^1.2')`, `version(machine, 'x')` | whether a machine has an extension on (at a version): [Versions](lifecycle.md#versions-and-compatibility) |

<!-- check: ui; declare const dispatch: import('superego/ui').Dispatch, thread: ThreadInfo -->
```ts
dispatch('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'notes/a.md', line: 12 } }, { machine: machine.id })
dispatch('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'http://localhost:3000' } }, { machine: machine.id })
dispatch('thread.send', { thread: thread.id, text: 'Ship it' }, { machine: machine.id })
```

**Components:**

| | |
|---|---|
| `Button`, `IconButton`, `TextField`, `TextArea`, `Select`, `Switch`, `List`, `ListItem`, `Panel`, `Dialog`, `Menu`, `Popover`, `Tooltip` | the window's controls. `Button`'s `variant`: `default`, `primary`, `danger` (API ^5.15: the one to press, and it destroys something), `ghost`. (API ^5.32) `IconButton`'s `label` is its tooltip, `keys` (`useShortcut`'s) as keycaps; `tooltip` for other words (`false`: none). `Tooltip`'s `kind`: `label` (names a control, after a wait; the default) or `detail` (more on what's read, at once), and `keys`. Never a tooltip repeating a visible label without a shortcut. `Popover`'s `tooltipKind` |
| `ConfirmDialog`, `PromptDialog` | (API ^5.15) asking before doing something, and for a line of text (a name): [Dialogs](#dialogs) |
| `StatusGlyph`, `StatusWord`, `Glyph` | a status's mark and word ([Reading threads](window.md#reading-threads)) |
| `Markdown` | an agent's text as the transcript sets it, links followed by the same handlers: `<Markdown text={answer} />`; `compact` (UI size, tighter) and `lines={4}` (cut with an ellipsis) for a preview |
| `Question` | (API ^5.30) a question answered, as its ask drew it: `<Question context question detail options picked>` ([Asks](asks.md)) |
| `FileEditor` | the file editor, Markdown in live preview: `<FileEditor machine={machine} thread={thread} path={path} actions={…} />` |
| `TextEditor` | the same editor for text kept anywhere: `<TextEditor value={text} onChange={save} mode="live" />`. `mode`: one of `TEXT_MODES` (`rendered`, `live`, `source`). A new `value` from outside goes in as the least change, cursor kept, without `onChange`; `revision` takes the same `value` again; `place` keeps cursor and scroll; `links`, where its links are from; `readOnly` |
| `Diff` | a unified diff, file by file, as the Changes pane draws it (highlighted, source listed before docs and config; tests, lockfiles, generated files and large diffs folded; only what's on screen in the page): `<Diff diff={text} />`. It fills what it's in: give that a height. `parseDiff(text)` for its files and counts. `diffKind(path)`: `core`, `test`, `lockfile` or `generated`; `diffSize(files)` counts by kind, `<DiffSizeStat size />` the core's +N −N, the rest in its tooltip (`describeSize`) |
| `Picker` | a narrowing list, like ⌘K: `<Picker label placeholder items={list} filter={(items, query) => …} row={(item) => ({ key, title, glyph?, detail?, keys? })} onPick={(item, { beside }) => …} onClose digits? empty? footer? />`. ↑↓, ⏎ picks, ⌘⏎ beside, `digits`: ⌃1–⌃9 |
| `ThreadRef` | a thread named as itself, kept current, with its status glyph: `<ThreadRef machine={id} id={thread} />`; `glyph={false}` (API ^5.45): without it, where the row draws its own |
| `Lightbox` | (API ^5.78) images over the whole window, as the transcript opens one: `<Lightbox machine={machine} thread={id} images={[{ name, path }]} start={0} onClose={…} />`. Click or scroll to zoom, drag to pan, ←/→ (its buttons, a swipe) through the set, Esc closes. Each is read whole from `machine` (`image.read`, the thread's files), its thumbnail meanwhile if read already: `useImageSource(machine, thread, image, wanted)` reads one so, `{ src, broken, problem }` |
| `SignInFlow` | a sign-in flow as Settings → Models & Providers draws one, for an action answering `auth.flow`'s `{ flow }`: `<SignInFlow machine={id} title="Signing in to Linear" start={() => dispatch('x.signIn', { … }, { machine: id })} onClose={…} />`. Starts on mount, opens the browser, asks what the flow asks, has Cancel. On the desktop, a remote flow's loopback `callback` is caught here |
| `HeaderChip`, `ThreadBadge`, `Chip` | for slots |
| `ProjectIcon` | (API ^5.48) a project's icon, any kind: `<ProjectIcon machine={id} project={project} size={14} />` ([Projects](window.md#projects)) |
| `MachineJob` | (API ^5.96) on a page of the machines an extension made, how one is being put away (archived with its thread, or deleted), with its questions and what to do: `<MachineJob machine={machine} />`, nothing when it isn't. Its question over the window is asked by the window |
| Phosphor icons | `ArchiveIcon`, … |

**Others:** `useShell()` (API ^5.48: `newProject(start)`, `newThread(start)`, `openSettings(at)`; API ^5.53:
`editProject({ machine, id })`; API ^5.54: `draftThread(draft)`, [Drafts](window.md#drafts)); `useComposer()`,
`useComposerClaim`, `addToComposer`, `insertInComposer` (the message box: [composer](composer.md));
`useLocalState(key, initial, { shared? })` (window state across reloads; `shared`: every window);
`useShortcut(actionId, machine?)` (its key's label; `machine` for one of a machine's actions, API ^5.32);
`choiceKeys(n)` (API ^5.68: the key picking the nth of what's offered, ⌃n on macOS and Alt+n elsewhere, for
`keyLabel`); `score` (fuzzy matching; from `superego/unstable`); `transcriptLinks(machine, thread)` (a transcript's
links in order: `{ text, href, target, open(beside) }`); `factsOf(thread, name)`; `parseWikilink(href)` and
`wikilinkHref(target, heading?)`; `useAppSetting(key)` (`[value, set]`, an app setting); `useNarrow()` (whether the
window is narrow enough for cards, below 744px); `keyLabel(keys)` (`'mod+k'` as the platform writes it); `useApp()` (the app's
name and id); `h` (`React.createElement`, without JSX).

### Dialogs

(API ^5.15) To ask, use the ready ones rather than building one from `Dialog`: they're the window's, keyboard and
phone included. `ConfirmDialog` asks before doing something: `title`, `description`, `confirmLabel` (say what it does),
`tone="danger"` for what destroys something (a red button, the focus on Cancel so Enter doesn't do it). `PromptDialog`
asks for a line of text: its field has the focus with its text selected, Enter submits it trimmed, empty (unless
`allowEmpty`) or failing `validate` it can't. Both close through `onClose` once `onConfirm`/`onSubmit` returns or its
promise resolves; if it throws, they stay open and say why (or pass `busy` and `error` yourself). Escape cancels.

<!-- check: module; declare function remove(name: string): Promise<void>; declare function rename(from: string, to: string): Promise<void>; declare const names: string[] -->
```tsx
import { ConfirmDialog, PromptDialog } from 'superego/ui'

const Delete = ({ name, onClose }: { name: string; onClose(): void }) => (
  <ConfirmDialog title={`Delete “${name}”?`} description="Its file goes; this can't be undone." confirmLabel="Delete" tone="danger"
    onConfirm={() => remove(name)} onClose={onClose} />
)

const Rename = ({ name, onClose }: { name: string; onClose(): void }) => (
  <PromptDialog title="Rename canvas" defaultValue={name} confirmLabel="Rename" onClose={onClose}
    validate={(next) => next !== name && names.includes(next) ? `There's a “${next}” already.` : undefined}
    onSubmit={(next) => rename(name, next)} />
)
```

`Dialog` is for the rest: a form, a list, a log. Its body has room around what's in it; `flush` takes that away for
what lays out its own (a list edge to edge). `footer` holds its buttons at the trailing edge, Cancel before what it's for:
`<Dialog title="Layout" onClose={close} footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>`.
`actions` puts buttons in its header, beside ✕, for one that does something while it stays open (Refresh).

## Styling

`superego.style(css)` in `setup` (a profile's UI can't import CSS). Use the theme's variables so it follows light, dark,
the accent and the chosen theme:

<!-- check: ui -->
```ts
superego.style(`.order-pane { padding: var(--superego-space-3); color: var(--superego-muted); border-radius: var(--superego-radius); }`)
```

Styles go with the UI when it reloads or is revoked, and apply only to what your profile draws on its machine: its
panes, views, slots, tool rows, entries, links, settings, and the menus, popovers, dialogs and `PaneHeader` contents
they open. Not to the window's UI, other profiles', or this profile from another machine at another version, so class
names can't clash.

- `:root`, `html` and `body` don't match; `:scope` is the box-less element your component is drawn in.
- `@media`, `@supports`, `@container` and nesting work. `@import` doesn't.
- `@keyframes`, `@font-face` and `@property` names are global: prefix them with your extension's name.
- An element you portal yourself (`createPortal` to `document.body`) isn't styled: portal through `Menu`, `Popover`,
  `Dialog`, `Tooltip`, `PaneHeader`.
- A `<style>` you append to `document.head` styles the whole window, every profile included.

The theme's variables, each following light and dark and the chosen theme:

| | |
|---|---|
| surfaces | `--superego-bg` (the sheet: the thread, its panes), `--superego-surface` (wells: code, output), `--superego-raised` (notices, small lists), `--superego-hover`, `--superego-selected` |
| text | `--superego-text`, `--superego-muted`, `--superego-faint`, `--superego-link`, `--superego-accent` (and `--superego-accent-text` on it) |
| lines | `--superego-border` (frames: fields, menus), `--superego-line` (rules) |
| statuses | `--superego-status-working`, `-done` (unseen: the accent's blue, not a green), `-blocked`, `-error`, `-idle`; `--superego-status-blocked-text` and `-error-text` for words beside one; `--superego-status-success`, a green for what went well or is running fine |
| diffs | `--superego-diff-added`, `--superego-diff-removed` (counts), `-added-bg`, `-removed-bg` (lines) |
| code and terminal | `--superego-syntax-<role>` and `--superego-terminal-<role>`, the theme's roles ([Themes](#themes)) |
| machines | `--superego-machine-1` … `-8`, the palette a machine's colour is a slot of |
| type | `--superego-font`, `--superego-mono`, `--superego-text-xs`, `-sm`, `-ui`, `-body`, `-mono` (sizes, scaled by the user's text size) |
| shape | `--superego-radius-xs` (4: badges, chips), `-sm` (6: small controls, rows), `--superego-radius` (8: rows, fields, wells), `-lg` (14: what floats), `-xl` (18: dialogs); `--superego-space-1` … `--superego-space-7` (4px to 52px) |
| motion and depth | `--superego-duration-fast` (.12s: hovers, fades), `--superego-duration` (.2s), `--superego-duration-slow` (.4s: sheets); `--superego-shadow-float` (menus, popovers), `--superego-shadow-modal` and `--superego-backdrop` (dialogs) |

Name classes after your extension (`board-lane`); get the window's look from its components, not its class names.

A pane can be narrow (a whole screen on a phone): fill the parent with flex, and let it scroll.

Text to select: `superego-selectable` ([Selecting text](#selecting-text)).

## Themes

`superego.theme(theme)` adds a theme to Settings → Appearance's picker, under your extension's name. Chosen, it's the
window's whole look, everywhere: its background is `ui.bg` (else the terminal's), its text, lines and surfaces made
from it in the hue of `ui.fg`, the accent `accent` (else its blue), statuses and machines' colours from the terminal's
hues, code from `syntax`, each kept to WCAG AA. A theme is light or dark; the other side stays Superego's.

<!-- check: ui -->
```ts
superego.theme({
  id: 'moonlit.night', name: 'Moonlit Night', appearance: 'dark',
  syntax: { keyword: '#ff79c6', string: '#f1fa8c', comment: '#6272a4', function: '#50fa7b' },
  terminal: { bg: '#21222c', fg: '#f8f8f2', red: '#ff5555', green: '#50fa7b' },
  accent: '#6d5bd0',
})
```

- `id` (starting with your extension's name), `name` and `appearance` (`'light'` or `'dark'`) are required; a role
  left out keeps Superego's. A theme that doesn't read throws, saying why.
- Colours: hex (`#rrggbb`, with alpha too) or CSS colour functions (`rgb()`, `oklch()`, `color(display-p3 …)`).
- `ui`: the window's own, `bg`, `fg`, `link` and `accent-text`; the rest is made from `bg` and `fg`.
- `syntax`: `keyword`, `string`, `number`, `comment`, `function`, `type`, `tag`, `attribute`, `definition`, `meta`,
  `inserted`, `deleted` (a diff's lines), `invalid`.
- `terminal`: `fg`, `bg`, `cursor`, `selection`, and `black` … `white`, `bright-black` … `bright-white`.

The `Theme` type is in `superego/ui`; Import theme… reads the same format.

## A complete example

[`examples/build-queue-ui`](examples/build-queue-ui): a daemon half with a tool, a scoped value and an action, and a UI
half drawing the thread's queue beside it, with tests.
