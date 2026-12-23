// The archive lifecycle: a thread is active, to be archived once its run ends (`whenDone`, asked mid-turn), or
// archived (put away, unmounted, a snapshot of how it ended kept in its metadata); and back. Each move asks the
// extensions first (`archiving`, `unarchiving`) and tells them after (`archived`, `unarchived`).
import { RpcError, type ThreadInfo } from '@superegotools/protocol'
import { usingFolder } from './checkout-use.ts'
import type { ArchiveNotes } from './extension.ts'
import type { ArchiveMeta, CatalogEntry, Mounted, ThreadMeta } from './host.ts'
import { busyError, type createThreadGate } from './thread-gate.ts'
import type { createThreadHooks } from './thread-hooks.ts'
import { requestOf, type ThreadRequests } from './thread-requests.ts'
import type { Made, ThreadStart } from './thread-start.ts'

/** Where a thread is in its archive lifecycle, as its metadata keeps it (`ThreadMeta.archive`). */
export type ArchiveState = 'active' | ArchiveMeta['state']

export const archiveStateOf = (meta: Pick<ThreadMeta, 'archive'>): ArchiveState => meta.archive?.state ?? 'active'

/** Put away (not only to be, once done). */
export const isArchived = (meta: Pick<ThreadMeta, 'archive'>) => meta.archive?.state === 'archived'

/** What an archive kept of a thread, while it's archived. */
export const archivedOf = (meta: Pick<ThreadMeta, 'archive'>) => meta.archive?.state === 'archived' ? meta.archive : undefined

/** What clients see of it: archived, and when (`ThreadInfo.archived`, `archivedAt`). */
export const archiveInfoOf = (meta: Pick<ThreadMeta, 'archive'>): Pick<ThreadInfo, 'archived' | 'archivedAt'> => {
  const archived = archivedOf(meta)
  return archived ? { archived: true, ...(archived.at ? { archivedAt: archived.at } : {}) } : {}
}

/** Its entry in the catalog's index, so archived and hidden threads are told apart without reading each. */
export const catalogEntryOf = (meta: Pick<ThreadMeta, 'archive' | 'hidden'>): CatalogEntry => {
  const archived = archivedOf(meta)
  return {
    ...(archived ? { archived: true } : {}),
    ...(meta.hidden ? { hidden: true } : {}),
    ...(archived?.at !== undefined ? { archivedAt: archived.at } : {}),
  }
}

/**
 * The flags older daemons keep a thread's archive state in, before `ThreadMeta.archive`. Still written beside it (see
 * `setArchive`), so an older build run on these data again reads archived threads as archived.
 */
export type LegacyArchive = {
  archived?: boolean; archivedAt?: number; archivedActiveAt?: number
  archivedStatus?: { state: 'error' | 'done'; msg?: string }; archiveWhenDone?: boolean
}
const LEGACY: readonly (keyof LegacyArchive)[] = ['archived', 'archivedAt', 'archivedActiveAt', 'archivedStatus', 'archiveWhenDone']

/** An archive state as kept, its optional parts only where set: two that say the same are the same JSON. */
function canonical(archive: ArchiveMeta | undefined): ArchiveMeta | undefined {
  if (archive?.state === 'whenDone') return { state: 'whenDone' }
  if (archive?.state !== 'archived') return undefined
  const { at, activeAt, ended } = archive
  return {
    state: 'archived',
    ...(typeof at === 'number' ? { at } : {}),
    ...(typeof activeAt === 'number' ? { activeAt } : {}),
    ...(ended?.state === 'error' || ended?.state === 'done' ? { ended: { state: ended.state, ...(ended.msg ? { msg: ended.msg } : {}) } } : {}),
  }
}

/** What the flags say: archived winning over to be archived once done, as older daemons read them. */
function fromLegacy(meta: LegacyArchive): ArchiveMeta | undefined {
  if (meta.archived) {
    return canonical({ state: 'archived', ...(meta.archivedAt !== undefined ? { at: meta.archivedAt } : {}), ...(meta.archivedActiveAt !== undefined ? { activeAt: meta.archivedActiveAt } : {}), ...(meta.archivedStatus ? { ended: meta.archivedStatus } : {}) })
  }
  return meta.archiveWhenDone ? { state: 'whenDone' } : undefined
}

