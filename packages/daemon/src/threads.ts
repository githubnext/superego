// The threads: each mounted as it's first reached (its conversation, and a watch that keeps its status current), what
// clients see of it, and what's done with it: started, sent to, archived and back, cleared, its panes; the extensions'
// hooks told along the way, and the threads waiting on a provider's sign-in retried when it comes.
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { InboxDoc, LiveDoc, type Conversation, type ConversationId, type ConversationRecord, type ConversationView, type Cursor, type EntryId, type EntryRecord, type Harness, type InboxItem, type LiveState, type SubmissionId, type Tx } from '@earendil-works/pi-durable'
import { CONVERSATION_PROFILE_SETTING, DEFAULT_CONVERSATION_PROFILE, deriveStatus, linkTo, MESSAGE_ENTRY, nearestThinking, signedBy, NOTE_ENTRY, RpcError, type Attachment, type Exposure, type Json, type MessageData, type MessageOrigin, type NewThread, type Note, type Pane, type ProviderRejection, type ReturnedMessage, type SnoozeWoke, type ThreadFailure, type ThreadInfo, WAKES_PER_HOUR, waitingIn, wantsUser } from '@superegotools/protocol'
import type { UserMessage } from '@earendil-works/pi-ai'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { attachmentsDir, attachmentsIn, contentOf } from './attachments.ts'
import type { ExtensionHost } from './extension-host.ts'
import { reportAdmission } from './extension.ts'
import type { ArchiveNote, ArchiveNotes, DaemonApi, MessageBlock, OutgoingMessage, ThreadDraft, ThreadNotice as NoticeInput, ThreadActivity, ThreadStarting, ThreadStop, WakeBudget, Woken } from './extension.ts'
import { usingFolder } from './checkout-use.ts'
import { checkoutOf } from './git.ts'
import { Catalog, clone, context, dropStale, shortPath, stateOf, ThreadDoc, type CatalogEntry, type Host, type Mounted, type ThreadMeta } from './host.ts'
import { renameIn } from './renamed.ts'
import { titleOf } from './names.ts'
import type { InstalledHost } from './installed.ts'
import type { ProfileHost } from './profile-host.ts'
import { currentRef, findProfile, profileThere, relocated, whoseProfile, type ProfileRef } from './profiles.ts'
import { lastRun, newsWalk, noteRecap, recapOf, startsRun } from './recap.ts'
import { failureKind } from './request-budget.ts'
import { buildSiblingHandoff, handoffMessage, HANDOFF_PROMPT, transcriptOf } from './handoff.ts'
import { pickModel, runCompletion, type Completion, type CompletionRequest } from './complete.ts'
import { isBundledLeadRole, LEAD_COMPATIBLE_KINDS, predictThreadRuntime, resolveThreadRuntime } from './runtime-resolution.ts'
import { replayAnswers } from './replay.ts'
import { opsWithoutPixels, withoutPixels } from './window-images.ts'

type Usage = { cost?: { total?: number } }
/** Everything a thread spent: every model's answers and every tool's own usage. */
const costOf = (usage: { models?: Record<string, Usage>; tools?: Record<string, Usage> } | undefined) =>
  usage && [...Object.values(usage.models ?? {}), ...Object.values(usage.tools ?? {})].reduce((sum, u) => sum + (u.cost?.total ?? 0), 0)

/** A pane's params as given: models sometimes send them as a string of JSON, which is taken for what it says. */
export function paneParams(params: unknown): Json {
  if (typeof params !== 'string') return params as Json
  try { return JSON.parse(params) as Json } catch { throw new RpcError('invalid', 'params must be an object') }
}

/** An origin with only what it says: no undefined keys, to keep in an entry. */
/** How long a message just sent may wait for its run to start before `thread.read`'s wait stops waiting for it. */
const STARTING = 10_000

/**
 * A notice as its thread's agent is told it (`threads.notice`): whose it is, and that it isn't the user's words. Its
 * text may carry others' words (a process's output, a pull request's title): a `<notice` or `</notice` tag in it is
 * defused (`&lt;`), so it can't close the wrapper and read as from outside it, nor open one of its own.
 */
