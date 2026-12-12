// The UI half of an extension, as its author writes it: `<pkg>/ui`, listed in the app's renderer entry. It declares
// views (which the layout puts in the shell's places: see shared/layout.ts), fills named slots where behaviour decides
// the place, draws tool calls and entries in the transcript, adds pane kinds, custom settings components and actions
// (with keys), and completions and what's drawn with a sent message to the composer. It hears what happens in the
// window (a thread's status changing, the thread shown changing, the window's focus) through `on`.
// Components reach everything else (machines, threads, selection, live values, calls) through the hooks this package
// exports. What the window does with it all: registry.tsx (who registered what), lookups.ts (what a thread sees of it)
// and placement.tsx (where views are drawn).
import type { AnchorHTMLAttributes, ComponentType, ReactNode } from 'react'
import type { AppConfig, Block, CardTone, DeclaredSection, ExtensionAbout, Json, Pane, Project as ProjectInfo, ProviderRejection, Reply, SectionInfo, Status, ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Selection, ThreadDraft } from './state.tsx'
import type { SetupFound } from './Setup.tsx'
import type { Dispatch, WindowAction } from './actions.tsx'
import type { Store } from './local-state.ts'
import type { Place, Placement } from '../shared/layout.ts'
import type { CompletionProvider, CompletionWord, ComposerCommand, ComposerWhere, MentionSource, SentWith } from './composer.ts'
import type { ImageItem } from './images.tsx'
import type { Theme } from '@superegotools/ui/themes'

/**
 * Where an extension can put UI by itself: places whose occupant behaviour decides, so the layout doesn't move them (a
 * question card sits on the composer it asks for).
 */
export type BehaviourSlot =
  /** Among the chips that say where a thread works, after the title's: a branch, say. Draw a `header__chip`. */
  | 'header.chips'
  /**
   * After a thread's title in the sidebar's list: a small mark of something about it (its own branch, say). Draw a
   * `thread-badge`, an icon (about 12px) with a `title` for its tooltip; or nothing, as for most threads.
   */
  | 'thread.badge'
  /**
   * In a thread's row menu (a right-click on its row in the sidebar) and, on a phone, its sheet's actions: draw
   * `ThreadMenuItem`s, which take the shape of either.
   */
  | 'thread.menu'
  /** In the sidebar's head, before its ⌕, ··· and +: small buttons (an `IconButton`). The phone's drawer has it too. */
  | 'sidebar.heading'
  /** Above the composer: things waiting on the user, suggestions. */
  | 'composer.above'
  /**
   * (API ^5.55) Under the composer of a thread not started yet (a draft, `useShell().draftThread`): what it might open
   * with. `useComposer()` there is the draft's: `send` starts the thread with it, `fill` puts it in the box. Its
   * `draft` (API ^5.57): as it's to start, with the profile, model and thinking picked beside Attach.
   */
  | 'draft.below'
  /**
   * (API ^5.35) At the head of a thread's transcript, scrolling with it: what leads into the conversation (the Superego agent's Home).
   * `empty`: whether the conversation has nothing in it yet (undefined while it loads). Draw nothing for most threads.
   */
  | 'thread.lead'
  /** In a thread's details (⌘I), after what the core says of it: what an extension knows of the thread. Draw a `<h5>` and a `<dl>`, or nothing. */
  | 'details.section'
  /** Beside a file being edited: a file tree, an outline. `open` shows another file there (`beside`: in a pane of its own). */
  | 'editor.side'
  /** In a file editor's header (in a pane, its tab): small buttons. */
  | 'editor.bar'
  /** Always there, over everything: an extension's own dialogs (a quick open), drawn while it wants them. */
  | 'overlay'
  /**
   * (API ^5.35) On Home (Superego's page): what's worth a look now (threads that need you, pull requests to merge, what runs
   * next). Draw a `HomeSection` of `HomeRow`s from what the window watches already (threads, their facts, a live
   * value), or nothing when there's nothing to show. In Home's strip, the section is a chip its rows open from.
   */
  | 'home.section'
  /**
   * (API ^5.82) On a project's page, under its pins: a part of the page, as the core's Threads is (its order 50; one
   * that goes above it, under 50). Draw a `ProjectSection` from what the window watches already, or nothing when
   * there's nothing to show.
   */
  | 'project.section'
  /**
   * (API ^5.82) On a project's page, among what its header says of it after its folder: a few words each (its branch,
   * worktrees left uncommitted). Draw a `ProjectFact`, or nothing.
   */
  | 'project.facts'
  /**
   * On first-run setup, among what was found on the machine: a `SetupRow` for what yours offers to run models with,
   * and `use` once it's ready (`{ label, detail, model }`: your kind of agent's model, made the machine's default).
   */
  | 'onboarding'
  /**
   * On first-run setup, after the model, for the machine it's setting up: a short word on what yours offers, and a way
   * to it (the Superego agent's: what to ask it for, and where it is).
   */
  | 'welcome'

/** What a slot beside a file editor gets: the file, and a way to show another. */
export type EditorSlotProps = { machine: MachineEntry; thread: ThreadInfo; path: string; open(path: string, options?: { beside?: boolean }): void }

/**
 * What a project page's slots are drawn with: the project, as the first of its machines the window reaches has it (else
 * as last heard), its pins the newest any machine has; and the machines with a folder of it, this computer first (a
 * machine not reached now among them: its `state` says).
 */