const same = (a: ArchiveMeta | undefined, b: ArchiveMeta | undefined) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

/**
 * Whether `meta.archive` doesn't say what its flags do: kept by an older daemon (flags only), or changed by one since
 * (archived, unarchived or archived anew without touching `archive`). This daemon writes the two together, so when they
 * differ the flags are the newer.
 */
export const archiveStale = (meta: ThreadMeta) => !same(meta.archive, fromLegacy(meta as LegacyArchive))

/**
 * `meta.archive` made to say what its flags do, where it doesn't (`archiveStale`): true when it changed. Idempotent;
 * the flags stay as they are.
 */
export function upgradeArchive(meta: ThreadMeta): boolean {
  if (!archiveStale(meta)) return false
  setArchive(meta, fromLegacy(meta as LegacyArchive))
  return true
}

/** Keep `archive` (none: in use) as `meta`'s archive state: as `ThreadMeta.archive`, and the older daemons' flags beside it. */
function setArchive(meta: ThreadMeta, archive: ArchiveMeta | undefined) {
  const kept = canonical(archive)
  const old = meta as ThreadMeta & LegacyArchive
  for (const key of LEGACY) delete old[key]
  if (!kept) { delete meta.archive; return }
  meta.archive = kept
  if (kept.state === 'whenDone') { old.archiveWhenDone = true; return }
  old.archived = true
  if (kept.at !== undefined) old.archivedAt = kept.at
  if (kept.activeAt !== undefined) old.archivedActiveAt = kept.activeAt
  if (kept.ended) old.archivedStatus = { ...kept.ended }
}

/**
 * Archived: when, and a snapshot of its last activity and how it ended (`error` / `done`), so it reads the same
 * unmounted. No longer to be archived, snoozed, nor back from a snooze: put away for good.
 */
function archivedMeta(meta: ThreadMeta, snap: ThreadInfo) {
  const { state, msg } = snap.status
  setArchive(meta, {
    state: 'archived', at: Date.now(), activeAt: snap.activeAt,
    ...(state === 'error' || state === 'done' ? { ended: { state, ...(msg ? { msg } : {}) } } : {}),
  })
  delete meta.snoozed
  delete meta.unsnoozed
}

/** Active again: everything an archive kept, gone. */
const activeMeta = (meta: ThreadMeta) => setArchive(meta, undefined)

/** What `thread.replace` answers: the new thread, and what putting the old one away said, or why it couldn't be. */
type Replaced = { created: ThreadInfo; notes: ArchiveNotes } | { created: ThreadInfo; archiveError: string }

type Gate = ReturnType<typeof createThreadGate>
type Hooks = ReturnType<typeof createThreadHooks>

