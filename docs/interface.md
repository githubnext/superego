# How the window is put together

The window is the **sidebar** down the left, the **thread** you're in, and its **panes** beside it. Extensions add
**views** in a few **places** around the thread. For the API, see [The window](../packages/cli/skill/window.md) and
[The UI half](../packages/cli/skill/ui.md).

<figure class="wide">
<img src="interface/anatomy.svg" alt="The window: a title bar across the top; the sidebar down the left; the thread; its panes beside it">
<figcaption>The sidebar, the thread shown, and its panes.</figcaption>
</figure>

## The sidebar

There's one sidebar, the app's own. From the top:

- **The head:** *Projects*, then the buttons extensions add (Focus mode's ◎), ⌕ for All threads (`⌘L`), ··· (the
  order: newest first or alphabetical; Show pinned) and + for New project.
- **Pinned:** the threads you pinned, from a thread's right-click or a swipe on a phone.
- **The projects**, pinned ones first. A project's row *is* its conversation: click it to talk to the project. Its
  second line is the conversation's title and what it's doing ("Public site · needs you"). Under it, its lanes, then
  its other threads after a faint *Threads*. Fold a project or a thread by its caret, or `←` `→`. A project on several
  machines has a line per machine's conversation. Projects with no threads sit at the end, dimmed.
- **The foot:** notices (an update ready, say), the **Superego** row and **Settings** (`⌘,`). Superego's row opens its
  conversation, the Home page. Its caret unfolds the threads outside any project above it, newest first, then
  "N more · All threads".

<figure class="wide">
<img src="interface/sidebar.svg" alt="The sidebar, top to bottom: its head; Pinned; the projects, each its conversation with its lanes and threads under it; the idle ones; the foot with notices, Superego and Settings">
<figcaption>The head, Pinned, the projects, and the foot.</figcaption>
</figure>

Right-click a project for New thread in it, Open (or Start) its conversation on a machine, Pin project, Focus on
project (the sidebar shows only it until × or `Esc`), Edit project… and Project settings….

| Keys | |
|---|---|
| `⌘1`–`⌘9` | Open the projects in the sidebar's order |
| `⌘0` | Superego |
| `⌘⇧[` `⌘⇧]` | Previous / next thread, as the sidebar lists them |
| `⌃T` | Put the keyboard on the sidebar's selected row (`↑` `↓` move, `⏎` opens, `←` `→` fold) |
| `⌘/` | Collapse or expand the sidebar |

**Collapsed**, the sidebar is a column: a group per project, its icon and then a button per thread showing its status;
point at one for its card, click to open it. Superego's group and ⚙ sit at the foot. `⌘/` or the button after the
window's buttons collapses and expands it. Drag its edge past the column to hide it; `⌘/` brings it back collapsed. A
window too narrow for the open sidebar collapses it by itself.

<figure class="steps">
<img src="interface/sidebar-open.svg" alt="The sidebar open">
<img src="interface/sidebar-collapsed.svg" alt="The sidebar collapsed to a column: a group per project, a dot per thread">
<img src="interface/sidebar-hidden.svg" alt="The sidebar hidden">
<figcaption>Open · collapsed · hidden</figcaption>
</figure>

**All threads** (`⌘L`, or ⌕) lists every thread over the window, newest first under the day, each saying where it
lives: its project (and "· lane"), its folder, or nothing for your home folder, and the machine. Type to search titles,
projects and folders; `⌃P`, `⌃T` and `⌃G` narrow to projects, threads or panes; `⌥A` adds the archived. `⏎` opens one,
`⌘⏎` opens it beside the thread you're in.

## Threads and panes

A pane is opened *in a thread*, with what it shows (a file, a diff, a web page), and kept with it. A thread can have any
number; switch threads and you switch panes. Email, the vault and Canvas are panes too. Maximize one (`⌘⇧↩`) and the
thread remembers it: come back and it's still maximized.

<figure class="wide">
<img src="interface/thread-and-panes.svg" alt="A thread, two panes in columns beside it">
<figcaption>A thread, a diff pane and a file pane.</figcaption>
</figure>

## Places

