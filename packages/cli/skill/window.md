# The window: views, links and events

## Views and the layout

<picture><source media="(prefers-color-scheme: dark)" srcset="guide/places-dark.svg"><img src="guide/places.svg" alt="The window: the core's sidebar (its projects, Superego and Settings, extensions' buttons in its head), the thread with its header, transcript and composer.above, the column beside it, panes from the pane menu with the editor's bar and side; the title bar's start and an overlay over everything"></picture>

An extension declares **views** and the places each fits. The window has **places** and knows no extension. The
**layout** decides what goes where: each view's `default`, then the user's changes, kept in the app setting
`app.layout`. The sidebar isn't a place: it's the core's ([The sidebar](#the-sidebar)).

<!-- check: ui; import { SparkleIcon } from 'superego/ui'; declare const DetailsPane: (props: ViewProps<'thread'>) => null, ModelButton: (props: ViewProps<'thread'>) => null -->
```ts
superego.view('threads.details', { title: 'Thread details', context: 'thread', fits: ['beside', 'pane'], component: DetailsPane })
superego.view('threads.model', { title: 'Model', icon: SparkleIcon, context: 'thread', fits: ['header'], default: 'header', component: ModelButton })
```

| Place | What it is | A view there gets |
|---|---|---|
| `titlebar` | the title bar's start, after back and forward; none on a phone | `{ place }` |
| `beside` | a column beside the thread | `{ place, machine, thread }` |
| `pane` | the thread's pane menu: a `thread` view that fits `pane` is a pane kind of its id | `{ place, machine, thread }` |
| `header` | right of the thread's title: a button, a badge | `{ place, machine, thread }` |

| Option | |
|---|---|
| `default` | a place, several, or none (in the pane menu's More views, for the user to place) |
| `narrow` | where it goes on a phone instead |

(API ^5.73) There are no `sidebar`, `rail` or `drawer` places, nor spaces: make such a view a pane
(`pane(kind, { menu: true })`) or a button in the sidebar's head (`sidebar.heading`). A view that fits only those is
refused, and what went in 5.73 and 5.75 (`superego.space`, `RailButton`, `useFold`, `useProjects()`' `lastThread`, a
window action's context's `sidebar`, …) throws as it's read, saying what to do instead; both said on the extension's
row in Settings → Extensions & MCP (a profile's own UI's, on its row in Settings → Agents & Profiles).

**Where a view ends up:** the user's choice beats the view's, and on a phone the phone's layer beats the wide one. On
a phone: the layout's `narrow`, else its `place` (hidden is hidden everywhere; a place a phone lacks, the title bar,
gives way to the view's `narrow`), else the view's `narrow`, else its `default`. A view can be in two places.

**`app.layout`** holds only the user's changes: `{ place: { 'threads.details': 'beside', 'superego-agent.clear': null }, order:
{ pane: ['git.changes'] }, narrow: { place: { … } } }`. A view or place in it that doesn't exist or fit is ignored; one
put in a place gone with the rail is left where it goes by default.
Views are named by id whatever declares them: a profile's view on two machines is one entry. A thread's places are
resolved from the views that thread sees, its profile's over the app's.

**Changing it from code:** dispatch `layout.place` with `{ view, place, on? }` (toggles without `on`; `from` moves it
out of that place in the same change; `narrow` changes the phone's layer). In a component,
`usePlacement(view, place)` gives `[placed, toggle]`. Both act on a thread's places for a thread (`layout.place`'s
`machine` and `thread`, else the selected one; `usePlacement`'s view's thread, else the selected one, or
`usePlacement(view, place, { machine, thread })`), and the change applies wherever the view is: a profile's view taken
out of one machine's header is out of the other's too (its menu says *For every thread with Notes*). ⌘I is
`threads.details` in `beside`.

**The user edits it as text:** Edit layout… (⌘K) opens `~/.superego/layout.json`, applied as it's saved. A mistake
(bad JSON, an unknown place, a place a view doesn't fit) is noted and the last good layout stays; a view no window has
now is kept, for when it's back. Its head of `//` comments lists the views and the places each fits
(`superego layout` prints it); your own comments below are kept.

```jsonc
{
  "place": { "threads.details": "beside", "files.folder": ["beside", "pane"], "superego-agent.clear": null },
  "order": { "pane": ["files.folder", "git.changes"] },
  "narrow": { "place": { "threads.details": "pane" } }
}
```