export type ProjectSlotProps = { project: ProjectInfo; machines: MachineEntry[] }

/** What each slot's component is drawn with, by slot. */
export type SlotProps = {
  'header.chips': { machine: MachineEntry; thread: ThreadInfo }
  'thread.badge': { machine: MachineEntry; thread: ThreadInfo }
  'thread.menu': { machine: MachineEntry; thread: ThreadInfo }
  'sidebar.heading': Record<string, never>
  'composer.above': { machine: MachineEntry; thread: ThreadInfo }
  'draft.below': { machine: MachineEntry; draft: ThreadDraft }
  'thread.lead': { machine: MachineEntry; thread: ThreadInfo; empty: boolean | undefined }
  'details.section': { machine: MachineEntry; thread: ThreadInfo }
  'editor.side': EditorSlotProps
  'editor.bar': EditorSlotProps
  'overlay': Record<string, never>
  'home.section': { machines: MachineEntry[] }
  'project.section': ProjectSlotProps
  'project.facts': ProjectSlotProps
  'onboarding': { machine: MachineEntry; use(found: SetupFound): void }
  'welcome': { machine: MachineEntry }
}

/** What a view needs to be drawn: nothing but the window, or a thread. */
export type ViewContext = 'window' | 'thread'

/** What a view is drawn with: the place it's in, and for a thread view the thread (in a pane, the pane's). */
export type ViewProps<C extends ViewContext = ViewContext> = C extends 'thread'
  ? { place: Place; machine: MachineEntry; thread: ThreadInfo }
  : { place: Place; /** An installed extension's view: the machine it's installed on. */ machine?: MachineEntry }

/**
 * A view: UI an extension offers, which the layout puts in places. `fits` says which places it can be
 * drawn in; `default` where it goes unless the user's layout says otherwise (none: offered, not placed).
 */
export type View<C extends ViewContext = ViewContext> = {
  title: string
  icon?: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
  /** `thread`: drawn only where there's a thread (beside, pane, header). */
  context: C
  /**
   * The places it can be drawn in. A `thread` view that fits `pane` is a pane kind too, of its id. The sidebar is the
   * core's, not a place: a view that fits only places there aren't (`sidebar`, `rail`, `drawer`, gone in 5.73) is refused.
   */
  fits: Place[]
  default?: Placement
  /** On a phone or narrow window, where it goes by default instead (unset: as wide). */
  narrow?: Placement
  /** Order among the views in a place (100 when unset; then as registered); the user's layout comes first. */
  order?: number
  component: ComponentType<ViewProps<C>>
  /**
   * In the `header`: what its row in the title bar's ··· menu says, after its icon, when the bar has no room for it: its
   * name and state, "Model: claude-opus-5-5". Choosing the row clicks the view as drawn (its menu or popover opens from
   * the ···). Unset: its title, and the text it shows.
   */
  menuItem?: ComponentType<ViewProps<C>>
}

/** What a pane is drawn with: where it is, and its own params. */
export type PaneProps = { machine: MachineEntry; thread: ThreadInfo; pane: Pane }

/** A kind of pane. `title` names its tab when the pane wasn't given one: fixed, or from the pane (its params, say). */
export type PaneKind = {
  title: string | ((pane: Pane) => string | undefined)
  component: ComponentType<PaneProps>
  /** Its glyph on the pane's tab in the strip. */
  icon?: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
  /** Its title is a file's name (always, or for the panes it says): the strip shows it as one (cut from the start, in the mono face). */
  file?: boolean | ((pane: Pane) => boolean)
  /** Offered in the thread's pane menu: it shows something without being given params. */
  menu?: boolean
  /** Files it shows, given `{ path }`: a file opened from the thread opens in the first kind that takes it. */
  opens?: (path: string) => boolean
  /** It shows any file, given `{ path }`: a file no other kind `opens` opens in it (the core's editor). */
  fallback?: boolean
  /** It shows folders, given `{ path }` (in the thread's folder; `''` for the folder itself): a folder a thread names opens in it. */
  folders?: boolean
  /** It shows web pages, given `{ url }`: a web link a thread names opens in it, when asked to open beside. */
  urls?: boolean
  /**
   * (API ^5.29) How wide its panes start, in px: a width (`900`), or one worked out from the room the row has for
   * columns (`(room) => Math.min(900, room * 0.6)`; the room is the row beside the sidebar, less the handles of two
   * columns and the room past them: the thread and a pane at half each fill it). Unset: half the room, no wider than 760, no narrower than 640
   * where there's that. Never under 380 either way; a pane dragged keeps its own.
   */
  defaultWidth?: number | ((room: number) => number)
  /**
   * Pointed at in the pane picker (opened without params): fetch what it will show (`preloadMethod`), so it opens with
   * it. (API ^5.34)
   */
  preload?: (where: { machine: MachineEntry; thread: ThreadInfo }) => void
  /**
   * (API ^5.75) Opened beside a project's conversation as its row opens it, unless it's open already (Lead's board): a
   * profile's kind in its own threads, an app extension's in every thread that has it.
   */
  conversation?: boolean
}

/**
 * A field of the New thread dialog: what it asks, on the machine and in the folder picked. Its value goes to
 * `thread.start` as `options[<extension>]`, for the extension's `starting` hook; undefined sends nothing.
 */
export type NewThreadFieldProps = { machine: MachineEntry; cwd: string; value: Json | undefined; onChange(value: Json | undefined): void }