export const noticeForAgent = (from: string, text: string) => {
  const by = from.replace(/["<>\r\n]/g, (c) => c === '"' ? "'" : ' ')
  return `<notice from="${by}">\n${text.replace(/<(?=\s*\/?\s*notice\b)/gi, '&lt;')}\n</notice>\n(A notice ${by} showed the user in this thread, not a message from them.)`
}

const originOf = ({ by, from, exposure }: MessageOrigin): MessageOrigin => ({ ...(by ? { by } : {}), ...(from ? { from } : {}), ...(exposure ? { exposure } : {}) })
/** Only submitted messages and notices that woke the agent are inputs, queued or already placed.
 * `null`: an input without a known sender. Never attribute it to an earlier message. */
function inputOrigin(entry?: { kind: string; data?: unknown }): MessageOrigin | null | undefined {
  if (entry?.kind === MESSAGE_ENTRY) return originOf((entry.data ?? {}) as MessageOrigin)
  const note = entry?.kind === NOTE_ENTRY ? entry.data as Note | undefined : undefined
  if (note?.wake) return note.by ? { by: note.by } : null
  return undefined
}

/**
 * How the message tool call `callId` answers came, by a thread's transcript, newest entry first: the input before the
 * model's message that made the call (`{}` for a window's user). Any
 * other user-role message (a compaction's summary, a reset's handoff, a hook's continuation) isn't an input, and the
 * walk goes on past it. Undefined when the call isn't among them, or no input is before it: refused, for a guard.
 */
export function answeredBy(entries: readonly Pick<EntryRecord, 'kind' | 'data' | 'model'>[], callId: string): MessageOrigin | undefined {
  let found = false
  for (const entry of entries) {
    for (const message of [...entry.model ?? []].reverse() as { role?: string; content?: unknown }[]) {
      if (!found) {
        found = message.role === 'assistant' && Array.isArray(message.content) && message.content.some((c: { type?: string; id?: string }) => c.type === 'toolCall' && c.id === callId)
        continue
      }
      if (message.role === 'user') {
        const origin = inputOrigin(entry)
        if (origin !== undefined) return origin ?? undefined
      }
    }
  }
  return undefined
}

/** A tool call's states in its round while it runs (not waiting its turn, nor done): parked ones are still in it. */
const RUNNING = new Set(['running', 'sleeping', 'waiting'])
/** The arguments that say what a call is on, first found first: a command, a path, a URL, a search, an id, a title. */
const SUBJECTS = ['command', 'path', 'file_path', 'url', 'query', 'pattern', 'id', 'title']

/** The calls of a tool round running now, each with when it was first seen running (kept from `before`). */
export function callsRunning(live: LiveState | undefined, before?: Map<string, number>, now = Date.now()): Map<string, number> | undefined {
  const running = live?.run ? (live.tools ?? []).filter((s) => RUNNING.has(s.status)) : []
  if (!running.length) return undefined
  return new Map(running.map((s) => [s.callId, before?.get(s.callId) ?? now]))
}

/** What a call is on, from its arguments: the first of `SUBJECTS` that's text, its first line, cut short. */
export function subjectOf(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const found = SUBJECTS.map((key) => (args as Record<string, unknown>)[key]).find((v): v is string => typeof v === 'string' && v.trim() !== '')
  if (!found) return undefined
  const line = found.trim().split('\n')[0]!
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

/** A call's `command` argument whole, trimmed, if it has one. */
export function commandOf(args: unknown): string | undefined {
  const command = args && typeof args === 'object' ? (args as Record<string, unknown>).command : undefined
  return typeof command === 'string' && command.trim() ? command.trim() : undefined
}

/**
 * A new thread as `startThread` takes it: an extension's attachments are inline (it has no connection to upload on).
 * `from`: the thread whose agent asked, through its shell's command line, when that isn't its parent.
 */
export type ThreadStart = Omit<NewThread, 'attachments'> & { attachments?: Attachment[]; hidden?: string; by?: string; exposure?: Exposure; from?: string }
/**
 * How a thread is made, besides what it's started with (`thread.fork`, `thread.handoff`): `profile`, the very profile
 * another thread runs (found where it is, not by name from the folder: a worktree hasn't its checkout's untracked
 * project profiles); `fork`, its conversation another's up to entry `at` (with that one's `cleared` and `lean`); `note`,
 * said first in its transcript.
 */
type Made = { replacement?: boolean; profile?: ProfileRef; fork?: { conversation: Conversation; at: EntryId; cleared?: number; lean?: boolean }; note?: string }

export function createThreads(host: Host, { harness, extensions, profiles, installed }: { harness: Harness; extensions: ExtensionHost; profiles: ProfileHost; installed: InstalledHost }) {
  const { options, agent, mounted, changed, defaultCwd, profileSources, folderOf } = host
  // Shared during input preparation and submission, exclusive from the idle check through archive hooks
  // and unmount. Never wait behind a hook: it may itself be trying to send to the same thread.
  const reservations = new Map<string, { purpose: 'archive' | 'handoff'; released: Promise<void> }>()
  const entering = new Map<string, number>()
  function input<A extends unknown[], R>(run: (id: string, ...args: A) => Promise<R>) {
    return async (thread: string, ...args: A) => {
      const id = String(Number(thread))
      const reservedFor = reservations.get(id)
      if (reservedFor) throw new RpcError('busy', reservedFor.purpose === 'archive' ? 'This thread is being archived' : 'This thread is being handed off')
      entering.set(id, (entering.get(id) ?? 0) + 1)
      try { return await run(id, ...args) } finally {
        const left = entering.get(id)! - 1
        if (left) entering.set(id, left)
        else {
          entering.delete(id)
          const m = mounted.get(id)
          if (m) archiveIfDone(id, m)
        }
      }
    }
  }
  const resume = input(async (_id, m: Mounted) => m.conversation.submit({ type: 'continue' }, context))
  /** The transcript watches open on each thread, to end when it's cleared (clients then watch again). */
  const transcriptWatches = new Map<string, Set<() => unknown>>()

  /**
   * The conversations a task made (a subagent's), each by the conversation it was made in: how `threadOf` finds the
   * thread one belongs to. Heard as they're made; the ones made before this process, read at start (`learnConversations`).
   */
  const madeIn = new Map<number, number>()
  const learn = ({ id, owner }: ConversationRecord) => { if (owner) madeIn.set(Number(id), Number(owner.conversationId)) }
  harness.observeCommits({ advance: ({ changes }) => { for (const c of changes) if (c.type === 'conversation') learn(c.value) }, end: () => {} })
  async function learnConversations() {
    let cursor: Cursor | undefined
    do {
      const page = await harness.commit((tx) => tx.scanConversations({}, 500, cursor), context)
      page.items.forEach(learn)
      cursor = page.next
    } while (cursor !== undefined)
  }
  /** The thread a conversation belongs to: its own, or, a subagent's, the thread at the top of what made it. */
  function threadOf(conversationId: number): string | undefined {
    for (let id: number | undefined = conversationId, hops = 0; id !== undefined && hops <= madeIn.size; id = madeIn.get(id), hops++) {
      if (mounted.has(String(id))) return String(id)
    }
    return undefined
  }

  /** Lightweight catalog entry derived from a thread's metadata, kept in `Catalog.index` to avoid mounting archived threads. */
  const catalogEntryOf = (meta: Pick<ThreadMeta, 'archived' | 'hidden' | 'archivedAt'>): CatalogEntry => ({
    ...(meta.archived ? { archived: true } : {}),
    ...(meta.hidden ? { hidden: true } : {}),
    ...(meta.archivedAt !== undefined ? { archivedAt: meta.archivedAt } : {}),
  })

  /** Cached `ThreadInfo` for mounted threads, invalidated on any `host.changed()`. */
  let infoCacheVersion = 0
  const infoCache = new Map<string, { version: number; value: ThreadInfo }>()
  host.onChanged(() => { infoCacheVersion++; infoCache.clear() })

  /**
   * Compact snapshot of the `absorb()`-derived fields that actually appear in `ThreadInfo`, so pure streaming token
   * deltas (`pi.live.generation`) don't trigger `changed()` and rebuild every `threads.watch` list.
   */
  const absorbKeyOf = (m: Mounted) => {
    const f = m.live?.run ? undefined : m.live?.runFailure
    return `${m.live?.run ? 1 : 0}|${f?.taskId ?? ''}|${f?.reason ?? ''}|${f?.detail ?? ''}|${m.failed?.taskId ?? ''}:${m.failed?.times ?? ''}|${m.activeAt ?? ''}|${m.model ?? ''}|${m.provider ?? ''}|${m.thinking ?? ''}|${m.cost ?? ''}|${m.news ?? ''}|${m.recap ?? ''}`
  }

  /**
   * Unmount a thread (when archived): stop its live `conversation.watch`, drop it from `host.mounted` and clear
   * per-thread in-memory caches (`readAt`, `infoCache`, `needing`).
   */
  async function unmount(id: string) {
    const m = mounted.get(id)
    mounted.delete(id)
    infoCache.delete(id)
    readAt.delete(id)
    needing.delete(id)
    forgetSnooze(id)
    // Stopping a watch that already ended (e.g. during teardown) is a no-op; surface real errors.
    if (m) await m.stop().catch((error) => { console.error(`Stopping watch for unmounted thread ${id}:`, error) })
  }

  /**
   * Read an archived (unmounted) thread's `ThreadInfo` directly from its durable `ThreadDoc` snapshot without
   * opening a live `conversation.watch`. Falls back to `mounted` if currently mounted.
   */
  async function infoUnmounted(id: ConversationId): Promise<ThreadInfo | undefined> {
    const key = String(id)
    const m = mounted.get(key)
    if (m) return info(key, m)
    const meta = await harness.snapshot(ThreadDoc, id, context)
    if (!meta) return undefined
    const app = meta.profile?.scope === 'app' ? currentRef(meta.profile, profileSources.roots()) : undefined
    const effective = app && app.dir !== meta.profile!.dir ? { ...meta, profile: app } : meta
    const without = extensions.withoutFor(key, effective)
    const root = effective.root ?? effective.cwd
    return {
      id: key, title: effective.title || 'New thread', cwd: effective.cwd, createdAt: effective.createdAt,
      activeAt: Math.max(effective.archivedActiveAt ?? 0, effective.createdAt),
      ...(effective.model || effective.thinking ? { chosen: { ...(effective.model ? { model: effective.model } : {}), ...(effective.thinking ? { thinking: effective.thinking } : {}) } } : {}),
      ...(effective.profile ? { profile: effective.profile } : {}),
      ...extensions.modelFromOf(key, effective),
      ...(effective.panes?.length ? { panes: effective.panes, ...(effective.pane ? { pane: effective.pane } : {}) } : {}),
      ...(effective.width !== undefined ? { width: effective.width } : {}), ...(effective.lastWidth !== undefined ? { lastWidth: effective.lastWidth } : {}),
      ...(effective.paneLayout ? { paneLayout: effective.paneLayout } : {}),
      project: projectOf(root),
      ...extensions.factsOf(key, effective, without),
      ...extensions.quietOf(key, effective, without),
      ...(effective.archived ? { archived: true, ...(effective.archivedAt ? { archivedAt: effective.archivedAt } : {}) } : {}),
      ...(effective.hidden ? { hidden: true, ...(effective.owner ? { owner: effective.owner } : {}) } : {}),
      ...(effective.parent ? { parent: effective.parent } : {}),
      ...(effective.parentAt ? { parentAt: effective.parentAt } : {}),
      ...(effective.lean ? { lean: true as const } : {}),
      ...(effective.continues ? { continues: effective.continues } : {}), ...(effective.continuedIn ? { continuedIn: effective.continuedIn } : {}),
      ...(without.size ? { without: [...without].sort() } : {}),
      ...extensions.kindInfoOf(key, effective, without),
      status: effective.archivedStatus ?? { state: 'idle' },
    }
  }

  /** Ensure every id in `Catalog` has an entry in `Catalog.index` (backfilling legacy databases once). */
  async function catalogWithIndex(): Promise<{ ids: number[]; index: Record<string, CatalogEntry> }> {
    const catalog = await harness.snapshot(Catalog, context)
    const ids = catalog?.ids ?? []
    const existing = catalog?.index ?? {}
    const missing = ids.filter((id) => !Object.hasOwn(existing, String(id)))
    if (!missing.length) return { ids, index: existing }
    const backfilled: Record<string, CatalogEntry> = {}
    for (const id of missing) {
      const key = String(id)
      const m = mounted.get(key)
      const meta = m?.meta ?? await harness.snapshot(ThreadDoc, id as ConversationId, context)
      backfilled[key] = meta ? catalogEntryOf(meta) : {}
    }
    const merged = await harness.commit(async (tx) => {
      const doc = await tx.doc(Catalog)
      const next: Record<string, CatalogEntry> = { ...clone(doc.index ?? {}) }
      for (const [key, entry] of Object.entries(backfilled)) {
        if (!Object.hasOwn(next, key)) next[key] = entry
      }
      doc.index = next
      return next
    }, context)
    return { ids, index: merged }
  }

  /** Threads being mounted: two asking at once get the one, watched once (else each run is told twice). */
  const mounting = new Map<string, Promise<Mounted>>()
  async function mount(id: ConversationId): Promise<Mounted> {
    const key = String(id)
    const existing = mounted.get(key) ?? mounting.get(key)
    if (existing) return existing
    const next = mountAnew(id).finally(() => mounting.delete(key))
    mounting.set(key, next)
    return next
  }
  async function mountAnew(id: ConversationId) {
    const key = String(id)
    const conversation = await harness.conversation(id, context)
    if (!conversation) throw new RpcError('not_found', `No thread ${key}`)
    // A one-entry window is enough to know the newest entry and the live run.
    const watch = await conversation.watch(context, { min: 1, max: 2 })
    const entry: Mounted = {
      conversation,
      meta: (await harness.snapshot(ThreadDoc, id, context)) ?? { title: '', cwd: defaultCwd, createdAt: 0 },
      stop: () => watch.stop(),
    }
    // Kept by an older daemon, read by nothing now, or under a renamed extension's old name: gone from what's kept too,
    // or moved to the new name.
    const upgrade = (meta: ThreadMeta) => [dropStale(meta), renameIn(meta)].some(Boolean)
    if (upgrade(clone(entry.meta))) {
      entry.meta = await conversation.commit(async (tx) => {
        const meta = await tx.doc(ThreadDoc, conversation.id)
        upgrade(meta)
        return clone(meta)
      }, context)
    }
    // The app's own profile where this build has it, as it's read (archived threads' too): an update moves its folder,
    // and sweeps the old one away. Found again by name, said nothing of (see rebound).
    const app = entry.meta.profile?.scope === 'app' ? currentRef(entry.meta.profile, profileSources.roots()) : undefined
    if (app && app.dir !== entry.meta.profile!.dir) {
      entry.meta = await conversation.commit(async (tx) => {
        const meta = await tx.doc(ThreadDoc, conversation.id)
        if (meta.profile?.scope === 'app') meta.profile = currentRef(meta.profile, profileSources.roots())
        return clone(meta)
      }, context)
    }
    let lastAbsorbKey = ''
    const absorb = (view: ConversationView, notify = true) => {
      const wasRunning = Boolean(entry.live?.run)
      entry.live = view.docs['pi.live'] as LiveState | undefined
      const running = Boolean(entry.live?.run)
      entry.calls = callsRunning(entry.live, entry.calls)
      const last = view.entries.at(-1)
      // Activity is a run starting, a run ending, or a new entry while idle (not every intermediate tool-result or
      // assistant turn entry mid-run, which would churn the thread list on every step while status is already `working`).
      // A message's own timestamp survives restarts.
      if (running && !wasRunning) {
        entry.activeAt = Date.now()
      } else if (!running && (wasRunning || last?.id !== entry.lastEntryId)) {
        entry.activeAt = (last?.model?.at(-1) as { timestamp?: number } | undefined)?.timestamp ?? Date.now()
      }
      entry.lastEntryId = last?.id
      const ran = view.docs['pi.agent'] as { model?: { modelId?: string; provider?: string }; thinkingLevel?: string } | undefined
      entry.model = ran?.model?.modelId
      entry.provider = ran?.model?.provider
      entry.thinking = ran?.thinkingLevel
      if (running && !wasRunning) entry.ranWith = entry.provider === undefined ? undefined : agent.credentialOf(entry.provider)
      entry.cost = costOf(view.docs['pi.usage'] as Parameters<typeof costOf>[0])
      heedFailure(key, entry)
      const nextKey = absorbKeyOf(entry)
      if (nextKey !== lastAbsorbKey) {
        lastAbsorbKey = nextKey
        infoCache.delete(key)
        if (notify) changed()
      }
    }
    absorb(watch.value, false)
    // Done when it's mounted (it answered while the daemon was down, or before): what it did, too.
    if (!entry.meta.archived && !entry.live?.run) await heedNews(key, entry)
    lastAbsorbKey = absorbKeyOf(entry)
    watch.start(async (call) => {
      if (call.kind !== 'value') return
      const wasRunning = Boolean(entry.live?.run)
      // A run ending (or an answer coming without one): what it did, worked out before clients hear it's done.
      if (!(call.value.docs['pi.live'] as LiveState | undefined)?.run && (wasRunning || call.value.entries.at(-1)?.id !== entry.lastEntryId)) {
        await heedNews(key, entry)
      }
      absorb(call.value)
      // A run starting or ending, as the extensions' hooks hear it (one resumed after a restart was running already).
      const running = Boolean(entry.live?.run)
      if (running !== wasRunning) tellLater(running ? 'turnStart' : 'turnEnd', key)
      if (wasRunning && !running && entry.meta.profile) profiles.afterRun(entry.meta.profile.dir)
      if (running && !wasRunning) void claimConversation(key, entry, 'run')
      archiveIfDone(key, entry)
    })
    mounted.set(key, entry)
    changed()
    archiveIfDone(key, entry)
    armSnooze(key, entry)
    // Its root's project file looked at, once a run: a repository that holds one is a project.
    const root = rootOf(entry)
    if (!host.projects.seen(root)) void host.projects.discover(root).catch((error: Error) => console.error(`Projects: looking at ${root}: ${error.message}`))
    return entry
  }

  /** What clients see of a thread; cached per mounted thread until `host.changed()` or its own state changes. */
  const info = (id: string, m: Mounted, without?: Set<string>): ThreadInfo => {
    if (!without) {
      const cached = infoCache.get(id)
      if (cached && cached.version === infoCacheVersion) return cached.value
    }
    const off = without ?? extensions.withoutFor(id, m.meta)
    const built: ThreadInfo = {
      id, title: m.meta.title || 'New thread', cwd: m.meta.cwd, createdAt: m.meta.createdAt,
      activeAt: Math.max(m.activeAt ?? 0, m.meta.createdAt),
      ...(m.model ? { model: m.model, ...(m.provider ? { provider: m.provider } : {}), ...(m.thinking ? { thinking: m.thinking } : {}) } : {}), ...(m.cost ? { cost: m.cost } : {}),
      ...(m.meta.model || m.meta.thinking ? { chosen: { ...(m.meta.model ? { model: m.meta.model } : {}), ...(m.meta.thinking ? { thinking: m.meta.thinking } : {}) } } : {}),
      ...(m.meta.profile ? { profile: m.meta.profile } : {}),
      ...extensions.modelFromOf(id, m.meta),
      ...(m.meta.panes?.length ? { panes: m.meta.panes, ...(m.meta.pane ? { pane: m.meta.pane } : {}) } : {}),
      ...(m.meta.width !== undefined ? { width: m.meta.width } : {}), ...(m.meta.lastWidth !== undefined ? { lastWidth: m.meta.lastWidth } : {}),
      ...(m.meta.paneLayout ? { paneLayout: m.meta.paneLayout } : {}),
      project: projectOf(rootOf(m)),
      ...extensions.factsOf(id, m.meta, off),
      ...extensions.quietOf(id, m.meta, off),
      ...(m.meta.archived ? { archived: true, ...(m.meta.archivedAt ? { archivedAt: m.meta.archivedAt } : {}) } : {}),
      ...(m.meta.hidden ? { hidden: true, ...(m.meta.owner ? { owner: m.meta.owner } : {}) } : {}),
      ...(m.meta.snoozed ? { snoozed: { at: m.meta.snoozed.at, ...(m.meta.snoozed.until !== undefined ? { until: m.meta.snoozed.until } : {}) } } : {}),
      ...(m.meta.unsnoozed ? { unsnoozed: { ...m.meta.unsnoozed } } : {}),
      ...(m.meta.parent ? { parent: m.meta.parent } : {}),
      ...(m.meta.parentAt ? { parentAt: m.meta.parentAt } : {}),
      ...failureOf(m),
      ...(m.meta.lean ? { lean: true as const } : {}),
      ...(m.meta.continues ? { continues: m.meta.continues } : {}), ...(m.meta.continuedIn ? { continuedIn: m.meta.continuedIn } : {}),
      ...(off.size ? { without: [...off].sort() } : {}),
      // A thread of another kind of agent: what it runs on, as its kind says.
      ...extensions.kindInfoOf(id, m.meta, off),
      status: deriveStatus({ live: m.live, lastEntryId: m.live?.run ? undefined : m.news, seen: m.meta.seen, ...extensions.blockedOf(id, off, m.meta), ...signInOf(id, m), ...(m.recap ? { recap: m.recap } : {}) }),
    }
    if (!without) infoCache.set(id, { version: infoCacheVersion, value: built })
    return built
  }
  /** How a thread's last run failed, while it stands so (`ThreadInfo.failure`). */
  const failureOf = (m: Mounted): { failure?: ThreadFailure } => {
    const failure = m.live?.run ? undefined : m.live?.runFailure
    if (!failure || failure.reason === 'aborted') return {}
    const detail = failure.detail ?? failure.reason
    return { failure: { kind: failureKind(detail), detail, times: m.failed?.taskId === failure.taskId ? m.failed.times : 1 } }
  }
  /**
   * What's new in a thread for the user, as a run ends or an entry comes without one (and as it's mounted): its newest
   * entry worth a look (`newsWalk`), walked back from its newest to what was walked before (or seen, or cleared), and
   * what that run did (`recap`). A run that only went about routine (a lane's report, an extension's wake) and ended
   * without a word leaves it as it was: not done, not unread.
   */
  async function heedNews(id: string, m: Mounted) {
    try {
      const stop = Math.max(m.walked ?? -1, m.meta.seen?.entryId ?? -1, (m.meta.cleared ?? 0) - 1)
      const step = newsWalk()
      let cursor: Cursor | undefined
      let newest: number | undefined
      let found: number | undefined
      walk: do {
        const page = await m.conversation.entries({ order: 'descending', minEntryId: (stop + 1) as EntryId }, 50, cursor, context)
        for (const entry of page.items) {
          // An input with nothing after it yet: its run is about to start, and says what's new when it ends.
          if (newest === undefined && startsRun(entry)) return
          newest ??= Number(entry.id)
          found = step(entry)
          if (found !== undefined) break walk
        }
        cursor = page.next
      } while (cursor !== undefined)
      if (newest !== undefined) m.walked = newest
      if (found === undefined || found === m.news) return
      m.news = found
      m.recap = await runRecap(id, m, found)
    } catch (error) {
      console.error(`Thread ${id}: working out what's new in it failed:`, error)
      // Said where the user looks, rather than its status left as it was: unread up to its newest entry, its line why.
      if (m.lastEntryId !== undefined) m.news = m.lastEntryId
      m.recap = `Couldn't tell what's new here: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  /**
   * What a thread's run did, in a line: its extensions' recap of it (those it doesn't go without), else its answer's
   * first sentence; the run that ends with `upTo` (its news), when given.
   */
  async function runRecap(id: string, m: Mounted, upTo?: number) {
    try {
      const { items } = await m.conversation.entries({ order: 'descending', ...(upTo !== undefined ? { maxEntryId: upTo as EntryId } : {}) }, 50, undefined, context)
      const since = items.filter((entry) => Number(entry.id) >= (m.meta.cleared ?? 0))
      // A note since (an extension's notice, say) is what's new: it says it.
      const noted = noteRecap(since[0])
      if (noted) return noted
      const run = lastRun(since)
      const without = extensions.withoutFor(id, m.meta)
      return recapOf({ thread: id, ...run }, extensions.recapsFor(without, m.meta))
    } catch (error) {
      console.error(`Thread ${id}: its recap failed:`, error)
      return undefined
    }
  }
  /**
   * A run that failed for its credentials: its thread waits for sign-in to the provider (whose turns then fail at once)
   * until those change or someone retries. Each failure once; those there before the thread was watched were heard of
   * before (or are too old to wait on). A thread that runs again, or answers, no longer waits.
   */
  function heedFailure(id: string, m: Mounted) {
    const failure = m.live?.run ? undefined : m.live?.runFailure
    const fresh = failure && m.failure !== undefined && failure.taskId !== m.failure
    m.failure = failure?.taskId ?? null
    // Counted: the same failure again and again is one more of the same won't fix.
    if (failure && failure.reason !== 'aborted') {
      const detail = failure.detail ?? failure.reason
      if (failure.taskId !== m.failed?.taskId) m.failed = { taskId: failure.taskId, detail, times: m.failed?.detail === detail ? m.failed.times + 1 : 1 }
    } else if (!m.live?.run) m.failed = undefined
    if (fresh && failure.reason === 'model_error' && m.provider && agent.rejected(m.provider, id, failure.taskId, failure.detail, m.ranWith)) return
    if (!agent.rejections.waiting(id, failure?.taskId)) agent.rejections.release(id)
  }
  const waitingOn = (id: string, m: Mounted) => m.live?.run ? undefined : agent.rejections.waiting(id, m.live?.runFailure?.taskId)
  const signInOf = (id: string, m: Mounted) => {
    const rejection = waitingOn(id, m)
    return rejection ? { signIn: rejection.summary } : {}
  }
  /** The providers that rejected this machine's credentials, with the threads in use waiting on them. */
  const rejectedNow = (): ProviderRejection[] => agent.rejections.all().map(({ credential: _, threads, ...rejection }) => ({
    ...rejection, threads: Object.keys(threads).filter((id) => mounted.has(id) && !mounted.get(id)!.meta.archived),
  }))
  /**
   * Retry the threads waiting on `provider` (or every rejected one), once each: their runs continue where they failed,
   * as one cut off by a restart does. One whose credentials are rejected again waits again, until the next change.
   */
  async function retrySignIn(provider?: string) {
    let retried = 0
    for (const id of provider ? [provider] : agent.rejections.all().map((r) => r.provider)) {
      const rejection = agent.rejections.retry(id)
      if (!rejection) continue
      for (const thread of Object.keys(rejection.threads)) {
        const m = mounted.get(thread)
        if (!m || m.meta.archived || host.state.restarting || !waitingOn(thread, m)) continue
        try {
          await resume(thread, m)
          retried++
        } catch (error) {
          console.error(`Retrying thread ${thread} after sign-in:`, error)
        }
      }
      agent.rejections.settle(rejection)
    }
    return retried
  }
  /** A thread's project, kept since it started (the folder, for a thread there's no record of). */
  const rootOf = (m: Mounted) => m.meta.root ?? m.meta.cwd
  /** What a thread says of its project: the project with its root among its paths, else the folder. */
  const projectOf = (root: string): ThreadInfo['project'] => {
    const project = host.projects.at(root)
    return project ? { root, name: project.name, id: project.id, ...(project.icon ? { icon: project.icon } : {}) } : { root, name: basename(root) }
  }
  /**
   * A project's conversation on this machine (`Project.conversations`): a thread at its project's top level (no parent
   * here or on another machine, not hidden) on the project's conversation profile becomes it, while this machine names
   * none that's live (not archived, nor gone). As it starts (`start`), only the window's empty conversation for it
   * (`thread.start`'s `conversation`, the user's: never an extension's, a schedule's, the command line's or an agent's,
   * nor ⌘N's); as it runs (`run`: one from before the project, or before the one named was archived), only on a profile
   * picked for conversations: the project's setting, or Lead. The project's default (often none) would make any thread
   * the conversation. Failing to is logged and said in the thread.
   */
  async function claimConversation(id: string, m: Mounted, when: 'start' | 'run', asked = false) {
    if (m.meta.parent || m.meta.parentAt || m.meta.hidden || m.meta.archived) return
    const project = host.projects.at(rootOf(m))
    if (!project || project.conversations?.[host.projects.machine] === id || m.meta.profile?.name !== project.conversationProfile) return
    const named = project.settings[CONVERSATION_PROFILE_SETTING]
    const picked = (typeof named === 'string' && Boolean(named)) || project.conversationProfile === DEFAULT_CONVERSATION_PROFILE
    if (when === 'start' ? !asked : !picked) return
    const live = async (named: string) => {
      const meta = await metaOf(named).catch((error: unknown) => {
        if (error instanceof RpcError && error.kind === 'not_found') return undefined
        throw error
      })
      return Boolean(meta && !meta.archived)
    }
    try {
      await host.projects.claimConversation(project.id, id, live)
    } catch (error) {
      console.error(`Projects: naming thread ${id} ${project.name}'s conversation failed:`, error)
      await note(id, `This thread couldn't be made ${project.name}'s conversation: ${(error as Error).message}`)
        .catch((noting: Error) => console.error(`Thread ${id}: saying so failed: ${noting.message}`))
    }
  }

  /**
   * The threads, newest first: the ones in use, or (`archived`) the ones put away; (`hidden`) those in no list instead.
   * `snoozed`: only the snoozed ones (true), or none of them (false); either, unset (an extension's list: they run on).
   */
  async function list({ archived = false, hidden = false, snoozed }: { archived?: boolean; hidden?: boolean; snoozed?: boolean } = {}): Promise<ThreadInfo[]> {
    // An archived thread is never snoozed.
    if (archived && snoozed) return []
    const { ids, index } = await catalogWithIndex()
    const items: ThreadInfo[] = []
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i]!
      const key = String(id)
      const entry = index[key]
      if (Boolean(entry?.archived) !== archived || Boolean(entry?.hidden) !== hidden) continue
      if (archived) {
        const built = await infoUnmounted(id as ConversationId)
        if (built) items.push(built)
      } else {
        const m = await mount(id as ConversationId)
        if (Boolean(m.meta.archived) === archived && Boolean(m.meta.hidden) === hidden && (snoozed === undefined || Boolean(m.meta.snoozed) === snoozed)) items.push(info(key, m))
      }
    }
    return items
  }

  /**
   * The archived threads (not hidden), the most recently put away first, else the last active: the first `limit` (all,
   * without), and how many there are. Only those are described: the rest are only counted, and none are mounted.
   */
  async function archived({ limit }: { limit?: number } = {}): Promise<{ threads: ThreadInfo[]; total: number }> {
    const { ids, index } = await catalogWithIndex()
    const away: { id: ConversationId; key: string; archivedAt?: number }[] = []
    // The newest first, so those put away at once keep that order.
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i]!
      const key = String(id)
      const entry = index[key]
      if (entry?.archived && !entry.hidden) away.push({ id: id as ConversationId, key, ...(entry.archivedAt !== undefined ? { archivedAt: entry.archivedAt } : {}) })
    }
    // Threads archived before `archivedAt` was kept need their `createdAt` to sort accurately; most have `archivedAt`.
    const when = new Map<string, number>()
    for (const item of away) {
      if (item.archivedAt !== undefined) { when.set(item.key, item.archivedAt); continue }
      const m = mounted.get(item.key)
      if (m) when.set(item.key, Math.max(m.activeAt ?? 0, m.meta.createdAt))
      else when.set(item.key, (await harness.snapshot(ThreadDoc, item.id, context))?.createdAt ?? 0)
    }
    away.sort((a, b) => (when.get(b.key) ?? 0) - (when.get(a.key) ?? 0))
    const picked = away.slice(0, limit ?? away.length)
    const threads: ThreadInfo[] = []
    for (const item of picked) {
      const built = await infoUnmounted(item.id)
      if (built) threads.push(built)
    }
    return { threads, total: away.length }
  }

  /** A thread by id, listed or hidden. */
  async function get(id: string) {
    const conversationId = Number(id) as ConversationId
    const catalog = await harness.snapshot(Catalog, context)
    if (!catalog?.ids.includes(conversationId)) throw new RpcError('not_found', `No thread ${id}`)
    return mount(conversationId)
  }

  /** Read a thread's `ThreadInfo`: from `mounted` if live, else from its durable `ThreadDoc` without mounting a watch. */
  async function infoOf(id: string): Promise<ThreadInfo> {
    const existing = mounted.get(id)
    if (existing) return info(id, existing)
    const conversationId = Number(id) as ConversationId
    const { ids, index } = await catalogWithIndex()
    if (!ids.includes(conversationId)) throw new RpcError('not_found', `No thread ${id}`)
    if (index[id]?.archived) {
      const built = await infoUnmounted(conversationId)
      if (built) return built
    }
    return info(id, await mount(conversationId))
  }

  /** Read a thread's metadata without mounting a live watch (for extensions' `state.get` / storage scans on archived threads). */
  async function metaOf(id: string): Promise<ThreadMeta> {
    const existing = mounted.get(id)
    if (existing) return existing.meta
    const conversationId = Number(id) as ConversationId
    const catalog = await harness.snapshot(Catalog, context)
    if (!catalog?.ids.includes(conversationId)) throw new RpcError('not_found', `No thread ${id}`)
    return (await harness.snapshot(ThreadDoc, conversationId, context)) ?? { title: '', cwd: defaultCwd, createdAt: 0 }
  }

  async function updateMeta(id: string, edit: (meta: ThreadMeta) => void) {
    const existing = mounted.get(id)
    const m = existing ?? await get(id)
    const before = catalogEntryOf(m.meta)
    m.meta = await m.conversation.commit(async (tx) => {
      const meta = await tx.doc(ThreadDoc, m.conversation.id)
      edit(meta)
      const after = catalogEntryOf(meta)
      if (before.archived !== after.archived || before.hidden !== after.hidden || before.archivedAt !== after.archivedAt) {
        const cat = await tx.doc(Catalog)
        cat.index = { ...clone(cat.index ?? {}), [id]: after }
      }
      return clone(meta)
    }, context)
    infoCache.delete(id)
    changed()
  }

  /** Change an extension's state with a thread: `undefined` forgets it. */
  function editState(id: string, name: string, edit: (current: Json | undefined) => Json | undefined) {
    return updateMeta(id, (meta) => {
      const next = clone(edit(clone(stateOf(meta, name))))
      if (next !== undefined) meta.ext = { ...meta.ext, [name]: next }
      else if (meta.ext && Object.hasOwn(meta.ext, name)) {
        const { [name]: _gone, ...rest } = meta.ext
        if (Object.keys(rest).length) meta.ext = rest
        else delete meta.ext
      }
    })
  }

  // ── Thread hooks ────────────────────────────────────────────────────────────────────────────────────────────────

  /** The extensions' hooks for a thread, in order: those it doesn't go without, a profile's for its own threads only. */
  const hooksOf = (id: string, m: Mounted) => {
    const without = extensions.withoutFor(id, m.meta)
    return extensions.hooksFor(without, m.meta)
  }
  /** A refusal from an extension's hook, as clients see it: its own `RpcError`, else `refused`, saying whose. */
  const refusal = (owner: string, error: unknown) =>
    error instanceof RpcError ? error : new RpcError('refused', `${owner}: ${error instanceof Error ? error.message : String(error)}`)
  /**
   * A thread's profile loaded, so its extensions' hooks are there for it (after a restart, a profile loads only once
   * one of its threads runs). One that no longer loads is logged, and its hooks are gone with it.
   */
  async function withProfile(id: string) {
    const profile = await rebound(id).catch(() => undefined)
    if (profile) await profiles.profileOf(profile).catch((error: Error) => console.error(`Profile ${profile.name}: ${error.message}`))
  }
  /**
   * A thread's profile where it is now. One whose folder was moved or deleted out from under it is looked for by name
   * where the thread could start one now (relocated: from its folder, then its project's): found, the thread runs that
   * one from now on, and says so in its transcript. Not found, it keeps the one it had (see profileFor).
   */
  async function rebound(id: string): Promise<ProfileRef | undefined> {
    const m = await get(id)
    const was = m.meta.profile
    // The app's own moves with every update of the app: it's the app's of that name wherever it is now, said nothing of.
    const app = was?.scope === 'app' ? relocated(was, [], profileSources.roots()) : undefined
    if (!was || (!app && profileThere(was))) return was
    const found = app ?? relocated(was, [m.meta.cwd, rootOf(m)], profileSources.roots())
    if (!found) return was
    await updateMeta(id, (meta) => { meta.profile = found })
    letGoOf(was)
    if (found.scope !== 'app' || was.scope !== 'app') {
      await note(id, `The ${was.name} profile is no longer at ${shortPath(was.dir)}: this thread runs ${whoseProfile(found, options.app.name)}, at ${shortPath(found.dir)}, from now on.`)
    }
    return found
  }
  /** A profile whose folder is gone, once no thread is bound to it: what it set up let go of, its failure forgotten. */
  function letGoOf(ref: ProfileRef) {
    if (profileThere(ref) || [...mounted.values()].some((m) => m.meta.profile?.dir === ref.dir)) return
    profiles.forget(ref.dir)
  }
  /** A thread's profile for a turn: rebound where it moved, else refused as gone, for the user to give it another. */
  async function profileFor(id: string): Promise<ProfileRef | undefined> {
    const ref = await rebound(id)
    if (ref && !profileThere(ref)) {
      throw new RpcError('profile_missing', `No profile ${ref.name} at ${ref.dir}, nor one of that name for this thread's folder`, {
        hint: `Give it another: ${options.app.id} do thread.setProfile --thread ${id} --profile <name> (or none, for the default)`,
      })
    }
    return ref
  }
  /**
   * Ask the hooks that may refuse (`archiving`, `unarchiving`): the first to throw stops it, with its error. Those whose
   * hook ran already, for `unarchiving`, are returned, to be told if it doesn't happen after all (`unarchiveAbandoned`);
   * a refusal tells them itself.
   */
  async function ask(hook: 'archiving' | 'unarchiving', id: string, notes: ArchiveNotes = {}) {
    const m = await get(id)
    const asked: ReturnType<typeof extensions.hooksFor> = []
    for (const owned of hooksOf(id, m)) {
      try {
        noted(notes, owned.owner, await owned.value[hook]?.(info(id, m)))
        if (owned.value[hook]) asked.push(owned)
      } catch (error) {
        if (hook === 'unarchiving') await abandonUnarchive(id, asked)
        throw refusal(owned.owner, error)
      }
    }
    return asked
  }
  /** Tell the hooks whose `unarchiving` ran that the thread stays archived, in reverse: each undoes what it put back. */
  async function abandonUnarchive(id: string, asked: ReturnType<typeof extensions.hooksFor>) {
    const m = await get(id)
    for (const { value, owner } of [...asked].reverse()) {
      try {
        await value.unarchiveAbandoned?.(info(id, m))
      } catch (error) {
        console.error(`Extension ${owner}: unarchiveAbandoned of thread ${id} failed:`, error)
      }
    }
  }
  /** Keep the line a hook said of what it did, under its extension's name. */
  const noted = (notes: ArchiveNotes, owner: string, said: unknown) => {
    const note = (said as ArchiveNote | undefined)?.note
    if (typeof note === 'string' && note) notes[owner] = notes[owner] ? `${notes[owner]} ${note}` : note
  }
  /** Tell the hooks what happened, in order: one that throws is logged, and the rest are told all the same. */
  async function tell(hook: 'started' | 'turnStart' | 'turnEnd' | 'blocked' | 'archived' | 'unarchived', id: string, as?: Partial<ThreadInfo>, notes: ArchiveNotes = {}) {
    const m = await get(id)
    for (const { value, owner } of hooksOf(id, m)) {
      try {
        // Each sees what the ones before it did (a worktree removed).
        noted(notes, owner, await value[hook]?.({ ...info(id, m), ...as }))
      } catch (error) {
        console.error(`Extension ${owner}: ${hook} of thread ${id} failed:`, error)
      }
    }
    return notes
  }
  /** Tell the hooks panes beside a thread closed (closed, or gone as it was cleared): one that throws is logged. */
  async function tellPaneClosed(id: string, panes: Pane[]) {
    if (!panes.length) return
    const m = await get(id)
    for (const { value, owner } of hooksOf(id, m)) {
      for (const pane of value.paneClosed ? panes : []) {
        try { await value.paneClosed!(info(id, m), pane) } catch (error) { console.error(`Extension ${owner}: paneClosed of thread ${id} failed:`, error) }
      }
    }
  }
  /**
   * Turns as the hooks hear them: in order for each thread, one after another, never holding up the run. A stop
   * (`stopped`) too, in turn: the run's end it brought may be told before or after it, as the thread's watch hears it.
   */
  const told = new Map<string, Promise<void>>()
  function tellLater(hook: 'turnStart' | 'turnEnd' | 'blocked', id: string): void
  function tellLater(hook: 'stopped', id: string, stop: ThreadStop): void
  function tellLater(hook: 'turnStart' | 'turnEnd' | 'blocked' | 'stopped', id: string, stop?: ThreadStop) {
    if (!extensions.hears(hook)) return
    const telling = async () => {
      if (hook !== 'stopped') return void await tell(hook, id)
      const m = await get(id)
      for (const { value, owner } of hooksOf(id, m)) {
        try { await value.stopped?.(info(id, m), clone(stop!)) } catch (error) { console.error(`Extension ${owner}: stopped of thread ${id} failed:`, error) }
      }
    }
    // tell() logs each hook's failure itself; a failure to reach the thread at all (gone meanwhile) leaves nothing to tell.
    const next = (told.get(id) ?? Promise.resolve()).then(telling).catch(() => {})
    told.set(id, next)
    void next.then(() => { if (told.get(id) === next) told.delete(id) })
  }
  /**
   * The threads that need the user now (an extension's `status`), so `blocked` is told once each time one comes to.
   * Status changes only when an extension says so (`invalidate`), so that's when it's looked at.
   */
  const needing = new Set<string>()
  function heedStatus() {
    for (const [id, m] of mounted) {
      const blocked = !m.meta.archived && Boolean(extensions.blockedOf(id, extensions.withoutFor(id, m.meta), m.meta).blocked)
      if (blocked === needing.has(id)) continue
      if (blocked) { needing.add(id); tellLater('blocked', id) } else needing.delete(id)
    }
  }

  /** The tool call a thread is in now (`threads.activity`): the first of its round running, and what it's on. */
  async function activity(id: string): Promise<ThreadActivity | undefined> {
    const m = await get(id)
    const slot = m.live?.run ? m.live.tools?.find((s) => RUNNING.has(s.status)) : undefined
    if (!slot) return undefined
    const since = m.calls?.get(slot.callId) ?? Date.now()
    // Its arguments are in the answer that made the call: among the newest entries, as the round is the latest thing.
    for (const entry of await newest(id, 20)) {
      for (const message of (entry.model ?? []) as readonly { role?: string; content?: unknown }[]) {
        if (message.role !== 'assistant' || !Array.isArray(message.content)) continue
        const call = (message.content as { type: string; id?: string; arguments?: unknown }[]).find((b) => b.type === 'toolCall' && b.id === slot.callId)
        if (!call) continue
        const subject = subjectOf(call.arguments)
        const command = commandOf(call.arguments)
        return { tool: slot.name, ...(subject ? { subject } : {}), ...(command ? { command } : {}), since }
      }
    }
    return { tool: slot.name, since }
  }
  /** A thread's newest transcript entries, newest first: none from before it was last cleared. */
  async function newest(id: string, limit: number) {
    const m = await get(id)
    const { items } = await m.conversation.entries({ order: 'descending' }, limit, undefined, context)
    return items.filter((entry) => Number(entry.id) >= (m.meta.cleared ?? 0))
  }
  async function answerOf(id: string) {
    for (const entry of await newest(id, 50)) {
      const message = entry.model?.[0] as { role?: string; content?: unknown } | undefined
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
      const said = (message.content as { type: string; text?: string }[]).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim()
      if (said) return said
    }
    return undefined
  }
  /**
   * Send `text` to a thread, with the model and thinking it chose, else what this machine's settings say now. `origin`,
   * how it came (`MessageOrigin`): `by` the extension sending it (`threads.send`, `threads.start`'s prompt), none for a
   * client's (a window, the command line); `exposure`, whom for, when a client ran it as the command line or an outside
   * agent (`DaemonContext.exposure`); `from`, the thread it's from. Kept with it, as a `MESSAGE_ENTRY` (`answering`): every
   * input is one, a window's user's too (`{}`), so nothing else in a transcript passes for an input.
   */
  const submit = input(async (id: string, text: string, requestId: string, whenBusy?: 'steer' | 'followUp', attachments: Attachment[] = [], origin: MessageOrigin = {}, { context: extra, failed = false, prompt = false }: { context?: string; failed?: boolean; prompt?: boolean } = {}) => {
    if (!text.trim() && !attachments.length) throw new RpcError('invalid', 'Nothing to send')
    const m = await get(id)
    await ready(id, m, 'send to it')
    // The user writing to it: back from a snooze, if it was snoozed (an extension's or another thread's message isn't them).
    if (!origin.by && !origin.from) await lookedAt(id)
    if (!m.meta.title) await updateMeta(id, (meta) => { meta.title = titleOf(text.trim() || attachments.map((a) => a.name).join(', ')) })
    const said = originOf(origin)
    const words = await transformed(id, m, { text, attachments, ...said }, await contentOf(attachmentsDir(options.dataDir, id), text, attachments))
    // What the sending extension tells the agent alone, after what transforms made of the words.
    const told = Boolean(extra?.trim())
    const content = told ? [...typeof words === 'string' ? [{ type: 'text' as const, text: words }] : words, { type: 'text' as const, text: extra! }] : words
    const data: MessageData = { ...said, ...(told ? { context: 1 } : {}), ...(failed ? { failed: true as const } : {}) }
    const draft = { type: 'input' as const, content, requestId, ...(whenBusy ? { whenBusy } : {}), entry: { kind: MESSAGE_ENTRY, data } }
    // Transform concurrently, then check ownership against the durable state in the admission itself.
    // Only Lead's follow-ups require a guard. Other extensions can still send to a user-owned child.
    if (m.meta.parent || m.meta.parentAt) {
      const reports = hooksOf(id, m).find(hook => hook.value[reportAdmission])
      if (reports) {
        let accepted: (() => void) | undefined
        const result = await m.conversation.commit(async tx => {
          const meta = await tx.doc(ThreadDoc, m.conversation.id)
          const { parent, parentAt, continues } = meta
          const edit = reports.value[reportAdmission]!({ id, parent, parentAt, continues, ...said, prompt, state: stateOf(meta, reports.owner) })
          if (edit) {
            meta.ext = { ...meta.ext, [reports.owner]: edit.state }
            accepted = edit.accepted
          }
          const submission = await m.conversation.admit(tx, draft)
          return { submission, meta: edit ? clone(meta) : undefined }
        }, context)
        if (result.meta) {
          m.meta = result.meta
          infoCache.delete(id)
          changed()
        }
        accepted?.()
        return String(result.submission)
      }
      if (!prompt && said.by === 'lead' && (m.meta.parentAt || said.from)) {
        throw new RpcError('refused', 'Thread reports cannot confirm ownership of this lane')
      }
    }
    return String((await m.conversation.submit(draft, context)).id)
  })

  /**
   * Its agent set up as it is now, to run (`doing`: what's refused for an archived one): its profile found (where it
   * moved) and loaded, its model, or its kind's runner. Refused when it's put away, its extension's off, or it has no
   * model.
   */
  async function ready(id: string, m: Mounted, doing: string) {
    // Put away: it can be read, not written to, until it's brought back.
    if (m.meta.archived) throw new RpcError('archived', 'This thread is archived', { hint: `Unarchive it to ${doing}.` })
    // The user's installed extensions as their files are now (not loaded again under another thread's run).
    await installed.sync()
    await profileFor(id)
    const { model, thinkingLevel, without, ...rest } = await extensions.agentOf(id, m.meta)
    // An extension's own thread runs as that extension makes it, or not at all: not while it's off here, or the thread
    // goes without it.
    if (m.meta.owner && (!extensions.offered(m.meta.owner) || without.has(m.meta.owner))) throw new RpcError('invalid', `This thread is the ${m.meta.owner} extension's, which is off here`)
    // A thread of another kind of agent has its turns run by that kind's runner, not a model: one only while it's here.
    const runner = runnerOf(m.meta, without)
    // Home's built-in agent must not silently bill an unrelated native provider when the machine default is an external
    // agent and Home has no explicit native model chosen. Checked synchronously via `agent.kindModel()` so healthy native
    // sends never probe external CLIs.
    if (!runner && m.meta.owner === 'superego-agent' && !m.meta.model) {
      const kindModel = agent.kindModel()
      if (kindModel) {
        const title = extensions.kindTitle(kindModel.slice(0, kindModel.indexOf('/')))
        const kindDef = await agent.kindDefault()
        const detail = kindDef?.unavailable ? ` (${kindDef.unavailable})` : ''
        throw new RpcError(
          'model_unavailable',
          `${options.app.name}'s built-in agent can't run on ${title}${detail}. Start a regular ${kindDef?.unavailable ? '' : `${title} `}thread instead.`,
          { hint: 'Start a regular thread on your installed agent instead.' },
        )
      }
    }
    if (!model && !runner) {
      if (m.meta.hidden && (await extensions.agentMenus()).length) {
        throw new RpcError('model_unavailable', `${options.app.name}'s built-in thread needs a Superego model and can't run on an installed external agent`, {
          hint: 'Start a regular thread on your installed agent instead.',
        })
      }
      throw new RpcError('no_model', 'No model is available', { hint: 'Sign in to a provider in Settings.' })
    }
    await m.conversation.configure({ ...(runner ? { runner, model: null, thinkingLevel: null } : { model, thinkingLevel: thinkingLevel ?? null, runner: null }), ...rest }, context)
    if (!runner && !m.live?.run) await loadFromStart(id, m)
  }

  /**
   * The extensions its profile has loaded from the start (`load`), loaded as an agent's load_extension would (their
   * tools added to what it's offered, kept for the thread): while it's idle, so no load of the agent's own is lost.
   */
  async function loadFromStart(id: string, m: Mounted) {
    const load = profiles.loaded(m.meta)?.spec.load
    if (!load?.length) return
    const agent = await m.conversation.agent(context)
    const wanted = new Set(extensions.loadable(id, agent.tools).filter((e) => load.includes(e.name) && !e.loaded).flatMap((e) => e.tools))
    if (!wanted.size) return
    await m.conversation.configure({ modelTools: { add: [...agent.tools.filter((tool) => tool.deferred), ...agent.deferred.filter((tool) => wanted.has(tool.name))] } }, context)
  }

  /**
   * Compact a thread's conversation (`thread.compact`): what came before its newest stretch summarized, `instructions`
   * saying what the summary should keep. Superego's own agent does it as pi-durable does, and answers once it's done
   * (the summary goes in at the next step while it works); another kind's agent is asked to, as it says (Claude Code's
   * `/compact`), and its turn says how it went. Refused when there's nothing old enough to compact yet.
   */
  const compact = input(async (id: string, instructions?: string) => {
    const m = await get(id)
    await ready(id, m, 'compact it')
    const asked = instructions?.trim() || undefined
    if (m.meta.agent) {
      const ask = extensions.kindCompact(m.meta.agent)
      if (!ask) throw new RpcError('invalid', `${extensions.kindTitle(m.meta.agent)} threads can't be compacted from here`)
      return { submission: await submit(id, ask(asked), randomUUID()) }
    }
    const task = await m.conversation.compact(asked, context)
    const { state } = await harness.waitForTask(task, context)
    const outcome = state.outcome
    if (outcome.status !== 'completed') throw new RpcError('error', `Compacting failed: ${outcome.error?.message ?? outcome.status}`)
    if (outcome.result.entryId === undefined && outcome.result.submissionId === undefined) {
      throw new RpcError('invalid', 'Nothing to compact yet: the conversation is still short enough to keep whole')
    }
    return { compacted: true }
  })

  /**
   * Run a thread's failed turn again (`thread.retry`), as one cut off by a restart goes on: `lean`, sent lean from now on
   * (only its newest images, its old tool output cut short: `ThreadMeta.lean`); `compact`, what came before its newest
   * stretch summarized first. For a thread stuck on a request too large for its provider, or failing the same way again.
   */
  const retry = input(async (id: string, { lean = false, compact: compacting = false }: { lean?: boolean; compact?: boolean } = {}) => {
    const m = await get(id)
    await ready(id, m, 'retry it')
    if (m.live?.run) throw new RpcError('busy', 'It\'s working already')
    if (m.meta.agent && lean) throw new RpcError('invalid', `${extensions.kindTitle(m.meta.agent)} threads send their own requests`)
    if (lean && !m.meta.lean) await updateMeta(id, (meta) => { meta.lean = true })
    if (compacting) await compact(id)
    await m.conversation.submit({ type: 'continue' }, context)
    return { retried: true }
  })

  /**
   * Start a fresh thread from one that can't go on (`thread.handoff`): in the same folder, with its profile, model and
   * parent, its first message a handoff its model writes from the old one's transcript (handoff.ts). The old one links
   * to it, and it takes over: the old one's children (they report to it now) and its extensions' state (its worktree).
   */
  const handoff = (thread: string) => reserved(thread, async id => {
    const m = await get(id)
    if (m.meta.archived) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to start a fresh thread from it.' })
    if (m.meta.hidden) throw new RpcError('invalid', 'An extension\'s own thread can\'t be continued in another')
    if (m.meta.agent) throw new RpcError('invalid', `${extensions.kindTitle(m.meta.agent)} threads can't be continued from here`)
    if (m.meta.continuedIn) throw new RpcError('invalid', `It's continued in thread ${m.meta.continuedIn} already`)
    const old = info(id, m)
    const transcript = transcriptOf((await m.conversation.context(context)).messages)
    const written = await writeHandoff(id, transcript)
    const fresh = await startFrom(id, m, 'continued')
    const transfer = input(async (next: string) => {
      if ((await metaOf(next)).archived) throw new RpcError('archived', 'The new thread was archived before handoff')
      // Move, never copy then delete: a claim or receipt committed between those writes could be lost
      // or leave the successor free to deliver a note the source already claimed.
      const successor = await get(next)
      const moved = await harness.commit(async tx => {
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
      infoCache.delete(id)
      infoCache.delete(next)
      changed()
      for (const [child, c] of mounted) if (c.meta.parent === id) await updateMeta(child, (meta) => { meta.parent = fresh.id })
      await note(id, `Continued in ${linkTo(fresh)}.`)
      await submit(fresh.id, handoffMessage(linkTo(old), written), randomUUID(), undefined, [], { from: id })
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
      options: { worktrees: false }, ...without,
    }, { ...how, ...(profile ? { profile } : {}) })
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
   * Ask a model once, outside any turn (`superego.complete`; complete.ts): on the model `request.tier` picks, from the
   * thread's own (or this machine's default, for none). `signal`: its owner's, an extension's torn down cancelling it.
   * `scripted`: a replayed model may answer; else it's refused (`scripted`), as a side call would take the next answer
   * its script has for the thread's turns, unless its script has a side turn for it (replay.ts).
   */
  async function complete(request: CompletionRequest, { signal, scripted = false }: { signal?: AbortSignal; scripted?: boolean } = {}): Promise<Completion> {
    const tier = request.tier ?? 'quick'
    // Never silently fall back to an unrelated pi-ai provider when the thread runs on an external agent kind, or when
    // the machine's default is an external agent kind and no thread is named.
    const base = request.thread
      ? await extensions.modelOf(request.thread, (await get(request.thread)).meta)
      : agent.kindModel() ? undefined : agent.resolve().model
    const quick = tier === 'quick' ? agent.quick() : undefined
    const picked = pickModel({ tier, ...(quick ? { quick } : {}), ...(base ? { base } : {}), offered: agent.offered, fallback: request.fallback !== false })
    if (!picked && base && request.fallback === false) throw new RpcError('no_model', 'No Quick or light model is available', { hint: 'Pick a Quick model in Settings → Models & Providers → Model.' })
    if (!picked) throw new RpcError('no_model', 'No model is available', { hint: 'Sign in to a provider in Settings.' })
    if (quick && picked.by !== 'quick') console.warn(`The Quick model ${quick.provider}/${quick.modelId} isn't offered here (signed out?): using ${picked.ref.provider}/${picked.ref.modelId}`)
    if (picked.ref.provider === 'replay' && !scripted && !replayAnswers(agent.models.getProvider('replay'), request.prompt)) {
      throw new RpcError('scripted', 'A replayed model answers only what its script has: it takes no side calls')
    }
    return runCompletion(agent.models, picked.ref, { ...request, tier }, signal, scripted ? 'turn' : 'side')
  }

  /** The runner of a thread's kind of agent (`ThreadMeta.agent`): none for Superego's own; refused when its kind isn't here. */
  function runnerOf(meta: ThreadMeta, without: ReadonlySet<string>) {
    if (!meta.agent) return undefined
    const runner = extensions.runnerOf(meta.agent, without)
    if (!runner) throw new RpcError('invalid', `This thread runs on ${meta.agent}, which isn't on here`, { hint: `Turn on the extension that has ${meta.agent} in Settings.` })
    return runner
  }

  /** How the message tool call `callId` answers came (`answeredBy`), in a thread's newest entries. */
  async function answering(conversationId: number, callId: string): Promise<MessageOrigin | undefined> {
    const id = String(conversationId)
    return mounted.has(id) ? answeredBy(await newest(id, 500), callId) : undefined
  }

  /** What parents have read of their children (`noteRead`): the activity each child was read at, newest. In memory. */
  const readAt = new Map<string, number>()
  async function noteRead(reader: string, read: Pick<ThreadInfo, 'id' | 'activeAt' | 'status'>) {
    if ((await get(read.id)).meta.parent !== reader || read.status.state === 'working') return
    readAt.set(read.id, Math.max(readAt.get(read.id) ?? 0, read.activeAt))
  }

  /** Once a thread isn't working (its run ended, or it needs the user), or `signal` aborts: its info then. */
  async function idle(id: string, signal?: AbortSignal) {
    await get(id)
    return new Promise<ThreadInfo>((resolve, reject) => {
      const check = () => {
        get(id).then((m) => {
          const now = info(id, m)
          if (now.status.state === 'working' && !signal?.aborted) return
          stop()
          resolve(now)
        }, (error) => { stop(); reject(error) })
      }
      const off = host.onChanged(check)
      const stop = () => { off(); signal?.removeEventListener('abort', check) }
      signal?.addEventListener('abort', check)
      check()
    })
  }

  /** Once any thread changes, `ms` passes, or `signal` aborts. */
  const changeOrAfter = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    const off = host.onChanged(done)
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
    function done() { off(); clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
  })

  /** Whether a thread's newest message is the user's, with no reply begun: one just sent, before its run starts. */
  async function unanswered(id: string) {
    // A notice the agent was told of is no message to answer, unless it woke it.
    const last = (await newest(id, 20)).filter((entry) => entry.kind !== NOTE_ENTRY || (entry.data as Note | undefined)?.wake).map((entry) => entry.model?.[0] as { role?: string } | undefined).find((message) => message?.role)
    return last?.role === 'user'
  }

  /**
   * A thread and its last answer (`thread.read`). `wait`: once it isn't working (`idle`), and has answered a message
   * just sent, unless its run doesn't start within `STARTING`; or once `signal` aborts.
   */
  async function read(id: string, { wait = false, signal }: { wait?: boolean; signal?: AbortSignal } = {}) {
    let thread = info(id, await get(id))
    const since = Date.now()
    while (wait && !signal?.aborted) {
      thread = await idle(id, signal)
      if (thread.status.state === 'blocked' || thread.status.state === 'error' || !await unanswered(id)) break
      const left = STARTING - (Date.now() - since)
      if (left <= 0) break
      await changeOrAfter(left, signal)
    }
    return { thread, answer: (await answerOf(id)) ?? null }
  }

  /**
   * A message's content as extensions' send transforms leave it (a skill it names brought along, say): each in turn,
   * those of extensions the thread goes without skipped, and a profile's for its own threads only. Untouched, it's sent
   * as it came.
   */
  async function transformed(id: string, m: Mounted, message: Pick<OutgoingMessage, 'text' | 'attachments' | 'by' | 'exposure' | 'from'>, content: string | MessageBlock[]) {
    const without = extensions.withoutFor(id, m.meta)
    const applying = extensions.transformsFor(without, m.meta)
    if (!applying.length) return content
    const thread = info(id, m)
    let blocks: MessageBlock[] = typeof content === 'string' ? (content ? [{ type: 'text', text: content }] : []) : content
    let touched = false
    for (const transform of applying) {
      // A copy: only what it returns counts, whether the message came as text or as blocks.
      const next = await transform({ thread, ...message, content: [...blocks] })
      if (next) { blocks = next; touched = true }
    }
    return touched ? blocks : content
  }

  /**
   * Open a pane beside thread `id` (or find the same one already open). Opening isn't focusing: the agent's pane opens
   * beside, and the focus stays where it is. A window that asked for one moves its focus into it, which brings it
   * forward (pane.focus): the focus is in one place, the prompt or the pane. The agent's is `by: 'agent'` (Pane);
   * opened by anyone else, the same one isn't anymore.
   */
  async function openPane(id: string, pane: Omit<Pane, 'id'>): Promise<Pane> {
    await get(id)
    if (pane.params !== undefined) pane = { ...pane, params: paneParams(pane.params) }
    let opened: Pane | undefined
    await updateMeta(id, (meta) => {
      const same = (meta.panes ?? []).find((p) => p.kind === pane.kind && JSON.stringify(p.params ?? null) === JSON.stringify(pane.params ?? null))
      opened = same ?? { id: randomUUID().slice(0, 8), ...pane }
      if (!same) meta.panes = [...(meta.panes ?? []), opened]
      else {
        if (pane.title) same.title = pane.title
        if (!pane.by) delete same.by
      }
      // A plain copy: what the transaction hands over is only valid inside it.
      opened = clone(opened)
    })
    return opened!
  }

  /**
   * A new thread as asked for: where, with what; a child of `parent` when a thread starts it (a hidden one's too, Ego's:
   * it hears from it, though no list shows it there); `hidden`, in no list and the extension's of that name. Extensions' `starting` hooks
   * may move it (a worktree) and give it state.
   */
  async function startThread(params: ThreadStart, how: Made = {}) {
    // The same failure (no_model, a hook's refusal…) can also come from submit, after creation.
    // Tell callers when they can safely retire a pending start, even across RPC.
    let creating = false
    try {
      return await start(params, how, () => { creating = true })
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
    const id = await usingFolder(folderOf(params.cwd), move => startInFolder(params, how, move, creating))
    const { parent, from, by, exposure, prompt, attachments } = params
    const sender = parent ?? from
    if (prompt?.trim() || attachments?.length) {
      try {
        await submit(id, prompt ?? '', randomUUID(), undefined, attachments, { by, exposure, ...(sender ? { from: sender } : {}) }, { prompt: true })
      } catch (error) {
        // A transform can refuse the first message after publication. Retire that
        // empty replacement through normal hooks; leave the source and draft alone.
        if (how.replacement) {
          try { await archive(id) } catch (cleanup) {
            console.error(`Could not retire replacement ${id}:`, cleanup)
            throw new Error(`${error}. Could not archive thread ${id}: ${cleanup}`)
          }
        }
        throw error
      }
    }
    return info(id, await get(id))
  }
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

  async function startInFolder({ cwd, title, model: given, thinking, prompt, attachments, profile: profileName, noProfile, parent, parentAt, options: asked, without: leaving, hidden, by, exposure, from, conversation }: ThreadStart, how: Made, move: (folder: string) => Promise<void>, creating: () => void) {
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
    // Expose the resolved external agent kind on `draft.profile.spec` (without mutating `loaded.spec`) so vendor
    // adapters' `starting` hooks initialize per-thread state and project-config trust checks for flexible roles too.
    const draftSpec = loaded ? (kind && !loaded.spec.agent ? { ...loaded.spec, agent: kind } : loaded.spec) : undefined
    const draft: ThreadDraft = {
      cwd: dir, root, ...(checkout ? { checkout } : {}), ...(project ? { project } : {}), title: title?.trim() ?? '',
      ...(prompt ? { prompt } : {}), ...(parent ? { parent } : {}), ...(parentAt ? { parentAt: { ...parentAt } } : {}), ...(ref && draftSpec ? { profile: { ref, spec: draftSpec } } : {}),
      ...(kind ? { agent: kind } : {}),
      // Its profile's, then what it was started with.
      options: { ...clone(loaded?.spec.options), ...clone(asked) },
    }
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
          throw refusal(hook.owner, error)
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
   * `note`: said first in its transcript, seen.
   */
  async function createThread(meta: ThreadMeta, { conversation = false, fork, note }: Made & { conversation?: boolean } = {}) {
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
        if (note) doc.seen = { entryId: Number((await tx.appendEntry(created, { kind: NOTE_ENTRY, data: { text: note } })).id) }
        const cat = await tx.doc(Catalog)
        cat.ids.push(created)
        cat.index = { ...clone(cat.index ?? {}), [String(created)]: catalogEntryOf(meta) }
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
  /**
   * Start a thread over (`threads.clear`): stopped, then a new context, so the model sees nothing before it, and the
   * transcript starts after it. Windows showing it watch again, from there: a watch that ends `stopped` is watched again.
   */
  const clear = input(async (id: string) => {
    const m = await get(id)
    await m.conversation.abort(context)
    await m.conversation.reset(undefined, context)
    await m.conversation.waitForIdle(context)
    const last = (await m.conversation.entries({ order: 'descending' }, 1, undefined, context)).items[0]?.id
    let closed: Pane[] = []
    await updateMeta(id, (meta) => {
      meta.cleared = Number(last ?? 0) + 1
      meta.seen = last === undefined ? {} : { entryId: Number(last) }
      closed = clone(meta.panes ?? [])
      delete meta.panes
      delete meta.pane
    })
    for (const stop of transcriptWatches.get(id) ?? []) void stop()
    await tellPaneClosed(id, closed)
  })
  /**
   * Put a thread away, unless an extension's `archiving` refuses; then its `archived` hooks clean up (a worktree, say).
   * Says what the extensions did, each in a line of its own (`notes`). Once archived, the thread is unmounted so its
   * live watch and conversation state aren't retained in memory.
   */
  const busy = () => new RpcError('busy', 'This thread is working. Wait for it to finish or stop it first.')
  async function reserved<R>(thread: string, run: (id: string, archived: boolean) => Promise<R>, { refused = busy(), purpose = 'archive' }: { refused?: RpcError; purpose?: 'archive' | 'handoff' } = {}) {
    const id = String(Number(thread))
    if (reservations.has(id) || entering.has(id)) throw refused
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    reservations.set(id, { purpose, released })
    try {
      if ((await metaOf(id)).archived) return await run(id, true)
      // The mounted watch can lag a submission. Read the run and queued inputs in one durable snapshot.
      const { conversation } = await get(id)
      const working = await conversation.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, conversation.id)
        return Boolean(live.run || live.compactions?.length || (await tx.doc(InboxDoc, conversation.id)).items.some(i => i.mode !== 'write'))
      }, context)
      if (working) throw refused
      return await run(id, false)
    } finally {
      reservations.delete(id)
      release()
      // A handoff can be refused without another watch update. Its release is
      // progress for a deferred archive, just like the last input leaving.
      const m = mounted.get(id)
      if (purpose === 'handoff' && m) archiveIfDone(id, m)
    }
  }
  const archive = (thread: string) => reserved(thread, putAway)
  // /clear must not create a replacement until the old thread is reserved. If a hook then refuses,
  // return the new thread too: its prompt has already been sent and must not be offered again.
  const replace = (thread: string, start: ThreadStart) => reserved(thread, async (id, archived) => {
    if (archived) throw new RpcError('archived', 'This thread is archived')
    const created = await startThread(start, { replacement: true })
    try {
      const { notes } = await putAway(id, false)
      const said = Object.values(notes)
      if (said.length) await note(created.id, `Archived the previous thread. ${said.join(' ')}`)
      return { created, notes }
    } catch (error) {
      console.error(`Couldn't archive thread ${id}:`, error)
      return { created, archiveError: error instanceof Error ? error.message : String(error) }
    }
  })
  async function putAway(id: string, archived: boolean): Promise<{ notes: ArchiveNotes }> {
    const notes: ArchiveNotes = {}
    if (!archived) {
      await withProfile(id)
      await ask('archiving', id, notes)
      // Cleaned up before clients see it archived: never shown put away with its worktree still there.
      await tell('archived', id, { archived: true }, notes)
      const snap = info(id, await get(id))
      const finalStatus = snap.status.state === 'error' || snap.status.state === 'done'
        ? { state: snap.status.state, ...(snap.status.msg ? { msg: snap.status.msg } : {}) }
        : undefined
      await updateMeta(id, (m) => {
        m.archived = true
        m.archivedAt = Date.now()
        m.archivedActiveAt = snap.activeAt
        if (finalStatus) m.archivedStatus = finalStatus
        else delete m.archivedStatus
        delete m.archiveWhenDone
        // Archived, it's put away for good: no longer snoozed, nor back from a snooze.
        delete m.snoozed
        delete m.unsnoozed
      })
      await unmount(id)
    }
    return { notes }
  }
  /** Bring a thread back, unless an extension's `unarchiving` refuses (or can't put back its worktree). */
  const unarchive = input(async (id: string) => {
    const { meta } = await get(id)
    if (meta.archived) await usingFolder(meta.cwd, () => restore(id))
  })
  async function restore(id: string) {
    await withProfile(id)
    const asked = await ask('unarchiving', id)
    try {
      await updateMeta(id, (m) => { delete m.archived; delete m.archivedAt; delete m.archivedActiveAt; delete m.archivedStatus; delete m.archiveWhenDone })
    } catch (error) {
      await abandonUnarchive(id, asked)
      throw error
    }
    await tell('unarchived', id)
  }
  /**
   * Archive a thread once its run ends: how a thread archives itself, mid-turn, without its worktree going from under
   * the turn or the turn being cut short. Kept in its metadata, so a restart in between still archives it.
   */
  async function archiveWhenDone(id: string) {
    await updateMeta(id, (m) => { m.archiveWhenDone = true })
    archiveIfDone(id, await get(id))
  }
  // A watch update can arrive during the durable read. Only retry on progress, not on
  // the busy result itself. A hook refusal (even RpcError busy) remains terminal.
  const progressed = new WeakSet<Mounted>()
  function archiveIfDone(id: string, m: Mounted) {
    if (reservations.has(id) && m.meta.archiveWhenDone) progressed.add(m)
    if (!m.meta.archiveWhenDone || m.meta.archived || m.live?.run || entering.has(id) || reservations.has(id)) return
    // What it did, or that it was refused (an extension's `archiving`) or failed and given up: said in the thread, where
    // the agent said it would be archived. Its turn is over, so there's no one else to tell.
    progressed.delete(m)
    const admission = busy()
    void reserved(id, putAway, { refused: admission }).then(async ({ notes }) => {
      progressed.delete(m)
      const said = Object.values(notes)
      if (said.length) await note(id, `Archived. ${said.join(' ')}`)
    }, async (error) => {
      if (error === admission) {
        if (progressed.delete(m)) archiveIfDone(id, m)
        return
      }
      await updateMeta(id, (meta) => { delete meta.archiveWhenDone })
      await note(id, `Couldn't archive this thread: ${error instanceof Error ? error.message : String(error)}`)
    }).catch((error) => console.error(`Couldn't archive thread ${id}:`, error))
  }
  // ── Snoozing ────────────────────────────────────────────────────────────────────────────────────────────────────
  // A snoozed thread is out of the list but runs on, mounted as ever: nothing of it is stopped or told. It comes back
  // (`endSnooze`) at its `until`, by a timer here (armed again as it's mounted, so a restart keeps it), or the moment
  // something needs the user in it that didn't as it was snoozed (`heedSnoozes`, as threads change).

  /** setTimeout's longest wait: a later `until` is waited for in steps. */
  const LONGEST_TIMER = 2 ** 31 - 1
  const snoozeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /**
   * What needed the user in each snoozed thread mounted, as it was snoozed (kept in its `snoozed.needs`): needing
   * anything else wakes it. What it no longer waits on (a question answered) is dropped, there too, so being asked
   * again wakes it, a restart in between or not.
   */
  const snoozeBaseline = new Map<string, string[]>()

  /**
   * What needs the user in a thread now, as `unread` and `waitingIn` decide it, as keys that say which: a question or
   * permission (`blocked:` what it asks), a failed run (`error:` its task), something new to read (`done:` its newest
   * entry worth a look), and each thing else that waits on them (`waiting:1`…). A run that ends without a word leaves
   * its `done:` as it was (`heedNews`), so a routine wake never adds one.
   */
  function snoozeNeeds(id: string, m: Mounted): string[] {
    const thread = info(id, m)
    const { status } = thread
    const wants = wantsUser(thread)
    const needs: string[] = []
    if (wants === 'blocked') needs.push(`blocked:${status.kind ?? ''}:${status.msg ?? ''}`)
    if (wants === 'error') needs.push(`error:${m.live?.runFailure?.taskId ?? ''}`)
    if (wants === 'done') needs.push(`done:${m.news ?? ''}`)
    for (let i = 1; i <= waitingIn(thread); i++) needs.push(`waiting:${i}`)
    return needs
  }
  /** What passes, needed no more: a question answered, a lane dealt with. A run's news and failures are new ever after. */
  const passes = (need: string) => need.startsWith('blocked:') || need.startsWith('waiting:')

  /** The timer for a snoozed thread's `until` (due already: it ends now), and its needs to heed; none for one that isn't. */
  function armSnooze(id: string, m: Mounted) {
    clearTimeout(snoozeTimers.get(id))
    snoozeTimers.delete(id)
    const snoozed = m.meta.snoozed
    if (!snoozed || m.meta.archived) { snoozeBaseline.delete(id); return }
    // As kept, once mounted; a step of a long wait leaves it as it is now.
    if (!snoozeBaseline.has(id)) snoozeBaseline.set(id, snoozed.needs ?? [])
    if (snoozed.until !== undefined) {
      const left = snoozed.until - Date.now()
      if (left <= 0) return void endSnoozeLater(id, 'time')
      const timer = setTimeout(() => {
        snoozeTimers.delete(id)
        const now = mounted.get(id)
        if (now) armSnooze(id, now)
      }, Math.min(left, LONGEST_TIMER))
      timer.unref?.()
      snoozeTimers.set(id, timer)
    }
    heedSnoozesSoon()
  }
  function forgetSnooze(id: string) {
    clearTimeout(snoozeTimers.get(id))
    snoozeTimers.delete(id)
    snoozeBaseline.delete(id)
  }

  /** Once the change being made is told: the snoozed threads looked at (`heedSnoozes`). */
  let heedingSnoozes = false
  function heedSnoozesSoon() {
    if (heedingSnoozes || !snoozeBaseline.size) return
    heedingSnoozes = true
    queueMicrotask(() => { heedingSnoozes = false; heedSnoozes() })
  }
  host.onChanged(heedSnoozesSoon)
  /** Each snoozed thread that needs the user for something it didn't as it was snoozed comes back. */
  function heedSnoozes() {
    for (const [id, baseline] of snoozeBaseline) {
      const m = mounted.get(id)
      if (!m?.meta.snoozed || m.meta.archived) { snoozeBaseline.delete(id); continue }
      const needs = snoozeNeeds(id, m)
      if (needs.some((need) => !baseline.includes(need))) { snoozeBaseline.delete(id); endSnoozeLater(id, 'needed'); continue }
      const kept = baseline.filter((need) => !passes(need) || needs.includes(need))
      if (kept.length === baseline.length) continue
      snoozeBaseline.set(id, kept)
      void updateMeta(id, (meta) => {
        if (!meta.snoozed) return
        if (kept.length) meta.snoozed.needs = kept
        else delete meta.snoozed.needs
      }).catch((error) => console.error(`Thread ${id}: keeping what it no longer needs the user for while snoozed failed:`, error))
    }
  }

  /**
   * Snooze a thread (`thread.snooze`): out of the list until `until` (ms since the epoch; none: until it's needed), or
   * until it needs the user, they write to it or look at it, or it's unsnoozed. Snoozed again, it's snoozed from now,
   * until the new `until`. Refused for an archived thread (archived wins) and an extension's own (in no list anyway).
   */
  const snooze = input(async (id: string, until?: number): Promise<NonNullable<ThreadInfo['snoozed']>> => {
    const m = await get(id)
    if (m.meta.archived) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to snooze it.' })
    if (m.meta.hidden) throw new RpcError('invalid', 'An extension\'s own thread is in no list to snooze it from')
    const now = Date.now()
    if (until !== undefined && !(Number.isFinite(until) && until > now)) throw new RpcError('invalid', 'until is a time to come, in ms since the epoch')
    const needs = snoozeNeeds(id, m)
    await updateMeta(id, (meta) => {
      meta.snoozed = { at: now, ...(until !== undefined ? { until } : {}), ...(needs.length ? { needs } : {}) }
      delete meta.unsnoozed
    })
    snoozeBaseline.set(id, needs)
    armSnooze(id, m)
    return { at: now, ...(until !== undefined ? { until } : {}) }
  })
  /**
   * End a thread's snooze, if it's snoozed (`woke`, why: kept as `unsnoozed` until the user looks): whether it was.
   * Its timer and needs are forgotten first, so it ends once.
   */
  async function endSnooze(id: string, woke: SnoozeWoke) {
    forgetSnooze(id)
    if (!(await metaOf(id)).snoozed) return false
    let ended = false
    await updateMeta(id, (meta) => {
      if (!meta.snoozed) return
      delete meta.snoozed
      meta.unsnoozed = { at: Date.now(), woke }
      ended = true
    })
    return ended
  }
  function endSnoozeLater(id: string, woke: SnoozeWoke) {
    void endSnooze(id, woke).catch((error) => console.error(`Thread ${id}: ending its snooze (${woke}) failed:`, error))
  }
  /** The user looking at a thread, or writing to it: back from a snooze, and no longer saying how one ended. */
  async function lookedAt(id: string) {
    const { meta } = await get(id)
    if (!meta.snoozed && !meta.unsnoozed) return
    forgetSnooze(id)
    await updateMeta(id, (meta) => { delete meta.snoozed; delete meta.unsnoozed })
  }
  /** Every snooze's timer stopped, as the daemon closes. */
  function stopSnoozes() {
    for (const timer of snoozeTimers.values()) clearTimeout(timer)
    snoozeTimers.clear()
    snoozeBaseline.clear()
  }

  /**
   * Stop a thread (`thread.stop`): its run, and what waits its turn. The queue is taken out first, in one commit, so
   * none of it goes in meanwhile. The user's messages (a window's, the command line's: no `by` or `from`) come back,
   * in order, to be written again: they're the user's to send or not. Others' are withdrawn: said in the transcript,
   * and told to the extensions (`stopped`), so the sender hears it (thread-reports' report to a parent).
   */
  async function stop(id: string): Promise<{ returned: ReturnedMessage[] }> {
    const m = await get(id)
    const taken = await m.conversation.commit(async (tx) => {
      const items = (await tx.doc(InboxDoc, m.conversation.id)).items
      const inputs: InboxItem[] = []
      // Queued writes (a note) stay, to be placed as ever.
      for (let index = 0; index < items.length;) {
        const item = items[index]!
        if (item.mode === 'write') { index++; continue }
        inputs.push(clone(item))
        tx.settleSubmission(item.id, { status: 'unanswered', reason: 'aborted' })
        items.splice(index, 1)
      }
      return inputs
    }, context)
    await m.conversation.abort(context)
    const returned: ReturnedMessage[] = []
    const withdrawn: MessageOrigin[] = []
    for (const item of taken) {
      if (item.mode === 'write') continue
      const back = await yoursBack(id, item)
      if (back) returned.push(back)
      else withdrawn.push(inputOrigin(item.entry) ?? {})
    }
    if (withdrawn.length) {
      await note(id, `Stopped: ${await withdrawnFrom(withdrawn)} withdrawn.`)
      tellLater('stopped', id, { withdrawn })
    }
    return { returned }
  }
  /**
   * A waiting message taken out of the queue, given back to be written again (`ReturnedMessage`) if it's the user's own
   * (no `by` or `from`); undefined for another thread's or an extension's.
   */
  async function yoursBack(id: string, item: Exclude<InboxItem, { mode: 'write' }>): Promise<ReturnedMessage | undefined> {
    const origin = inputOrigin(item.entry)
    if (!origin || origin.by || origin.from) return undefined
    const content = item.content as ReturnedMessage['content']
    const { attachments, gone } = await attachmentsIn(attachmentsDir(options.dataDir, id), content)
    // Its images' pixels are in its attachments: not twice.
    const words = typeof content === 'string' ? content : content.map((block) => block.type === 'image' ? { type: 'image', mimeType: block.mimeType } : block)
    return { content: words, attachments, ...(gone.length ? { gone } : {}) }
  }
  /**
   * Take back a message waiting its turn (`thread.withdraw`), out of the queue in one commit so it can't be placed
   * meanwhile: `withdrawn`, with it given back to write again when it's the user's own (`returned`); or what became of
   * it first, `placed` (gone in already) or `settled` (taken back, or done).
   */
  async function withdraw(id: string, submission: string): Promise<{ status: 'withdrawn' | 'placed' | 'settled'; returned?: ReturnedMessage }> {
    const m = await get(id)
    const sid = Number(submission) as SubmissionId
    if (!Number.isInteger(sid)) throw new RpcError('invalid', `No message ${submission} in this thread`)
    const taken = await m.conversation.commit(async (tx) => {
      const items = (await tx.doc(InboxDoc, m.conversation.id)).items
      const index = items.findIndex((item) => item.id === sid && item.mode !== 'write')
      const found = items[index]
      if (!found || found.mode === 'write') return undefined
      const item = clone(found)
      tx.settleSubmission(item.id, { status: 'unanswered', reason: 'aborted' })
      items.splice(index, 1)
      return item
    }, context)
    if (taken) {
      const returned = await yoursBack(id, taken)
      return { status: 'withdrawn', ...(returned ? { returned } : {}) }
    }
    const record = await (await harness.submission(sid, context))?.status(context)
    if (!record || record.conversationId !== m.conversation.id) throw new RpcError('not_found', `No message ${submission} in this thread`)
    return { status: record.status === 'placed' ? 'placed' : 'settled' }
  }
  /** Who the messages withdrawn at a stop came from, as a transcript says it: "2 queued messages from Lead and 1 from …". */
  async function withdrawnFrom(withdrawn: MessageOrigin[]) {
    const counts = new Map<string, number>()
    for (const { by, from } of withdrawn) {
      // A thread gone since is named by its id.
      const sender = from ? await get(from).then((m) => info(from, m).title, () => `thread ${from}`) : by ? `the ${by} extension` : 'Superego'
      counts.set(sender, (counts.get(sender) ?? 0) + 1)
    }
    const parts = [...counts].map(([sender, n], index) => `${n}${index ? '' : ` queued message${n === 1 ? '' : 's'}`} from ${sender}`)
    return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!
  }
  /** A line in a thread's transcript from Superego itself, not the agent's (`superego.note`): for the user, not the model. */
  async function note(id: string, text: string) {
    await (await get(id)).conversation.submit({ type: 'write', entry: { kind: NOTE_ENTRY, data: { text } } }, context)
  }
  /**
   * An extension's notice in a thread (`threads.notice`): a note that says whose it is, and, unless `agent` is false,
   * tells the agent of it (`agent`, else its text) as a user-role message nobody sent: placed at once when the thread is
   * idle, else where its run can next take it (between tool calls, or as it ends). It starts no run, and, as the
   * thread's newest entry, makes it done (unread) with the notice's text for what it says.
   */
  async function notice(id: string, by: { name: string; title: string }, { agent, wake, ...said }: NoticeInput): Promise<Woken> {
    if (!said.text.trim()) throw new RpcError('invalid', 'A notice needs text')
    const m = await get(id)
    if (m.meta.archived) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to tell it something.' })
    const told = agent === false ? undefined : (agent ?? said.text).trim()
    const write = async (held?: string) => {
      const data: Note = { ...said, by: by.name, ...(held ? { held } : {}) }
      const model: UserMessage[] | undefined = told ? [{ role: 'user', content: [{ type: 'text', text: noticeForAgent(by.title, told) }], timestamp: Date.now() }] : undefined
      await m.conversation.submit({ type: 'write', entry: { kind: NOTE_ENTRY, data: clone(data) as Json, ...(model ? { model } : {}) } }, context)
    }
    if (!wake) { await write(); return { woke: false } }
    // One that wakes the agent is its input: a run on it starts (after the one going), as a message's would. Past the
    // thread's wake budget, it's shown (and told) as any notice is, saying why it didn't wake it.
    if (!told) throw new RpcError('invalid', 'A notice that wakes the agent tells it something')
    await ready(id, m, 'wake it')
    const woken = await budgeted(id, by, wake, async () => {
      const data: Note = { ...said, by: by.name, wake: true }
      await m.conversation.submit({ type: 'input', content: [{ type: 'text', text: noticeForAgent(by.title, told) }], requestId: randomUUID(), whenBusy: 'followUp', entry: { kind: NOTE_ENTRY, data: clone(data) as Json } }, context)
    })
    if (woken.held) await write(woken.held)
    return woken
  }
  const wakeNotice = input(notice)

  const HOUR = 3_600_000
  /** Each thread's wakes, one at a time: a wake is counted against its budget, and done, before the next is weighed. */
  const waking = new Map<string, Promise<unknown>>()
  /**
   * Wake thread `id` with `run` (an extension's unattended wake, `by` it), within its wake budget: every extension's
   * wakes of it `WAKES_PER_HOUR` an hour at most, and `budget.most` an hour of `by`'s about `budget.source`. Counted
   * once `run` went (kept with the thread, so a restart doesn't reset it); past either, not run, saying why.
   */
  function budgeted(id: string, by: { name: string; title: string }, budget: true | WakeBudget, run: () => Promise<void>): Promise<Woken> {
    const { source, most } = budget === true ? {} : budget
    const turn = (waking.get(id) ?? Promise.resolve()).then(async (): Promise<Woken> => {
      const now = Date.now()
      const recent = ((await get(id)).meta.woke ?? []).filter((w) => now - w.at < HOUR)
      const times = (n: number) => n === 1 ? 'once' : `${n} times`
      if (recent.length >= WAKES_PER_HOUR) return { woke: false, held: `The agent wasn't woken: extensions woke it ${times(WAKES_PER_HOUR)} in the last hour, the most they may.` }
      if (most !== undefined && recent.filter((w) => w.by === by.name && w.source === source).length >= most) {
        return { woke: false, held: `The agent wasn't woken: ${by.title} woke it ${times(most)}${source === undefined ? '' : ' about this'} in the last hour, the most it may.` }
      }
      await run()
      await updateMeta(id, (meta) => { meta.woke = [...recent, { at: now, by: by.name, ...(source !== undefined ? { source } : {}) }] })
      return { woke: true }
    })
    const settled = turn.catch(() => undefined)
    waking.set(id, settled)
    void settled.then(() => { if (waking.get(id) === settled) waking.delete(id) })
    return turn
  }

  /** Whether a thread has a conversation: a message, to or from its agent, since it was last started over. */
  async function conversed(id: string) {
    const m = await get(id)
    let cursor: Cursor | undefined
    do {
      const page = await m.conversation.entries({ order: 'descending', minEntryId: (m.meta.cleared ?? 0) as EntryId }, 200, cursor, context)
      if (page.items.some((entry) => entry.model?.length)) return true
      cursor = page.next
    } while (cursor)
    return false
  }

  /**
   * Run a thread with another profile from its next turn (none: the folder's default, else none). Another kind of agent
   * (one profile's Claude Agent, the other's Superego's own) only while the thread has no conversation: the two keep
   * different histories. Its own model goes with its kind.
   */
  /** Run a thread with profile `name` from its next turn: unset, the default where it is; null, none. */
  async function setProfile(id: string, name: string | null | undefined) {
    const m = await get(id)
    if (m.meta.owner) throw new RpcError('invalid', `This thread is the ${m.meta.owner} extension's: it runs as that extension makes it`)
    if (m.live?.run) throw new RpcError('busy', 'This thread is working', { hint: 'Change its profile once it finishes.' })
    const ref = name ? findProfile(m.meta.cwd, profileSources.roots(), name) : name === undefined ? await profiles.defaultRefFor(m.meta.cwd) : undefined
    // Checked (and allowed) now, as a new thread's is: a thread isn't left with one it can't run.
    const loaded = ref ? await profiles.profileOf(ref) : undefined
    const pinnedKind = typeof loaded?.spec.agent === 'string' && loaded.spec.agent ? loaded.spec.agent : undefined
    const kind = pinnedKind ?? (isBundledLeadRole(ref, loaded) && m.meta.agent && LEAD_COMPATIBLE_KINDS.has(m.meta.agent) ? m.meta.agent : undefined)
    const was = m.meta.profile
    if (was?.dir === ref?.dir) return ref ?? null
    const moving = kind !== m.meta.agent
    if (moving) {
      if (kind && !extensions.runnerOf(kind, new Set())) throw new RpcError('invalid', `Profile ${ref!.name} runs on ${kind}, which isn't here`, { hint: `Turn on the extension that has ${kind} in Settings.` })
      if (await conversed(id)) {
        throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(m.meta.agent)}, and ${ref ? `the ${ref.name} profile` : 'no profile'} on ${extensions.kindTitle(kind)}: a thread can't move between them once it has a conversation, as each keeps its own`, {
          hint: `Start a new thread with ${ref ? `the ${ref.name} profile` : 'no profile'}.`,
        })
      }
    }
    await updateMeta(id, (meta) => {
      if (ref) meta.profile = ref; else delete meta.profile
      if (kind === meta.agent) return
      if (kind) meta.agent = kind; else delete meta.agent
      delete meta.model
      delete meta.thinking
    })
    if (was) letGoOf(was)
    const on = moving ? `, on ${extensions.kindTitle(kind)}` : ''
    await note(id, ref ? `This thread runs the ${ref.name} profile now (${whoseProfile(ref, options.app.name)}, at ${shortPath(ref.dir)})${on}.` : `This thread runs without a profile now${on}.`)
    return ref ?? null
  }

  /**
   * Run a thread with another model and/or thinking level from its next turn, within its current agent kind.
   * `null` clears the thread's own override (falling back to its profile or the machine's settings); omitted leaves
   * it unchanged. Never switches agent kind, never changes machine defaults, and never routes to another provider.
   */
  async function setModel(thread: string, change: { model?: string | null; thinking?: string | null }): Promise<ThreadInfo> {
    if (change.model === undefined && change.thinking === undefined) {
      throw new RpcError('invalid', 'Give a model or thinking level to change')
    }
    const busyError = new RpcError('busy', 'This thread is working', { hint: 'Change its model once it finishes or stop it first.' })
    return reserved(thread, async (id, archived) => {
      if (archived) throw new RpcError('archived', 'This thread is archived', { hint: 'Unarchive it to change its model.' })
      const m = await get(id)
      if (m.meta.owner) throw new RpcError('invalid', `This thread is the ${m.meta.owner} extension's: it runs as that extension makes it`)
      const modelInput = change.model === undefined ? undefined : change.model === null ? null : change.model.trim()
      const thinkingInput = change.thinking === undefined ? undefined : change.thinking === null ? null : change.thinking.trim()
      if (modelInput === '') throw new RpcError('invalid', 'Model cannot be empty')
      if (thinkingInput === '') throw new RpcError('invalid', 'Thinking level cannot be empty')

      const without = extensions.withoutFor(id, m.meta)
      const menus = await extensions.agentMenus()
      const kind = m.meta.agent

      let nextModel = modelInput === undefined ? m.meta.model : modelInput ?? undefined
      let nextThinking = thinkingInput === undefined ? m.meta.thinking : thinkingInput ?? undefined

      if (kind) {
        if (!extensions.runnerOf(kind, without)) {
          throw new RpcError('invalid', `${extensions.kindTitle(kind)} isn't available here`, { hint: 'Turn on its extension in Settings.' })
        }
        const menu = menus.find((item) => item.kind === kind)
        if (modelInput !== undefined && modelInput !== null) {
          const foundKind = menus.find((item) => item.models.some((x) => x.value === modelInput))?.kind
            ?? (extensions.kindModel(modelInput) ? modelInput.slice(0, modelInput.indexOf('/')) : undefined)
          if (foundKind && foundKind !== kind) {
            throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(kind)}, not ${extensions.kindTitle(foundKind)}: ${modelInput} isn't one of its models`)
          }
          if (!foundKind && agent.catalog().models.some((x) => x.value === modelInput)) {
            throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(kind)}, not ${extensions.kindTitle(undefined)}: ${modelInput} isn't one of its models`)
          }
          if (!menu) {
            const why = await extensions.kindUnavailable(`${kind}/_`)
            throw new RpcError('model_unavailable', why ?? `${extensions.kindTitle(kind)} isn't available here`)
          }
          if (menu.unavailable) throw new RpcError('model_unavailable', menu.unavailable)
          if (!menu.models.some((x) => x.value === modelInput)) {
            throw new RpcError('invalid', `${menu.title} doesn't offer ${modelInput} here`)
          }
        }
        const entry = nextModel ? menu?.models.find((x) => x.value === nextModel) : undefined
        if (thinkingInput !== undefined && thinkingInput !== null) {
          if (!nextModel) {
            throw new RpcError('invalid', `Pick a ${extensions.kindTitle(kind)} model before setting thinking`)
          }
          if (!menu) {
            const why = await extensions.kindUnavailable(nextModel)
            throw new RpcError('model_unavailable', why ?? `${extensions.kindTitle(kind)} isn't available here`)
          }
          if (menu.unavailable) throw new RpcError('model_unavailable', menu.unavailable)
          if (!entry) throw new RpcError('invalid', `${menu.title} doesn't offer ${nextModel} here`)
          if (!entry.thinking.length) throw new RpcError('invalid', `${entry.label} doesn't support thinking levels`)
          if (!entry.thinking.includes(thinkingInput)) {
            throw new RpcError('invalid', `${entry.label} doesn't support thinking level "${thinkingInput}" (supported: ${entry.thinking.join(', ')})`)
          }
        } else if (modelInput !== undefined && thinkingInput === undefined) {
          if (modelInput === null) {
            nextThinking = undefined
          } else if (nextThinking) {
            nextThinking = entry?.thinking.length
              ? (entry.thinking.includes(nextThinking) ? nextThinking : nearestThinking(nextThinking, entry.thinking))
              : undefined
          }
        }
      } else {
        const catalog = agent.catalog()
        if (modelInput !== undefined && modelInput !== null) {
          const foundKind = menus.find((item) => item.models.some((x) => x.value === modelInput))?.kind
            ?? (extensions.kindModel(modelInput) ? modelInput.slice(0, modelInput.indexOf('/')) : undefined)
          if (foundKind) {
            throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(undefined)}, not ${extensions.kindTitle(foundKind)}: ${modelInput} isn't one of its models`)
          }
          if (!catalog.models.some((x) => x.value === modelInput)) {
            throw new RpcError('invalid', `No model ${modelInput} is available here; sign in to its provider first`)
          }
        }
        const candidateMeta: ThreadMeta = { ...m.meta }
        if (nextModel) candidateMeta.model = nextModel; else delete candidateMeta.model
        delete candidateMeta.thinking
        const resolved = await extensions.modelChoiceOf(id, candidateMeta)
        const ref = resolved.model
        const catalogEntry = ref ? catalog.models.find((x) => x.value === `${ref.provider}/${ref.modelId}`) : undefined
        const piModel = ref ? agent.models.getModel(ref.provider, ref.modelId) : undefined
        const supported = catalogEntry?.thinking ?? (piModel?.reasoning ? getSupportedThinkingLevels(piModel) : [])
        if (thinkingInput !== undefined && thinkingInput !== null) {
          if (!ref) throw new RpcError('no_model', 'No model is available', { hint: 'Sign in to a provider in Settings.' })
          if (!supported.length) throw new RpcError('invalid', `${piModel?.name ?? ref.modelId} doesn't support thinking levels`)
          if (!supported.includes(thinkingInput)) {
            throw new RpcError('invalid', `${piModel?.name ?? ref.modelId} doesn't support thinking level "${thinkingInput}" (supported: ${supported.join(', ')})`)
          }
        } else if (modelInput !== undefined && thinkingInput === undefined && nextThinking) {
          nextThinking = supported.length
            ? (supported.includes(nextThinking) ? nextThinking : nearestThinking(nextThinking, supported))
            : undefined
        }
      }

      await updateMeta(id, (meta) => {
        if (nextModel) meta.model = nextModel; else delete meta.model
        if (nextThinking) meta.thinking = nextThinking; else delete meta.thinking
      })

      if (!kind) {
        const { model: resolvedModel, thinkingLevel } = await extensions.modelChoiceOf(id, m.meta)
        await m.conversation.configure({ model: resolvedModel ?? null, thinkingLevel: thinkingLevel ?? null, runner: null }, context)
        m.model = resolvedModel?.modelId
        m.provider = resolvedModel?.provider
        m.thinking = thinkingLevel
        infoCache.delete(id)
        changed()
      }

      return info(id, m)
    }, { refused: busyError })
  }

  /** Older entries than a watch's window holds: the page before `before`, oldest first, and whether there are more. */
  async function history(id: string, before: number, limit = 50) {
    const m = await get(id)
    const page = await m.conversation.entries({ maxEntryId: (before - 1) as EntryId, order: 'descending' }, Math.min(Math.max(1, limit), 200), undefined, context)
    // A cleared thread's history starts where it was cleared.
    const start = m.meta.cleared ?? 0
    const entries = [...page.items].reverse().filter((e) => Number(e.id) >= start)
    return { entries: withoutPixels(entries), more: page.next !== undefined && entries.length === page.items.length }
  }

  /** An image block of an entry of a thread's transcript (its `model`'s `message`th message, its `block`th block). */
  async function imageBlock(id: string, entryId: number, message: number, block: number) {
    const m = await get(id)
    const { items: [entry] } = await m.conversation.entries({ minEntryId: entryId as EntryId, maxEntryId: entryId as EntryId }, 1, undefined, context)
    const content = (entry?.model?.[message] as { content?: unknown } | undefined)?.content
    const found = Array.isArray(content) ? content[block] as { type?: unknown; data?: unknown; mimeType?: unknown } | undefined : undefined
    return found?.type === 'image' && typeof found.data === 'string' && typeof found.mimeType === 'string' ? { data: found.data, mimeType: found.mimeType } : undefined
  }

  /**
   * A thread's transcript from where it was last cleared, then `ops` with each change until `stop`, or until it ends
   * (`ended`: the thread cleared, say, when a client watches again).
   */
  async function watchTranscript(id: string, ops: (ops: unknown[]) => void, ended: (reason: string) => void) {
    const m = await get(id)
    const from = m.meta.cleared
    const watch = await m.conversation.watch(context, from !== undefined ? { from: from as EntryId } : undefined)
    const stop = () => watch.stop()
    const watches = transcriptWatches.get(id) ?? new Set()
    transcriptWatches.set(id, watches.add(stop))
    // Its images without their pixels: a window reads those as it shows them (window-images.ts).
    watch.start(async (call) => { if (call.kind === 'value') ops(opsWithoutPixels(call.ops as unknown[])) })
    void watch.closed.then((end) => {
      watches.delete(stop)
      if (!watches.size && transcriptWatches.get(id) === watches) transcriptWatches.delete(id)
      ended(end.kind)
    })
    // Nothing before where it was cleared: no earlier entries to page back to.
    const { before, ...rest } = watch.value
    return { value: withoutPixels(from !== undefined && Number(before ?? from) < from ? rest : watch.value), stop }
  }

  /** The threads as an extension reaches them (`superego.threads`), as `owner`. */
  function apiFor(owner: string, title = owner): DaemonApi['threads'] {
    return {
      list: (options) => list(options),
      get: (id) => infoOf(id),
      conversation: async (id) => (await get(id)).conversation,
      of: (conversationId) => threadOf(conversationId),
      attachments: (id) => attachmentsDir(options.dataDir, id),
      // An extension's attachments are inline: it has no connection to upload on.
      start: ({ hidden, ...params }) => startThread({ ...params as ThreadStart, ...(hidden ? { hidden: owner } : {}), by: owner }),
      async send(id, text, { whenBusy = 'followUp', exposure, from, context: extra, wake, attachments = [], failed } = {}) {
        // From a thread: signed with its name for the agent, as every thread's message to another is (a window shows whose instead).
        const words = from ? `${signedBy(info(from, await get(from)))}\n\n${text.trim()}` : text
        const send = async () => { await submit(id, words, randomUUID(), whenBusy, attachments, { by: owner, exposure, from }, { ...(extra !== undefined ? { context: extra } : {}), ...(failed ? { failed } : {}) }) }
        if (!wake) { await send(); return { woke: true } }
        return budgeted(id, { name: owner, title }, wake, send)
      },
      notice: (id, said) => (said.wake ? wakeNotice : notice)(id, { name: owner, title }, said),
      answering: (conversationId, callId) => answering(conversationId, callId),
      noteRead: (reader, read) => noteRead(reader, read),
      parentRead: (thread) => (readAt.get(thread.id) ?? -1) >= thread.activeAt,
      lastAnswer: (id) => answerOf(id),
      idle: (id, { signal } = {}) => idle(id, signal),
      entries: (id, limit = 20) => newest(id, limit),
      activity: (id) => activity(id),
      async archive(id, { whenIdle = false } = {}) {
        if (!whenIdle) return archive(id)
        await archiveWhenDone(id)
        return { notes: {} }
      },
      async unarchive(id) { await unarchive(id) },
      clear: (id) => clear(id),
      async rename(id, title) {
        const named = title.trim()
        if (!named) throw new RpcError('invalid', 'A thread needs a title')
        // One the user titled keeps their title.
        if ((await get(id)).meta.named) return false
        await updateMeta(id, (meta) => { meta.title = named })
        return true
      },
    }
  }

  /**
   * Shared `threads.watch` broadcaster: one `list()` + one `JSON.stringify()` per filter (`hidden`, `snoozed`),
   * fanned out to every subscribed watcher with the pre-serialized JSON array so each client connection wraps it
   * without re-stringifying `ThreadInfo[]`.
   */
  type ListWatch = {
    listeners: Set<(value: ThreadInfo[], json: string) => void>
    lastJson: string
    lastValue: ThreadInfo[] | undefined
    listing: boolean
    again: boolean
    off?: () => void
  }
  const listWatches = new Map<string, ListWatch>()
  /** The thread list's watchers, `hidden` (those in no list) or not, of the snoozed threads or the rest (`snoozed`). */
  async function watchList({ hidden = false, snoozed = false }: { hidden?: boolean; snoozed?: boolean }, listener: (value: ThreadInfo[], json: string) => void): Promise<{ value: ThreadInfo[]; stop: () => void }> {
    const key = `${hidden}|${snoozed}`
    const bucket = listWatches.get(key) ?? { listeners: new Set(), lastJson: '', lastValue: undefined, listing: false, again: false }
    listWatches.set(key, bucket)
    const push = async () => {
      if (bucket.listing) { bucket.again = true; return }
      bucket.listing = true
      try {
        do {
          bucket.again = false
          if (!bucket.listeners.size) break
          const value = await list({ hidden, snoozed })
          const json = JSON.stringify(value)
          if (json !== bucket.lastJson) {
            bucket.lastJson = json
            bucket.lastValue = value
            for (const notify of [...bucket.listeners]) {
              if (bucket.listeners.has(notify)) notify(value, json)
            }
          }
        } while (bucket.again && bucket.listeners.size)
      } catch (error) {
        console.error('Listing threads for a watch', error)
      } finally { bucket.listing = false }
    }
    if (!bucket.off) bucket.off = host.onChanged(push)
    const value = await list({ hidden, snoozed })
    bucket.lastJson = JSON.stringify(value)
    bucket.lastValue = value
    bucket.listeners.add(listener)
    const stop = () => {
      bucket.listeners.delete(listener)
      if (!bucket.listeners.size && bucket.off) {
        bucket.off()
        bucket.off = undefined
        bucket.lastJson = ''
        bucket.lastValue = undefined
      }
    }
    return { value, stop }
  }

  return {
    archiving: {
      thread(id: string) {
        const reservation = reservations.get(String(Number(id)))
        return reservation?.purpose === 'archive' ? reservation.released : undefined
      },
      inFolder(cwd: string) {
        for (const [id, { purpose }] of reservations) if (purpose === 'archive' && mounted.get(id)?.meta.cwd === cwd) return true
        return false
      },
    },
    snooze, unsnooze: (id: string) => endSnooze(String(Number(id)), 'user'), lookedAt, stopSnoozes,
    list, archived, get, metaOf, updateMeta, editState, heedStatus, rebound, letGoOf, note, setProfile, setModel, tellPaneClosed, submit, compact, retry, handoff, handoffDraft, fork, complete, stop, withdraw, startThread, resolveStart, archive, replace, unarchive, openPane, history, lastAnswer: answerOf, read, activity,
    watchTranscript, watchList, imageBlock, apiFor, retrySignIn, rejectedNow, learnConversations, threadOf,
  }
}

export type Threads = ReturnType<typeof createThreads>