Also: right-click a view (its ··· beside the thread, its pane-menu entry) for *Move to*, *Remove from here* and *Edit
layout…*; a pane's ··· has *Move to*, *Maximize*, *Close*. ⌘K offers each view in each place it fits (*Show Files
beside the thread*) and *Reset layout*; so does Settings → Workspace → Layout. Settings can't be laid out away: it's
the sidebar's foot. A browser keeps its own layout; *Edit layout…* opens it in a dialog.

So `default` is only where a view starts:

- Draw it to work in every place it `fits` (read `place` where it must differ), and don't assume what's beside it.
- Don't keep a setting of your own for where it shows: `usePlacement` and `layout.place` are that setting.
- Declare only places it can really be drawn in. A profile's views fit only `beside`, `pane` and `header`, in its own
  threads.
- One with no `default` is still found: the pane menu's *More views* opens it as a pane, or shows it beside the thread if
  it doesn't fit `pane`, until the user places or hides it.
- `pane(kind, { menu: true })` is a view of the pane menu, of the kind's name, placed there by default.

**Slots** are places behaviour decides, so the layout doesn't move them (a question sits on its composer,
`composer.footer`'s buttons in the row under it): [Slots](ui.md#slots).

### Data-only views

A daemon half can declare a view as data, drawn by the window's own components. No UI code ships, so a remote
machine's or a project profile's needs no consent to run in the window; its buttons still run that machine's actions.

A view shows blocks (`Block[]` from `'superego'`, the schema agents draw with): `markdown`,
`callout`, `code`, `table`, `image`, `kv`, `list` (`title`, `subtitle`, `detail`, `status`, a `thread` link,
`buttons`), `stack`, `row`, `card`, `divider`, inputs, `buttons`, and `html` (sandboxed, display only). A button runs
one of the extension's own actions (`action`: `<extension>.<name>`, exposed to `ui`) on that machine with its
`params`, the inputs' values added by input id. `[]` or null shows "Nothing here yet."

<!-- check: daemon; type Order = { id: string; customer: string; late: boolean }; declare function ship(id: string): Promise<Order[]> -->
```ts
// orders.ts, a daemon half: the open orders, beside every thread, with a button on each
const open = superego.value<Block[]>('orders.open', [{ type: 'markdown', text: 'No open orders.' }])
const show = (orders: Order[]) => open.set([
  { type: 'markdown', text: `${orders.length} open` },
  { type: 'list', items: orders.map((o) => ({ title: `No. ${o.id}`, subtitle: o.customer, status: o.late ? 'blocked' : 'idle',
    buttons: [{ id: `ship-${o.id}`, label: 'Ship', action: 'orders.ship', params: { id: o.id } }] })) },
])
superego.action(defineAction({ id: 'orders.ship', title: 'Ship an order', params: obj({ id: str() }), run: async ({ id }) => show(await ship(id)) }))
superego.view('orders.open', { title: 'Orders', icon: 'list', context: 'window', fits: ['beside'], default: 'beside', value: 'orders.open' })
```

- **Icon:** one of `list`, `table`, `folder`, `file`, `bell`, `check`, `gear`, `globe`, `sparkle`, `terminal`,
  `wrench`, `chats`, `archive`, `columns`, and (API ^5.107) `play`, `stop` (`DATA_ICONS`). A window older than an icon
  leaves the view out, with a console warning.
- **Source:** a live value (`value`) or a method (`method`), read again as the thread moves on and after a button ran.
  A `thread` view's value is a `scopedValue` (each thread's blocks in its scope, or a plain value keyed by thread id,
  of which the window watches one entry); its method gets `{ thread }`. A thread view's buttons name their thread in
  `params`.
- To change it, set the value again. Inputs keep what the user typed, by id.
- **Places:** `thread` views fit `beside` and `pane` (a pane kind of its id; with `about`, the agent is told it can
  open it); `window` views, `beside`. A profile's show only in its own threads, except a `window` view of one of the
  user's own profiles, the window's while the profile is loaded (a thread of it in use or starting). The places
  gone in 5.73 (`sidebar`, `rail`, `drawer`) are dropped as it's declared; one that fits only those is refused.
- A view a machine declares shows that machine's threads only; a `window` view gathers every machine's, each under
  its name. A UI half declaring a view of the same id draws it instead. The window hears of them as each daemon's
  `view.list` value.
