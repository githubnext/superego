// Thread creation, branching, and handoff: `startThread`, `resolveStart`, `fork`, `handoff`, and `handoffDraft`.
import { randomUUID } from 'node:crypto'
import type { Conversation, ConversationId, Cursor, EntryId, EntryRecord, Harness, Tx } from '@earendil-works/pi-durable'
import { linkTo, NOTE_ENTRY, RpcError, type Attachment, type Exposure, type Json, type MessageOrigin, type NewThread, type ThreadInfo } from '@superegotools/protocol'
import { usingFolder } from './checkout-use.ts'
import type { Completion, CompletionRequest } from './complete.ts'
import type { ExtensionHost } from './extension-host.ts'
import type { ArchiveNotes, ThreadDraft, ThreadStarting } from './extension.ts'
import { checkoutOf } from './git.ts'
import { buildSiblingHandoff, handoffMessage, HANDOFF_PROMPT, transcriptOf } from './handoff.ts'
import { Catalog, clone, context, ThreadDoc, type CatalogEntry, type Host, type Mounted, type ThreadMeta } from './host.ts'
import type { ProfileHost } from './profile-host.ts'
import type { ProfileRef } from './profiles.ts'
import { predictThreadRuntime, resolveThreadRuntime } from './runtime-resolution.ts'
import type { ReservePurpose } from './thread-gate.ts'
import { requestOf, stillAsked, type ThreadRequest, type ThreadRequests } from './thread-requests.ts'
import { hookRefusal } from './thread-hooks.ts'
import { isArchived } from './thread-archive.ts'

/**
 * A new thread as `startThread` takes it: an extension's attachments are inline (it has no connection to upload on).
 * `from`: the thread whose agent asked, through its shell's command line, when that isn't its parent.
 */
export type ThreadStart = Omit<NewThread, 'attachments'> & { attachments?: Attachment[]; hidden?: string; by?: string; exposure?: Exposure; from?: string }

/**
 * How a thread is made, besides what it's started with (`thread.fork`, `thread.handoff`): `profile`, the very profile
 * another thread runs (found where it is, not by name from the folder: a worktree hasn't its checkout's untracked
 * project profiles); `fork`, its conversation another's up to entry `at` (with that one's `cleared` and `lean`); `note`,
 * said first in its transcript; `request`, what it's made under, by whoever waits its turn for it already.
 */
export type Made = {
  replacement?: boolean
  request?: ThreadRequest
  profile?: ProfileRef
  fork?: { conversation: Conversation; at: EntryId; cleared?: number; lean?: boolean }
  note?: string
}

/** A thread made for a request, its first message refused (`cause`): `thread.start` answers so, rather than failing. */
export class PromptRefused extends Error {
  readonly thread: string
  constructor(thread: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.thread = thread
  }
}

