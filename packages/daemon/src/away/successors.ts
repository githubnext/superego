// What's asked of the thread a machine belongs to that isn't its machine's alone to do: archived, it goes with its
// machine; started over (`/clear`) or handed off, the machine follows to the thread that takes its place. That is asked
// for under a `requestId` written down first, so an answer lost, or this daemon stopped, is asked for again and is the same.
import { randomUUID } from 'node:crypto'
import { consentRefused, RpcError, type Caller, type ThreadId } from '@superegotools/protocol'
import type { AtMachine, Machines, Owned, Store } from './parts.ts'
import { ANSWERING, answered, ASK_AGAIN } from './starts.ts'

/** `params`: as it was asked for, with its `requestId`; `caller`: who it was for. */
const SCHEMA = `CREATE TABLE IF NOT EXISTS successions (
  machine TEXT PRIMARY KEY, thread TEXT NOT NULL, method TEXT NOT NULL, params TEXT NOT NULL, exposure TEXT, caller TEXT NOT NULL
) STRICT`
type Row = { machine: string; thread: string; method: string; params: string; exposure: string | null; caller: string }

type Meant = { method: string; params: Record<string, unknown>; caller: Caller; exposure?: string }
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
/** What a call is, however it's put: bare, as `action.run`, for another caller (`relay.as`). */
export function meantBy(method: string, params: unknown, caller: Caller = {}): Meant {
  const given = record(params)
  if (method === 'relay.as' && typeof given.method === 'string') return meantBy(given.method, given.params, { ...record(given.caller), ...caller })
  if (method === 'action.run' && typeof given.id === 'string') return { ...meantBy(given.id, given.params, caller), ...(typeof given.exposure === 'string' ? { exposure: given.exposure } : {}) }
  return { method, params: given, caller }
}

const FOLLOWED = new Set(['thread.replace', 'thread.handoff'])
/** Nobody knows what came of it: it's asked again. */
const UNKNOWN = new Set(['undecided', 'disconnected', 'timeout', 'closed', 'restarting', 'unowned'])

export function createSuccessors({ store, machines, archive, times = {} }: {
  store: Store
  machines: Pick<Machines, 'get' | 'entry' | 'exclusive' | 'change'>
  /** Archive the thread a machine belongs to, with it: called with the machine to itself. */
  archive(machine: Owned): void
  times?: { answering?: number; askAgain?: number[] }
}) {
  store.run(SCHEMA)
  const { answering = ANSWERING, askAgain = ASK_AGAIN } = times
  let ended = false
  /** Those that didn't answer in time, and how often: the machine's up, so nothing else has them asked again. */
  const again = new Map<string, { tries: number; timer: ReturnType<typeof setTimeout> }>()
  const later = (machine: string) => {
    const { tries, timer: before } = again.get(machine) ?? { tries: 0, timer: undefined }
    clearTimeout(before)
    const timer = setTimeout(() => { if (!ended) linked(machine) }, askAgain[Math.min(tries, askAgain.length - 1)])
    timer.unref?.()
    again.set(machine, { tries: tries + 1, timer })
  }
  const rowOf = (machine: string) => store.all<Row>('SELECT * FROM successions WHERE machine = ?', machine)[0]
  const done = (machine: string) => {
    store.run('DELETE FROM successions WHERE machine = ?', machine)
    clearTimeout(again.get(machine)?.timer)
    again.delete(machine)
  }

  /** Ask for what's written down, and follow to the thread it made. */
  async function ask(row: Row, at: AtMachine): Promise<unknown> {
    const params = JSON.parse(row.params) as Record<string, unknown>
    const caller = JSON.parse(row.caller) as Caller
    let answer: { created?: { id: ThreadId }; thread?: ThreadId }
    try {
      answer = await answered(row.exposure ? at.call('action.run', { id: row.method, params, exposure: row.exposure }, caller) : at.call(row.method, params, caller), row.method, answering) as typeof answer
    } catch (error) {
      if (!(error instanceof RpcError && UNKNOWN.has(error.kind))) done(row.machine)
      // It may be done yet, a model still writing it, say: asked again, it's the same one.
      else if (!ended) later(row.machine)
      throw error
    }
    const next = row.method === 'thread.replace' ? answer.created?.id : answer.thread
    store.transaction(() => {
      if (next && machines.get(row.machine)?.thread === row.thread) machines.change(row.machine, { thread: next })
      done(row.machine)
    })
    return answer
  }

  /** As a machine is linked to, or one took too long: what nobody knows the end of is asked again. */
  function linked(machine: string) {
    if (!rowOf(machine)) return
    void machines.exclusive(machine, async (at) => {
      const row = rowOf(machine)
      if (row && machines.entry(machine)?.state === 'connected') await ask(row, at)
    }).catch((error: unknown) => { if (!ended) console.error(`Machine ${machine}: following its thread:`, error) })
  }

  return {
    /** What a call to a machine is taken for here instead of passed on, if it is. */
    take(machine: Owned, method: string, given: unknown): Promise<unknown> | undefined {
      const { method: meant, params, caller, exposure } = meantBy(method, given)
      if (!machine.thread || String(params.thread) !== machine.thread) return undefined
      if (meant === 'thread.archive') {
        // It deletes a machine: the user's alone.
        if (caller.from || caller.extension || exposure === 'outside') return Promise.reject(consentRefused(`Archive a thread with its ${machine.kind.noun}`))
        return machines.exclusive(machine.id, async () => {
          const now = machines.get(machine.id)
          if (!now || now.thread !== machine.thread) throw new RpcError('stale', `The ${machine.kind.noun} isn't this thread's any more`)
          archive(now)
          return { notes: {} }
        })
      }
      // One that isn't up, or is being archived, is answered as any call to it is.
      if (!FOLLOWED.has(meant) || machine.reserved || machines.entry(machine.id)?.state !== 'connected') return undefined
      return machines.exclusive(machine.id, async (at) => {
        const now = machines.get(machine.id)
        if (now?.reserved || now?.thread !== machine.thread) throw new RpcError('busy', now?.reserved ? 'Archiving…' : 'This thread was started over already')
        const requestId = typeof params.requestId === 'string' && params.requestId ? params.requestId : randomUUID()
        // One before it that nobody knows the end of is settled first: then it's this thread's no more, or never was.
        const before = rowOf(machine.id)
        if (before && (JSON.parse(before.params) as { requestId: string }).requestId !== requestId) {
          await ask(before, at).catch((error: unknown) => { if (rowOf(machine.id)) throw error })
          if (machines.get(machine.id)?.thread !== machine.thread) throw new RpcError('busy', 'This thread was started over already')
        }
        const row: Row = { machine: machine.id, thread: machine.thread!, method: meant, params: JSON.stringify({ ...params, requestId }), exposure: exposure ?? null, caller: JSON.stringify(caller) }
        store.run('INSERT OR REPLACE INTO successions (machine, thread, method, params, exposure, caller) VALUES (?, ?, ?, ?, ?, ?)', row.machine, row.thread, row.method, row.params, row.exposure, row.caller)
        return ask(row, at)
      })
    },
    linked,
    /** Its machine is gone: there's nothing to follow. */
    sweep() { for (const { machine } of store.all<Row>('SELECT * FROM successions')) if (!machines.get(machine)) done(machine) },
    end() { ended = true; for (const { timer } of again.values()) clearTimeout(timer) },
  }
}