/** A field of the New thread dialog (`newThreadField`): what draws it, and its value for a thread started beside another. */
export type NewThreadField = {
  component: ComponentType<NewThreadFieldProps>
  /** Its value for a thread started beside `thread` (like it, ⌘N): undefined, none. */
  from?(thread: ThreadInfo): Json | undefined
}

/**
 * A tool call in the transcript. `result` is there once it finished: its text (the output's, then what went wrong, as
 * the user reads it: without the harness's `<harness>[error] …</harness>` the model is shown it in), the harness's
 * other notes on it apart (`notes`: "Showing lines 1-2000 of 5000…", info or a warning), and the images the model was
 * shown: not their pixels, but where they are in the transcript (`entry`), their type and size, for the window to read
 * as they're shown (`image.read` on the machine, as a thumbnail or whole). `live` while it runs.
 */
export type ToolCallProps = {
  machine: MachineEntry
  thread: ThreadInfo
  call: { id: string; name: string; arguments: Record<string, unknown> }
  result?: { text: string; isError: boolean; details?: unknown; notes?: ToolNote[]; images?: ImageItem[] }
  /** `sleeping` or `waiting`: the call is parked, waiting on something outside it (a time, a signal, other tasks). */
  live?: { status: 'pending' | 'running' | 'sleeping' | 'waiting' | 'done'; output?: string; details?: unknown }
}

/**
 * (API ^5.24) Calls drawn together (`tool(name, view, { fold: false, group })`): once a run shows more than `after`
 * calls whose tools name the same `component`, they're drawn by it, at the first one's place, instead of one by one (a
 * filmstrip of a run's browser steps). Fewer, each is drawn by its tool's own view.
 */
export type ToolGroup = { after: number; component: ComponentType<ToolGroupProps> }
/** What a group of calls is drawn with: each call as its tool's view would get it, in order. */
export type ToolGroupProps = { machine: MachineEntry; thread: ThreadInfo; calls: ToolCallProps[] }

/** What the harness said of a tool call besides its output and errors (it was cut short, say). */
export type ToolNote = { severity: 'info' | 'warn'; message: string }

/** How a tool call stands: not started, running, finished, or failed. */
export type ToolState = 'idle' | 'working' | 'done' | 'error'

/** A tool call as a row's parts see it: the call, and how it stands. */
export type ToolRowCall = ToolCallProps & { state: ToolState }

/**
 * How calls to a tool look, described rather than drawn: the core draws the row (a chevron, the icon, the verb, the
 * subject, its meta) and what it opens to. Each part left out, or returning `undefined`, is the core's default; `null`
 * from `subject` or `body` is nothing.
 */
export type ToolRow = {
  /** Its glyph (a wrench when unset); a spinner replaces it while it runs. */
  icon?: ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>
  /** Done, working, failed: "Read", "Reading", "Read failed". Unset: the tool's name, and "<name> failed". */
  verbs?: [done: string, working: string, failed: string]
  /** This call's verb instead of `verbs`' (one cut off by a restart, say); `undefined`, `verbs`'. */
  verb?: (call: ToolRowCall) => ReactNode
  /** What it acted on, after the verb. Text shows in the mono face (a path, a command); a node as itself (a thread; `row__arg` cuts it to the row as text is). Default: its `command`, `path` or `pattern`, else its arguments. */
  subject?: (call: ToolRowCall) => ReactNode
  /** Lines it added and removed: shown in the row, and summed in its run's line and its turn's. */
  stat?: (call: ToolRowCall) => { added: number; removed: number } | undefined
  /** A little more at the row's end: "12 lines". The row is one line: it's cut first when narrow (put what's longer in `body`). */
  meta?: (call: ToolRowCall) => ReactNode
  /** What the row opens to. Default: its output (cut to a dozen lines, or the error it ended with). */
  body?: (call: ToolRowCall) => ReactNode
  /**
   * (API ^5.71) What a call that went well did, for the line a stretch of routine turns folds to ("Landed Docs, Icons"):
   * the verb calls of this tool share, and what each did it to (a name, a link). Nothing from `what`: not one to name.
   */
  done?: { verb: string; what: (call: ToolRowCall) => ReactNode }
  /** Said of `count` calls in a run's line ("Read 2 files and ran a command"): "read 2 files". Default: "used <name>". */
  phrase?: (count: number) => string
  /** The file a call was about: a run whose weightiest kind is one such call names it ("Edited src/a.ts", its done verb). */
  file?: (args: Record<string, unknown>) => string | undefined
  /** Which kind a run's line leads with, and whose icon it shows: the heaviest (edits 4, writes 3, commands 2, reads 1; 0 when unset). */
  weight?: number
}

/**
 * Where a link is: the thread it's in (on its machine), and what that place can open. In a thread's messages and a file
 * shown beside one; elsewhere (a settings page, say) nothing but `{}`.
 */
