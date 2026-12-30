// The threads: each mounted as it's first reached (its conversation, and a watch that keeps its status current), what
// clients see of it, and what's done with it: started, sent to, archived and back, cleared, its panes; the extensions'
// hooks told along the way, and the threads waiting on a provider's sign-in retried when it comes.
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { InboxDoc, LiveDoc, type ConversationId, type ConversationRecord, type ConversationView, type Cursor, type EntryId, type EntryRecord, type Harness, type LiveState } from '@earendil-works/pi-durable'
import { consentRefused, CONVERSATION_PROFILE_SETTING, DEFAULT_CONVERSATION_PROFILE, deriveStatus, MESSAGE_ENTRY, NATIVE_AGENT, signedBy, NOTE_ENTRY, RpcError, type Attachment, type Json, type MessageData, type MessageOrigin, type Note, type Pane, type PaneView, type ProviderRejection, type StartRefused, type ThreadFailure, type ThreadInfo } from '@superegotools/protocol'
import { attachmentsDir, contentOf } from './attachments.ts'
import type { ExtensionHost } from './extension-host.ts'
import { reportAdmission } from './extension.ts'
import type { DaemonApi, MessageBlock, OutgoingMessage, ThreadActivity } from './extension.ts'
import { dropCheckpoint } from './pane-resume.ts'
import { Catalog, clone, context, dropStale, shortPath, stateOf, ThreadDoc, type CatalogEntry, type Host, type Mounted, type ThreadMeta } from './host.ts'
import { renameIn } from './renamed.ts'
import { titleOf } from './names.ts'
import type { InstalledHost } from './installed.ts'
import type { ProfileHost } from './profile-host.ts'
import { currentRef, findProfile, whoseProfile, type ProfileRef } from './profiles.ts'
import { lastRun, newsWalk, noteRecap, recapOf, startsRun } from './recap.ts'
import { failureKind } from './request-budget.ts'
import { pickModel, runCompletion, type Completion, type CompletionModelRequest, type CompletionRequest } from './complete.ts'
import { resolveThreadModelChange } from './runtime-resolution.ts'
import { replayAnswers } from './replay.ts'
import { archivedOf, archiveInfoOf, catalogEntryOf, createThreadArchive, archiveStale, isArchived, upgradeArchive } from './thread-archive.ts'
import { createKeptTools } from './kept-tools.ts'
import { createThreadGate } from './thread-gate.ts'
import { createThreadInbox, inputOrigin, originOf } from './thread-inbox.ts'
import { createThreadHooks } from './thread-hooks.ts'
import { createThreadListWatch } from './thread-list-watch.ts'
import { createThreadNotices, noticeForAgent } from './thread-notice.ts'
import { createThreadSnooze } from './thread-snooze.ts'
import { createThreadRequests } from './thread-requests.ts'
import { createThreadStart, PromptRefused, type ThreadStart } from './thread-start.ts'
import { opsWithoutPixels, withoutPixels } from './window-images.ts'

export { noticeForAgent }
export type { ThreadStart }

type Usage = { cost?: { total?: number } }
/** Everything a thread spent: every model's answers and every tool's own usage. */
const costOf = (usage: { models?: Record<string, Usage>; tools?: Record<string, Usage> } | undefined) =>
  usage && [...Object.values(usage.models ?? {}), ...Object.values(usage.tools ?? {})].reduce((sum, u) => sum + (u.cost?.total ?? 0), 0)

/** A pane's params as given: models sometimes send them as a string of JSON, which is taken for what it says. */
export function paneParams(params: unknown): Json {
  if (typeof params !== 'string') return params as Json
  try { return JSON.parse(params) as Json } catch { throw new RpcError('invalid', 'params must be an object') }
}

/** How long a message just sent may wait for its run to start before `thread.read`'s wait stops waiting for it. */
const STARTING = 10_000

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

