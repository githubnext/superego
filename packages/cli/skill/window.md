# The window: views, asks, links and events

## Views and the layout

<picture><source media="(prefers-color-scheme: dark)" srcset="guide/places-dark.svg"><img src="guide/places.svg" alt="The window: the rail and the open sidebar beside it, the thread with its header, transcript and composer.above, the column beside it, panes from the pane menu with the editor's bar and side; the title bar's stand-in, a phone's drawer and an overlay over everything"></picture>

An extension declares **views** and the places each fits. The window has **places** and knows no extension. The
**layout** decides what goes where: each view's `default`, then the user's changes, kept in the app setting
`app.layout`.

<!-- check: ui; import { ChatsIcon, CircleIcon, type SidebarRailProps } from 'superego/ui'; declare const Threads: (props: ViewProps<'window'>) => null, DetailsPane: (props: ViewProps<'thread'>) => null, EgoButton: (props: ViewProps<'window'>) => null, ThreadsRail: (props: SidebarRailProps) => null -->
```ts
superego.view('threads.list', { title: 'Threads', icon: ChatsIcon, context: 'window', fits: ['sidebar'], default: 'sidebar', component: Threads, railButton: ThreadsRail })
superego.view('threads.details', { title: 'Thread details', context: 'thread', fits: ['beside', 'pane'], component: DetailsPane })
superego.view('ego.button', { title: 'Ask Ego', icon: CircleIcon, context: 'window', fits: ['rail', 'drawer'], default: 'rail', narrow: 'drawer', order: 10, component: EgoButton })
```

| Place | What it is | A view there gets |
|---|---|---|
| `sidebar` | a **section**: a rail button (its `icon`, or its own `railButton` component), the sidebar while it's the one shown, and what the main area shows from it ([Sections](#sections)); on a phone, the drawer. Hidden with ⌘/, its button, dragging its edge narrow, or a tight window: `railButton` is told (`sidebarHidden`) and can draw more in the rail meanwhile (Threads' status dots). `window` views only | `{ place }` |
| `rail` | a rail button that isn't a sidebar (Ego's): it shows something alone, with no sidebar (Ego's thread, a space) | `{ place }` |
| `drawer` | on a phone, at the drawer's foot beside Settings | `{ place }` |
| `titlebar` | the title bar's start, standing in for a sidebar while there's none (the thread picker) | `{ place }` |
| `beside` | a column beside the thread | `{ place, machine, thread }` |
| `pane` | the thread's pane menu: a `thread` view that fits `pane` is a pane kind of its id | `{ place, machine, thread }` |
| `header` | right of the thread's title: a button, a badge | `{ place, machine, thread }` |

| Option | |
|---|---|
| `default` | a place, several, or none (offered only, for the user to place) |
| `narrow` | where it goes on a phone instead |
| `withoutSidebar` | where it goes while no view is in `sidebar` (Unread's bell in the rail, the picker in the title bar) |

**Where a view ends up:** the user's choice beats the view's, and on a phone the phone's layer beats the wide one. On
a phone: the layout's `narrow`, else its `place` (hidden is hidden everywhere; a place a phone lacks, like the rail,
gives way to the view's `narrow`), else the view's `narrow`, else its `default`. A view can be in two places.

**`app.layout`** holds only the user's changes: `{ place: { 'threads.details': 'beside', 'ego.button': null }, order:
{ pane: ['git.changes'] }, narrow: { place: { … } } }`. A view or place in it that doesn't exist or fit is ignored.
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
  "place": { "threads.details": "beside", "files.folder": ["beside", "pane"], "ego.button": null },
  "order": { "pane": ["files.folder", "git.changes"] },
  "narrow": { "place": { "threads.details": "pane" } }
}
```

The rail is one column, the rail's views and the sidebars' buttons together, in the app setting `app.rail` (their ids,
of either kind), not the layout: the user drags them into place, a button new to the rail is added at its end, and
⌘1–⌘9 go to them as they stand.

Also: right-click a view (its ··· beside the thread, its pane-menu entry) for *Move to*, *Remove from here* and *Edit
layout…*; a pane's ··· has *Move to*, *Maximize*, *Close*. ⌘K offers each view in each place it fits (*Show Files
beside the thread*) and *Reset layout*; so does Settings → Appearance → Layout. Settings can't be laid out away (the
rail, a phone's drawer, or its top bar). A browser keeps its own layout; *Edit layout…* opens it in a dialog.

So `default` is only where a view starts:

