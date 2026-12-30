// An agent's request for the user to allow a project's profile (`superego profile allow` in a thread's shell): a card in
// that thread names the folder and its files, and the user allows it there or not. The agent only asks: who asks is its
// connection's to say, which profile and version is worked out here, and only a window answers (a consent action, like
// `profile.allow`). What's allowed is the version the card was made for: were a file changed since, it's refused.
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { bool, defineAction, int, obj, PROFILE_APPROVALS, PROFILE_APPROVAL_ANSWER, PROFILE_APPROVAL_FILE, RpcError, str, type Json, type ProfileApproval, type ProfileApprovalFile } from '@superegotools/protocol'
import type { DaemonExtension } from './extension.ts'
import type { ProfileRef, ReviewedFile } from './profiles.ts'

/**
 * How long a request waits for the user, at most: it goes sooner with the command that asks, which its own agent's tool may
 * stop first (Superego's `bash` after 15 minutes unless told otherwise, another agent's perhaps after two).
 */
const WAIT = 10 * 60_000
/** How much of a file the card shows. */
const SHOWN = 256 * 1024

type Pending = {
  id: string; at: number; thread: string; ref: ProfileRef; hash: string; files: ReviewedFile[]
  /** Allow exactly this version, or fail. */
  allow(): Promise<unknown>
  /** The commands waiting on it: the same asked twice is one card. */
  waiters: number
  answered: Promise<void>; resolve(): void; reject(error: Error): void
  timer: NodeJS.Timeout
}

/** A promise and what settles it. */
function settling() {
  let resolve!: () => void, reject!: (error: Error) => void
  const answered = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  answered.catch(() => {}) // Rejected with nobody waiting any more: no failure. Who waits hears it from their own await.
  return { answered, resolve, reject }
}

const changed = (name: string) => new RpcError('profile_not_allowed', `The profile ${name} changed since the user was asked`, { hint: 'Ask again for it as it is now.' })

export function createProfileApprovals({ wait = WAIT }: { wait?: number } = {}) {
  const pending = new Map<string, Pending>()
  let publish = (_thread: string) => {}

  /** Take a request away (its card with it), telling those waiting on it: allowed, or `error`. */
  function end(request: Pending, error?: Error) {
    if (!pending.delete(request.id)) return
    clearTimeout(request.timer)
    if (error) request.reject(error)
    else request.resolve()
    publish(request.thread)
  }
  const endAll = (which: (request: Pending) => boolean, error?: Error) => { for (const request of [...pending.values()]) if (which(request)) end(request, error) }
  /** Withdraw what `thread` asks: it was stopped, cleared or archived. */
  const withdraw = (thread: string) => endAll((r) => r.thread === thread, new RpcError('cancelled', 'Withdrawn: the thread was stopped or archived'))
  const find = (id: string) => {
    const request = pending.get(id)
    if (!request) throw new RpcError('not_found', 'That request is no longer waiting')
    return request
  }

  /** Ask the user in `thread`; settles once they answer. Withdrawn as nothing waits on it any more (`signal`). */
  async function ask({ thread, ref, hash, files, allow }: Pick<Pending, 'thread' | 'ref' | 'hash' | 'files' | 'allow'>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    // Asked again after a change: the card for the version before is no use.
    endAll((r) => r.thread === thread && r.ref.dir === ref.dir && r.hash !== hash, changed(ref.name))
    let request = [...pending.values()].find((r) => r.thread === thread && r.ref.dir === ref.dir)
    if (!request) {
      const made: Pending = {
        id: randomUUID(), at: Date.now(), thread, ref, hash, files, allow, waiters: 0, ...settling(),
        timer: setTimeout(() => end(made, new RpcError('timeout', `The user didn't answer whether ${ref.name} may run`, { hint: 'Ask again once they are back.' })), wait),
      }
      made.timer.unref()
      pending.set(made.id, request = made)
      publish(thread)
    }
    const mine = request
    mine.waiters++
    const left = settling()
    const leave = () => left.reject(new RpcError('cancelled', 'Withdrawn'))
    signal.addEventListener('abort', leave, { once: true })
    try {
      await Promise.race([mine.answered, left.answered])
    } finally {
      signal.removeEventListener('abort', leave)
      if (!--mine.waiters) end(mine, new RpcError('cancelled', 'Withdrawn'))
    }
  }

  async function answer(id: string, allow: boolean) {
    const request = find(id)
    if (!allow) return end(request, new RpcError('denied', `The user didn't allow the profile ${request.ref.name}`, { hint: "Don't ask again unless they say to." }))
    try {
      // Ends it too, wherever else it's asked (`allowed`).
      await request.allow()
    } catch (error) {
      end(request, error as Error)
      throw error
    }
  }

  /** A file of a request, as it was when asked: one changed since is said, never shown as what would be allowed. */
  async function file(id: string, index: number): Promise<ProfileApprovalFile> {
    const request = find(id)
    const at = request.files[index]
    if (!at) throw new RpcError('not_found', 'No such file in that request')
    const bytes = await readFile(at.file).catch(() => undefined)
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== at.digest) throw changed(request.ref.name)
    if (bytes.includes(0)) return { binary: true }
    return { text: bytes.subarray(0, SHOWN).toString('utf8'), ...(bytes.length > SHOWN ? { cut: true } : {}) }
  }

  const extension: DaemonExtension = {
    name: 'profile-approvals', version: '1.0.0', api: '^5', title: 'Profile approvals', required: true,
    description: "Ask you in the thread to allow a project's profile when its agent needs it.",
    setup(superego) {
      const waiting = superego.scopedValue<ProfileApproval[] & Json>(PROFILE_APPROVALS, [])
      publish = (thread) => {
        const asks = [...pending.values()].filter((r) => r.thread === thread)
          .map(({ id, at, ref, files }): ProfileApproval => ({ id, at, name: ref.name, dir: ref.dir, files: files.map((f) => f.path) }))
        if (asks.length) waiting.set(thread, asks)
        else waiting.delete(thread)
        superego.invalidate()
      }
      superego.status((thread) => {
        const [first] = waiting.get(thread)
        return first ? { kind: 'permission', msg: `Allow the ${first.name} profile?` } : undefined
      })
      superego.thread({ archived: (thread) => withdraw(thread.id) })
      superego.action(defineAction({
        id: PROFILE_APPROVAL_ANSWER, title: 'Allow a project profile an agent asks for', runs: 'machine', expose: ['ui'], consent: true,
        params: obj({ id: str(), allow: bool() }),
        async run({ id, allow }) { await answer(id, allow); return null },
      }))
      superego.method(PROFILE_APPROVAL_FILE, ({ id, index }: { id: string; index: number }) => file(id, index), { params: obj({ id: str(), index: int({ minimum: 0 }) }) })
      return () => {
        endAll(() => true, new RpcError('cancelled', 'Withdrawn: the daemon is stopping'))
        publish = () => {}
      }
    },
  }

  return {
    extension, ask, withdraw,
    /** This version was allowed, from a card or elsewhere: every request for it is answered. */
    allowed: (dir: string, hash: string) => endAll((r) => r.ref.dir === dir && r.hash === hash),
  }
}
