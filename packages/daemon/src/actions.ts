// The core's own actions: starting threads and what's done with one (send, stop, archive, its panes, its profile), and
// this machine's (settings, sign-in, a restart, a machine it reaches). Extensions' are theirs (`superego.action`).
import { randomUUID } from 'node:crypto'
import { arr, bool, int, lit, num, obj, opt, PANE_ANSWER_CHARS, PANE_REFUSAL_CHARS, RpcError, str, union, unknown, type Json, type MachineInfo, type Pane, type PaneActAnswer, type PaneView, type ThreadInfo } from '@superegotools/protocol'
import { ATTACHMENT } from './attachments.ts'
import { PANE_VIEW } from './pane-context.ts'
import { defineAction } from './extension.ts'
import { listFolders, type threadFiles } from './files.ts'
import { clone, type DaemonContext, type Host, type ThreadMeta } from './host.ts'
import type { Relay } from './relay.ts'
import type { StartParams } from './away/starts.ts'
import { paneParams, type Threads, type ThreadStart } from './threads.ts'
import { actText, type PaneActs } from './pane-acts.ts'
import { dropCheckpoint } from './pane-resume.ts'

/** The setting that lets outside agents (`superego mcp`) start threads here. Off unless turned on. */
export const OUTSIDE_THREADS = 'outside.startThreads'
/** What a thread is asked for under, once however often it's asked (`start-once`). */
const REQUEST_ID = str({ minLength: 1, maxLength: 200 })
/** The kinds of setting whose value is text. */
const TEXT_SETTINGS = new Set(['string', 'secret', 'choice', 'font', 'color', 'theme'])

