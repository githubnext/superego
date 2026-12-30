# Overview

Superego runs agents. A daemon on each machine runs them, so they keep working while the app is closed, and the same
window works in a browser and on a phone. A [profile](../packages/cli/skill/profiles.md) says what an agent is (model,
prompt, tools, extensions, panes): files in `~/.superego/profiles/` or a project's `.superego/profiles/`.

```text
machine    this computer, or one reached over ssh
└─ project  a git repository (with its worktrees) or a folder
   └─ thread  one conversation with an agent, in the folder or a worktree of its own
      └─ pane   a view beside the thread: changes, a file, a web page, a terminal, a profile's own
```

## Threads

- New thread (`⌘N`) starts like the thread shown: same machine, project, profile, model, thinking and worktree choice.
- **`/clear`** (or `/new`) in a thread's composer starts it over: a new thread like it, in the same folder, takes its
  place (and its pin), and it's archived. Words after it (`/clear fix the tests`) and attached files go to the new one.
- **`/compact`** summarizes the conversation so far to free its context; words after it say what the summary should
  keep (`/compact keep the API changes`). Both are in `⌘K` too, as Clear thread and Compact conversation.
  **`/archive`** archives the thread.
- **Fork** a thread at a message you sent: right-click it, or `↑` from an empty message box to reach it, then
  Fork & edit (`e`: a new thread up to just before it, its words in the box to change), Fork from here (`f`), Reuse in
  composer (`r`) or Copy (`c`). The new thread keeps the folder, profile, model and settings; the old one is untouched.
- **Copy ref**, the @ in the title bar (or Copy thread ref in `⌘K`), copies the thread as a mention writes it:
  `@thread:42`, or `@thread:workbox/42` for a thread on another machine.
- **Worktrees.** Tick the New thread checkbox (or `superego -w`) and the thread works in
  `~/.superego/worktrees/<project id>/<slug>` (outside a project, `<repo>`) on branch `superego/<slug>`. Archiving removes a clean worktree and keeps its
  branch.
- **Archived** threads are in All threads with `⌥A`, readable, and take no messages until unarchived.
- **Threads start threads.** An agent can start, read, message and archive threads of its own
  ([thread tools](../packages/cli/skill/thread-tools.md)). A child is nested under its parent and reports back when it
  finishes, fails or waits on a question.
- **Thread links.** `[title](thread:<id>)` in a message links to a thread; `⌘`-click opens it beside.
- **Pane links.** `[the board](pane:lead-board)` in a message opens that pane beside the thread, or brings it forward.

## Projects

- **A project** is a name, an icon and settings over one or more folders: `superego project add` in one makes it,
  and its threads (worktrees included) carry its name and icon. Elsewhere threads work as ever, by folder.