Extensions draw **views**, and the layout puts each in a place: where its `default` says, unless you moved it
(right-click it, or Edit layout… in `⌘K`, which opens `~/.superego/layout.json`). The sidebar isn't a place: an
extension adds a button to its head (the `sidebar.heading` slot) or narrows what it lists (Focus mode), but doesn't
draw it.

<figure class="steps">
<img src="interface/place-titlebar.svg" alt="The start of the title bar marked">
<img src="interface/place-header.svg" alt="A chip right of the thread's title marked">
<img src="interface/place-beside.svg" alt="A column right of the thread marked">
<img src="interface/place-pane.svg" alt="A pane, a column of its own beside the thread, marked">
<figcaption>titlebar · header · beside · pane</figcaption>
</figure>

| Place | Is | Example | Whose |
|---|---|---|---|
| `titlebar` | the title bar's start, after back and forward | — | the window's |
| `header` | right of the thread's title | the model chip | the thread's |
| `beside` | a column right of the thread | thread details (`⌘I`) | the thread's |
| `pane` | the thread's pane menu; the view opens as a pane | Changes | the thread's |

The title bar's views are the same whatever thread is shown. A thread's places show views about that thread, and a
profile's views only in that profile's threads.

A **view** is one thing, by its id, that the layout places. A **pane** is opened in a thread, with params, as many as
you like.

## Who may put what where

An extension draws with **code** (a UI half: React components) or **data** (a daemon half's data view: blocks the
window draws, so none of the extension's code runs in the window).

| Who | The title bar | A thread's places (header, beside, pane) |
|---|---|---|
| The app's bundled extensions | yes | yes, in every thread |
| An extension you installed (a profile source's `extensions/<name>/`) | yes | yes, in every thread |
| A profile of yours | no | yes, in its own threads; a data view beside every thread while it's loaded |
| A project's profile | no | yes, in its own threads |

Where an extension lives says how far it reaches; there's no key to set. An installed one is part of the app: the
daemon sets it up at start, and the window installs its UI as the app's. A project's profile (in the repo's
`.superego/profiles`) is part of its project, and nothing it draws reaches outside it. A remote machine's profile UI
still asks before its code runs in your window, and a project's runs only once allowed (`superego profile allow`),
again after its files change.

## On a phone

No title bar. The sidebar is a drawer, the same as on the desktop but a touch bigger, with the thread peeking out
beside it: open it with ☰ or a swipe from the left edge. Commands (⌘) sits at the end of its Settings row. Swipe a
thread's line to pin it, archive it, or for more. All threads is a full-height sheet. A thread's title opens its
**sheet**: what the title bar and the column beside would hold.

<figure class="steps phones">
<img src="interface/phone-drawer.svg" alt="On a phone, the sidebar is a drawer over the thread, the thread peeking out beside it">
<img src="interface/phone-sheet.svg" alt="On a phone, a thread's title opens its sheet">
<figcaption>The drawer · the thread's sheet</figcaption>
</figure>

## Words

| Word | Means |
|---|---|
| **Sidebar** | the window's list of projects, with Superego and Settings at its foot |
| **Project's conversation** | the thread a project's row opens: where you talk to the project |
| **Lane** | a thread a project's conversation started for one piece of work, listed under the project |
| **All threads** | every thread in one list, newest first (`⌘L`) |
| **Place** | a part of the window views go in: `titlebar` (the window's); `header`, `beside`, `pane` (a thread's) |
| **View** | something an extension draws, by id, that the layout places |
| **Layout** | where each view goes: views' defaults, then your changes (`layout.json`) |
| **Pane** | a column beside a thread, opened in it with params |
| **Slot** | a spot inside another part (the sidebar's head, after a thread's title in the sidebar) that extensions add to; the layout doesn't move it |
| **UI half / daemon half** | an extension's code for the window, and for its machine |
| **Notice** | what an extension tells you in a thread without a run (checks failed, a reminder): a card under its name, with buttons, that makes the thread unread and notifies; the agent is told it with its next turn |
| **Data view** | a view drawn from blocks a daemon half sends, with no code in the window |
| **Installed extension** | one of yours that's part of the app, in every thread: a folder of a profile source's `extensions/` |