- Draw it to work in every place it `fits` (read `place` where it must differ), and don't assume what's beside it.
- Don't keep a setting of your own for where it shows: `usePlacement` and `layout.place` are that setting.
- Declare only places it can really be drawn in. A profile's views fit only `beside`, `pane` and `header`, in its own
  threads.
- `pane(kind, { menu: true })` is a view of the pane menu, of the kind's name, placed there by default.

**Slots** are places behaviour decides, so the layout doesn't move them (a question card sits on its composer). They
get `{ machine, thread }`; the editor's also `path` and `open(path)`.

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
// orders.ts, a daemon half: the open orders, as a sidebar, with a button on each
const open = superego.value<Block[]>('orders.open', [{ type: 'markdown', text: 'No open orders.' }])
const show = (orders: Order[]) => open.set([
  { type: 'markdown', text: `${orders.length} open` },
  { type: 'list', items: orders.map((o) => ({ title: `No. ${o.id}`, subtitle: o.customer, status: o.late ? 'blocked' : 'idle',
    buttons: [{ id: `ship-${o.id}`, label: 'Ship', action: 'orders.ship', params: { id: o.id } }] })) },
])
superego.action(defineAction({ id: 'orders.ship', title: 'Ship an order', params: obj({ id: str() }), run: async ({ id }) => show(await ship(id)) }))
superego.view('orders.open', { title: 'Orders', icon: 'list', context: 'window', fits: ['sidebar', 'beside'], default: 'sidebar', value: 'orders.open' })
```

- **Source:** a live value (`value`) or a method (`method`), read again as the thread moves on and after a button ran.
  A `thread` view's value is a `scopedValue` (each thread's blocks in its scope, or a plain value keyed by thread id,
  of which the window watches one entry); its method gets `{ thread }`. A thread view's buttons name their thread in
  `params`.
- To change it, set the value again. Inputs keep what the user typed, by id.
- **Places:** `thread` views fit `beside` and `pane` (a pane kind of its id; with `about`, the agent is told it can
  open it); `window` views, `sidebar` and `beside`. A profile's fit only its own threads' `beside` and `pane`, except a
  `window` view of one of the user's own profiles, which can be a sidebar while the profile is loaded (a thread of it
  in use or starting).
- A view a machine declares shows that machine's threads only; a `window` view gathers every machine's, each under
  its name. A UI half declaring a view of the same id draws it instead. The window hears of them as each daemon's
  `view.list` value.
- **Checked on arrival.** A declaration must belong to one of that machine's extensions that's on, be named for it (id
  and source `<extension>.<name>`), name places that exist (one carrying a profile's folders is never a sidebar), and
  stay in bounds; else it's left out, with a console warning. Blocks are checked whole
  (`blockErrors(blocks, { by: 'extension', extension, thread })`): a button running another's action or none, a params
  key that's also an input id, inputs with no button, a `window` view's `open` link or image by path, or anything over
  the limits refuses the view, which shows its first error.
- Example: the `skills` extension's *Skills* (`extensions/skills/src/daemon.ts`).

### Sections

The rail picks what the whole window is about. Each `sidebar` view is a **section**: its sidebar is where you pick,
the main area what you picked there, and exactly one rail button is lit. Picking one shows its section as it was left:

- a sidebar whose extension (or global profile) declares spaces holds those: Notes' list, the note last opened from it;
  until one is, the main area says nothing's open;
- any other sidebar holds threads: Threads, Staff's board of leads, each with the thread last picked in it and its panes.

What's shown from elsewhere takes its section with it: a `note:` link lights Notes, a thread from ⌘L or a notification
stays in the thread section shown (else goes to the last one), a project's space is the Threads section's (a row in its
list). A rail button that opens something no sidebar holds (Ego's thread, a space of its own) shows it alone, with no
sidebar and only that button lit: `<RailButton on>` while it's shown. A view about the thread shown isn't a section: it
goes beside the thread or in a pane.

(API ^5.48) Show one from code as its rail button does (as it was left, the sidebar shown if hidden):
`useShell().showSection('threads.list')` in a component, or the window action `section.show` (`{ id }`) from anywhere
(`superego.dispatch`). Both throw for an id that isn't one of the window's sections: the user may have laid that view
elsewhere, so catch it and say so.

(API ^5.50) ⌘⇧] and ⌘⇧[ go down and up the window's sidebar, shown or hidden, as it shows its threads. A sidebar that
lists them its own way says what to step through with `useSteps`, a hook drawn for as long as it's the window's sidebar:
`{ threads, at? }`, the `{ machine, thread }` its rows go to, top to bottom as shown (a row that starts something, or
one out of sight, left out); `at`, the index of the one the selected thread is under when it isn't listed itself (a
lane drawn as part of its lead's row): down goes past that one, up to it. Work it out with what draws the list, so the
two can't differ (the Projects sidebar's `sidebarSteps`). Without it, the steps follow the Threads list.

<!-- check: ui; import { useMemo } from 'react'; declare const Mine: (props: ViewProps<'window'>) => null, useMyRows: () => { machine: string; id: string }[] -->
```ts
superego.view('mine.list', { title: 'Mine', context: 'window', fits: ['sidebar'], component: Mine, useSteps: () => {
  const rows = useMyRows() // what Mine draws, too
  return useMemo(() => ({ threads: rows.map((r) => ({ machine: r.machine, thread: r.id })) }), [rows])
} })
```

(API ^5.52) A sidebar that marks threads' unread itself, in rows of its own or rolled into one (a project's), says which
with `useCovers`, a hook drawn the same way that answers their `{ machine, thread }`. While it shows, other sidebars'
rail buttons leave those out of their marks: a `railButton` gets `covered(machine, thread)` and marks only what's
unread and not covered (Threads' dot, beside Projects, counts only what's outside projects).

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

### Spaces

A **space** fills the main area where a thread otherwise shows: a notes page, a canvas. An app extension's UI half,
a global profile's (`global: true`, [profiles.md](profiles.md#global-profiles)) or a project's profile's registers it
(where the profile lives says how far it reaches); your other profiles can't.

<!-- check: ui; import { NotebookIcon, type SpaceProps } from 'superego/ui'; declare const NotePage: (props: SpaceProps) => null -->
```tsx
superego.space('notes.page', {
  title: (params) => String(params.name),          // the title bar, history; or a string
  icon: NotebookIcon,
  component: NotePage,                             // { machine, kind, params, thread, open(params) }
  match: 'note:',                                  // links of this scheme open it, in any Markdown (an agent's answer too)…
  params: (href) => ({ name: href.slice(5) }),     // …with these params (default { href })
  about: (params) => `The user has the note "${params.name}" open.`,  // a thread started on it is told this first
  profile: 'notes',                                // the profile that thread runs (default: the machine's)
  agent: 'docked',                                 // its thread as a column beside it, or 'floating': a card over it
  entry: { name: 'Index' },                        // a project's: the params it opens with from its row (default {})
})
```

- **Open one** with the window action `space.open` (`{ kind, params, machine?, project? }`, default this computer):
  `superego.dispatch('space.open', { kind: 'notes.page', params: { name } })`. Another client can ask a window to
  (`client.perform`). In the component, `open(params)` replaces it with another of its kind.
- It opens in its section ([Sections](#sections)): the sidebar of its extension, if it has one; else alone. The title
  bar shows its title and a button to show or hide its thread. Back and forward go through spaces as through threads;
  selecting a thread leaves the space.
- **Its thread:** one per space (kind, machine, params), remembered by the window. With none, sending in the column
  starts one on the space's `profile`, its first message `about(params)` then yours, and docks it. It's listed in the
  sidebar; ↗ opens it as the thread, ✕ undocks it. The component gets it as `thread`. The profile's daemon half gives
  the agent tools to work on what the space shows, and live values the component watches.
- **Its title:** `useSpaceTitle(title)` (`superego/ui`) says what it's called now (a note's heading): the title bar
  and a thread started on it take that, remembered; until then, `title(params)`.
- `inset.right` (also `--space-inset-right`) is how much a floating thread covers, to keep controls clear.
- A global profile's window views get `machine`, the one its profile is on.
- **Testing:** `mountUi({ profile: { extensions: [ui], global: true } })`; `render({ space: { kind, params } })` draws
  one with its thread; `window.space()` says what the main area shows.
- On a phone, a space is the whole screen; its thread opens as the thread, from the title.
- **A project's:** a project's profile's spaces are that project's, on its machine (its root: the folder whose
  `.superego/profiles` holds the profile). Each kind is a row under the project's heading in Threads (▦ and its title,
  above its threads), opened in the Threads section, Threads lit. They open with `entry`
  (`space.open` with `project: <root>`). Their links open them only from the project's threads and spaces. Of two of
  the project's profiles declaring one kind, its `default`'s wins. A thread started on one starts in the project's
  folder, on its `profile` or the project's default. Testing: `mountUi({ profile: { ref: { scope: 'project', name,
  dir: '<root>/.superego/profiles/<name>' }, extensions } })`; `render({ space: { kind, params, project: root } })`.
- While a space is open, only it is lit: its row, not a thread's.

### On a phone

Below 600px wide there's no rail and no title bar. The section shown's sidebar is the drawer, the other sections to
switch to at its foot (the main area with them) with `drawer` views (Ego, Unread) and Settings. The thread's title opens its **sheet**: `header` views, where it
runs, archiving, the pane menu and `beside` views. With no sidebar there's no drawer: `titlebar` views and Settings
go in the top bar. `narrow` moves a view elsewhere on a phone.

## Home

(API ^5.35) Ego's page is Home: what's worth a look now, a section each from the `home.section` slot (the app's:
`{ machines }`), leading Ego's empty conversation. A section is a `<HomeSection title icon count chip>` of `<HomeRow
glyph title detail meta action onClick>`s, from what the window watches already (`useAllThreads`, facts, `useValue`);
nothing when there's nothing to show. Talking to Ego, a section is a chip its rows open from, in the `thread.lead` slot
(at the head of the transcript: `{ machine, thread, empty }`, `empty` meaning no conversation yet, undefined while
loading). `useHomeAsk()`: `{ ask(text), ref(machine, thread) }`, an ask for Ego's composer from a row's `action`.

## Asking the user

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
| `context` | what leads up to it, above the question: Markdown (a string) or drawn |
| `question` | the question, in bold over the options: Markdown, or drawn (`<>{command}</>` for words that aren't Markdown) |
| `detail` | under the question, what it's about in full: a command, files, an address, a form (`<Blocks>`) |
| `line` | what the line above the composer says, in plain words; unset, the question's first line |
| `options` | `{ label, description?, deliberate? }`, a button each. `deliberate`: on purpose only (Always allow …): its ⌃ key or a click, passed by ↑/↓ |
| `safe` | the option ↑ from an empty box lands on: the safe answer (Allow, once); unset, the last one ↑/↓ reach |
| `pick(index)` | answer with an option; reject with why it couldn't, said on its card and the line |
| `reply` | `{ placeholder, send(text) }`: an answer in words, typed in the composer (`"Or tell the agent what to do instead…"`); rejecting keeps what's typed |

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

### Another thread's asks

(API ^5.43) `useThreadAsks(machine.id, threadId)` gives what another thread waits on the user for: every extension's asks
there, oldest first, as its transcript shows them; empty while it waits on nothing. A board of lanes shows each and
answers it with the ask's own `pick(index)` or `reply.send(text)`, saying why when one rejects. Answered, it's gone.

```tsx
import { useThreadAsks } from 'superego/ui'