export function createThreads(host: Host, { harness, extensions, profiles, installed }: { harness: Harness; extensions: ExtensionHost; profiles: ProfileHost; installed: InstalledHost }) {
  const { options, agent, mounted, changed, defaultCwd, profileSources } = host
  const gate = createThreadGate({
    isArchived: async (id) => isArchived(await metaOf(id)),
    // The mounted watch can lag a submission. Read the run and queued inputs in one durable snapshot.
    isWorking: async (id) => {
      const { conversation } = await get(id)
      return conversation.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, conversation.id)
        return Boolean(live.run || live.compactions?.length || (await tx.doc(InboxDoc, conversation.id)).items.some((i) => i.mode !== 'write'))
      }, context)
    },
    onIdle: (id) => {
      const m = mounted.get(id)
      if (m) archiveIfDone(id, m)
    },
  })
  const { input, reserved, making, write } = gate
  const requests = createThreadRequests({ harness })
  const configureAgent = createKeptTools(harness, host.registry)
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

  /**
   * A thread's metadata as kept, read without mounting it: its archive state as older daemons' flags say, where they
   * kept it or changed it since (in memory: it's written so as the thread is mounted or changed).
   */
  async function snapshotMeta(id: ConversationId): Promise<ThreadMeta | undefined> {
    const meta = await harness.snapshot(ThreadDoc, id, context)
    if (!meta || !archiveStale(meta)) return meta
    const read = clone(meta)
    upgradeArchive(read)
    return read
  }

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
    hooks.forget(id)
    snoozes.forget(id)
    // Stopping a watch that already ended (e.g. during teardown) is a no-op; surface real errors.
    if (m) await m.stop().catch((error) => { console.error(`Stopping watch for unmounted thread ${id}:`, error) })
  }

  /** Where a bundled app profile lives in this build, if it moved since `meta` was saved. */
  const relocatedAppProfile = (profile: ProfileRef | undefined) => {
    if (profile?.scope !== 'app') return undefined
    const app = currentRef(profile, profileSources.roots())
    return app && app.dir !== profile.dir ? app : undefined
  }

  /**
   * Read an archived (unmounted) thread's `ThreadInfo` directly from its durable `ThreadDoc` snapshot without
   * opening a live `conversation.watch`. Falls back to `mounted` if currently mounted.
   */
  async function infoUnmounted(id: ConversationId): Promise<ThreadInfo | undefined> {
    const key = String(id)
    const m = mounted.get(key)
    if (m) return info(key, m)
    const meta = await snapshotMeta(id)
    if (!meta) return undefined
    const app = relocatedAppProfile(meta.profile)
    const effective = app ? { ...meta, profile: app } : meta
    return buildThreadInfo(key, effective, extensions.withoutFor(key, effective))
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
      const meta = m?.meta ?? await snapshotMeta(id as ConversationId)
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
    // Kept by an older daemon, read by nothing now, its archive state only in its flags (or changed there since), or
    // under a renamed extension's old name: gone from what's kept too, kept the new way, or moved to the new name.
    const upgrade = (meta: ThreadMeta) => [dropStale(meta), upgradeArchive(meta), renameIn(meta)].some(Boolean)
    if (upgrade(clone(entry.meta))) {
      entry.meta = await conversation.commit(async (tx) => {
        const meta = await tx.doc(ThreadDoc, conversation.id)
        upgrade(meta)
        return clone(meta)
      }, context)
    }
    // The app's own profile where this build has it, as it's read (archived threads' too): an update moves its folder,
    // and sweeps the old one away. Found again by name, said nothing of (see rebound).
    if (relocatedAppProfile(entry.meta.profile)) {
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
    if (!isArchived(entry.meta) && !entry.live?.run) await heedNews(key, entry)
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
    snoozes.arm(key, entry)
    // Its root's project file looked at, once a run: a repository that holds one is a project.
    const root = rootOf(entry)
    if (!host.projects.seen(root)) void host.projects.discover(root).catch((error: Error) => console.error(`Projects: looking at ${root}: ${error.message}`))
    return entry
  }

  /** Build `ThreadInfo` from durable metadata, plus live runtime fields when `m` is mounted. */
  function buildThreadInfo(id: string, meta: ThreadMeta, without: Set<string>, m?: Mounted): ThreadInfo {
    const root = meta.root ?? meta.cwd
    return {
      id, title: meta.title || 'New thread', cwd: meta.cwd, createdAt: meta.createdAt,
      activeAt: Math.max((m ? m.activeAt : archivedOf(meta)?.activeAt) ?? 0, meta.createdAt),
      ...(m?.model ? { model: m.model, ...(m.provider ? { provider: m.provider } : {}), ...(m.thinking ? { thinking: m.thinking } : {}) } : {}),
      ...(m?.cost ? { cost: m.cost } : {}),
      ...(meta.model || meta.thinking ? { chosen: { ...(meta.model ? { model: meta.model } : {}), ...(meta.thinking ? { thinking: meta.thinking } : {}) } } : {}),
      ...(meta.profile ? { profile: meta.profile } : {}),
      ...extensions.modelFromOf(id, meta),
      ...(meta.panes?.length ? { panes: meta.panes, ...(meta.pane ? { pane: meta.pane } : {}) } : {}),
      // Said with no panes too: gone and back as the last one closes and another opens, live windows would take it as asked.
      ...(meta.paneAsked ? { paneAsked: meta.paneAsked } : {}),
      ...(meta.width !== undefined ? { width: meta.width } : {}), ...(meta.lastWidth !== undefined ? { lastWidth: meta.lastWidth } : {}),
      ...(meta.paneLayout ? { paneLayout: meta.paneLayout } : {}),
      project: projectOf(root),
      ...extensions.factsOf(id, meta, without),
      ...extensions.quietOf(id, meta, without),
      ...archiveInfoOf(meta),
      ...(meta.hidden ? { hidden: true, ...(meta.owner ? { owner: meta.owner } : {}) } : {}),
      ...(m && meta.snoozed ? { snoozed: { at: meta.snoozed.at, ...(meta.snoozed.until !== undefined ? { until: meta.snoozed.until } : {}) } } : {}),
      ...(m && meta.unsnoozed ? { unsnoozed: { ...meta.unsnoozed } } : {}),
      ...(meta.parent ? { parent: meta.parent } : {}),
      ...(meta.parentAt ? { parentAt: meta.parentAt } : {}),
      ...(m ? failureOf(m) : {}),
      ...(meta.lean ? { lean: true as const } : {}),
      ...(meta.continues ? { continues: meta.continues } : {}), ...(meta.continuedIn ? { continuedIn: meta.continuedIn } : {}),
      ...(without.size ? { without: [...without].sort() } : {}),
      // A thread of another kind of agent: what it runs on, as its kind says.
      ...extensions.kindInfoOf(id, meta, without),
      status: m
        ? deriveStatus({ live: m.live, lastEntryId: m.live?.run ? undefined : m.news, seen: meta.seen, ...extensions.blockedOf(id, without, meta), ...signInOf(id, m), ...(m.recap ? { recap: m.recap } : {}) })
        : archivedOf(meta)?.ended ?? { state: 'idle' },
    }
  }

  /** What clients see of a thread; cached per mounted thread until `host.changed()` or its own state changes. */
  const info = (id: string, m: Mounted, without?: Set<string>): ThreadInfo => {
    if (!without) {
      const cached = infoCache.get(id)
      if (cached && cached.version === infoCacheVersion) return cached.value
    }
    const built = buildThreadInfo(id, m.meta, without ?? extensions.withoutFor(id, m.meta), m)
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
    ...rejection, threads: Object.keys(threads).filter((id) => mounted.has(id) && !isArchived(mounted.get(id)!.meta)),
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
        if (!m || isArchived(m.meta) || host.state.restarting || !waitingOn(thread, m)) continue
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
    if (m.meta.conversation === false || m.meta.parent || m.meta.parentAt || m.meta.hidden || isArchived(m.meta)) return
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
      return Boolean(meta && !isArchived(meta))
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
        if (isArchived(m.meta) === archived && Boolean(m.meta.hidden) === hidden && (snoozed === undefined || Boolean(m.meta.snoozed) === snoozed)) items.push(info(key, m))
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
      else when.set(item.key, (await snapshotMeta(item.id))?.createdAt ?? 0)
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
    return (await snapshotMeta(conversationId)) ?? { title: '', cwd: defaultCwd, createdAt: 0 }
  }

  async function updateMeta(id: string, edit: (meta: ThreadMeta) => void) {
    const existing = mounted.get(id)
    const m = existing ?? await get(id)
    const before = catalogEntryOf(m.meta)
    m.meta = await m.conversation.commit(async (tx) => {
      const meta = await tx.doc(ThreadDoc, m.conversation.id)
      // Its archive state as an older daemon may have left it, before it's changed (`before` was read so too).
      upgradeArchive(meta)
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

  const hooks = createThreadHooks({ host, extensions, profiles, get, info, updateMeta, note, rootOf })
  const { hooksOf, rebound, letGoOf, profileFor, tell, tellPaneClosed, tellLater, heedStatus } = hooks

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
  const submit = input(async (id: string, text: string, requestId: string, whenBusy?: 'steer' | 'followUp', attachments: Attachment[] = [], origin: MessageOrigin = {}, { context: extra, failed = false, prompt = false, view }: { context?: string; failed?: boolean; prompt?: boolean; view?: PaneView } = {}) => {
    if (!text.trim() && !attachments.length) throw new RpcError('invalid', 'Nothing to send')
    const m = await get(id)
    // Sent already (asked again, its answer lost): that one, whatever became of the thread since.
    const before = await requests.sent(id, requestId)
    if (before !== undefined) return String(before)
    await ready(id, m, 'send to it')
    // The user writing to it: back from a snooze, if it was snoozed (an extension's or another thread's message isn't them).
    if (!origin.by && !origin.from) await snoozes.lookedAt(id)
    if (!m.meta.title) await updateMeta(id, (meta) => { meta.title = titleOf(text.trim() || attachments.map((a) => a.name).join(', ')) })
    const said = originOf(origin)
    const words = await transformed(id, m, { text, attachments, ...said, requestId, ...(view ? { view } : {}) }, await contentOf(attachmentsDir(options.dataDir, id), text, attachments))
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
   * The model the Superego agent was given (its thread's own, or its setting's) when it's gone from here (`resolved`:
   * what its thread would run on instead): it runs on no provider nobody picked. Undefined for any other thread.
   */
  function goneModel(meta: ThreadMeta, resolved: { provider: string; modelId: string } | undefined) {
    if (meta.owner !== 'superego-agent') return undefined
    const own = meta.model ?? agent.superego()
    return own && own !== (resolved && `${resolved.provider}/${resolved.modelId}`) ? own : undefined
  }

  /**
   * Its agent set up as it is now, to run (`doing`: what's refused for an archived one): its profile found (where it
   * moved) and loaded, its model, or its kind's runner. Refused when it's put away, its extension's off, or it has no
   * model.
   */
  async function ready(id: string, m: Mounted, doing: string) {
    // Put away: it can be read, not written to, until it's brought back.
    if (isArchived(m.meta)) throw new RpcError('archived', 'This thread is archived', { hint: `Unarchive it to ${doing}.` })
    // The user's installed extensions as their files are now (not loaded again under another thread's run).
    await installed.sync()
    await profileFor(id)
    const { model, thinkingLevel, without, ...rest } = await extensions.agentOf(id, m.meta)
    // An extension's own thread runs as that extension makes it, or not at all: not while it's off here, or the thread
    // goes without it.
    if (m.meta.owner && (!extensions.offered(m.meta.owner) || without.has(m.meta.owner))) throw new RpcError('invalid', `This thread is the ${m.meta.owner} extension's, which is off here`)
    // A thread of another kind of agent has its turns run by that kind's runner, not a model: one only while it's here.
    const runner = runnerOf(m.meta, without)
    const gone = goneModel(m.meta, model)
    if (gone) {
      throw new RpcError('model_unavailable', `${m.meta.model ? "This conversation's" : `${options.app.name}'s`} model, ${gone}, isn't available here`, {
        hint: `Pick another on its page${m.meta.model ? '' : ', or in Settings → Models & Providers → Superego agent'}.`,
      })
    }
    // Home's built-in agent must not silently bill an unrelated native provider when the machine default is an external
    // agent and Home was given no native model of its own. Checked synchronously via `agent.kindModel()` so healthy
    // native sends never probe external CLIs.
    if (!runner && m.meta.owner === 'superego-agent' && !m.meta.model && !agent.superego()) {
      const kindModel = agent.kindModel()
      if (kindModel) {
        const title = extensions.kindTitle(kindModel.slice(0, kindModel.indexOf('/')))
        const kindDef = await agent.kindDefault()
        const detail = kindDef?.unavailable ? ` (${kindDef.unavailable})` : ''
        throw new RpcError(
          'model_unavailable',
          `${options.app.name}'s built-in agent can't run on ${title}${detail}. Start a regular ${kindDef?.unavailable ? '' : `${title} `}thread instead.`,
          { hint: 'Or give it a model of its own: Settings → Models & Providers → Superego agent.' },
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
    await configureAgent(m.conversation.id, { ...(runner ? { runner, model: null, thinkingLevel: null } : { model, thinkingLevel: thinkingLevel ?? null, runner: null }), ...rest })
    if (!m.live?.run) await loadFromStart(id, m)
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

  const { startThread, madeFor, resolveStart, handoff, handoffDraft, fork } = createThreadStart({
    host, harness, extensions, profiles, get, metaOf, info, infoOf, mount, updateMeta,
    invalidateInfo: (id) => { infoCache.delete(id) },
    catalogEntryOf, note, tell, profileFor, claimConversation, runnerOf, submit,
    archive: (thread) => archive(thread),
    complete, input, reserved, making, requests,
  })

  /** The model `request.tier` picks, from the thread's own (or this machine's default, for none): `no_model`, why there's none. */
  async function modelFor({ thread, tier = 'quick', fallback = true }: CompletionModelRequest) {
    // Never silently fall back to an unrelated pi-ai provider when the thread runs on an external agent kind, or when
    // the machine's default is an external agent kind and no thread is named.
    const meta = thread ? (await get(thread)).meta : undefined
    const own = meta ? await extensions.modelOf(thread!, meta) : undefined
    const gone = meta && goneModel(meta, own)
    const base = meta ? gone ? undefined : own : agent.kindModel() ? undefined : agent.resolve().model
    const quick = tier === 'quick' ? agent.quick() : undefined
    const picked = pickModel({ tier, ...(quick ? { quick } : {}), ...(base ? { base } : {}), offered: agent.offered, fallback })
    if (picked) {
      if (quick && picked.by !== 'quick') console.warn(`The Quick model ${quick.provider}/${quick.modelId} isn't offered here (signed out?): using ${picked.ref.provider}/${picked.ref.modelId}`)
      return picked.ref
    }
    const hint = 'Pick a Quick model in Settings → Models & Providers → Model.'
    if (tier === 'quick' && meta?.agent) {
      throw new RpcError('no_model', quick ? `The Quick model ${quick.provider}/${quick.modelId} isn't available here` : `${extensions.kindTitle(meta.agent)} threads need a Quick model for this`, { hint })
    }
    if (gone) throw new RpcError('no_model', `The Superego agent's model, ${gone}, isn't available here`, { hint })
    if (base) throw new RpcError('no_model', 'No Quick or light model is available', { hint })
    throw new RpcError('no_model', 'No model is available', { hint: 'Sign in to a provider in Settings.' })
  }

  /** The model `complete` would ask for `request`, as `provider/model`, asking it nothing (`superego.completeModel`). */
  async function completeModel(request: CompletionModelRequest) {
    const { provider, modelId } = await modelFor(request)
    return `${provider}/${modelId}`
  }

  /**
   * Ask a model once, outside any turn (`superego.complete`; complete.ts): on the model `modelFor` picks.
   * `signal`: its owner's, an extension's torn down cancelling it. `scripted`: a replayed model may answer; else it's
   * refused (`scripted`), as a side call would take the next answer its script has for the thread's turns, unless its
   * script has a side turn for it (replay.ts).
   */
  async function complete(request: CompletionRequest, { signal, scripted = false }: { signal?: AbortSignal; scripted?: boolean } = {}): Promise<Completion> {
    const ref = await modelFor(request)
    if (ref.provider === 'replay' && !scripted && !replayAnswers(agent.models.getProvider('replay'), request.prompt)) {
      throw new RpcError('scripted', 'A replayed model answers only what its script has: it takes no side calls')
    }
    return runCompletion(agent.models, ref, request, signal, scripted ? 'turn' : 'side')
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
  async function transformed(id: string, m: Mounted, message: Pick<OutgoingMessage, 'text' | 'attachments' | 'by' | 'exposure' | 'from' | 'view' | 'requestId'>, content: string | MessageBlock[]) {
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
    return (await placePane(id, pane)).pane
  }

  /**
   * `openPane`, saying whether the pane was open already (`reused`). The same one is one of its kind that shows the same
   * thing: by the params its kind names it by (`PaneKindAbout.key`: an editor's `path`), a kind that names none by all
   * its params. Kept, it takes in the opener's other params (a line to show) when the user opens it; an agent's open
   * (`agents`: its tool, a thread's shell, an extension, an outside agent) moves nothing there, which only its kind's
   * acts do, with their gates (the user working there, unsaved edits) and their note: those it left out are `left`.
   */
  async function placePane(id: string, pane: Omit<Pane, 'id'>, { agents = false }: { agents?: boolean } = {}): Promise<{ pane: Pane; reused: boolean; left: string[] }> {
    await get(id)
    if (pane.params !== undefined) pane = { ...pane, params: paneParams(pane.params) }
    const key = extensions.panesOf(id).find((k) => k.kind === pane.kind)?.key
    const paramsOf = (p: Pick<Pane, 'params'>) => (p.params && typeof p.params === 'object' && !Array.isArray(p.params) ? p.params : {}) as Record<string, Json>
    const same = (p: Pane) => p.kind === pane.kind && (key
      ? key.every((name) => JSON.stringify(paramsOf(p)[name] ?? null) === JSON.stringify(paramsOf(pane)[name] ?? null))
      : JSON.stringify(p.params ?? null) === JSON.stringify(pane.params ?? null))
    let opened: Pane | undefined
    let reused = false
    let left: string[] = []
    await updateMeta(id, (meta) => {
      const found = (meta.panes ?? []).find(same)
      opened = found ?? { id: randomUUID().slice(0, 8), ...pane }
      reused = Boolean(found)
      if (!found) meta.panes = [...(meta.panes ?? []), opened]
      else if (agents) {
        // An agent's: the pane as it is, and what it asked for besides said, for its acts to do.
        const was = paramsOf(found)
        left = Object.entries(paramsOf(pane)).filter(([name, value]) => JSON.stringify(was[name] ?? null) !== JSON.stringify(value)).map(([name]) => name)
      } else {
        if (pane.title) found.title = pane.title
        // Named by its key, it takes in the rest (a line to show): what it shows is the opener's then.
        const merged = { ...paramsOf(found), ...paramsOf(pane) }
        const changed = key && pane.params !== undefined && JSON.stringify(merged) !== JSON.stringify(paramsOf(found))
        // Shown anew (another line asked for): where it was left is past (pane-resume.ts).
        if (changed) { found.params = merged; dropCheckpoint(meta, found.id) }
        if (!pane.by) delete found.by
        else if (changed) found.by = pane.by
      }
      // A plain copy: what the transaction hands over is only valid inside it.
      opened = clone(opened)
    })
    return { pane: opened!, reused, left }
  }

  /**
   * Start a thread over (`threads.clear`): stopped, then a new context, so the model sees nothing before it, and the
   * transcript starts after it. Windows showing it watch again, from there: a watch that ends `stopped` is watched again.
   */
  const clear = input(async (id: string) => {
    const m = await get(id)
    profiles.approvals.withdraw(id)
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
      dropCheckpoint(meta)
    })
    for (const stop of transcriptWatches.get(id) ?? []) void stop()
    await tellPaneClosed(id, closed)
  })
  const { archive, replace, unarchive, archiveWhenDone, archiveIfDone } = createThreadArchive({ gate, hooks, get, info, updateMeta, unmount, note, metaOf, startThread, madeFor, requests })
  const snoozes = createThreadSnooze({ mounted, get, metaOf, info, updateMeta, onChanged: host.onChanged, input })

  const { stop: stopRun, withdraw, steer } = createThreadInbox({ harness, dataDir: options.dataDir, get, info, note, tellLater })
  /** Stop a thread: its run, what waits its turn, and what its shell asks the user. */
  const stop = (id: string) => { profiles.approvals.withdraw(String(Number(id))); return stopRun(id) }
  /** A line in a thread's transcript from Superego itself, not the agent's (`superego.note`): for the user, not the model. */
  async function note(id: string, text: string) {
    const { conversation } = await get(id)
    await write(() => conversation.submit({ type: 'write', entry: { kind: NOTE_ENTRY, data: { text } } }, context))
  }
  const { notice, wakeNotice, budgeted } = createThreadNotices({ get, updateMeta, ready, input, write })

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
   * Run a thread with profile `name` from its next turn: unset, the default where it is; null, none. Another kind of
   * agent (one profile's Claude Agent, the other's Superego's own) only while the thread has no conversation: the two
   * keep different histories. Its own model goes with its kind.
   */
  async function setProfile(id: string, name: string | null | undefined) {
    const m = await get(id)
    if (m.meta.owner) throw new RpcError('invalid', `This thread is the ${m.meta.owner} extension's: it runs as that extension makes it`)
    if (m.live?.run) throw new RpcError('busy', 'This thread is working', { hint: 'Change its profile once it finishes.' })
    const ref = name ? findProfile(m.meta.cwd, profileSources.roots(), name) : name === undefined ? await profiles.defaultRefFor(m.meta.cwd) : undefined
    // Checked (and allowed) now, as a new thread's is: a thread isn't left with one it can't run.
    const loaded = ref ? await profiles.profileOf(ref) : undefined
    // On what it runs on now, where the profile may; else on what the profile runs on, Superego's own first.
    const agents = loaded?.agents ?? [NATIVE_AGENT]
    const runsOn = [m.meta.agent ?? NATIVE_AGENT, NATIVE_AGENT, ...agents].find((agent) => agents.includes(agent))!
    const kind = runsOn === NATIVE_AGENT ? undefined : runsOn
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
      // An extension's own runs as it makes it. Home's may only let go of a model of its own, for the Superego agent setting's.
      const letsGo = m.meta.owner === 'superego-agent' && change.model === null && change.thinking === undefined
      if (m.meta.owner && !letsGo) throw new RpcError('invalid', `This thread is the ${m.meta.owner} extension's: it runs as that extension makes it`)

      const { model: nextModel, thinking: nextThinking } = await resolveThreadModelChange(id, m.meta, change, { extensions, agent })

      await updateMeta(id, (meta) => {
        if (nextModel) meta.model = nextModel; else delete meta.model
        if (nextThinking) meta.thinking = nextThinking; else delete meta.thinking
      })

      if (!m.meta.agent) {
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

  /**
   * `startThread` as `thread.start` answers: a thread made for a `requestId`, its first message refused, with why. It's
   * there, so it's no failure.
   */
  async function startOnce(params: ThreadStart): Promise<ThreadInfo | StartRefused> {
    try { return await startThread(params) } catch (error) {
      if (!(error instanceof PromptRefused)) throw error
      return { thread: await infoOf(error.thread), refused: error.message }
    }
  }

  /** The threads as an extension reaches them (`superego.threads`), as `owner`. */
  function apiFor(owner: string, title = owner): DaemonApi['threads'] {
    const keyOf = (key: string) => `${owner}:${key}`
    return {
      list: (options) => list(options),
      get: (id) => infoOf(id),
      // Written to as it likes: not while nothing begins here.
      conversation: async (id) => { gate.awake(); return (await get(id)).conversation },
      of: (conversationId) => threadOf(conversationId),
      attachments: (id) => attachmentsDir(options.dataDir, id),
      // An extension's attachments are inline: it has no connection to upload on.
      start: async ({ hidden, ...params }) => {
        // What its types leave out, given all the same: that may cost, and is the user's alone.
        if ((params as { place?: unknown }).place !== undefined) throw consentRefused('Start a thread at a place')
        return startThread({ ...params as ThreadStart, ...(hidden ? { hidden: owner } : {}), by: owner })
      },
      async send(id, text, { whenBusy = 'followUp', exposure, from, context: extra, wake, attachments = [], failed, key } = {}) {
        // From a thread: signed with its name for the agent, as every thread's message to another is (a window shows whose instead).
        const words = from ? `${signedBy(info(from, await get(from)))}\n\n${text.trim()}` : text
        const send = async () => { await submit(id, words, key === undefined ? randomUUID() : keyOf(key), whenBusy, attachments, { by: owner, exposure, from }, { ...(extra !== undefined ? { context: extra } : {}), ...(failed ? { failed } : {}) }) }
        // Said already: neither again, nor counted as a wake.
        if (key !== undefined && await requests.sent(id, keyOf(key)) !== undefined) return { woke: false }
        if (!wake) { await send(); return { woke: true } }
        return budgeted(id, { name: owner, title }, wake, send)
      },
      notice: async (id, { key, ...said }) => {
        if (key !== undefined && await requests.sent(id, keyOf(key)) !== undefined) return { woke: false }
        return (said.wake ? wakeNotice : notice)(id, { name: owner, title }, said, key === undefined ? undefined : keyOf(key))
      },
      message: (id, requestId) => requests.said(id, requestId),
      sent: async (id, key) => await requests.sent(id, keyOf(key)) !== undefined || await requests.sent(id, key) !== undefined,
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
   * Put this machine to rest (`machine.quiesce`), before the machine it is is put away with its threads: no run, send,
   * start or note begins in any thread, all of which can be read, until `off` or this daemon stops. `busy`, with the
   * `threads`, if any works now.
   */
  async function quiesce(off = false) {
    if (!off) return gate.quiesce([...mounted.keys()])
    if (!gate.resting()) return
    gate.unrest()
    // One to be archived once it was done, and done meanwhile.
    for (const [id, m] of mounted) archiveIfDone(id, m)
  }

  const watchList = createThreadListWatch({ list, onChanged: host.onChanged })

  return {
    archiving: {
      thread: (id: string) => gate.archivingThread(id),
      inFolder: (cwd: string) => gate.archivingInFolder(cwd, (id) => mounted.get(id)?.meta.cwd),
    },
    snooze: snoozes.snooze, unsnooze: snoozes.unsnooze, lookedAt: snoozes.lookedAt, stopSnoozes: snoozes.stopAll,
    list, archived, get, infoOf, projectOf, metaOf, updateMeta, editState, heedStatus, rebound, letGoOf, note, setProfile, setModel, tellPaneClosed, submit, compact, retry, handoff, handoffDraft, fork, complete, completeModel, stop, withdraw, steer, quiesce, startThread, startOnce, resolveStart, archive, replace, unarchive, openPane, placePane, history, lastAnswer: answerOf, read, activity,
    watchTranscript, watchList, imageBlock, apiFor, retrySignIn, rejectedNow, learnConversations, threadOf,
  }
}

export type Threads = ReturnType<typeof createThreads>