export type LinkWhere = {
  machine?: string
  thread?: ThreadInfo
  /**
   * Open a file or folder by the name the text gives it (from the thread's folder, or beside the file it's in); resolves
   * to why it couldn't. A link's name is looked up as Obsidian's are, by name too; `exact`, only as the path it is.
   */
  openFile?(name: string, options?: { exact?: boolean }): Promise<string | undefined>
  /**
   * What a path names here, exactly as given (beside the file it's in first), as known now: a file or folder, null for
   * nothing, undefined while that's being found out (the place is drawn again once it is).
   */
  file?(name: string): { path: string; folder?: boolean; line?: number } | null | undefined
  /** Open a web page in a pane beside the thread; there only where some pane kind shows web pages. */
  openUrl?(url: string): void
  /**
   * (API ^5.76) Open a pane of `kind` beside the thread, one that shows something without params (`PaneKind.menu`), or bring it
   * forward where it's open; resolves to why it couldn't (no such kind here, or one that needs params).
   */
  openPane?(kind: string): Promise<string | undefined>
}

/** A link's attributes besides where it goes, what it says and its title. */
export type LinkAttributes = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'children' | 'title'>

/** A link a handler draws: where it goes, what it says (inline code, for `code`), and a way to follow it. */
export type LinkProps = {
  href: string
  children: ReactNode
  /** It's inline code that reads as something (a path), not a Markdown link. */
  code: boolean
  /** The link's own title, if it gave one. */
  title?: string
  /** Its other attributes, as the HTML gave them (`class`, `id`, `aria-*`): for a drawing of it as a link to keep. */
  attributes?: LinkAttributes
  where: LinkWhere
  /** Follow it, as a click does (`beside`: ⌘-click); resolves to why it couldn't, if it couldn't. */
  open(beside: boolean): Promise<string | undefined>
}

/**
 * Links of a kind, claimed: what they look like in Markdown and what following one does (a click, or ⌃O's list).
 * `[[Note#Heading|alias]]` comes as `wikilink:Note#Heading` (each part URI-encoded; `parseWikilink` takes it apart), its
 * alias as its text. Asked in turn: a thread's profile's, then the app's extensions', then the core's (files, web pages).
 */
export type LinkHandler = {
  /**
   * Which: a scheme (`'thread:'`), a pattern of the href, or a test that sees inline code too (`kind: 'code'`, its text
   * as `href`) and where the link is.
   */
  match: string | RegExp | ((href: string, kind: 'link' | 'code', where: LinkWhere) => boolean)
  /**
   * The scheme its links are of (`'thread'`), when `match` is a pattern or a test: HTML files keep links of the schemes
   * handlers claim, and drop others they don't know. A `match` of `'scheme:'` says it already.
   */
  scheme?: string
  /** Following one: resolves to why it couldn't, if it couldn't. `beside`: ⌘-click, or ⌘⏎ in the list. */
  open(href: string, how: LinkWhere & { beside: boolean; kind: 'link' | 'code' }): void | string | undefined | Promise<string | void | undefined>
  /** How it's drawn. Default: a link that follows it, struck through with why when it couldn't. */
  render?: ComponentType<LinkProps>
  /** Where it goes, in a line (⌃O's list). Default: the href. */
  target?(href: string, kind: 'link' | 'code'): string
}

/** An entry of a kind an extension writes (`kind` is its own, like `git.commit`). */
export type EntryProps = { machine: MachineEntry; thread: ThreadInfo; entry: { id: number; kind: string; data?: unknown } }

/**
 * A fenced code block an extension draws (`codeBlock`), in a message or a rendered Markdown file: its language and
 * source, and how it's set.
 */
export type CodeBlockProps = {
  /** The fenced block's language tag, lowercased (e.g. 'mermaid'). */
  language: string
  /** The raw source inside the fence (without trailing newline). */
  code: string
  /** True when drawn inside a compact Markdown block (e.g. folded summary or preview). */
  compact: boolean
  /** True while the enclosing assistant message is actively streaming. */
  streaming: boolean
}

/** What a settings section's own component gets (`settings`): whose settings (`APP`, or a machine's id), and the section. */
export type SettingsComponentProps = { target: string; section: SectionInfo }

/** A block of what the agent wrote: thinking, text, or a tool call (`id`, `name`, `arguments`). */
export type WorkBlock = { type: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: unknown }

/**
 * A run of work in the transcript: what the agent did between your message and its answer. `active` while the run
 * goes on (it's the transcript's last and the agent is working); `answered` once the agent answered after it (not
 * stopped, failed or steered); `result` is a tool call's, once it has one.
 */
export type WorkRun = {
  blocks: WorkBlock[]; active: boolean; answered?: boolean; result(callId: string): { text: string; isError: boolean } | undefined
  /** Whether a tool's calls show unfolded, for the user (a question, a form), wherever they are: not folded into a part. */
  shown?(tool: string): boolean
}

/** How a titled part of a run went: still going, done, failed, unsure (plans changed, no proof), or cut off. */
export type WorkStatus = 'running' | 'success' | 'failure' | 'inconclusive' | 'interrupted'

/**
 * A part of a run. Untitled, it shows as the core shows any run (a line saying what was done); titled, as that title,
 * how it went and its outcome, its blocks folded under it. Blocks left out of every part don't show.
 */
export type WorkPart = { blocks: WorkBlock[]; title?: string; status?: WorkStatus; outcome?: string }

/**
 * A narrowing of the sidebar's projects' threads (`superego.sidebarFilter`): the threads it lets through, of those it
 * applies to (its extension's, as with everything it draws: not those that go without it). Every walk of the sidebar
 * follows it: ⌘⇧[ and ⌘⇧], ⌃T. The selected thread always shows; a project's conversation always heads its row. While
 * one narrows the sidebar, the Pinned section is left out.
 */