export function createThreadArchive({
  gate: { reserved, markProgress, isHeld, input, resting },
  hooks: { withProfile, ask, tell, abandonUnarchive },
  get,
  info,
  updateMeta,
  unmount,
  note,
  metaOf,
  startThread,
  madeFor,
  requests,
}: {
  gate: Pick<Gate, 'reserved' | 'markProgress' | 'isHeld' | 'input' | 'resting'>
  hooks: Pick<Hooks, 'withProfile' | 'ask' | 'tell' | 'abandonUnarchive'>
  get(id: string): Promise<Mounted>
  info(id: string, m: Mounted): ThreadInfo
  updateMeta(id: string, edit: (meta: ThreadMeta) => void): Promise<void>
  unmount(id: string): Promise<void>
  note(id: string, text: string): Promise<void>
  metaOf(id: string): Promise<ThreadMeta>
  startThread(start: ThreadStart, how: Made): Promise<ThreadInfo>
  madeFor(start: ThreadStart, how: Made): Promise<string | undefined>
  requests: Pick<ThreadRequests, 'once'>
}) {
  /**
   * Put a thread away, unless an extension's `archiving` refuses; then its `archived` hooks clean up (a worktree, say).
   * Says what the extensions did, each in a line of its own (`notes`). Once archived, the thread is unmounted so its
   * live watch and conversation state aren't retained in memory.
   */
  const archive = (thread: string) => reserved(thread, putAway)
  // /clear must not create a replacement until the old thread is reserved. If a hook then refuses,
  // return the new thread too: its prompt has already been sent and must not be offered again.
  // Asked again (`requestId`), with the replacement there: only what's left of it, the old thread put away if it isn't.
  async function replace(thread: string, { requestId, ...asked }: ThreadStart): Promise<Replaced> {
    const request = requestId ? requestOf(requestId, { replace: thread, ...asked }) : undefined
    return requests.once(request, async () => {
      // One that's never its project's conversation is replaced by another that isn't.
      const start: ThreadStart = (await metaOf(thread)).conversation === false ? { ...asked, conversation: false } : asked
      const how: Made = { replacement: true, ...(request ? { request } : {}) }
      if (await madeFor(start, how)) {
        const created = await startThread(start, how)
        return reserved(thread, (id, archived) => retire(id, archived, created)).catch((error: unknown) => notRetired(thread, created, error))
      }
      return reserved(thread, async (id, archived) => {
        if (archived) throw new RpcError('archived', 'This thread is archived')
        return retire(id, false, await startThread(start, how))
      })
    })
  }
  async function retire(id: string, archived: boolean, created: ThreadInfo): Promise<Replaced> {
    try {
      const { notes } = await putAway(id, archived)
      const said = Object.values(notes)
      if (said.length) await note(created.id, `Archived the previous thread. ${said.join(' ')}`)
      return { created, notes }
    } catch (error) {
      return notRetired(id, created, error)
    }
  }
  function notRetired(id: string, created: ThreadInfo, error: unknown): Replaced {
    console.error(`Couldn't archive thread ${id}:`, error)
    return { created, archiveError: error instanceof Error ? error.message : String(error) }
  }
  /** Under a reservation (`reserved`): `archived` already, nothing to do. */
  async function putAway(id: string, archived: boolean): Promise<{ notes: ArchiveNotes }> {
    const notes: ArchiveNotes = {}
    if (archived) return { notes }
    await withProfile(id)
    await ask('archiving', id, notes)
    // Cleaned up before clients see it archived: never shown put away with its worktree still there.
    await tell('archived', id, { archived: true }, notes)
    const snap = info(id, await get(id))
    await updateMeta(id, (meta) => archivedMeta(meta, snap))
    await unmount(id)
    return { notes }
  }
  /** Bring a thread back, unless an extension's `unarchiving` refuses (or can't put back its worktree). */
  const unarchive = input(async (id: string) => {
    const { meta } = await get(id)
    if (archiveStateOf(meta) === 'archived') await usingFolder(meta.cwd, () => restore(id))
  })
  async function restore(id: string) {
    await withProfile(id)
    const asked = await ask('unarchiving', id)
    try {
      await updateMeta(id, activeMeta)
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
    await updateMeta(id, (m) => { if (archiveStateOf(m) === 'active') setArchive(m, { state: 'whenDone' }) })
    archiveIfDone(id, await get(id))
  }
  /** As a thread changes (or its gate frees): one to be archived once done is, if its run is over and nothing holds it. */
  function archiveIfDone(id: string, m: Mounted) {
    if (archiveStateOf(m.meta) !== 'whenDone') return
    markProgress(id)
    if (m.live?.run || isHeld(id) || resting()) return
    // What it did, or that it was refused (an extension's `archiving`) or failed and given up: said in the thread, where
    // the agent said it would be archived. Its turn is over, so there's no one else to tell.
    const admission = busyError()
    void reserved(id, putAway, { refused: admission, onBusyWithProgress: () => archiveIfDone(id, m) }).then(async ({ notes }) => {
      const said = Object.values(notes)
      if (said.length) await note(id, `Archived. ${said.join(' ')}`)
    }, async (error) => {
      if (error === admission) return
      await updateMeta(id, (meta) => { if (archiveStateOf(meta) === 'whenDone') setArchive(meta, undefined) })
      await note(id, `Couldn't archive this thread: ${error instanceof Error ? error.message : String(error)}`)
    }).catch((error) => console.error(`Couldn't archive thread ${id}:`, error))
  }

  return { archive, replace, unarchive, archiveWhenDone, archiveIfDone }
}
