// What's answered here for threads that aren't at hand. Of a machine that isn't up, from the copies of its threads, by
// the names its own daemon answers them by, so a window showing one goes on where it was. And of the threads only here:
// a start (the threads' half answers for it) and one kept once its machine was gone (its copy, for good).
import { randomUUID } from 'node:crypto'
import { isKept, isStart, PROJECTS, RpcError, type Caller, type ImageRef, type Json, type ThreadId, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import type { CopyStore } from './copies.ts'
import { draftOfKept } from './ended.ts'
import type { Synthetic } from './parts.ts'
import type { Queue, Sent } from './queue.ts'

type Params = Record<string, unknown>

/** A call, or the action it runs: what it's of, its params, and whom for (`outside`: an outside agent's). */
export function meant(method: string, params: unknown, caller: Caller = {}): { id: string; params: Params; exposure?: 'ui' | 'cli' | 'outside'; agent: boolean } {
  const given = (params && typeof params === 'object' ? params : {}) as Params
  const run = method === 'action.run' ? given as { id?: unknown; params?: unknown; exposure?: 'ui' | 'cli' | 'outside' } : undefined
  const exposure = run?.exposure
  return {
    id: run ? String(run.id) : method, params: (run ? run.params && typeof run.params === 'object' ? run.params : {} : given) as Params,
    ...(exposure ? { exposure } : {}), agent: Boolean(caller.from || caller.extension || exposure === 'outside'),
  }
}

/** The reads of a thread a copy answers, of `machine` (`''`: one kept for good). */
export function readsOf(copies: CopyStore, machine: string): Record<string, (params: Params) => unknown> {
  const thread = (params: Params) => String(params.thread)
  const there = (params: Params) => {
    const info = copies.info(machine, thread(params))
    if (!info) throw new RpcError('not_found', `No thread ${thread(params)}`)
    return info
  }
  return {
    'thread.history': (params) => copies.history(machine, thread(params), Number(params.before), params.limit === undefined ? undefined : Number(params.limit)),
    'thread.lastAnswer': (params) => { there(params); return { text: copies.answer(machine, thread(params)) ?? null } },
    'thread.read': (params) => ({ thread: there(params), answer: copies.answer(machine, thread(params)) ?? null }),
    'image.read': (params) => {
      const image = params.image as ImageRef
      const found = 'entry' in image ? copies.image(machine, thread(params), image) : undefined
      if (!found) throw new RpcError('not_found', "It isn't in the copy kept here")
      return { data: Buffer.from(found.data).toString('base64'), mimeType: found.mime, ...(found.width && found.height ? { width: found.width, height: found.height } : {}) }
    },
  }
}

/** What a machine that isn't up is asked, answered from its copies: `facts`, its models and projects as last known. */
export function createAsleep({ copies, tell }: {
  copies: CopyStore
  /** A notification for who watches (`sub`). */
  tell(machine: string, method: string, params: unknown): void
}) {
  /** The watches of a machine's thread lists, by sub: what each lists. */
  const watching = new Map<string, Map<string, (info: ThreadInfo) => boolean>>()
  const inList = ({ archived = false, hidden = false, snoozed = false }: { archived?: boolean; hidden?: boolean; snoozed?: boolean }) => (info: ThreadInfo) =>
    Boolean(info.archived) === Boolean(archived) && Boolean(info.hidden) === Boolean(hidden) && Boolean(info.snoozed) === Boolean(snoozed)
  // Stopped as it worked, it isn't at work now: that its copy is behind says the rest.
  const shown = (info: ThreadInfo): ThreadInfo => info.status.state === 'working' ? { ...info, status: { state: 'idle' } } : info
  const list = (machine: string, keep: (info: ThreadInfo) => boolean) => copies.threads(machine).filter(keep).map(shown)
  return {
    /** The answer, or undefined: it takes the machine itself. */
    answer(machine: string, facts: { catalog: string | null; projects: string | null }, id: string, params: Params): { value: unknown } | undefined {
      const reads = readsOf(copies, machine)
      const answers: Record<string, () => unknown> = {
        'thread.list': () => list(machine, inList(params)),
        'thread.archived': () => {
          const all = list(machine, inList({ archived: true })).sort((a, b) => (b.archivedAt ?? b.activeAt) - (a.archivedAt ?? a.activeAt))
          return { threads: all.slice(0, params.limit === undefined ? all.length : Number(params.limit)), total: all.length }
        },
        'threads.watch': () => {
          const sub = randomUUID()
          const keep = inList(params)
          let subs = watching.get(machine)
          if (!subs) watching.set(machine, subs = new Map())
          subs.set(sub, keep)
          return { sub, value: list(machine, keep) }
        },
        // It doesn't change while it sleeps; as it's back up, the watch ends and is asked again.
        'thread.watch': () => ({ sub: randomUUID(), value: copies.view(machine, String(params.thread)) }),
        'value.watch': () => ({ sub: randomUUID(), value: params.key === PROJECTS && params.scope === undefined ? JSON.parse(facts.projects ?? 'null') as Json : null }),
        unwatch: () => { watching.get(machine)?.delete(String(params.sub)); return null },
        'agent.models': () => { if (!facts.catalog) throw new RpcError('asleep', 'Which models it has isn’t known here'); return JSON.parse(facts.catalog) as Json },
        'thread.seen': () => { if (copies.see(machine, String(params.thread))) this.changed(machine); return null },
        ...Object.fromEntries(Object.entries(reads).map(([name, read]) => [name, () => read(params)])),
      }
      // A wait for its next answer is one for the machine.
      if (id === 'thread.read' && params.wait) return undefined
      return Object.hasOwn(answers, id) ? { value: answers[id]!() } : undefined
    },
    /** Its copies' infos changed: who lists them is told. */
    changed(machine: string) { for (const [sub, keep] of watching.get(machine) ?? []) tell(machine, 'threads.changed', { sub, value: list(machine, keep) }) },
    /** Its own daemon answers from now, or the copies do again: every watch here was ended. */
    ended(machine: string) { watching.delete(machine) },
  }
}

/** The threads kept for good: reads, and what's given back of what was held for them. */
export function createKept({ copies, queue }: { copies: CopyStore; queue: Queue }): Synthetic {
  const listeners = new Set<() => void>()
  const reads = readsOf(copies, '')
  const changed = () => { for (const listener of listeners) listener() }
  copies.onKept(changed)
  return {
    list: ({ archived }) => archived ? copies.threads('') : [],
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    answer(thread, method, params) {
      if (!isKept(thread)) return undefined
      return (async () => {
        if (!copies.info('', thread)) throw new RpcError('not_found', `No thread ${thread}`)
        if (Object.hasOwn(reads, method)) return reads[method]!(params)
        if (method === 'thread.watch') return { sub: randomUUID(), value: copies.view('', thread) }
        if (method === 'thread.activity') return { activity: null }
        if (method === 'thread.seen') { if (copies.see('', thread)) changed(); return null }
        if (method === 'thread.withdraw') {
          const taken = await queue.withdraw({ machine: 'local', thread }, String(params.submission), params.done === true)
          if (!taken && params.done === true) return { status: 'settled' }
          if (!taken) throw new RpcError('not_found', `No message ${String(params.submission)} in this thread`)
          return 'sent' in taken ? { status: 'settled' } : taken
        }
        if (method === 'thread.handoffDraft') return draftOfKept(copies, thread, params.at === undefined ? undefined : Number(params.at))
        throw new RpcError('gone', 'Its machine is gone: this is a copy, to be read', { hint: 'Continue in a new thread.' })
      })()
    },
  }
}

/** Every thread only here, one as the daemon's connections ask for them (handlers.ts): `starts`, once there are any. */
export function createSynthetic({ kept, starts, queue, where, withdraw, write }: {
  kept: Synthetic
  starts(): Synthetic | undefined
  queue: Queue
  /** Where a thread that isn't where it was is now, if anywhere. */
  where(at: ThreadPlace): ThreadPlace | null
  /** Take back a message to a thread of a machine's, or of this daemon's own, held or gone there already. */
  withdraw(at: ThreadPlace, submission: string, done: boolean): Promise<unknown>
  /** The user's message to a thread of a machine's, taken as any to it is. */
  write(at: ThreadPlace, requestId: string | undefined, message: Sent): Promise<unknown>
}) {
  /** A message to a start: held until it's a thread, and to the thread it has become since. */
  async function send(thread: ThreadId, params: Params, exposure: 'ui' | 'cli' | 'outside' | undefined) {
    const now = where({ machine: 'local', thread })
    if (!now) {
      const info = starts()?.list({ archived: false }).find((start) => start.id === thread)
      if (!info) throw new RpcError('not_found', `No thread ${thread}`)
      if (info.status.state === 'idle') throw new RpcError('invalid', "It wasn't started")
    } else if (isKept(now.thread)) throw new RpcError('gone', 'Its machine is gone')
    return admit(now ?? { machine: 'local', thread }, params, exposure)
  }
  const admit = (at: ThreadPlace, params: Params, exposure: 'ui' | 'cli' | 'outside' | undefined) => {
    const { requestId, thread: _thread, ...message } = params as { requestId?: string; thread: string; text: string }
    const sent = { ...message, ...(exposure ? { exposure } : {}) } as Sent
    return at.machine === 'local' ? queue.admit(at, requestId, sent) : write(at, requestId, sent)
  }
  return {
    list: (options: { archived: boolean }) => [...starts()?.list(options) ?? [], ...kept.list(options)],
    onChange(listener: () => void) {
      const offs = [kept.onChange(listener), starts()?.onChange(listener)]
      return () => { for (const off of offs) off?.() }
    },
    /** A call about one of them, bare or run as an action: its answer; undefined, it's about none of these. */
    answer(method: string, given: unknown, caller: Caller): { id: string; params: Params; answer(): Promise<unknown> } | undefined {
      const { id, params, exposure, agent } = meant(method, given, caller)
      const { thread } = params
      if (typeof thread !== 'string' || ELSEWHERE.has(id)) return undefined
      if (!isStart(thread) && !isKept(thread)) {
        // One of this daemon's own that a start became: what was written meanwhile goes first.
        const at = { machine: 'local', thread }
        const its = !agent && (id === 'thread.send' ? queue.held(at).length > 0 : id === 'thread.withdraw' && !/^\d+$/.test(String(params.submission)))
        if (!its) return undefined
        return { id, params, answer: () => id === 'thread.send' ? admit(at, params, exposure) : withdraw(at, String(params.submission), params.done === true) }
      }
      return {
        id, params,
        async answer() {
          // What sends, spends or deletes, or would lose what the user wrote, is the user's alone.
          if (agent && !READ.has(id)) throw new RpcError('consent', `${id} of a thread that isn't at hand: that's the user's to do, not an agent's`, { hint: 'Ask the user to do it themselves.' })
          if (id === 'thread.send' && isStart(thread)) return send(thread, params, exposure)
          if (id === 'thread.withdraw' && isStart(thread)) {
            const at = where({ machine: 'local', thread })
            if (at || params.submission !== thread) return withdraw(at ?? { machine: 'local', thread }, String(params.submission), params.done === true)
          }
          const answer = (isStart(thread) ? starts() : kept)?.answer(thread, id, params, caller)
          if (!answer) throw new RpcError(isStart(thread) ? 'not_found' : 'gone', isStart(thread) ? `${id} isn't for a thread that's still being started` : 'Its machine is gone')
          return answer
        },
      }
    },
  }
}
/** Actions of their own, judged by the router (the threads' half's). */
const ELSEWHERE = new Set(['thread.forget', 'thread.where'])
/** What only reads one of them, for anyone. */
const READ = new Set(['thread.watch', 'thread.history', 'thread.read', 'thread.lastAnswer', 'thread.activity', 'image.read', 'thread.handoffDraft'])