export type SidebarFilter = {
  /** Whether `thread`'s row shows. */
  shows(thread: ThreadInfo, machine: string): boolean
  /** What the sidebar's heading says meanwhile (`Focus`); unset, its own. */
  title?: string
  /**
   * Drawn at the list's end: what it hides (`hidden`, how many threads) and how many show (`shown`). Unset, the core's
   * quiet line, "N hidden", while it hides any.
   */
  footer?: ComponentType<{ hidden: number; shown: number }>
}

/**
 * (API ^5.28) A pane worth opening beside a thread that has none open (`superego.paneSuggestion`): what the thread has
 * of its own to show (its pull request, a dev server's page, its changes). The empty room beside the thread (the mat)
 * leads with the first one by `order`, and names the rest in a quiet row with the pane menu's other kinds. Pressed, it
 * opens `kind` with `params`, as `pane.open` does. One of a kind the thread can't open isn't offered.
 */
export type PaneSuggestion = {
  kind: string
  params?: Record<string, Json>
  /** What it's called: `#142`, `Browser`, `Changes`. */
  title: string
  /**
   * A few words more, under the title when it leads: `localhost:5173`, `3 files +25 −5`. Taken again only once what it
   * draws changes (its text, and its elements' types and plain props): an element's object or callback props are kept
   * as first given, so give it what it shows as plain values.
   */
  detail?: ReactNode
  /** Its glyph; unset, its kind's. */
  icon?: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
}

/**
 * (API ^5.30) Something a thread waits on the user for (`superego.asks`): a question, or a permission asked for. The
 * window draws every extension's in full at the end of the thread's transcript, oldest first, "2 of 3" when more wait;
 * above the composer, one line says which the composer answers (the oldest) and takes you to it. Meanwhile what's
 * typed there answers it (`reply`), ⌃1–⌃9 pick its options, and from an empty composer ↑/↓ move a highlight through
 * them (shown on its card) that ⏎ picks. Any can be answered by a click, in a window or on a phone. A failed answer
 * (`pick` or `reply.send` rejecting) is said on its card and the line. Answered, it's gone from `useAsks`: what stays in
 * the transcript is the extension's to draw (a tool call's row, with `Question`), if anything.
 *
 * (API ^5.69) One that's `aside` doesn't hold the composer; and one answered from elsewhere (another thread's board, by
 * `useThreadAsks`) is told where (`AnsweredFrom`), for the thread to say so once it's answered.
 */
export type Ask = {
  /** Its id, unique among the thread's asks: its card's `data-ask`. */
  id: string
  /** When it was asked (ms since the epoch): every extension's asks stand in this order, oldest first. */
  at: number
  /** A question (the default) or a permission asked for: the word and glyph its card leads with. */
  kind?: 'question' | 'permission'
  /**
   * (API ^5.69) Beside the conversation rather than holding it: something the thread asks the user while it goes on (a
   * lead's decision on its board). Drawn with the others, its card answered by its options, but the composer stays the
   * thread's: what's typed there is a message, not its answer, and the line above the composer passes it by.
   */
  aside?: boolean
  /** What leads up to it, above the question: Markdown (a string), or drawn (a plan). */
  context?: ReactNode
  /**
   * The question itself, in bold over the options: Markdown (a string), or drawn (`<>{title}</>` for words that aren't
   * Markdown: a command). The line above the composer says a string too, as plain words.
   */
  question?: ReactNode
  /** Under the question, what it's about in full: a command, the files, an address, a form (`Blocks`). Drawn. */
  detail?: ReactNode
  /** What the line above the composer says, in plain words: unset, the question's first line (a string's). */
  line?: string
  /** The answers offered, a button each (⌃1–⌃9 in order). */
  options?: readonly AskOption[]
  /**
   * The option ↑ from an empty composer lands on: the safe answer (an approval's Allow, once). Unset: the last one ↑/↓
   * reach, nearest the box.
   */
  safe?: number
  /**
   * Answer with `options[index]`: picked on its card, by ⌃1–⌃9 or ↑/↓ ⏎; `from`, where, when that's elsewhere (API
   * ^5.69). Rejects with why it couldn't.
   */
  pick?(index: number, from?: AnsweredFrom): Promise<unknown>
  /**
   * An answer in words: what's typed in the composer while it's the one the composer answers, with this placeholder
   * ("Or answer in your own words…", "Or tell the agent what to do instead…"). Rejects with why it couldn't (what's
   * typed stays).
   */
  reply: { placeholder: string; send(text: string, from?: AnsweredFrom): Promise<unknown> }
}

/**
 * (API ^5.69) Where an ask was answered, when that wasn't in its own thread (its card, the composer): `where` finishes
 * "Answered …", in Markdown, with a link back where there's one ("on [the board](thread:<id>)"). Its owner keeps it with
 * the answer, so the thread shows where it was answered ("Answered on the board: Hold").
 */
export type AnsweredFrom = { where: string }

/**
 * An answer an ask offers. `deliberate`: one to pick on purpose only (Always allow …), by its ⌃ key or a click: ↑/↓
 * from the composer pass it by.
 */
export type AskOption = { label: string; description?: string; deliberate?: boolean }