function LaneQuestion({ machine, lane }: { machine: string; lane: string }) {
  const [ask] = useThreadAsks(machine, lane)
  if (!ask) return null
  return <div>{ask.line ?? ask.question}{ask.options?.map((o, i) => <button key={i} onClick={() => void ask.pick?.(i).catch(console.error)}>{o.label}</button>)}</div>
}
```

## Reading threads

The window follows every connected machine's threads live, one subscription per machine. A profile's UI sees them
all, not only its profile's.

| Hook | Gives |
|---|---|
| `useThreads(machine.id)` | that machine's `ThreadInfo[]`, newest first; `undefined` until it answers |
| `useAllThreads()` | `Record<machineId, ThreadInfo[] \| undefined>` |
| `useAllProjects()` | (API ^5.50) `Record<machineId, ProjectInfo[] \| undefined>`: connected machines' projects, `undefined` until heard; (^5.56) `{ offline: true }`: offline ones' last heard too |
| `useProjects()` | `{ projects, lastThread, hold }`: `projects` in sidebar order, each `{ key, machine, root, name, id?, icon?, threads, depth, activeAt, status }` (`id`, `icon`: the project its folder is a path of) (`depth`: nesting under the thread that started it; `status`: the most pressing); `lastThread[key]`: the thread last shown there |
| `useSelection()` | `{ selection, select, machine, thread }`: the thread shown (`selection`: `{ machine, thread }` ids; `thread`: its info); `select({ machine, thread })` or `select(undefined)` |
| `useMachines()` | every `MachineEntry`: `id`, `label`, `state` (`'connected'`, …) |
| `useThreadAsks(machine.id, id)` | (API ^5.43) what that thread waits on the user for: [another thread's asks](#another-threads-asks) |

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

## Links

A link in a message, ⌃O's list, or a Markdown file (rendered or live preview) is followed by the first handler that
claims it:

1. **the thread's profile's** (`superego.link` in its `ui`), in its own threads;
2. **the extensions'**, in set-up order, minus optional ones the thread goes without (`threads` claims `thread:<id>`,
   and `thread:<machine>/<id>` by machine name or id);
3. **the core's**: files a thread names (relative links, inline code that reads as a path, `wikilink:`) open in the
   pane kind that takes the file; web pages (`http:`, `https:`, `mailto:`) open in the browser, or beside in a pane
   with `urls: true` (Browser).

Unclaimed links open in the browser; in HTML, an unclaimed scheme's links are dropped. To open links your own way,
claim them: nothing else to switch off.

`superego.link({ match, open, render?, target?, scheme? })`:

| | |
|---|---|
| `match` | a scheme (`'ticket:'`), a pattern (`/^https:\/\/linear\.app\//`), or `(href, kind, where) => boolean`, which also sees inline code (`kind: 'code'`, its text as `href`) |
| `open(href, { machine, thread, beside, kind, openFile, openUrl })` | follow one: a click (⌘: `beside`) or from ⌃O. Return (or resolve to) a string to say why it couldn't: the link is struck through with it |
| `render` | gets `{ href, children, code, title, where, open(beside) }`; default: a link that follows it |
| `target(href)` | where it goes, in ⌃O's list |
| `scheme` | the scheme a pattern or test claims (`'ticket'`), so HTML files keep its links |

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