- **Checked on arrival.** A declaration must belong to one of that machine's extensions that's on, be named for it (id
  and source `<extension>.<name>`), name places that exist, and
  stay in bounds; else it's left out, with a console warning. Blocks are checked whole
  (`blockErrors(blocks, { by: 'extension', extension, thread })`): a button running another's action or none, a params
  key that's also an input id, inputs with no button, a `window` view's `open` link or image by path, or anything over
  the limits refuses the view, which shows its first error.
- Example: the `skills` extension's *Skills* (`extensions/skills/src/daemon.ts`).

### The sidebar

(API ^5.73) The window has one sidebar, the core's: its head (*Projects*, extensions' buttons from the `sidebar.heading`
slot, ⌕ for All threads ⌘L, ··· and + for New project), the pinned threads, the projects (each row its conversation,
its lanes and other threads under it, extensions' marks after a thread's title from `thread.badge`, their actions in
its right-click from `thread.menu`, a card of it pointed at), and its foot (the notices, Superego's row, Settings).
Superego's row and ⌘0 are the Superego agent's (`superego-agent.open`): there while a machine the window reaches has it
on. Its button sits right after the window's buttons: it and ⌘/ collapse it to a column of its projects (each a group:
its icon, then a button per thread with its status) and open it again; its edge dragged past the column hides it. Back
and forward at its right edge. ⌘L (or ⌕) is All threads: every thread, flat and newest first, each saying where it
lives. ⌘1–⌘9 open its projects in order (`project.goto`, `{
index }` from 1, or `{ project }`), ⌘⇧] and ⌘⇧[ step through its threads as it shows them, ⌃T puts the keyboard on its
selected row, and `project.focus` narrows it to one project. An extension doesn't draw it; it narrows what it lists of
the projects' threads with `superego.sidebarFilter` (Focus mode), each project's conversation kept at its row's head.

### Pane widths

Beside its panes, the thread and each pane start at half the row's room, no wider than 760px and no narrower than 640
where the room has that; panes don't fill what's left, and on a wide screen the room past the last stays open (the
mat). The user drags any of them from there, and a pane keeps the width it's dragged to.

(API ^5.29) A pane kind says where its panes start with `defaultWidth`: a width in px, or a function of the room
`(room) => px` (the row beside the sidebar less the handles of two columns and the room past them: the thread and a
pane at half each fill it), worked out again as the window resizes. Whatever it says, a pane is never narrower than 380 nor wider than the
row, and with the thread kept in view no wider than shows beside it. Anything but a positive width is refused as the
extension sets up; a function answering one, or throwing, leaves the pane at the usual width and says why on its tab.

```tsx
import { defineUiExtension } from 'superego/ui'

const Board = () => null
export default defineUiExtension({
  name: 'board', api: '^5.29',
  setup: (superego) => superego.pane('board', { title: 'Board', component: Board, menu: true, defaultWidth: (room) => Math.min(1100, room * 0.6) }),
})
```

### Suggesting a pane

(API ^5.28) `superego.paneSuggestion(useSuggestion, { order })`: beside a thread with no pane open, the window draws a
mat where a pane would open, and leads on it with what the thread has of its own to show. `useSuggestion` is a hook,
drawn for the thread only while the mat shows (so it may ask its machine, `useMethod`, `useValue`), returning `{ kind,
params?, title, detail?, icon? }` (`PaneSuggestion`) or `undefined` while it has none. The lowest `order` leads (100
unless given); the rest are named in a quiet row with the pane menu's other kinds. Pressed, it opens `kind` with
`params`; one of a kind the thread can't open isn't offered. The bundled ones: a pull request (`github`, 10), a dev
server's page (`processes`, 20: a running process's `url`), the changes (`git`, 30).

```tsx
import { defineUiExtension, useValue, type MachineEntry, type PaneSuggestion, type ThreadInfo } from 'superego/ui'

function useBuild({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): PaneSuggestion | undefined {
  const failed = useValue<boolean>(machine, 'builds.failed', { scope: thread.id })
  return failed ? { kind: 'builds.log', title: 'Build log', detail: 'Failed' } : undefined
}

export default defineUiExtension({ name: 'builds', api: '^5.28', setup: (superego) => superego.paneSuggestion(useBuild, { order: 15 }) })
```

### A pane's header

(API ^5.31) A pane's header is one row: its title, what `PaneHeader` puts beside it, its @ (Add to message),
maximize and close. Short of room it gives way, in one order, the same in every pane, desktop and phone: its notes
give their room first; then its items go to a ··· after them, by `priority` (the lowest first; of the same, the last
in the header first), one that may shrinking to its icon before it goes; then its @ and maximize
(`PANE_PRIORITY.mention`, `.maximize`: 90, 95). Its close stays, and its title keeps 140px (or all of itself, when
shorter) until everything else has gone. Widened, they come back. What's gone keeps its place, hidden: a row of the ···
does what a click on it would, and its menu opens from the ···.