export function registerCoreActions(host: Host, { machine, threads, files, relay, paneActs, startAt }: {
  machine: MachineInfo; threads: Threads; files: ReturnType<typeof threadFiles>; relay: Relay; paneActs: PaneActs
  /** Start a thread at a place (`thread.start`'s `place`). */
  startAt(params: StartParams & { place: string }): Promise<ThreadInfo>
}) {
  const { options, settings, router, agent, mounted } = host
  /**
   * A setting's value as the command line gives it (`do settings.set --key k --value true`): text, which for a setting
   * that isn't text (a switch, a number, shortcuts) is read as JSON, as `settings set` reads it.
   */
  const fromText = (key: string, value: unknown): Json => {
    const spec = settings.spec(key)
    const type = typeof spec?.type === 'function' ? spec.type() : spec?.type
    if (typeof value !== 'string' || !type || TEXT_SETTINGS.has(type.type)) return value as Json
    try { return JSON.parse(value) as Json } catch { return value }
  }
  /** What a thread action takes: the thread it's for, which the window passes as the one it shows. */
  const thread = { thread: true as const }
  // Outside agents (`superego mcp`) start threads only once this machine lets them: the tool isn't listed until then,
  // and refused if called anyway.
  settings.register({
    id: 'outside', title: 'Outside agents', order: 82,
    description: `Agents using this machine through ${options.app.id} mcp.`,
    settings: [{
      key: OUTSIDE_THREADS, title: 'Can start threads', default: false, type: { type: 'boolean' }, consent: true,
      description: "A thread one starts is like any other here: it has its profile's MCP servers, or those for threads without a profile.",
    }],
  })
  /** Whether outside agents may start threads here now: of what's exposed to them, the one thing a setting holds back. */
  const outsideMayStart = () => settings.get(OUTSIDE_THREADS) === true
  const startFields = {
    cwd: opt(str()), title: opt(str()), model: opt(str()), thinking: opt(str()), prompt: opt(str()), attachments: opt(arr(ATTACHMENT)), profile: opt(str()), noProfile: opt(bool()),
    parent: opt(str()), parentAt: opt(obj({ machine: str({ minLength: 1 }), thread: str({ minLength: 1 }) })), options: opt(obj({}, { open: true })), without: opt(arr(str())),
    conversation: opt(bool()), requestId: opt(REQUEST_ID),
  }
  router.register(defineAction({
    id: 'thread.replace', title: 'Replace an idle thread', expose: ['ui'],
    params: obj({ ...startFields, thread: str() }),
    run({ thread, ...start }, { exposure, from, by }) {
      return threads.replace(thread, { ...start as ThreadStart, ...(exposure ? { exposure } : {}), ...(from ? { from } : {}), ...(by ? { by } : {}) })
    },
  }))
  router.register(defineAction({
    id: 'thread.resolve', title: 'Predict a new thread\'s runtime and model', expose: ['ui', 'cli', 'outside'],
    description: 'Predict the profile, runtime and model a new thread, draft, or project conversation (`conversation: true`) would run on in `cwd`, using the exact same resolution as `thread.start` without creating anything.',
    params: obj({ cwd: opt(str()), profile: opt(str()), noProfile: opt(bool()), model: opt(str()), thinking: opt(str()), without: opt(arr(str())), conversation: opt(bool()) }),
    run(params) {
      return threads.resolveStart(params)
    },
  }))
  router.register(defineAction({
    id: 'thread.start', title: 'Start a thread (no dialog)', expose: ['ui', 'cli', 'outside'],
    description: 'Start a thread: an agent working in `cwd` (default: the machine\'s), with `prompt` as its first message. Its id comes back; thread.send sends it more. `profile` by name; unset, the default there (profile.default); `noProfile`, none. `without`: optional extensions it goes without for its life. `requestId`: asked again with the same one, the thread made the first time; one made whose first message was refused is answered as `{ thread, refused }`. `place`: at one of `place.list`\'s instead of here, from `cwd` here; the user\'s alone, as it may cost.',
    params: obj({ ...startFields, place: opt(str({ minLength: 1 })) }),
    consentIn: ({ place }) => place === undefined ? undefined : 'Start a thread at a place',
    // An extension's (`machines.call` from another machine, say): its first message is that extension's, not the user's.
    async run(params, { exposure, from, by }) {
      if (exposure === 'outside' && !outsideMayStart()) {
        throw new RpcError('not_allowed', "Outside agents can't start threads on this machine", { hint: 'Turn on Settings → Agents & Profiles → Outside agents → Can start threads.' })
      }
      const { place, ...start } = params
      if (place !== undefined) return startAt({ ...start as StartParams, place })
      return threads.startOnce({ ...start as ThreadStart, ...(exposure ? { exposure } : {}), ...(from ? { from } : {}), ...(by ? { by } : {}) })
    },
  }))
  router.register(defineAction({
    id: 'thread.send', title: 'Send a message', expose: ['ui', 'cli', 'outside'], ...thread,
    description: 'Send a thread a message. While it works, `whenBusy` says how: `steer` (now) or `followUp` (after this turn).',
    // `view`: what the sending window showed beside the thread (`PaneView`), for the agent to be told: a window's only, so
    // the command line or an outside agent can't pass lines off as selected there.
    params: obj({ thread: str(), text: str(), attachments: opt(arr(ATTACHMENT)), requestId: opt(str()), whenBusy: opt(union([lit('steer'), lit('followUp')])), view: opt(PANE_VIEW) }),
    run: async ({ thread: id, text, attachments, requestId, whenBusy, view }, { exposure, from, by }) => ({
      submission: await threads.submit(id, text, requestId ?? randomUUID(), whenBusy, attachments, { ...(exposure ? { exposure } : {}), ...(from ? { from } : {}), ...(by ? { by } : {}) }, view && (!exposure || exposure === 'ui') && !from && !by ? { view: view as PaneView } : {}),
    }),
  }))
  router.register(defineAction({
    id: 'thread.compact', title: 'Compact conversation', expose: ['ui', 'cli'], ...thread,
    description: 'Summarize what came before the newest stretch of a thread\'s conversation, to free its context; `instructions` say what the summary should keep. Answers once it\'s done (`compacted`), or with the message that asked another kind of agent to (`submission`).',
    params: obj({ thread: str(), instructions: opt(str()) }),
    run: ({ thread: id, instructions }) => threads.compact(id, instructions),
  }))
  router.register(defineAction({
    id: 'thread.retry', title: 'Retry the failed turn', expose: ['ui', 'cli', 'outside'], ...thread,
    description: 'Run a thread\'s failed turn again. For one stuck on a request too large for its provider (`failure.kind`: `too_large`), or failing the same way again: `lean` sends it without its older images and with its old tool output cut short, from now on; `compact` summarizes what came before its newest stretch first.',
    params: obj({ thread: str(), lean: opt(bool()), compact: opt(bool()) }),
    run: ({ thread: id, lean, compact }) => threads.retry(id, { ...(lean !== undefined ? { lean } : {}), ...(compact !== undefined ? { compact } : {}) }),
  }))
  router.register(defineAction({
    id: 'thread.handoff', title: 'Start a fresh thread from this one', expose: ['ui', 'cli', 'outside'], ...thread,
    description: 'Continue a thread that can\'t go on (its request too large for its provider, say) in a fresh one: same folder, profile, model and parent, starting from a handoff its model writes (goal, what\'s done, decisions, what\'s open). The old thread links to it; its children move to it. Answers with the new `thread`. `requestId`: asked again with the same one, the same thread; when its first message was refused, `refused` says why, and what it said is noted there.',
    params: obj({ thread: str(), requestId: opt(REQUEST_ID) }),
    run: ({ thread: id, requestId }) => threads.handoff(id, requestId),
  }))
  router.register(defineAction({
    id: 'thread.handoffDraft', title: 'Prepare an editable sibling handoff draft', expose: ['ui', 'cli'], ...thread,
    description: 'Build an editable plain-text handoff draft from a thread\'s committed transcript (optionally up to entry `at`). Read-only: never mutates the source thread, never calls a model, and leaves out attachments, images, browser state, and vendor sessions.',
    params: obj({ thread: str(), at: opt(int()) }),
    run: ({ thread: id, at }) => threads.handoffDraft(id, { at }),
  }))
  router.register(defineAction({
    id: 'thread.fork', title: 'Fork the thread', expose: ['ui', 'cli'], ...thread,
    description: 'Branch a thread at an entry of its transcript: a new thread whose conversation is the original\'s up to `at` (with it), or up to just `before` it (none before it: an empty thread), in the same folder, with its profile, model, thinking and parent. The original stays as it is, archived or working. Answers with the new `thread`.',
    params: obj({ thread: str(), before: opt(int()), at: opt(int()) }),
    run: ({ thread: id, before, at }) => threads.fork(id, { before, at }),
  }))
  router.register(defineAction({
    id: 'thread.stop', title: 'Stop the agent', expose: ['ui', 'cli', 'outside'], ...thread,
    description: 'Stop a thread\'s agent mid-turn, and the messages waiting their turn. The thread stays, and takes messages again. `returned`: the user\'s own waiting messages (none of another thread\'s or an extension\'s, which are withdrawn), in order, to write again: each its `content` and `attachments`.',
    params: obj({ thread: str() }),
    run: ({ thread: id }) => threads.stop(id),
  }))
  router.register(defineAction({
    id: 'thread.withdraw', title: 'Take back a message waiting its turn', expose: ['ui', 'cli'], ...thread,
    description: 'Take back a message waiting its turn. `status`: `withdrawn`, or what became of it first (`placed`: gone in already, it stays; `settled`: taken back or done). Withdrawn, a message of the user\'s own (none of another thread\'s or an extension\'s) comes back as `returned`, to write again: its `content` and `attachments`, as `thread.stop` gives them.',
    // `done` is of a message held for a thread that isn't at hand (away/), answered for there: nothing of a thread's here.
    params: obj({ thread: str(), submission: str(), done: opt(bool()) }),
    run: ({ thread: id, submission, done }) => done ? { status: 'settled' } : threads.withdraw(id, submission),
  }))
  router.register(defineAction({
    id: 'thread.steer', title: 'Send a waiting message now', expose: ['ui', 'cli'], ...thread,
    description: 'Send a follow-up waiting for the agent to finish now: it becomes a steer, going in after the current step. The agent isn\'t stopped. `status`: `steers`, or what became of it first (`placed`: gone in already; `settled`: taken back or done).',
    params: obj({ thread: str(), submission: str() }),
    run: ({ thread: id, submission }) => threads.steer(id, submission),
  }))
  router.register(defineAction({
    id: 'thread.archive', title: 'Archive the thread', expose: ['ui', 'cli', 'outside'], keys: 'mod+shift+e', ...thread,
    params: obj({ thread: str() }),
    async run({ thread: id }) {
      return await threads.archive(id)
    },
  }))
  router.register(defineAction({
    id: 'thread.unarchive', title: 'Unarchive the thread', expose: ['ui', 'cli', 'outside'], ...thread,
    params: obj({ thread: str() }),
    async run({ thread: id }) { await threads.unarchive(id); return null },
  }))
  router.register(defineAction({
    // The command line's: a window snoozes through its own (`threads.snooze`, `thread.snoozePick`), which go on to the
    // next thread, and the palette offers those. A window still dispatches these (action.run, no exposure asked).
    id: 'thread.snooze', title: 'Snooze the thread', expose: ['cli'], ...thread,
    description: 'Put a thread out of the way without stopping it: out of the thread list (`thread.list` with `snoozed` lists it), running on as ever, its schedules, processes and watches with it. It comes back by itself at `until` (ms since the epoch; none: only once it\'s needed), or sooner the moment it needs the user (a question, a failure, something new to read: not a routine wake that ends without a word), when the user writes to it or looks at it, or with `thread.unsnooze`. Snoozed again, from now until the new `until`. Refused for an archived thread. Answers `{ at, until? }`.',
    params: obj({ thread: str(), until: opt(int({ minimum: 1 })) }),
    run: ({ thread: id, until }) => threads.snooze(id, until),
  }))
  router.register(defineAction({
    id: 'thread.unsnooze', title: 'Unsnooze the thread', expose: ['cli'], ...thread,
    description: 'Bring a snoozed thread back to the thread list now. `unsnoozed`: whether it was snoozed.',
    params: obj({ thread: str() }),
    run: async ({ thread: id }) => ({ unsnoozed: await threads.unsnooze(id) }),
  }))
  router.register(defineAction({
    id: 'pane.open', title: 'Open a pane', expose: ['ui', 'cli', 'outside'], ...thread,
    // `by: 'agent'`: what it shows is the agent's choice, though the user asked for it (an agent's `open` block).
    params: obj({ thread: str(), kind: str({ minLength: 1 }), title: opt(str()), params: opt(unknown()), by: opt(lit('agent')) }),
    // From a thread's shell, an extension or an outside agent, a pane open already is kept as it is (threads.placePane).
    run: async ({ thread: id, kind, title, params, by }, { from, by: extension, exposure }) =>
      (await threads.placePane(id, { kind, ...(title ? { title } : {}), ...(params !== undefined ? { params: params as Json } : {}), ...(by ? { by } : {}) }, { agents: Boolean(from || extension || exposure === 'outside') })).pane,
  }))
  router.register(defineAction({
    id: 'pane.update', title: 'Change what a pane shows', expose: ['ui', 'cli'], ...thread,
    // `by: 'agent'`: what it shows now is the agent's choice (its reveal showed another file there).
    params: obj({ thread: str(), pane: str(), title: opt(str()), params: opt(unknown()), by: opt(lit('agent')) }),
    async run({ thread: id, pane, title, params, by }) {
      let found = false
      await threads.updateMeta(id, (meta) => {
        const target = meta.panes?.find((p) => p.id === pane)
        if (!target) return
        found = true
        // What it shows is the user's now (Pane's `by`), unless the agent's act changed it.
        if (params !== undefined) {
          const next = paneParams(params)
          // What it shows changed (another file, another base): where it was left is of something else (pane-resume.ts).
          if (JSON.stringify(next) !== JSON.stringify(target.params ?? null)) dropCheckpoint(meta, pane)
          target.params = next
          if (by) target.by = by
          else delete target.by
        }
        if (title !== undefined) target.title = title || undefined
        else delete target.title
      })
      if (!found) throw new RpcError('not_found', `No pane ${pane}`)
      return null
    },
  }))
  router.register(defineAction({
    id: 'pane.close', title: 'Close a pane', expose: ['ui', 'cli'], ...thread,
    params: obj({ thread: str(), pane: str() }),
    async run({ thread: id, pane }) {
      let closed: Pane | undefined
      await threads.updateMeta(id, (meta) => {
        const index = (meta.panes ?? []).findIndex((p) => p.id === pane)
        if (index < 0) return
        // A plain copy: what the transaction hands over is only valid inside it.
        closed = clone(meta.panes![index])
        meta.panes!.splice(index, 1)
        dropCheckpoint(meta, pane)
        // The focus moves left: to the pane before it, or (it was the first) the thread.
        if (meta.pane === pane) meta.pane = meta.panes![index - 1]?.id
        if (!meta.pane) delete meta.pane
        if (!meta.panes!.length) delete meta.panes
      })
      if (closed) await threads.tellPaneClosed(id, [closed])
      return null
    },
  }))
  router.register(defineAction({
    id: 'pane.move', title: 'Move a pane', expose: ['ui', 'cli'], ...thread,
    description: "Move a pane to another place beside the thread: `to` is its place among the thread's panes, 0 first (past the end, last). The thread stays before them all.",
    params: obj({ thread: str(), pane: str(), to: int({ minimum: 0 }) }),
    async run({ thread: id, pane, to }) {
      let found = false
      await threads.updateMeta(id, (meta) => {
        const panes = meta.panes ?? []
        const from = panes.findIndex((p) => p.id === pane)
        if (from < 0) return
        found = true
        const at = Math.min(to, panes.length - 1)
        if (at === from) return
        // A plain copy: what the transaction hands over is only valid inside it.
        const moved = clone(panes[from]!)
        panes.splice(from, 1)
        panes.splice(at, 0, moved)
      })
      if (!found) throw new RpcError('not_found', `No pane ${pane}`)
      return null
    },
  }))
  router.register(defineAction({
    id: 'pane.resize', title: 'Resize a pane', expose: ['ui', 'cli'], ...thread,
    description: "Set how wide the thread's own column (no `pane`) or a pane's is, as a factor of the window's width (0.42): the same proportion in any window. `last`: the thread's width alone (no panes beside it), which left as it is takes the row; not for a pane. No `width`: back to its default.",
    params: obj({ thread: str(), pane: opt(str()), width: opt(num({ exclusiveMinimum: 0, maximum: 1 })), last: opt(bool()) }),
    async run({ thread: id, pane, width, last }) {
      // A window older than this daemon keeps a pane's width apart while it's last: tell it to update.
      if (pane && last) throw new RpcError('invalid', "This window is older than the machine's Superego, which keeps one width for a pane: update the app (or restart it, if it's updated already)", { hint: "`last` is the thread's own width alone." })
      let found = !pane
      await threads.updateMeta(id, (meta) => {
        const target: { width?: number; lastWidth?: number } | undefined = pane ? meta.panes?.find((p) => p.id === pane) : meta
        if (!target) return
        found = true
        const key = last ? 'lastWidth' : 'width'
        if (width === undefined) delete target[key]
        else target[key] = width
      })
      if (!found) throw new RpcError('not_found', `No pane ${pane}`)
      return null
    },
  }))
  router.register(defineAction({
    id: 'pane.setLayout', title: "Set the thread's pane layout", expose: ['ui', 'cli'], ...thread,
    description: "Set how panes are laid out beside the thread (`scroll` or `stack`). No `layout`: follow the app's default.",
    params: obj({ thread: str(), layout: opt(union([lit('scroll'), lit('stack')])) }),
    async run({ thread: id, layout }) {
      await threads.updateMeta(id, (meta) => {
        if (layout === undefined) delete meta.paneLayout
        else meta.paneLayout = layout
      })
      return null
    },
  }))
  router.register(defineAction({
    id: 'pane.focus', title: 'Bring a pane to the front', expose: ['ui', 'cli'], ...thread,
    // `quiet`: a window's own focus moving (a click, a key, a swipe): kept as where the user last was, for a window yet to
    // show the thread, and not followed by those showing it. Else (a command, an extension) every window brings it forward.
    params: obj({ thread: str(), pane: opt(str()), quiet: opt(bool()) }),
    async run({ thread: id, pane, quiet }) {
      await threads.updateMeta(id, (meta) => {
        if (pane && meta.panes?.some((p) => p.id === pane)) meta.pane = pane
        else delete meta.pane
        if (!quiet) meta.paneAsked = (meta.paneAsked ?? 0) + 1
      })
      return null
    },
  }))
  router.register(defineAction({
    id: 'pane.act', title: 'Read or act in a pane', expose: ['ui', 'cli'], ...thread,
    description: "Read what a thread's open pane shows (`act: 'read'`), or do one of the acts its kind offers there (an editor's or Changes' `reveal`, with its `args`), in the window that draws it, as `pane_read` and `pane_act` do for its agent: without taking the keyboard or opening another pane. `rev`: the version a read gave; refused as stale if the pane shows another. Refused too for a pane not the thread's, a private kind, an act its kind doesn't offer, unsaved edits there, or the user working in it; `unavailable` when no window draws it. From a thread's shell or an extension, it's the agent's; from a thread's shell, in that thread's panes alone. Answers `{ text, rev?, shown? }`.",
    params: obj({ thread: str(), pane: str({ minLength: 1 }), act: str({ minLength: 1 }), args: opt(unknown()), rev: opt(str()) }),
    async run({ thread: id, pane, act, args, rev }, { from, by }) {
      // A thread's shell (or one passed on from another machine's) reads and acts in its own thread's panes alone.
      if (from && from !== id) throw new RpcError('denied', `From thread ${from}'s shell, only its own panes can be read or acted in: thread ${id}'s are its own.`)
      const done = await paneActs.act({ thread: id, pane, act, ...(args !== undefined ? { args: args as Json } : {}), ...(rev ? { rev } : {}), by: from || by ? 'agent' : 'user' })
      return { ...done, text: actText(act, done) }
    },
  }))
  router.register(defineAction({
    // A window's answer to `pane.act`, by the request's id (only the windows asked know it): first whether it takes it
    // (`claim`, `pane-claim`: `{ taken }` says whether to act), then what came of it.
    id: 'pane.answer', title: "Answer for a pane", expose: ['ui'],
    params: obj({
      request: str({ minLength: 1 }),
      claim: opt(union([lit('take'), lit('pass')])),
      answer: opt(obj({ ok: bool(), text: opt(str({ maxLength: PANE_ANSWER_CHARS })), rev: opt(str({ maxLength: 64 })), shown: opt(bool()), refused: opt(union([lit('stale'), lit('dirty'), lit('busy'), lit('invalid'), lit('failed')])), message: opt(str({ maxLength: PANE_REFUSAL_CHARS })) })),
    }),
    run({ request, claim, answer }) {
      if (claim) return { taken: paneActs.claim(request, claim) }
      if (!answer) throw new RpcError('invalid_params', 'pane.answer takes a claim or an answer')
      const given: PaneActAnswer = answer.ok
        ? { ok: true, text: answer.text ?? '', ...(answer.rev ? { rev: answer.rev } : {}), ...(answer.shown !== undefined ? { shown: answer.shown } : {}) }
        : { ok: false, refused: answer.refused ?? 'failed', message: answer.message ?? 'It went wrong, and the window said nothing of why.' }
      return { taken: paneActs.answer(request, given) }
    },
  }))
  router.register(defineAction({
    id: 'file.write', title: 'Save a file', expose: ['ui', 'cli'], ...thread,
    params: obj({ thread: str(), path: str({ minLength: 1 }), content: str() }),
    async run({ thread: id, path, content }) { return { path: await files.write(id, path, content) } },
  }))
  router.register(defineAction({
    id: 'file.create', title: 'New file', expose: ['ui', 'cli'], ...thread,
    description: "Create an empty file (a folder, with `folder`) at `path`, as file.write takes it, and the folders on the way. Refused when something's already there: it never overwrites.",
    params: obj({ thread: str(), path: str({ minLength: 1 }), folder: opt(bool()) }),
    async run({ thread: id, path, folder }) { return { path: await files.create(id, path, folder) } },
  }))
  router.register(defineAction({
    id: 'file.folders', title: 'List folders', expose: ['ui', 'cli'],
    description: "The folders in a folder on this machine (`path`: absolute, or from home, `~/…`), by name: `{ path, folders }`, `path` with `~` expanded. Those whose name starts with a dot only with `hidden`.",
    params: obj({ path: str(), hidden: opt(bool()) }),
    run: ({ path, hidden }) => listFolders(path, hidden),
  }))
  router.register(defineAction({
    id: 'thread.rename', title: 'Rename the thread', expose: ['ui', 'cli', 'outside'], ...thread,
    params: obj({ thread: str(), title: str({ minLength: 1 }) }),
    // The user's (not an extension's, nor an agent's from its shell): theirs from then on, an extension's `threads.rename` leaves it.
    async run({ thread: id, title }, { by, from }) { await threads.updateMeta(id, (meta) => { meta.title = title; if (!by && !from) meta.named = true }); return null },
  }))
  router.register(defineAction({
    id: 'thread.setProfile', title: "Change the thread's profile", expose: ['ui', 'cli'], ...thread,
    description: "Run the thread with another profile from its next turn: `profile` by name, as profile.list gives them for its folder; unset, the default there (profile.default); `noProfile`, none (plain Superego). Refused while it runs, for a project's profile not allowed yet (profile.allow), and for one on another kind of agent (Claude Agent's, say) once the thread has a conversation: a thread keeps its kind for its whole life.",
    params: obj({ thread: str(), profile: opt(str()), noProfile: opt(bool()) }),
    run: ({ thread: id, profile: name, noProfile }) => threads.setProfile(id, noProfile ? null : name?.trim() || undefined),
  }))
  router.register(defineAction({
    id: 'thread.setModel', title: "Change the thread's model or thinking", expose: ['ui', 'cli'], ...thread,
    description: "Run the thread with another model (`provider/model` or `<kind>/<model>`) or thinking level from its next turn, within its current agent kind. Pass `null` to clear the thread's own choice and fall back to its profile or the machine's settings. Refused while the thread is working, for archived or extension-owned threads, or for models/levels unsupported by its agent kind.",
    params: obj({ thread: str(), model: opt(union([str(), lit(null)])), thinking: opt(union([str(), lit(null)])) }),
    run: ({ thread: id, model, thinking }) => threads.setModel(id, { ...(model !== undefined ? { model } : {}), ...(thinking !== undefined ? { thinking } : {}) }),
  }))
  router.register(defineAction({
    id: 'thread.seen', title: 'Mark as seen', expose: ['ui', 'cli'], ...thread,
    params: obj({ thread: str() }),
    async run({ thread: id }) {
      const m = await threads.get(id)
      const seen: NonNullable<ThreadMeta['seen']> = {}
      if (m.lastEntryId !== undefined) seen.entryId = m.lastEntryId
      if (m.live?.runFailure) seen.failureTaskId = m.live.runFailure.taskId
      await threads.updateMeta(id, (meta) => { meta.seen = seen })
      // Looked at: back from a snooze, if it was snoozed.
      await threads.lookedAt(id)
      return null
    },
  }))
  router.register(defineAction({
    id: 'settings.set', title: 'Change a setting', expose: ['ui', 'cli'],
    params: obj({ key: str(), value: unknown() }),
    // A secret given here by mistake is refused (secrets.set sets one), and never logged.
    secretIn: (params) => settings.isSecret(String((params as { key?: unknown } | null)?.key)) ? ['value'] : [],
    consentIn: ({ key }) => { const spec = settings.spec(key); return spec?.consent ? spec.title : undefined },
    async run({ key, value }, { exposure }) {
      await settings.set(key, exposure === 'cli' ? fromText(key, value) : value as Json)
      return null
    },
  }))
  // A secret's value only the user gives, in a window or their own terminal: an agent's shell is refused (`consent`),
  // and the log keeps `•••` for it. Clients never read it back: a snapshot says only whether it's set.
  router.register(defineAction({
    id: 'secrets.set', title: 'Set a secret', expose: ['ui', 'cli'], consent: true, secret: ['value'],
    description: 'Set a secret setting (an extension\'s key or token) to `value`, or clear it with `value: null`. Kept in the OS keychain where there is one, else encrypted in the data folder.',
    params: obj({ key: str(), value: union([str(), lit(null)]) }),
    async run({ key, value }) {
      await settings.setSecret(key, value)
      return null
    },
  }))
  router.register(defineAction({
    id: 'auth.signIn', title: 'Sign in to a provider', expose: ['ui', 'cli'], secret: ['key'],
    params: obj({ provider: str(), type: union([lit('api_key'), lit('oauth')]), key: opt(str()), check: opt(bool()), domain: opt(str()) }),
    run({ provider, type, key, check, domain }, ctx: DaemonContext) {
      const flow: string = agent.login(provider, type, (event) => ctx.notify('auth.event', { flow, event }), {
        ...(key !== undefined ? { key } : {}), ...(check ? { check } : {}), ...(domain !== undefined ? { domain } : {}),
      })
      return { flow }
    },
  }))
  router.register(defineAction({
    id: 'auth.retry', title: 'Retry the threads waiting for sign-in', expose: ['ui', 'cli'],
    params: obj({ provider: opt(str()) }),
    async run({ provider }) { return { retried: await threads.retrySignIn(provider) } },
  }))
  router.register(defineAction({
    id: 'auth.respond', title: 'Answer a sign-in step', runs: 'machine', secret: ['value'],
    params: obj({ flow: str(), prompt: str(), value: str() }),
    run({ flow, prompt, value }) { host.flows.respond(flow, prompt, value); return null },
  }))
  router.register(defineAction({
    id: 'auth.cancel', title: 'Cancel a sign-in', runs: 'machine',
    params: obj({ flow: str() }),
    run({ flow }) { host.flows.cancel(flow); return null },
  }))
  router.register(defineAction({
    id: 'auth.signOut', title: 'Sign out of a provider', expose: ['ui', 'cli'],
    params: obj({ provider: str() }),
    async run({ provider }) { await agent.logout(provider); return null },
  }))
  router.register(defineAction({
    id: 'providers.save', title: 'Add or change a provider', expose: ['ui', 'cli'], secret: ['key'],
    description: 'An OpenAI-compatible endpoint, by its base URL: its models are those it lists, unless given.',
    params: obj({ id: opt(str()), name: str(), baseUrl: str(), key: opt(union([str(), lit(null)])), models: opt(arr(str())) }),
    async run(input) { return { id: await agent.saveProvider(input) } },
  }))
  router.register(defineAction({
    id: 'providers.remove', title: 'Remove a provider you added', expose: ['ui', 'cli'],
    params: obj({ provider: str() }),
    async run({ provider }) { await agent.removeProvider(provider); return null },
  }))
  router.register(defineAction({
    id: 'providers.models', title: "List an endpoint's models", runs: 'machine',
    params: obj({ baseUrl: str(), key: opt(str()), provider: opt(str()) }),
    async run({ baseUrl, key, provider }) { return { models: await agent.endpointModels(baseUrl, key, provider) } },
  }))
  router.register(defineAction({
    id: 'daemon.restart', title: 'Restart the daemon', expose: ['ui', 'cli'],
    params: obj({ build: str(), interrupt: opt(bool()), env: opt(unknown()) }),
    run({ build, interrupt, env }) {
      if (build !== machine.build) throw new RpcError('changed', 'The running daemon changed. Check again.')
      if (host.state.restarting) throw new RpcError('restarting', 'Already restarting')
      // Decided synchronously from the mounted threads, so no run can start between the check and the flag.
      const busy = [...mounted.values()].some((m) => m.live?.run)
      if (busy && !interrupt) return { restarted: false, busy }
      host.state.restarting = true
      const vars = Object.fromEntries(Object.entries(env && typeof env === 'object' ? env : {}).filter((e): e is [string, string] => typeof e[1] === 'string'))
      setImmediate(() => options.onRestart?.(vars))
      return { restarted: true, busy }
    },
  }))
  router.register(defineAction({
    id: 'machine.reconnect', title: 'Reconnect a machine', expose: ['ui', 'cli'],
    description: 'Drop the link to a machine this one reaches and connect again, as after logging in there.',
    params: obj({ id: str() }),
    run({ id }) { relay.reconnect(id); return null },
  }))
  router.register(defineAction({
    id: 'machine.quiesce', title: 'Put this machine to rest', runs: 'machine', expose: [],
    description: "For the daemon that puts this machine away with its threads: no run, message, start or note begins in any thread from here, though all can be read, until `off` or a restart. `busy`, with the `threads`, if any is working.",
    params: obj({ off: opt(bool()) }),
    async run({ off }, { source, exposure, from, by }) {
      // A daemon's own link (hub.ts), whatever the app there is called: not a window's, a command line's or an agent's.
      if (!source.endsWith('-daemon') || exposure || from || by) throw new RpcError('denied', 'Only the daemon this machine is reached from puts it to rest')
      await threads.quiesce(off)
      return null
    },
  }))
  return { outsideMayStart }
}