export function createThreadStart({
  host,
  harness,
  extensions,
  profiles,
  get,
  metaOf,
  info,
  infoOf,
  mount,
  updateMeta,
  invalidateInfo,
  catalogEntryOf,
  note,
  tell,
  profileFor,
  claimConversation,
  runnerOf,
  submit,
  archive,
  complete,
  input,
  reserved,
  making,
  requests,
}: {
  host: Pick<Host, 'agent' | 'mounted' | 'changed' | 'profileSources' | 'folderOf' | 'projects' | 'machine'>
  harness: Harness
  extensions: ExtensionHost
  profiles: ProfileHost
  get(id: string): Promise<Mounted>
  metaOf(id: string): Promise<ThreadMeta>
  info(id: string, m: Mounted): ThreadInfo
  infoOf(id: string): Promise<ThreadInfo>
  mount(id: ConversationId): Promise<Mounted>
  updateMeta(id: string, edit: (meta: ThreadMeta) => void): Promise<void>
  invalidateInfo(id: string): void
  catalogEntryOf(meta: Pick<ThreadMeta, 'archive' | 'hidden'>): CatalogEntry
  note(id: string, text: string): Promise<void>
  tell(hook: 'started', id: string): Promise<ArchiveNotes>
  profileFor(id: string): Promise<ProfileRef | undefined>
  claimConversation(id: string, m: Mounted, when: 'start' | 'run', asked?: boolean): Promise<void>
  runnerOf(meta: ThreadMeta, without: ReadonlySet<string>): string | undefined
  submit(
    thread: string,
    text: string,
    requestId: string,
    whenBusy?: 'steer' | 'followUp',
    attachments?: Attachment[],
    origin?: MessageOrigin,
    options?: { context?: string; failed?: boolean; prompt?: boolean },
  ): Promise<string>
  archive(thread: string): Promise<{ notes: ArchiveNotes }>
  complete(request: CompletionRequest, options?: { signal?: AbortSignal; scripted?: boolean }): Promise<Completion>
  input<A extends unknown[], R>(run: (id: string, ...args: A) => Promise<R>): (thread: string, ...args: A) => Promise<R>
  reserved<R>(
    thread: string,
    run: (id: string, archived: boolean) => Promise<R>,
    options?: { refused?: RpcError; purpose?: ReservePurpose; onBusyWithProgress?: () => void },
  ): Promise<R>
  making<R>(run: () => Promise<R>): Promise<R>
  requests: ThreadRequests
}) {
  const { agent, mounted, changed, profileSources, folderOf } = host

  const resolutionDeps = {
    roots: () => profileSources.roots(),
    extensions,
    agent,
    profiles,
    projects: host.projects,
  }

  /** Predict what a new thread, draft, or project conversation will run on (`thread.resolve`). */
  function resolveStart(params: { cwd?: string; profile?: string; noProfile?: boolean; model?: string; thinking?: string; without?: string[]; conversation?: boolean }) {
    return predictThreadRuntime({ ...params, dir: folderOf(params.cwd) }, resolutionDeps)
  }

  /**
   * A new thread as asked for: where, with what; a child of `parent` when a thread starts it (a hidden one's too, Ego's:
   * it hears from it, though no list shows it there); `hidden`, in no list and the extension's of that name. Extensions' `starting` hooks
   * may move it (a worktree) and give it state. With a `requestId`, asked again it's the thread made the first time.
   */
  function startThread({ requestId, ...params }: ThreadStart, how: Made = {}): Promise<ThreadInfo> {
    if (how.request || !requestId) return startOrSay(params, how)
    const request = requestOf(requestId, params)
    return requests.once(request, () => startOrSay(params, { ...how, request }))
  }

  /**
   * The thread already made for this request. A replacement put away because its first message was refused isn't one:
   * asked again, another is made. `found`: told before a request for something else is refused.
   */
  async function madeFor({ prompt, attachments }: ThreadStart, { request, replacement }: Made, found?: () => void) {
    const id = request && await requests.find(request, found)
    if (!id || !replacement || !(prompt?.trim() || attachments?.length)) return id
    return isArchived(await metaOf(id)) && !await requests.sent(id, request.id) ? undefined : id
  }

  async function startOrSay(params: ThreadStart, how: Made) {
    // The same failure (no_model, a hook's refusal…) can also come from submit, after creation.
    // Tell callers when they can safely retire a pending start, even across RPC.
    let creating = false
    try {
      return await making(() => start(params, how, () => { creating = true }))
    } catch (error) {
      if (!(error instanceof RpcError)) throw error
      const { threadNotCreated: _, ...data } = error.data ?? {}
      if (creating && !error.data?.threadNotCreated) throw error
      throw new RpcError(error.kind, error.message, {
        code: error.code, hint: error.hint, data: creating ? data : { ...data, threadNotCreated: true },
      })
    }
  }

  async function start(params: ThreadStart, how: Made, creating: () => void) {
    // Asked again: it's there, so a failure from here on isn't one of a thread that wasn't made.
    const made = await madeFor(params, how, creating)
    const id = made ?? await usingFolder(folderOf(params.cwd), (move) => startInFolder(params, how, move, creating))
    const { parent, from, by, exposure, prompt, attachments } = params
    const sender = parent ?? from
    const { request } = how
    if ((prompt?.trim() || attachments?.length) && !(made && request && await requests.sent(id, request.id))) {
      try {
        await submit(id, prompt ?? '', request?.id ?? randomUUID(), undefined, attachments, { by, exposure, ...(sender ? { from: sender } : {}) }, { prompt: true })
      } catch (error) {
        // A transform can refuse the first message after publication. Retire that
        // empty replacement through normal hooks; leave the source and draft alone.
        if (how.replacement) {
          try { await archive(id) } catch (cleanup) {
            console.error(`Could not retire replacement ${id}:`, cleanup)
            throw new Error(`${error}. Could not archive thread ${id}: ${cleanup}`)
          }
        }
        // Asked for once: which thread it is, whatever became of its message.
        else if (request) throw new PromptRefused(id, error)
        throw error
      }
    }
    return infoOf(id)
  }

  async function startInFolder(
    { cwd, title, model: given, thinking, prompt, attachments, profile: profileName, noProfile, parent, parentAt, options: asked, without: leaving, hidden, by, exposure, from, conversation }: ThreadStart,
    how: Made,
    move: (folder: string) => Promise<void>,
    creating: () => void,
  ) {
    // Uploads are inline again by now (see connection.ts).
    const dir = folderOf(cwd)
    const { without, ref, loaded, kind, ownModel } = await resolveThreadRuntime({
      dir,
      ...(profileName !== undefined ? { profile: profileName } : {}),
      ...(noProfile !== undefined ? { noProfile } : {}),
      ...(given !== undefined ? { model: given } : {}),
      ...(thinking !== undefined ? { thinking } : {}),
      ...(leaving !== undefined ? { without: leaving } : {}),
      ...(conversation !== undefined ? { conversation } : {}),
      hidden: Boolean(hidden),
      fork: Boolean(how.fork),
      ...(how.profile ? { forcedProfile: how.profile } : {}),
    }, resolutionDeps, { createKindProfile: true })
    // A parent that's there (`not_found` otherwise). One on another machine can't be looked at from here: it's kept as
    // it's said, apart from `parent`, whose id would name a thread of this machine's.
    if (parent) await get(parent)
    if (parentAt) {
      if (parent) throw new RpcError('invalid', 'A parent here, or one on another machine (parentAt): not both')
      if (parentAt.machine === host.machine.id) throw new RpcError('invalid', 'parentAt names this machine: its thread is a parent here (parent)')
    }
    // Its project is the checkout (or folder) it starts in; where in it it works is the folder given, unless a hook moves it.
    const checkout = await checkoutOf(dir)
    const root = checkout?.root ?? dir
    await host.projects.discover(root).catch((error: Error) => console.error(`Projects: looking at ${root}: ${error.message}`))
    const project = host.projects.at(root)
    // Expose the resolved single external agent kind on `draft.profile.spec` (without mutating `loaded.spec`) so vendor
    // adapters' `starting` hooks always see a single `agent` string (or none for native).
    const { agent: _, ...restSpec } = loaded?.spec ?? {}
    const draftSpec = loaded ? (kind ? { ...restSpec, agent: kind } : restSpec) : undefined
    const draft: ThreadDraft = {
      cwd: dir, root, ...(checkout ? { checkout } : {}), ...(project ? { project } : {}), title: title?.trim() ?? '',
      ...(prompt ? { prompt } : {}), ...(parent ? { parent } : {}), ...(parentAt ? { parentAt: { ...parentAt } } : {}), ...(ref && draftSpec ? { profile: { ref, spec: draftSpec } } : {}),
      ...(kind ? { agent: kind } : {}),
      // Its profile's, then what it was started with.
      options: { ...clone(loaded?.spec.options), ...clone(asked) },
    }
    // Never its project's conversation, nor what its agent starts from its shell.
    const apart = conversation === false || Boolean(from && (await metaOf(from).catch(() => undefined))?.conversation === false)
    const ext: Record<string, Json> = {}
    const meta = { ...(ref ? { profile: ref } : {}), ...(without.length ? { without } : {}) } as ThreadMeta
    // A first message no model could answer: refused before anything is made, rather than leaving an empty thread.
    if ((prompt?.trim() || attachments?.length) && !kind && !(await extensions.agentOf(undefined, { ...meta, ...(ownModel ? { model: ownModel } : {}) })).model) {
      throw new RpcError('no_model', 'No model is available', { hint: 'Sign in to a provider in Settings.' })
    }
    const off = extensions.switchedOff(loaded, meta)
    // The hooks that took part, to undo what they did (`abandoned`, in reverse) if the thread isn't made after all.
    const took: ReturnType<typeof extensions.hooksFor> = []
    let id: string
    try {
      for (const hook of extensions.hooksFor(off, meta)) {
        if (!hook.value.starting) continue
        let made: ThreadStarting | void
        try {
          made = await hook.value.starting(clone(draft))
        } catch (error) {
          throw hookRefusal(hook.owner, error)
        }
        took.push(hook)
        if (made?.state !== undefined) ext[hook.owner] = clone(made.state)
        if (made?.cwd) { await move(made.cwd); draft.cwd = made.cwd }
      }
      creating()
      id = await createThread({
        title: draft.title, cwd: draft.cwd, createdAt: Date.now(), root: draft.root, ...(Object.keys(ext).length ? { ext } : {}),
        ...(ownModel ? { model: ownModel } : {}), ...(thinking ? { thinking } : {}), ...(ref ? { profile: ref } : {}), ...(kind ? { agent: kind } : {}), ...(parent ? { parent } : {}),
        ...(parentAt ? { parentAt: { machine: parentAt.machine, thread: parentAt.thread } } : {}),
        ...(without.length ? { without } : {}), ...(hidden ? { hidden: true, owner: hidden } : {}),
        ...(apart ? { conversation: false as const } : {}),
      }, { conversation: Boolean(conversation) && !by && !exposure && !from, ...how })
    } catch (error) {
      for (const hook of took.reverse()) {
        try {
          await hook.value.abandoned?.(clone(draft), clone(ext[hook.owner]))
        } catch (undoing) {
          console.error(`Extension ${hook.owner}: abandoned failed:`, undoing)
        }
      }
      throw error
    }
    // Kept from its project by a broken projects.json or project file: said in the thread, which started without it.
    const trouble = hidden ? undefined : host.projects.problemAt(root)
    if (trouble) await note(id, trouble).catch((error: Error) => console.error(`Thread ${id}: telling it of its project's trouble failed: ${error.message}`))
    return id
  }

  /**
   * A new thread with `meta`: its id, once extensions were told it's there (`started`). `conversation`: the user started
   * it from a window as its project's conversation (see `claimConversation`). `fork`: its conversation another's up to
   * entry `at`, as pi-durable forks it, with none of that one's metadata (which a fork copies) but what's said here.
   * `note`: said first in its transcript, seen. `request`: kept as what it was made for, as it's made.
   */
  async function createThread(meta: ThreadMeta, { conversation = false, fork, note: firstNote, request }: Made & { conversation?: boolean } = {}) {
    const { model, thinkingLevel } = await extensions.agentOf(undefined, meta)
    // Another kind of agent's thread has no model of Superego's: its runner answers.
    const runner = runnerOf(meta, new Set())
    const options = {
      ownership: { kind: 'ownerless' as const },
      agent: { ...(runner ? { runner } : model ? { model } : {}), ...(thinkingLevel && !runner ? { thinkingLevel } : {}), cwd: meta.cwd },
      init: async (tx: Tx, created: ConversationId) => {
        const doc = await tx.doc(ThreadDoc, created)
        if (fork) {
          // Forked, it starts with the original's: none of that is this one's but its transcript as the original showed
          // it (cleared), sent as lean if that one was.
          for (const key of Object.keys(doc)) delete (doc as Record<string, unknown>)[key]
          if (fork.cleared !== undefined) doc.cleared = fork.cleared
          if (fork.lean) doc.lean = true
        }
        Object.assign(doc, meta)
        if (firstNote) doc.seen = { entryId: Number((await tx.appendEntry(created, { kind: NOTE_ENTRY, data: { text: firstNote } })).id) }
        const cat = await tx.doc(Catalog)
        cat.ids.push(created)
        cat.index = { ...clone(cat.index ?? {}), [String(created)]: catalogEntryOf(meta) }
        if (request) cat.requests = { ...stillAsked(clone(cat.requests ?? {})), [request.id]: { thread: Number(created), asked: request.asked, at: Date.now() } }
      },
    }
    const made = fork ? await fork.conversation.fork(fork.at, options, context) : await harness.createConversation(options, context)
    const m = await mount(made.id)
    changed()
    await tell('started', String(made.id))
    // A profile made on disk since (a `lead`) may make another the conversation's.
    host.projects.recheck()
    await claimConversation(String(made.id), m, 'start', conversation)
    return String(made.id)
  }

  /** Entry `id` of a thread's transcript: none that isn't, or came before it was last cleared. */
  async function entryOf(m: Mounted, id: number) {
    if (!Number.isInteger(id) || id < (m.meta.cleared ?? 0)) return undefined
    return (await m.conversation.entries({ minEntryId: id as EntryId, maxEntryId: id as EntryId }, 1, undefined, context)).items[0]
  }

  /** The handoff a thread's model writes from its transcript; why it couldn't, when it couldn't. */
  async function writeHandoff(id: string, transcript: string): Promise<{ summary: string } | { failed: string; transcript: string }> {
    try {
      // Asked for by the user, at a point a replayed thread's script plans for: its scripted model may write it.
      const { text } = await complete({ thread: id, tier: 'thread', system: HANDOFF_PROMPT, prompt: `<transcript>\n${transcript}\n</transcript>`, maxTokens: 4000, timeout: 180_000 }, { scripted: true })
      if (!text) throw new Error('its model wrote nothing')
      return { summary: text }
    } catch (error) {
      const failed = error instanceof Error ? error.message : String(error)
      console.error(`The handoff of thread ${id} couldn't be written:`, error)
      return { failed, transcript }
    }
  }

  /**
   * A thread made from thread `id` (`m`), as a handoff or a fork makes one: titled as it is with ` (<suffix>)` (once),
   * in its folder (where it works: not a worktree of its own), with its very profile (`profileFor`), model, thinking
   * and parent; `without`, what it goes without, and `how`, as `startThread` takes them.
   */
  async function startFrom(id: string, m: Mounted, suffix: string, without: Pick<ThreadStart, 'without'> = {}, how: Made = {}) {
    const { title } = info(id, m)
    const profile = await profileFor(id)
    return startThread({
      cwd: m.meta.cwd, title: title.endsWith(` (${suffix})`) ? title : `${title} (${suffix})`, noProfile: true,
      ...(m.meta.model ? { model: m.meta.model } : {}), ...(m.meta.thinking ? { thinking: m.meta.thinking } : {}),
      ...(m.meta.parent ? { parent: m.meta.parent } : {}), ...(m.meta.parentAt ? { parentAt: m.meta.parentAt } : {}),
      ...(m.meta.conversation === false ? { conversation: false } : {}),
      options: { worktrees: false }, ...without,
    }, { ...how, ...(profile ? { profile } : {}) })
  }

  /**
   * Start a fresh thread from one that can't go on (`thread.handoff`): in the same folder, with its profile, model and
   * parent, its first message a handoff its model writes from the old one's transcript (handoff.ts). The old one links
   * to it, and it takes over: the old one's children (they report to it now) and its extensions' state (its worktree).
   * With a `requestId`, asked again it goes on from where it got to.
   */
  const handoff = (thread: string, requestId?: string): Promise<{ thread: string; refused?: string }> => {
    const request = requestId ? requestOf(requestId, { handoff: thread }) : undefined
    return requests.once(request, async () => {
      const made = request && await requests.find(request)
      if (made && (await metaOf(thread)).continuedIn === made && await requests.sent(made, request.id)) return { thread: made }
      return handOff(thread, request, made)
    })
  }
  const handOff = (thread: string, request: ThreadRequest | undefined, made: string | undefined) => reserved(thread, async (id) => {
    const m = await get(id)
    if (isArchived(m.meta)) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to start a fresh thread from it.' })
    if (m.meta.hidden) throw new RpcError('invalid', 'An extension\'s own thread can\'t be continued in another')
    if (m.meta.agent) throw new RpcError('invalid', `${extensions.kindTitle(m.meta.agent)} threads can't be continued from here`)
    if (m.meta.continuedIn && m.meta.continuedIn !== made) throw new RpcError('invalid', `It's continued in thread ${m.meta.continuedIn} already`)
    const old = info(id, m)
    const transcript = transcriptOf((await m.conversation.context(context)).messages)
    const written = await writeHandoff(id, transcript)
    const fresh = made ? await infoOf(made) : await startFrom(id, m, 'continued', {}, { ...(request ? { request } : {}) })
    const transfer = input(async (next: string) => {
      if (isArchived(await metaOf(next))) throw new RpcError('archived', 'The new thread was archived before handoff')
      const linked = m.meta.continuedIn === next
      // Move, never copy then delete: a claim or receipt committed between those writes could be lost
      // or leave the successor free to deliver a note the source already claimed.
      const successor = await get(next)
      const moved = await harness.commit(async (tx) => {
        const source = await tx.doc(ThreadDoc, m.conversation.id)
        const destination = await tx.doc(ThreadDoc, successor.conversation.id)
        destination.continues = id
        if (source.ext) destination.ext = { ...clone(source.ext), ...destination.ext }
        source.continuedIn = next
        delete source.ext
        return { source: clone(source), destination: clone(destination) }
      }, context)
      m.meta = moved.source
      successor.meta = moved.destination
      invalidateInfo(id)
      invalidateInfo(next)
      changed()
      for (const [child, c] of mounted) if (c.meta.parent === id) await updateMeta(child, (meta) => { meta.parent = fresh.id })
      if (!linked) await note(id, `Continued in ${linkTo(fresh)}.`)
      const words = handoffMessage(linkTo(old), written)
      try {
        await submit(fresh.id, words, request?.id ?? randomUUID(), undefined, [], { from: id })
      } catch (error) {
        // It has taken over all the same: whoever asked follows it there, and what it was to be told is there to read.
        if (!request) throw error
        console.error(`Handing thread ${id} off to ${fresh.id}: its first message was refused:`, error)
        const refused = error instanceof Error ? error.message : String(error)
        await note(next, `The handoff wasn't sent: ${refused}. It said:\n\n${words}`)
        return { thread: fresh.id, refused }
      }
      return { thread: fresh.id }
    })
    return transfer(fresh.id)
  }, { purpose: 'handoff' })

  /**
   * Build a deterministic, editable sibling handoff draft (`thread.handoffDraft`): read-only, zero inference, preserves
   * the source thread untouched, and never transfers attachments, panes, browser state, or vendor sessions.
   */
  const handoffDraft = input(async (id: string, { at }: { at?: number | undefined } = {}) => {
    const m = await get(id)
    if (m.meta.hidden || m.meta.owner) throw new RpcError('invalid', "An extension's own thread can't be handed off")
    if (at !== undefined && !(await entryOf(m, at))) {
      throw new RpcError('not_found', `No entry ${at} in thread ${id}'s transcript`)
    }
    const threadInfo = info(id, m)
    const minEntryId = (m.meta.cleared ?? 0) as EntryId
    const maxEntryId = at !== undefined ? (at as EntryId) : undefined
    const entries: EntryRecord[] = []
    let cursor: Cursor | undefined
    do {
      const page = await m.conversation.entries(
        { order: 'ascending', minEntryId, ...(maxEntryId !== undefined ? { maxEntryId } : {}) },
        200, cursor, context,
      )
      entries.push(...page.items)
      cursor = page.next
    } while (cursor !== undefined)
    const runtime = threadInfo.agent?.title ?? 'Superego'
    const title = threadInfo.title.endsWith(' (handoff)') ? threadInfo.title : `${threadInfo.title} (handoff)`
    const built = buildSiblingHandoff(entries, { title: threadInfo.title, runtime, ...(at !== undefined ? { at } : {}) })
    return {
      title,
      cwd: m.meta.cwd,
      prompt: built.prompt,
      source: { thread: id, title: threadInfo.title, runtime, ...(at !== undefined ? { at } : {}) },
      omitted: built.omitted,
    }
  })

  /**
   * Branch a thread (`thread.fork`): a new one with its conversation up to an entry of its transcript, as pi-durable forks
   * it (the model sees what it saw then), in the same folder, with its profile, model, thinking, parent and what it goes
   * without. `at`: up to and with that entry (Fork after this); `before`: up to the entry before it (Fork & edit), or,
   * with nothing before it in the transcript, an empty thread. The original stays as it is: its transcript, children and
   * extensions' state (its worktree, which the fork works in without owning). Archived or working, it can be forked:
   * what's committed is.
   */
  const fork = input(async (id: string, { before, at }: { before?: number | undefined; at?: number | undefined }) => {
    const m = await get(id)
    if (m.meta.agent) throw new RpcError('invalid', `${extensions.kindTitle(m.meta.agent)} threads can't be forked`)
    if (m.meta.hidden) throw new RpcError('invalid', 'An extension\'s own thread can\'t be forked')
    if ((before === undefined) === (at === undefined)) throw new RpcError('invalid', 'Fork at an entry, or before one: one of them')
    const entry = (before ?? at)!
    const shown = await entryOf(m, entry)
    if (!shown) throw new RpcError('not_found', `No entry ${entry} in thread ${id}'s transcript`)
    // Before the first entry of its transcript (since it was last cleared), nothing is kept: an empty thread.
    const from = at !== undefined ? shown : (await m.conversation.entries({ order: 'descending', maxEntryId: (entry - 1) as EntryId }, 1, undefined, context)).items[0]
    const kept = from && Number(from.id) >= (m.meta.cleared ?? 0) ? from.id : undefined
    const fresh = await startFrom(id, m, 'fork', { ...(m.meta.without?.length ? { without: m.meta.without } : {}) }, {
      note: `Forked from ${linkTo(info(id, m))}.`,
      ...(kept !== undefined ? { fork: { conversation: m.conversation, at: kept, cleared: m.meta.cleared, lean: m.meta.lean } } : {}),
    })
    return { thread: fresh.id }
  })

  return { startThread, madeFor, resolveStart, handoff, handoffDraft, fork }
}