| | |
|---|---|
| `<PaneAction label icon? onClick priority? shrink? iconOnly? shortcut? disabled? pressed?>` | a button, its label in words. `shrink`: to its `icon` before it goes (`true`: just before; a number: at that priority, so several shrink before any goes); `iconOnly`: always its icon. Gone, a row: its icon, label and `shortcut`'s keys (an action's id) |
| `<PaneItem label icon? priority? shortcut? onSelect? menu?>` | anything else as one item (a menu's trigger, icon buttons). Gone, its row clicks its first control, unless `onSelect` says what choosing it does or `menu` gives rows in its place (`Menu.Item`s, a `Menu.RadioGroup`) |
| `<PaneTabs label options value onChange priority?>` | a segmented control (Overview \| Files), by default after the buttons (60); gone, its choices are radio rows of the ··· |
| `<PaneNote>` | gives all its room before anything goes |
| `data-keep="px"` | on anything else that grows or shrinks (an address, a spacer): the px of its width it keeps before items go (`0`: none) |

Anything else in a header (a bare `<button>`) keeps its place and size: wrap it in a `PaneItem` to let it go. Items
default to 50; give the ones that matter most a higher priority.

```tsx
import { useState } from 'react'
import { ArrowClockwiseIcon, ArrowSquareOutIcon, PaneAction, PaneHeader, PaneNote, PaneTabs } from 'superego/ui'

declare const count: number, refresh: () => void, openWeb: () => void

function LogHeader() {
  const [tab, setTab] = useState<'log' | 'stats'>('log')
  return (
    <PaneHeader>
      <PaneTabs label="Show" options={[{ value: 'log', label: 'Log' }, { value: 'stats', label: 'Stats' }]} value={tab} onChange={setTab} />
      <PaneNote>{count} entries</PaneNote>
      <PaneAction label="Refresh" icon={ArrowClockwiseIcon} priority={30} shrink={10} onClick={refresh} />
      <PaneAction label="Open on the web" icon={ArrowSquareOutIcon} priority={20} shrink={10} onClick={openWeb} />
    </PaneHeader>
  )
}
```

A pane's own bar under its tab gives way the same with `<PaneToolbar className?>`, its ··· at its end: its
`PaneAction`s and `PaneItem`s, and `data-keep` on what keeps its room (the Browser pane's address keeps 120px).
Outside a pane (a view beside the thread), a `PaneHeader` is a bar of its own whose items stay as they are.

### Read and acted in

(API ^5.93) The agent reads an open pane with `pane_read` and acts in it with `pane_act`, as far as its kind says
(`PaneKindAbout`'s `read` and `acts`, in your `about`: [bundled.md](bundled.md)); the window that draws the pane does
it, with the handlers its component gives `usePaneActs`. Each takes the act's args (as your schema took them) and
`{ by, rev }` (`by`: `'agent'` or `'user'`; `rev`: the version the agent last read), and answers `{ ok: true, text, rev? }`
(the words the agent gets) or `refuse(kind, message)`: `stale` (`rev` isn't what it shows), `dirty` (unsaved edits),
`invalid`, `failed`. While the user's keyboard is in the pane, an agent's act is refused (`busy`) before yours runs.
Move what it shows and mark it; never take the keyboard, bring the pane forward or open another. Say what the agent
showed with `<PaneMoved onBack onDone>` under its header, gone at the user's next click or key in the pane. Give your
own keys the same handler (`by: 'user'`), so what the agent can do is what a key does. One window does it, the one
the user is in (each of the app's windows its own), and takes it before your handler runs: a handler may wait on what
it shows (a file, a patch) for up to `PANE_ACT_DONE` (30 s), never done twice. A pane not drawn in any window isn't
read: the agent's told so. The editor and Changes (and any pane drawing `DiffFilesView`) do `read` and `reveal`,
a folder `read` and `reveal { path }`, Processes `read`, `select` and `follow`. An act that names what it shows (a path, a
process) rather than a place on screen needs no `rev`. A kind the agent can't read or act in this way says what does
instead, or why nothing does (`instead`, API ^5.94: a Browser pane's page is the browser tools', a terminal's output the
user's); [every bundled kind, by capability](bundled.md#pane-kinds-by-capability). Check yours against what it declares
with `checkPaneKind` ([guide.md](guide.md#a-pane-kind-against-what-it-declares)).

<!-- check: module; declare const cards: { id: string }[]; declare const version: string -->
```tsx
import { useState } from 'react'
import { PaneMoved, refuse, usePaneActs, type PaneProps } from 'superego/ui'

export function BoardPane({ pane }: PaneProps) {
  const [shown, setShown] = useState<string>()
  usePaneActs({
    read: () => ({ ok: true, text: `Board ${pane.id}: ${cards.length} cards, ${shown ?? 'none'} shown`, rev: version }),
    reveal: ({ card }, { rev }) => {
      if (rev && rev !== version) return refuse('stale', 'The board changed since you read it.')
      if (!cards.some((c) => c.id === card)) return refuse('invalid', `No card ${card}.`)
      setShown(String(card))
      return { ok: true, text: `Showing card ${card}.` }
    },
  })
  return <>{shown && <PaneMoved onDone={() => setShown(undefined)}>Shown by the agent: card {shown}</PaneMoved>}…</>
}
```

### Where a pane was left

(API ^5.95) A pane comes back where the user left it, on any of their devices: give `usePaneResume` where it is as a
place in what it shows (`capture`: a card's id, a file's line and its text; never pixels, never content) and how to go
back there (`restore`, once it's `ready`: drawn). The window keeps it with the thread as the user's scrolling settles
(heard on `scroller`: scrolling with no input of theirs before it, an agent's reveal, isn't theirs), as they leave the
pane, and as the window hides; another window (a phone, a reload) goes back there as it first draws the pane, and never
moves one already showing it. Answer `{ ok: true }`, or `{ moved }` (near it: what it was at changed) or `{ gone }`
(what it was at is gone): said in the pane by `note`, which you draw under your header. `navigated()` keeps a move of
the user's that isn't a scroll. Say it in your `about` too (`PaneKindAbout.resume`: [bundled.md](bundled.md)). The
editor, Changes and a thread pane do it.

<!-- check: module; declare const cards: { id: string }[] -->
```tsx
import { useRef, useState } from 'react'
import { usePaneResume, type PaneProps } from 'superego/ui'

export function BoardPane(_: PaneProps) {
  const list = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState<string>()
  const { note } = usePaneResume<{ card: string }>({
    version: 1, ready: cards.length > 0, scroller: () => list.current,
    capture: () => top === undefined ? undefined : { card: top },
    restore: ({ card }) => {
      if (!cards.some((c) => c.id === card)) return { gone: `Card ${card} isn't on the board any more.` }
      setTop(card)
      return { ok: true }
    },
  })
  return <>{note}<div ref={list}>…</div></>
}
```

### On a phone or a narrow window

The layout follows the window's width alone. From 744px to 1199px the sidebar collapses to its column of icons
(opened there, it stays open while the window is that wide). Panes scroll or stack as on a wider desktop.
Below 744px (a phone or a narrow split) there's no title bar: the sidebar is a drawer, the same as wide but a touch bigger, out from ☰ or a
swipe from the left edge, Commands (⌘) at its Settings row's end; a thread's line swipes to pin, archive or its sheet.
All threads is a full-height sheet. The thread's title opens its **sheet**: `header` views, where it runs, archiving, the pane
menu and `beside` views. `narrow` moves a view elsewhere on a phone.

## Home

(API ^5.35) Superego's page is Home: what's worth a look now, a section each from the `home.section` slot (the app's:
`{ machines }`), leading the Superego agent's empty conversation. A section is a `<HomeSection title icon count chip
open>` of `<HomeRow glyph title detail meta action onClick>`s (API ^5.75 `open: { label, onClick }`: its heading opens
the whole of what it shows a part of, as Next up's opens All schedules), from what the window watches already (`useAllThreads`, facts, `useValue`);
nothing when there's nothing to show. Talking to the Superego agent, a section is a chip its rows open from, in the `thread.lead` slot
(at the head of the transcript: `{ machine, thread, empty }`, `empty` meaning no conversation yet, undefined while
loading). `useHomeAsk()`: `{ ask(text), ref(machine, thread) }`, an ask for the Superego agent's composer from a row's `action`.

## Reading threads

The window follows every connected machine's threads live. A profile's UI sees them all.

| Hook | Gives |
|---|---|
| `useThreads(machine.id)` | that machine's `ThreadInfo[]`, newest first; `undefined` until it answers |
| `useAllThreads()` | `Record<machineId, ThreadInfo[] \| undefined>` |
| `useAllProjects()` | (API ^5.50) `Record<machineId, ProjectInfo[] \| undefined>`: connected machines' projects, `undefined` until heard; (^5.56) `{ offline: true }`: offline ones' last heard too (^5.59: across reloads, their leads in `useAllThreads()`) |
| `useProjects()` | `{ projects, pins }`: `projects` by machine and folder, newest first, each `{ key, machine, root, name, id?, icon?, threads, depth, activeAt, status }` (`id`, `icon`: its project's) (`depth`: nesting under the thread that started it; `status`: the most pressing); `pins`: the threads pinned, `{ machine, thread }` each |
| `useSelection()` | `{ selection, select, machine, thread, draft }`: the thread shown (`selection`: `{ machine, thread }` ids; `thread`: its info); `select({ machine, thread })` or `select(undefined)`; `draft`: the [draft](#drafts) shown |
| `useMachines()` | every `MachineEntry`: `id`, `label`, `state` (`'connected'`, …; `'asleep'` and `'waking'` ^5.96), `machine` (its daemon), and (^5.96) `owner`, `kind`, `thread`, `sleep` of one an extension made |
| `useThreadAsks(machine.id, id)` | (API ^5.87) what that thread waits on the user for: [another thread's asks](asks.md#another-threads-asks) |

None list archived or hidden threads.

`ThreadInfo`: `id`, `title`, `cwd`, `createdAt`, `activeAt` (last activity; use as `useMethod`'s `refresh`),
`project` (`{ root, name, id?, icon? }`), `parent`, `profile` (`{ name, scope: 'user' | 'project', dir }`; absent: none), `model`,
`cost` (dollars), `panes` and `pane`, `without` (optional extensions it lacks), `facts` (by extension name), `status`.

`status` is `{ state, kind?, msg? }` (`Status`), most pressing first:

| `state` | Means | `msg` |
|---|---|---|
| `blocked` | needs the user: `kind` is `question` (`ask_user`), `permission`, or `auth` (provider refused the credentials; resumes once signed in) | what it waits on |
| `error` | its last run failed, unseen | why |
| `done` | finished with an answer, unseen | the run's recap, if any |
| `working` | a run is going | |
| `idle` | nothing to see (never run, or seen) | |

`done` and `error` mean *unseen*: opening the thread turns them `idle`.

- `<StatusGlyph status={t.status} quiet={t.quiet} />` draws a status's mark as every list does (`quiet`: a thread that
  reports to another, grey, its finished runs not new). `StatusWord` draws its word in its colour.
- `statusWord(status)`, `statusLabel(status)`: the words the app, CLI and notifications use ("Question", "Permission",
  "Sign in", "Failed", "Done", "Working"; the label adds the recap or reason).
- `<Glyph shape="landed" />` draws marks by name, including `queued`, `stalled`, `landed`, `offline`, `connecting`.
- Outside React: `superego.on('thread.status', …)`.

A board of one machine's threads, a column per state:

```tsx
// ui/board.tsx; in profile.ts: ui: ['./ui/board.tsx'], panes: { board: "every thread on this machine, by status; no params" }
import { defineUiExtension, PaneMessage, StatusGlyph, useSelection, useThreads, type PaneProps, type Status } from 'superego/ui'

const LANES: { state: Status['state']; title: string }[] = [
  { state: 'blocked', title: 'Needs you' }, { state: 'error', title: 'Failed' }, { state: 'working', title: 'Working' },
  { state: 'done', title: 'Done' }, { state: 'idle', title: 'Idle' },
]

function Board({ machine }: PaneProps) {
  const threads = useThreads(machine.id)
  const { select } = useSelection()
  if (!threads) return <PaneMessage>Loading…</PaneMessage>
  return <div className="board">{LANES.map(({ state, title }) => (
    <section key={state}>
      <h3>{title}</h3>
      {threads.filter((t) => t.status.state === state).map((t) => (
        <button key={t.id} type="button" onClick={() => select({ machine: machine.id, thread: t.id })}>
          <StatusGlyph status={t.status} /> {t.title} <small>{t.project.name}</small>
        </button>
      ))}
    </section>
  ))}</div>
}

export default defineUiExtension({ name: 'board', setup: (superego) => superego.pane('board', { title: 'Board', component: Board, menu: true }) })
```

Every machine's instead: `Object.entries(useAllThreads())`, with `useMachines()` for labels.

A machine an extension made may sleep (^5.96, `state: 'asleep'`, or `'waking'`). Its threads stay listed and readable, from
copies on this computer (`thread.copy`), and take messages, which wake it. Nothing else of it answers, so in such a thread
no extension's slots, views, asks or commands are drawn, its panes say "Asleep", and `useValue` keeps what it last heard:
`state === 'connected'` is right for what calls the machine. One with a `thread` belongs to that thread alone: leave it out
where another could be started or sent, and don't name it by its `label`, which is that
thread's title. A thread being started somewhere (`start.…`) is listed as this computer's until it's there, without yours too.

## Links

A link in a message, ⌃O's list, or a Markdown file (rendered or live preview) is followed by the first handler that
claims it:

1. **the thread's profile's** (`superego.link` in its `ui`), in its own threads;
2. **the extensions'**, in set-up order, minus optional ones the thread goes without (`threads` claims `thread:<id>`,
   and `thread:<machine>/<id>` by machine name or id);
3. **the core's**: files a thread names (relative links, inline code that reads as a path, `wikilink:`) open in the
   pane kind that takes the file; web pages (`http:`, `https:`, `mailto:`) open in the browser, or beside in a pane
   with `urls: true` (Browser); panes (`pane:<kind>`, a kind with `menu: true`: `[the board](pane:lead-board)`) open
   beside the thread, or come forward where they're open (`openPane`, API ^5.76). Agents are told to link the panes
   they mention; an extension's prompt section can name its own (`[the canvas](pane:canvas)`).

Unclaimed links open in the browser; in HTML, an unclaimed scheme's links are dropped. To open links your own way,
claim them: nothing else to switch off.

`superego.link({ match, open, render?, preview?, target?, scheme? })`:

| | |
|---|---|
| `match` | a scheme (`'ticket:'`), a pattern (`/^https:\/\/linear\.app\//`), or `(href, kind, where) => boolean`, which also sees inline code (`kind: 'code'`, its text as `href`) |
| `open(href, { machine, thread, beside, kind, openFile, openUrl, openPane })` | follow one: a click (⌘: `beside`) or from ⌃O. Return (or resolve to) a string to say why it couldn't: the link is struck through with it |
| `render` | gets `{ href, children, code, title, attributes, where, open(beside), withPreview? }`; default: a link that follows it |
| `preview(href, { machine, thread, kind })` | (API ^5.105) read-only content, or a promise of it, on hover or keyboard focus. Return `null` for none |
| `target(href)` | where it goes, in ⌃O's list |
| `scheme` | the scheme a pattern or test claims (`'ticket'`), so HTML files keep its links |

The app waits for intent, shows loading and errors, and leaves the link usable. A plain link gets the preview
as is. In a custom `render`, pass just the trigger (one element that takes a ref) to `withPreview`, not a
fragment or its other buttons. It replaces the link's native title. For example, with `link` your `<a>`:
`return <>{withPreview ? withPreview(link) : link}{actions}</>`. The callback `preview` isn't a hook;
return a component if the content needs hooks.

`[[Note#Heading|alias]]` arrives as `wikilink:Note#Heading` (each part URI-encoded), with "alias" as its text;
`parseWikilink(href)` gives `{ target: 'Note', heading: 'Heading' }` (or `block` for `#^id`). A profile that keeps
notes its own way:

<!-- check: ui -->
```tsx
// In a profile's ui/note.tsx: [[wikilinks]] open the vault's own note pane, found by the vault's rules.
superego.link({
  match: 'wikilink:',
  open(href, { machine, thread }) {
    const { target, heading } = parseWikilink(href)!
    return superego.dispatch('pane.open', { thread: thread!.id, kind: 'note', params: { path: target, heading } }, { machine })
      .then(() => undefined, (error: Error) => error.message)
  },
  target: (href) => parseWikilink(href)!.target,
})
```

Claiming files takes a test: `match: (href, kind) => /\.md$/.test(href)` takes Markdown links and paths in code,
ahead of the core's. The core keeps the file and web defaults (not `files` or `browser`, which are optional), so links
work in threads without them.

## Hearing the window

`superego.on` tells a UI half what happens in the window. It's owned like any registration and stops at teardown. A
thread that goes without the extension isn't heard of; a profile hears only its own threads.

<!-- check: ui; import { unread } from 'superego/unstable' -->
```ts
// A thread wants a look while the window is in the background: say so in the window's title.
superego.on('thread.status', ({ thread, before }) => {
  if (before === undefined || (superego.window.focused && superego.window.visible)) return
  if (unread(thread)) document.title = `• ${thread.title}`    // finished, failed or needs you
})
```

Events: `'thread.status'` (`{ machine, thread, before }`; `before` undefined the first time), `'select'` (`{ selection,
before }`), `'focus'` (`{ focused }`), `'visibility'` (`{ visible }`), and the two below. `superego.on` returns how to
stop listening. `superego.window` is the state as the event arrives: `focused`, `visible`, the `selection` and its
`thread`, the `machines`, each one's `threads` in use and (API ^5.79) its `projects`, by machine id. The core marks a finished thread seen the same way, on
`select`, `focus` and `thread.status`. Notifications and the app icon's count are the app's (Settings →
Notifications): an extension needn't notify.

`auth.rejected` (`{ machine, rejection }`, a `ProviderRejection`) is a machine's provider rejecting its credentials,
once however many threads it stops. Those threads are `blocked` with kind `auth` (`waitingForSignIn`), quiet, and
resume once signed in again; `unread` ignores them, and the app notifies once for all.

`project.created` (API ^5.48, `{ machine, project, first }`, `project` a `ProjectInfo`) is a project new to the window:
made on one of its machines (New project, `superego project add`, an agent) or found by its repository's
`.superego/project.json`, after the window first heard that machine's projects. One only kept in step from another of
its machines isn't new. `first` is true once for the app: the first project its machines ever had, not again after
they're all removed, nor in another window. To take the user somewhere then:

<!-- check: ui -->
```ts
superego.on('project.created', ({ first, project }) => {
  if (first) void superego.dispatch('project.goto', { project: project.id }).catch((error) => console.error(error))
})
```

## Projects

(API ^5.48) A project is a core noun ([cli.md](cli.md#projects)). Read a machine's with `useValue(machine,
PROJECTS)` (`ProjectInfo[]`: `id`, `name`, `icon?`, `paths`, `settings`, …), or every machine's with `useAllProjects()`
(API ^5.50); a thread's is `thread.project`.

- **Its icon:** `<ProjectIcon machine={machine.id} project={project} size={14} />` draws any of the three kinds: an
  emoji, one of [Phosphor's](https://phosphoricons.com) icons by name (`rocket-launch`), or an image from the project's
  machine (`project.icon`: up to 1 MB, kept once read). None, or one that can't be drawn: a folder.
  `project` is anything with `id` and `icon`: a `ProjectInfo`, `thread.project`, a `useProjects()` entry.
- **New project:** `useShell().newProject({ machine?, path?, name?, icon? })`, or the window action `project.new`,
  opens the dialog: a folder on a machine, its name (the folder's unless given) and its icon (an emoji, a name, or an
  image file, sent whole: `project.create`'s `image`, `{ name, data }` in base64). The sidebar's empty state offers
  the folders you've used, each opening it there. A folder whose repository (its remote) is a project already on any
  connected machine is offered to it: Add to … (the folder joins that project here), or Make a separate project (kept
  apart from all of them). Either way the window hears `project.made` (API ^5.54, `{ machine, project, joined }`), in that
  window only.
- **Edit project:** (API ^5.53) `useShell().editProject({ machine, id })`, or the window action `project.edit`, opens
  a dialog for a project's name and icon (the same fields, an image it has kept unless removed), saved with
  `project.update` on that machine; machines keep the project in step from there.
- **Each machine's own:** a setting declared with `machine` ([daemon.md](daemon.md)) is in
  `project.machineSettings[<machine id>]`, by the daemon's id (`MachineEntry.machine.id`), every machine's in each
  machine's record.

## Drafts

(API ^5.54) A thread not started yet: `useShell().draftThread({ machine, cwd?, profile?, model?, thinking?, title?, options?, heading?, note?, conversation? })`
(`thread.draft`; `model`, `thinking` ^5.57, `options` ^5.59) shows an empty conversation in the main area. Its first
message starts it (`title` its title), shown in its place once listed; what's typed, attached and picked (profile,
model, thinking, beside Attach, from the draft's own) is kept with it till then. Its screen says `heading` (else
`title`; "on <machine>" off this computer) and `note` (API ^5.55), unless picked to run as another profile: then it's
headed with its title. `useSelection().draft` is the draft shown. Under it, `draft.below` ([ui.md](ui.md#slots)).
`conversation: true` (API ^5.75): the project's empty conversation, as its row opens it: the thread it starts becomes
the project's conversation on that machine (no other start does).