`superego.window` is the state as the event arrives: `focused`, `visible`, the `selection` and its `thread`, the
`machines` and each one's `threads` in use (by machine id). The core marks a finished thread seen the same way, on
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
superego.on('project.created', ({ first }) => {
  if (first) void superego.dispatch('section.show', { id: 'projects.list' }).catch((error) => console.error(error))
})
```

## Projects

(API ^5.48) A project is a core noun ([cli.md](cli.md#projects)). Read a machine's with `useValue(machine,
PROJECTS)` (`ProjectInfo[]`: `id`, `name`, `icon?`, `paths`, `settings`, …), or every machine's with `useAllProjects()`
(API ^5.50); a thread's is `thread.project`.

- **Its icon:** `<ProjectIcon machine={machine.id} project={project} size={14} />` draws any of the three kinds: an
  emoji, one of [Phosphor's](https://phosphoricons.com) icons by its name (`rocket-launch`: the whole set, each loaded as
  it's first drawn), or an image, which the window gets from the project's machine (the `project.icon` action: up to
  1 MB, kept once read; a repository's only from its `.superego/`). None, or one that can't be drawn: a folder.
  `project` is anything with `id` and `icon`: a `ProjectInfo`, `thread.project`, a `useProjects()` entry.
- **New project:** `useShell().newProject({ machine?, path?, name?, icon? })`, or the window action `project.new`,
  opens the dialog: a folder on a machine, its name (the folder's unless given) and its icon (an emoji, a name, or an
  image file, sent whole: `project.create`'s `image`, `{ name, data }` in base64). The Threads sidebar's Make it a
  project opens it on the heading's folder. A folder whose repository (its remote) is a project already on any
  connected machine is offered to it: Add to … (the folder joins that project here), or Make a separate project (kept
  apart from it). Either way the window hears `project.made` (API ^5.54, `{ machine, project, joined }`), in that
  window only.
- **Edit project:** (API ^5.53) `useShell().editProject({ machine, id })`, or the window action `project.edit`, opens
  a dialog for a project's name and icon (the same fields, an image it has kept unless removed), saved with
  `project.update` on that machine; machines keep the project in step from there.
- **Each machine's own:** a setting declared with `machine` ([daemon.md](daemon.md)) is in
  `project.machineSettings[<machine id>]`, by the daemon's id (`MachineEntry.machine.id`), every machine's in each
  machine's record.

## Drafts

(API ^5.54) A thread not started yet: `useShell().draftThread({ machine, cwd?, profile?, model?, thinking?, title?, heading?, note? })`
(`thread.draft`; its `model` and `thinking` API ^5.57) shows an empty conversation in the main area. Its first message
starts it as Home does (`title` its title), shown in its place once listed; what's typed is kept till then. Beside
Attach, the user picks its profile, model and thinking, starting from the draft's own; what's picked is kept with the
draft as what's typed is, and it starts with that. Its screen says `heading` (else `title`; "on <machine>" off this
computer) and `note` (API ^5.55), unless it's picked to run as another profile than its own: a thread like any other
then, headed with its title. `useSelection().draft` is the draft shown. Under it, the
`draft.below` slot ([ui.md](ui.md#slots)).