/**
 * (API ^5.82) Something an extension puts before the user about a thread (`superego.cards`): a question, a proof of
 * work, an artifact, a thread stalled. Its face is data (`Block[]`), so History, a phone and other machines draw it as
 * it was. Its lifecycle is the core's, kept by the daemon of the thread's machine: put off for Later (back once its
 * `version` changes, or at a time), ended (Done, Dismiss, or answered) and kept in History. Only an action that `ends`,
 * or answering one that `waits` (an option picked, words replied), ends it; drawing or opening it never does. One that
 * `waits` is drawn at its thread's end with the asks, oldest first, the composer answering the oldest as it does them.
 */
export type Card = {
  /** Stable across its versions: what Later and Done are kept by (with its thread and extension). */
  key: string
  /** Changes whenever what it shows does: a card put off comes back at a new one; one ended shows again at one. */
  version: string
  /** When it was made (ms since the epoch): cards and asks stand in this order, oldest first. */
  at: number
  /** The word it leads with: `Question`, `Proof`, `Artifact`, `Stalled`. */
  kind: string
  tone?: CardTone
  /** What it's about, in a line: the question, say. */
  title: string
  /** What it shows: blocks (markdown, code, images, a table, a form). Its buttons run the extension's own actions. */
  face: Block[]
  /**
   * (API ^5.82) Its face is an agent's form instead (ask_ui's blocks, as the agent gave them): checked and drawn as an
   * agent's, what's pressed or submitted there answers it with `send` (ending it, answered with the reply); `submit`,
   * its submit button's label.
   */
  form?: { submit?: string; send(reply: Reply, from?: AnsweredFrom): Promise<unknown> }
  /** A question's answers, a button each (⌃1–⌃9 in order), as an ask's (`AskOption`). */
  options?: readonly AskOption[]
  /** The option ↑ from an empty composer lands on, as an ask's. */
  safe?: number
  /** Beside the conversation, as an ask's: its card answers it, the composer stays the thread's. */
  aside?: boolean
  /** It waits on the user: drawn at its thread's end and answered by the composer; a deck's "Needs you". */
  waits?: boolean
  /** What can be done about it, a button each. One that `ends` ends the card once its `run` resolves (as Done). */
  actions?: readonly CardAction[]
  /** Answer with `options[index]` (`from`, where, when elsewhere): ends the card, answered. Rejects with why it couldn't. */
  pick?(index: number, from?: AnsweredFrom): Promise<unknown>
  /**
   * An answer in words: the composer's, for one that `waits` (ending it, answered); on a deck, a reply that leaves
   * it be. Rejects with why it couldn't (what's typed stays).
   */
  reply?: { placeholder: string; send(text: string, from?: AnsweredFrom): Promise<unknown> }
}

/** (API ^5.82) What a card offers to do: a button. `ends`: the card ends once `run` resolves. */
export type CardAction = { id: string; label: string; primary?: boolean; ends?: boolean; run(): Promise<unknown> }

/** What the window tells extensions as it happens (`superego.on`). */
export type WindowEvents = {
  /**
   * A thread's status changed: it was `before`, it's `thread.status` now. `before` is undefined the first time the
   * window sees the thread (as it loads, or a new one). Not for threads that go without the extension listening.
   */
  'thread.status': { machine: string; thread: ThreadInfo; before: Status['state'] | undefined }
  /** The thread shown changed; `selection` undefined when none is. */
  'select': { selection: Selection | undefined; before: Selection | undefined }
  /** The window got or lost the keyboard focus. */
  'focus': { focused: boolean }
  /** The window was shown or hidden: another tab in front, minimised, the screen locked. */
  'visibility': { visible: boolean }
  /**
   * A machine's provider rejected its credentials: once as it happens (not for one rejected before the window
   * opened), however many threads it stops. `rejection.threads` are those waiting so far.
   */
  'auth.rejected': { machine: string; rejection: ProviderRejection }
  /**
   * (API ^5.48) A project new to the window: made on one of its machines (New project, the command line, an agent) or
   * found by its repository's project file, after the window first heard that machine's projects. One only kept in
   * step from another of its machines isn't new. `first`: the first project the window's machines ever had, once
   * for the app (every window remembers it), not again if the user removes them all and makes another.
   */
  'project.created': { machine: string; project: ProjectInfo; first: boolean }
  /**
   * (API ^5.54) The user made a project in this window's New project dialog, on `machine`; `joined`: they added the
   * folder to a project of the same repository instead (another machine's, or one there already). In this window only.
   */
  'project.made': { machine: string; project: ProjectInfo; joined: boolean }
}
/** A thing that happens in the window, to hear with `on`: see `WindowEvents`. */
export type WindowEvent = keyof WindowEvents

/** The window as it is now, for listeners: whether it has the focus and shows, and the thread it shows. */
export type WindowState = {
  focused: boolean
  visible: boolean
  selection: Selection | undefined
  /** The thread shown, as the window has it (archived and the Superego agent's too). */
  thread: ThreadInfo | undefined
  /** The machines the window reaches, connected or not. */
  machines: readonly MachineEntry[]
  /** Each machine's threads in use (by machine id), as the sidebar lists them. */
  threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>
  /**
   * (API ^5.79) Each connected machine's projects (by machine id; undefined: not heard yet), each naming its
   * conversation there (`Project.conversations`, by daemon id: `MachineEntry.machine.id`).
   */
  projects: Readonly<Record<string, readonly ProjectInfo[] | undefined>>
}