- **A repository can say it's one**, for everyone who checks it out: a committed `.superego/project.json` with an
  `id` (and a name, an icon, settings). What you set yourself wins over it. See
  [Projects](../packages/cli/skill/cli.md#projects).
- **One project on several machines**: its checkouts there join it by that id, or by the same remote, and a rename,
  icon or setting reaches them all ([Machines](machines.md#projects-on-several-machines)).
- **Its settings**: the profile its new threads start with, and what extensions add: right-click it in the sidebar →
  Project settings…. The same menu has Clone to ▸ (a checkout on another machine you reach) and Delete project…
  (from every machine; its folders too, only if you tick it).
- **A project's conversation** is the thread its row in the sidebar opens. Tell it what you want: it splits the work
  into lanes, each a thread in a worktree of its own, lands what's done, and asks you only what only you can decide. Its
  board beside it shows the plan, the lanes at work, what landed and the questions waiting on you. It runs on Lead, one
  of [Superego's own profiles](#profiles); a project can name another (Project settings).

## Profiles

- **Superego's own profiles.** The core is the daemon, the window and the extension API. What ships on top of it, such
  as Lead (it runs your work through lanes, each a thread in a worktree of its own), is profiles built as yours are, with
  nothing the API doesn't offer you. They're read-only and updated with the app; one of yours of the same name that
  `extends: 'app:<name>'` takes its place. See [Superego's own profiles](../packages/cli/skill/profiles.md#superegos-own-profiles).

- **Extensions on request.** A thread's agent starts with the core (files, commands, panes, AGENTS.md…) and a line for
  each other extension it has. It loads one (`load_extension`) when the work calls for it, and keeps its tools and
  instructions for the rest of the thread, so a thread's instructions stay short however many extensions there are.

## Messages

- While the agent works, `⏎` steers it (your message goes in after the current step) and `⌃⏎` queues it for when
  it's done. Each waits over the message box until it goes in, with × to take it back and `e` to edit it.
- Attach, drop or paste files. Images go to the model as images; every file is saved on the thread's machine and named
  to the agent by its path. Hold ⌥ while dropping files or folders to type their paths (on this computer) instead.
- `@` names a thread (found by its title, project, machine or lane) or a file. `$name` sends a
  [skill](#skills-and-agentsmd).
- Files named in a thread (`[[Note]]`, a relative link, `` `src/app.ts` ``) open beside it. `⌘P` opens any file in the
  thread's folder.
- An agent can ask you something (`ask_user`), show a form (`ask_ui`) or draw [blocks](blocks.md). A question waits
  above the message box (through a restart too, except in a Claude Agent or Antigravity thread), and the thread shows as blocked until you answer.
- Images an agent shows (`show_images`) appear in the thread; click to zoom. An image on the web loads only when you
  click it.

## Panes

Panes sit beside the thread, as columns or stacked as tabs (Settings → Workspace → Panes, or `⌘⇧\`). They're kept
with the thread, so every client shows the same ones; the agent opens them too (`pane_open`). Maximize one with its
tab's button, a double click on its title or `⌘⇧↩`; `Esc` restores it. Each thread remembers its own: back on a
thread left maximized, it still is.

Beside its panes the thread keeps its reading width (narrower only when the window is); one pane fills the rest, and
several share it, the row scrolling once they'd be too narrow. Drag the gap after a column to resize it, or the last
pane's edge back to where it fills the rest; a double click on a gap puts it back.

| Pane | From |
|---|---|
| File editor (Markdown in live preview, or source), another thread | built in |
| Changes (git's diff), Browser, Terminal, Processes, file tree, Canvas, a pull request | bundled extensions |

With no pane open, the room beside the thread suggests what the thread has to show (its pull request, a dev server's
page, its changes); Mat beside a thread (Settings → Workspace) turns that off.

Files save as you type. Turn off Auto-save files (Settings → Workspace) to save them with `⌘S`: an unsaved pane
shows a dot on its tab, and closing it asks first.

**Browser.** A web page or an HTML file the agent wrote. A `localhost` page on another machine is forwarded here
([Machines](machines.md#localhost-on-another-machine)). A page beyond this computer and its network that the agent
opened waits for you to press Open page. Pages ask for camera, microphone, notifications and local network as a browser
does, and before opening an app (Zoom, Okta Verify, mail): Open, Always for this site, or Cancel. Settings → App & CLI
→ Site permissions forgets your answers. `⌘⇧C` (Select element) picks an element of the page, as a browser's inspector does, to add to your message.

**Processes.** What a thread runs that lasts longer than a command (a server, a watcher, a long build), started by its
agent (`process_start`) or by an extension for its folder: each with its state, and the selected one's output, live.
They run on through Superego's updates and restarts; the thread is woken with the last lines when a build ends or a
server fails after the turn that started it (one that ends while its agent is still at work is its agent's to read).
Ordinary commands, even slow ones, are the agent's shell's. The chip in the title bar says how they stand. Archiving a thread stops its own, and its folder's with
the last thread there. An agent waits on a job's end (`process_wait`) rather than sleeping and checking; a command it
runs with no timeout stops after 15 minutes.

**Layout.** Where views sit (the title bar, beside the thread, the pane menu, the header) is
`~/.superego/layout.json`: Edit layout… in `⌘K` opens it, and it applies as you save. Or right-click a view to move it.
Views placed nowhere are in the pane menu's More views.
See [How the window is put together](interface.md).

## Focus mode

Focus a few threads, and the sidebar can show only those: Focus in a thread's right-click menu (on a phone, its menu),
or `⌘⌥F` for the one shown. Threads it starts join on their own. The ◎ in the sidebar's heading, or `⌘⇧F`, turns focus
mode on: the threads in focus under their projects, and every thread that needs you (a question, a permission, a
failure), which is never hidden. "Show N more" at the end, the ◎ or `⌘⇧F` again shows everything. What's in focus is
the same in every window; it's the `focus` extension, so Settings → Extensions & MCP can turn it off.

## Superego

Superego's own conversation is the Superego row at the foot of the sidebar (`⌘0`). Its agent is an extension, the
Superego agent, so if you turned it off (Settings → Extensions & MCP on a machine), the row isn't there. It answers
questions about Superego and how this computer has it set up, changes settings and machines itself, and hands other
work (a profile, a skill, code) to a thread it starts in the right project. One such thread per machine; Clear in its
title bar empties it. It runs on the machine's Model, but not on Claude Agent's or Antigravity's: then give it a model of
its own, in Settings → Models & Providers → Superego agent. Once that one is no longer available, it runs on no other
until you pick one. From a shell: `superego do superego-agent.ask --prompt "…"`.

Its page is Home: while the conversation is empty, a briefing of what needs you, pull requests and what runs next,
each row going to its thread; once you're talking, a strip of chips does the same. Give me a briefing asks the agent
for one in words.

## Bundled extensions

Besides the panes above, the app comes with extensions that each do one thing. Turn the optional ones on or off per
machine in Settings → Extensions & MCP (Core, Full, or your own mix).

| Extension | Does |
|---|---|
| Schedules | Wakes a thread or reminds you at a time, every so often or on the calendar ("check CI every 30 minutes", `/schedule in 30m …`) |
| GitHub | A thread's pull requests: their state in the title bar and sidebar, checks and reviews in a pane; the agent hears when a check fails. Uses the machine's `gh` |
| Canvas | A board beside the thread: pages the agent made, as pictures, and images made from prompts (Settings → Models & Providers → Image models). Mark them up and send your notes back |
| MCP servers | Other services' tools for agents ([MCP servers](mcp.md)) |
| Prompt suggestions | What you might send next, after each answer |
| Mermaid | `mermaid` code blocks drawn as diagrams, in threads and Markdown files |
| Claude Agent, Antigravity | Threads on your own Claude Code or Antigravity CLI ([experimental](claude-agent.md)) |

## Settings

Settings (`⌘,`) lists its pages in two groups. **This app**: Appearance ([themes](themes.md), fonts, text size),
Workspace (panes, wrapping, auto-save), Notifications, Shortcuts, and App & CLI (the command line, site permissions).
**Machine**, for the machine picked under it, or All machines: Models & Providers, Agents & Profiles, Extensions & MCP,
and Remote & Access (web access, who's connected, the machine's name, storage). Manage machines… adds and updates
[machines](machines.md). `⌘F` searches every page.

## Skills and AGENTS.md

- **Skills** are the folders in `~/.agents/skills` on the thread's machine, and in `.agents/skills` from the thread's
  folder up to the project's top, each with a `SKILL.md`. Of two with one name, the nearest to the thread's folder wins,
  and a project's wins over the machine's. The agent sees each one's name and description and reads it when it fits.
  `$name` in a message sends it along; `disable-model-invocation: true` in its front matter makes it `$name`-only.
- **AGENTS.md**: `~/.agents/AGENTS.md`, and every `AGENTS.md` from the project's top down to the thread's folder, are
  standing instructions.

A project's skill or `AGENTS.md` that another user on the machine could have written is skipped.

Turn either off for a profile (`without: ['skills', 'agents-md']`) or a machine (Settings → Extensions & MCP).

## Keys

| Keys | |
|---|---|
| `⌘1`–`⌘9` | Open the projects in the sidebar's order |
| `⌘0` | Superego |
| `⌘L` | All threads, newest first (`⌃P`, `⌃T`, `⌃G`: projects, threads or panes; `⌥A`: the archived too) |
| `⌘K` | Commands |
| `⌘N` | New thread: `⌃1`–`⌃7` go to its project, machine, folder, prompt, profile, model and thinking; type over the projects or machines to narrow them; `⌘⏎` starts it |
| `⌘⇧N` | New window |
| `⌘P` | Open a file in the thread's folder |
| `⌘⇧P` | Open a pane |
| `⌘⇧I` | Inspect views: outline every view, slot and pane; click one to paste its identifier into the message |
| `⌘U` | Unread threads: what needs you, then what failed, then what finished |
| `⌘.` | Next unread thread |
| `⌘⌥F` | Focus or unfocus the thread shown |
| `⌘⇧F` | Focus mode: the sidebar shows only the threads in focus, and what needs you |
| `⌘⇧[` `⌘⇧]` | Previous / next thread in the sidebar |
| `⌘[` `⌘]` | Back / forward through the threads this window has shown |
| `⌃Tab` `⌃⇧Tab` | The thread and its panes, in turn |
| `⌘⌥←` `⌘⌥→` | Focus the region beside: the sidebar, the thread, each pane |
| `⌘⌥⇧←` `⌘⌥⇧→` | Move the focused pane left / right |
| `⌘⇧\` | Panes side by side or stacked |
| `⌘⇧↩` | Maximize the focused column, or restore it |
| `⌃I` | Focus the message box (`Esc` leaves it, to read and scroll) |
| `⌃T` | Focus the sidebar's list, on the selected row (`↑` `↓` move, `⏎` opens, `←` `→` fold; `⌃T` or `Esc` back to the message box) |
| `⌃D` `⌃U` | Scroll half a page down / up |
| `⌃O` | The links in the thread |
| `⌘I` | Thread details |
| `⌘/` | Collapse or expand the sidebar |
| `⌘⇧E` | Archive the thread |
| `⌘⇧D` | Changes |
| `⌘⇧T` | The file tree |
| `⌘⌥N` | A new file, in the folder pane with the focus |
| `⌘T` | A new Browser pane |
| `` ⌃` `` | A terminal beside the thread |
| `⌘W` | Close the focused pane |
| `⌘⇧W` | Close the window (Superego keeps running) |
| `⌘,` | Settings |

Hold `⌘` (Ctrl on Linux and Windows) for half a second to see each control's shortcut at its corner; Show shortcuts on
controls (`⌘K`) keeps them up.

Every key runs an action: change them in Settings → Shortcuts, find them in `⌘K`, run one from a shell with
`superego do <id>`.
