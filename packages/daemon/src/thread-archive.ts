// The archive lifecycle: a thread is active, to be archived once its run ends (`archiveWhenDone`, asked mid-turn), or
// archived (put away, unmounted, a snapshot of how it ended kept in its metadata); and back. Each move asks the
// extensions first (`archiving`, `unarchiving`) and tells them after (`archived`, `unarchived`).
import { RpcError, type ThreadInfo } from '@superegotools/protocol'
import { usingFolder } from './checkout-use.ts'
import type { ArchiveNotes } from './extension.ts'
import type { Mounted, ThreadMeta } from './host.ts'
import { busyError, type createThreadGate } from './thread-gate.ts'
import type { createThreadHooks } from './thread-hooks.ts'
import type { ThreadStart } from './thread-start.ts'

/** Where a thread is in its archive lifecycle, as its metadata keeps it. */
export type ArchiveState = 'active' | 'whenDone' | 'archived'

export const archiveStateOf = (meta: Pick<ThreadMeta, 'archived' | 'archiveWhenDone'>): ArchiveState =>
  meta.archived ? 'archived' : meta.archiveWhenDone ? 'whenDone' : 'active'

/**
 * Archived: when, and a snapshot of its last activity and how it ended (`error` / `done`), so it reads the same
 * unmounted. No longer to be archived, snoozed, nor back from a snooze: put away for good.
 */
function archivedMeta(meta: ThreadMeta, snap: ThreadInfo) {
  const { state, msg } = snap.status
  meta.archived = true
  meta.archivedAt = Date.now()
  meta.archivedActiveAt = snap.activeAt
  if (state === 'error' || state === 'done') meta.archivedStatus = { state, ...(msg ? { msg } : {}) }
  else delete meta.archivedStatus
  delete meta.archiveWhenDone
  delete meta.snoozed
  delete meta.unsnoozed
}

/** Active again: everything an archive kept, gone. */
function activeMeta(meta: ThreadMeta) {
  delete meta.archived
  delete meta.archivedAt
  delete meta.archivedActiveAt
  delete meta.archivedStatus
  delete meta.archiveWhenDone
}

type Gate = ReturnType<typeof createThreadGate>
type Hooks = ReturnType<typeof createThreadHooks>

export function createThreadArchive({
  gate: { reserved, markProgress, isHeld, input },
  hooks: { withProfile, ask, tell, abandonUnarchive },
  get,
  info,
  updateMeta,
  unmount,
  note,
  startThread,
}: {
  gate: Pick<Gate, 'reserved' | 'markProgress' | 'isHeld' | 'input'>
  hooks: Pick<Hooks, 'withProfile' | 'ask' | 'tell' | 'abandonUnarchive'>
  get(id: string): Promise<Mounted>
  info(id: string, m: Mounted): ThreadInfo
  updateMeta(id: string, edit: (meta: ThreadMeta) => void): Promise<void>
  unmount(id: string): Promise<void>
  note(id: string, text: string): Promise<void>
  startThread(start: ThreadStart, options: { replacement: true }): Promise<ThreadInfo>
}) {
  /**
   * Put a thread away, unless an extension's `archiving` refuses; then its `archived` hooks clean up (a worktree, say).
   * Says what the extensions did, each in a line of its own (`notes`). Once archived, the thread is unmounted so its
   * live watch and conversation state aren't retained in memory.
   */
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
    await updateMeta(id, (m) => { m.archiveWhenDone = true })
    archiveIfDone(id, await get(id))
  }
  /** As a thread changes (or its gate frees): one to be archived once done is, if its run is over and nothing holds it. */
  function archiveIfDone(id: string, m: Mounted) {
    if (!m.meta.archiveWhenDone) return
    markProgress(id)
    if (archiveStateOf(m.meta) !== 'whenDone' || m.live?.run || isHeld(id)) return
    // What it did, or that it was refused (an extension's `archiving`) or failed and given up: said in the thread, where
    // the agent said it would be archived. Its turn is over, so there's no one else to tell.
    const admission = busyError()
    void reserved(id, putAway, { refused: admission, onBusyWithProgress: () => archiveIfDone(id, m) }).then(async ({ notes }) => {
      const said = Object.values(notes)
      if (said.length) await note(id, `Archived. ${said.join(' ')}`)
    }, async (error) => {
      if (error === admission) return
      await updateMeta(id, (meta) => { delete meta.archiveWhenDone })
      await note(id, `Couldn't archive this thread: ${error instanceof Error ? error.message : String(error)}`)
    }).catch((error) => console.error(`Couldn't archive thread ${id}:`, error))
  }

  return { archive, replace, unarchive, archiveWhenDone, archiveIfDone }
}
