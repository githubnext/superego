// processes: whether a process may start for its owner while threads are archived. A thread's may not once it's
// archived or being archived (waiting on the archive, which may yet be refused); a folder's may not once the last thread
// there has gone or is going. The daemon holds admission across *all* hooks, including those after our drain, and
// releases it on refusal (`archiveCheck`); this remembers only completed exits (`left`, `back`).
import { archiveCheck, type DaemonApi } from '@superegotools/daemon'
import { RpcError, type ThreadInfo } from '@superegotools/protocol'
import { ArchivePending } from './runner.ts'
import type { Owner } from './shared.ts'

export function archiveAdmission(superego: DaemonApi) {
  const archiving = archiveCheck(superego)
  /** The threads archived, by id: the folder each was in. */
  const archived = new Map<string, string>()

  /** Throws for a thread archived (`archived`) or being archived (`ArchivePending`, released if that's refused). */
  function checkThread(thread: ThreadInfo) {
    if (thread.archived || archived.has(thread.id)) throw new RpcError('archived', `Thread ${thread.id} is archived.`)
    const released = archiving.thread(thread.id)
    if (released) throw new ArchivePending(`Thread ${thread.id} is being archived.`, released)
  }

  /** The threads in `folder`, hidden ones too, bar those archived. */
  async function usersIn(folder: string) {
    const all = await Promise.all([false, true].map(hidden => superego.threads.list({ hidden })))
    return all.flat().filter(t => t.cwd === folder && !archived.has(t.id))
  }

  /** Throws once the last thread in `folder` is archived, or (`ArchivePending`) every one left is being archived. */
  async function checkFolder(folder: string) {
    // Folder jobs can also exist independently of any thread. Only census
    // shared users when a thread here is leaving or has left.
    if (!archiving.inFolder(folder) && ![...archived.values()].includes(folder)) return
    const pending: Promise<void>[] = []
    for (const user of await usersIn(folder)) {
      const released = archiving.thread(user.id)
      if (!released) return
      pending.push(released)
    }
    if (pending.length) throw new ArchivePending(`The last threads in ${folder} are being archived.`, Promise.race(pending))
    throw new RpcError('archived', `The last thread in ${folder} is archived.`)
  }

  return {
    checkThread,
    checkFolder,
    /** Throws where `owner` may not start a process: a thread (the one it's continued in, if it is) or a folder archived or going. */
    async check(owner: Owner) {
      if ('thread' in owner) {
        let thread = await superego.threads.get(owner.thread)
        while (thread.continuedIn) thread = await superego.threads.get(thread.continuedIn)
        checkThread(thread)
      } else if ('folder' in owner) await checkFolder(owner.folder)
    },
    /** Whether no other thread is in `thread`'s folder. Another reservation may still be vetoed: confirmed departures only. */
    async lastIn(thread: ThreadInfo) {
      return !(await usersIn(thread.cwd)).some(t => t.id !== thread.id)
    },
    /** `thread` was archived. */
    left(thread: ThreadInfo) { archived.set(thread.id, thread.cwd) },
    /** `thread` was unarchived. */
    back(thread: ThreadInfo) { archived.delete(thread.id) },
  }
}