/** What a UI half's `setup` gets (`superego`): ways to add to the window, for as long as the extension is set up. */
export type UiApi = {
  /** The app this window belongs to: its name and id. */
  app: AppConfig
  /**
   * Aborted when this extension is torn down (a profile's UI reloaded or revoked, the window closing), before what it
   * registered goes: for its own timers, listeners and fetches (`fetch(url, { signal })`, `addEventListener(…, { signal })`).
   */
  signal: AbortSignal
  /**
   * A view, `<extension>.<name>`: UI that the layout puts in the places it fits (beside the thread, the pane menu, the
   * title bar, the thread's header), by default where `default` says. The user's layout (`app.layout`) can move or hide
   * it. A profile's views fit only the places that show a thread, and only its own threads; an installed extension's
   * go in any place, as an app extension's do.
   */
  view<C extends ViewContext>(id: string, view: View<C>): void
  /**
   * Narrow the sidebar's projects' threads: `useFilter`, a hook drawn for as long as the extension is set up (it may use any other),
   * returns the narrowing in force now (`SidebarFilter`), or undefined while there's none. With several, a row shows
   * only if each lets it through.
   */
  sidebarFilter(useFilter: () => SidebarFilter | undefined): void
  /**
   * (API ^5.28) Suggest a pane for a thread with none open (`PaneSuggestion`): `useSuggestion`, a hook drawn for the
   * thread only while the empty room beside it shows (it may use any other: `useValue`, `useMethod`), returns the
   * suggestion now, or undefined while it has none. The lowest `order` leads (100 unless given; the bundled ones: a
   * pull request 10, a dev server 20, the changes 30). A profile's suggests for its own threads.
   */
  paneSuggestion(useSuggestion: (props: { machine: MachineEntry; thread: ThreadInfo }) => PaneSuggestion | undefined, options?: { order?: number }): void
  /**
   * (API ^5.30) Ask the user in a thread (`Ask`): `useAsks`, a hook drawn for each thread shown (it may use any other:
   * `useValue`, `useDispatch`), returns what this extension waits on the user for there now, or nothing. The window
   * draws them at the transcript's end with every other extension's, by when they were asked, and the composer answers
   * the oldest. A profile's asks in its own threads.
   */
  asks(useAsks: (props: { machine: MachineEntry; thread: ThreadInfo }) => readonly Ask[] | undefined): void
  /**
   * (API ^5.82) Put cards before the user about a thread (`Card`): `useCards`, a hook drawn for each thread whose
   * cards are wanted (the thread shown, a project's deck: it may use any other), returns this extension's cards there
   * now, or none. The core keeps what's done with them (Later, Done, History); one that `waits` is drawn at the thread's
   * end with the asks. A profile's are of its own threads.
   */
  cards(useCards: (props: { machine: MachineEntry; thread: ThreadInfo }) => readonly Card[] | undefined): void
  /**
   * A component in a slot whose place behaviour decides (`header.chips`, `composer.above`, the editor's, `overlay`), in
   * `order`. A profile's draws in its own threads; (API ^5.72) with `children`, in the threads they started too (their
   * `parent`, or `parentAt` on another machine the window reaches), whatever those run: a lead's offer in its lanes.
   */
  slot<S extends BehaviourSlot>(slot: S, component: ComponentType<SlotProps[S]>, options?: { order?: number; children?: boolean }): void
  /**
   * Hear what happens in the window (see `WindowEvents`): a thread's status changing, the thread shown changing, the
   * window's focus and visibility. Listening stops at teardown, or with the function returned. `window` is how things
   * are now.
   */
  on<E extends WindowEvent>(event: E, listener: (event: WindowEvents[E]) => void): () => void
  /** The window as it is now. */
  window: Readonly<WindowState>
  /** One of the app's settings as it is now (`useAppSetting` in components). */
  appSetting<T extends Json>(key: string): T | undefined
  /**
   * How calls to the tool `name` look (of the extension's daemon half, or any other): described (a `ToolRow`: icon,
   * verbs, subject, body), or drawn whole by a component of its own. `fold: false` keeps them out of the fold a run of
   * work closes into: they show under it, open, as what the agent showed you (images, say). A name ending in `*` is a
   * prefix (`mcp__*`: every tool whose name starts so); a tool's own name wins over a prefix, and a longer prefix over a
   * shorter. `group` (API ^5.24; with `fold: false`): a run's calls drawn together past a count (`ToolGroup`).
   */
  tool(name: string, view: ComponentType<ToolCallProps> | ToolRow, options?: { fold?: boolean; group?: ToolGroup }): void
  /** Draw transcript entries of `kind`, ones this extension's daemon half writes. */
  entry(kind: string, component: ComponentType<EntryProps>): void
  /**
   * Claim links of a kind (`thread:`, files, web pages): how they look in Markdown and what following one does. A
   * profile's are asked first, then the app's extensions' (threads'), then the core's (files, web pages).
   */
  link(handler: LinkHandler): void
  /**
   * (API ^5.14) Draw fenced code blocks of `languages` (their tags, any case: `'mermaid'`, `['math', 'latex']`) in
   * Markdown: messages and rendered files. A thread's profile's go first, then the app's; a language no one draws is
   * shown as code.
   */
  codeBlock(languages: string | readonly string[], component: ComponentType<CodeBlockProps>): void
  /**
   * Divide runs of work into parts: the tasks an agent reported, say. The first divider to return parts for a run
   * draws it; `undefined` leaves it to the next, then to the core.
   */
  work(divide: (run: WorkRun) => WorkPart[] | undefined): void
  /** Draw the settings section that names `ui` (its daemon half registers the section). */
  settings(ui: string, component: ComponentType<SettingsComponentProps>): void
  /**
   * A field in the New thread dialog, shown while the machine picked has this extension: what it's set to goes to
   * `thread.start` as `options[<extension>]`, which its daemon half's `starting` hook reads. One per extension.
   */
  newThreadField(field: NewThreadField): void
  /**
   * A kind of pane: a view opened beside a thread (`pane.open`, or the agent's pane_open tool) with params of its own.
   * A profile's pane kinds exist in that profile's threads only.
   */
  pane(kind: string, pane: PaneKind): void
  /**
   * An action of this extension: dispatched by its keys, from the palette, from other code (`useDispatch`). Ids start
   * with the extension's name. `run` gets its parameters and the window's context.
   */
  action(action: WindowAction): void
  /**
   * Bring CSS: in the window while this extension is set up, gone at its teardown (or with the function returned). A
   * profile's applies only to what that profile draws (its panes, views, slots, tool rows, entries, links, and the menus,
   * popovers, dialogs and `PaneHeader` they open), on its machine: not to the window, nor to the same profile from
   * another machine. An app's extension's applies to the whole window.
   */
  style(css: string): () => void
  /**
   * A theme for code and the terminal (`Theme`: `{ id, name, appearance, syntax?, terminal?, accent? }`), offered in
   * Settings → Appearance's picker for its appearance, under this extension's name. Its id starts with the extension's
   * (`<extension>.<name>`). A theme that doesn't read throws, saying what's wrong. Chosen, it colours code, diffs and
   * the terminal everywhere in the window (a profile's theme too) and its accent unless the user chose one, and the
   * window's own backgrounds, text and links are made from its ground (its `ui` colours, else its terminal's).
   */
  theme(theme: Theme): void
  /** Run any action (window, app or machine) through the window's router, outside React. In components: `useDispatch`. */
  dispatch: Dispatch
  /**
   * Settings of this UI half, kept by the app (per user, not per machine) and shown in Settings → App & CLI, or on the
   * page of This app its section's `tab` names (`'appearance'`, `'workspace'`, `'notifications'`, `'hotkeys'`). Keys are named `<extension>.<key>`. Read and change them with `useAppSetting`.
   */
  appSettings(section: DeclaredSection): void
  /**
   * State of this extension, kept in the window: read and changed by its actions and components alike (`store.use()`
   * in a component). Kept as `<extension>.<key>`: `store('open', …)` and `store('<extension>.open', …)` are the same
   * one. `persist` keeps it across reloads: for this window alone (the desktop app's windows each have their own), or
   * for every window of the app (`shared`: a notice dismissed, say).
   */
  store<T extends Json>(key: string, initial: T, options?: { persist?: boolean; shared?: boolean }): Store<T>
  /** The composer of a thread. */
  composer: {
    /**
     * Complete a word as it's typed (`$co` → `$commit`): the first provider that finds a word at the caret offers its
     * items in a menu over the box.
     */
    complete<W extends CompletionWord>(provider: CompletionProvider<W>): void
    /**
     * Draw what this extension put in sent messages (by a send transform, its daemon half's) under each one, and
     * leave those blocks out of its text. Drawn for a thread that goes without the extension now too: it went then.
     */
    sentWith<T>(sent: SentWith<T>): void
    /**
     * (API ^5.16) Things of a kind this extension names, offered as `@` is typed (`MentionSource`: a `list` or a
     * `search`), and `@<kind>:` offers them alone; taken, one is written `@<kind>:<id>`. Its daemon half says what a sent
     * one names (`superego.mention(kind, resolve)`), and the transcript draws it as a link (`href`). An app extension's
     * and an installed one's are offered in every thread, but those going without the extension; a project's profile's in
     * that project's threads; any other profile's in its own threads. One source per kind in each.
     */
    mention(source: MentionSource): void
    /**
     * (API ^5.16) The mention sources the composer at `where` has: its thread's profile's and project's, and the app's
     * (none of an extension its thread goes without). For a provider that completes `@` (the Mentions extension's).
     */
    mentionSources(where: ComposerWhere): readonly MentionSource[]
    /**
     * (API ^5.19) A command, `/<name>` opening a message (`ComposerCommand`): completed as `/` is typed, beside the
     * composer's own (`/clear`, `/compact`, `/archive`) and skills, in the threads it `takes` (of a profile: its threads'); sent, it
     * runs with what follows the name, instead of going to the agent. One per name; the composer's own can't be taken.
     */
    command(command: ComposerCommand): void
  }
}

/**
 * A UI half: what the extension is (`ExtensionAbout`, the same as its daemon half's: spread one declaration into both),
 * and its setup. An optional extension's UI draws nothing for a thread that goes without it (`ThreadInfo.without`),
 * and its actions aren't offered while one is shown. Nor does any UI half for a thread on a machine that runs its
 * extension at another major than its own `version` (see `speaks`).
 */
export type UiExtension = ExtensionAbout & {
  /** Set it up. May return a cleanup, run first at teardown: when its profile's UI reloads or is revoked. */
  setup(superego: UiApi): void | (() => void)
}

/** Identity for type inference: `export default defineUiExtension({ name, setup(superego) { … } })`. */
export const defineUiExtension = (extension: UiExtension) => extension
