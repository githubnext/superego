// The machines extensions own, as this daemon keeps them: a row each in the store, one link (away/link.ts gates it), and
// one worker. The worker is a queue: a sleep, a wake, a machine's deletion, a step of an archive or a start, each has the
// machine to itself, and writes where it's got to before it asks the owner for anything. A daemon that stopped midway
// takes each up from its row as it starts; one whose owner isn't set up (its extension off, or reloading), once it is.
//
// A row's `state`:
//   up        linked to, or being linked to
//   settling  going to sleep: calls are answered as asleep, those under way waited for, its threads copied
//   pausing   nothing here links to it; its owner is asked to stop it until it has. It may still be running, and cost.
//   asleep    known to have stopped
//   waking    being started and linked to
//   deleting  on its way out for good: never linked to or woken again. The job deleting it (the threads' half) has it
//             erased, and takes the row out once that's certain
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { isStart, RpcError, type Caller, type Channel, type HeldMessage, type Json, type MachineEntry, type MachineKind, type ModelCatalog, type ThreadEnded, type ThreadId, type ThreadInfo, type ThreadPlace } from '@superegotools/protocol'
import type { MachineDraft, OwnLink, OwnReach, OwnRoute } from '../relay.ts'
import { createAsked } from './asked.ts'
import type { Carry } from './carry.ts'
import { allThreads, isBusy, type Ask, type CopyStore } from './copies.ts'
import type { MachineClaim, MachineOwner, MachineStands, OwnerCall, Slept, Stopped } from './extension.ts'
import type { AtMachine, Machines, Owned, Store, Synthetic } from './parts.ts'
import type { Queue, Sent } from './queue.ts'
import { createAsleep, meant } from './serve.ts'

type State = 'up' | 'settling' | 'pausing' | 'asleep' | 'waking' | 'deleting'
type Row = {
  id: string; owner: string; label: string; kind: string; target: string; command: string | null; via: string | null
  colour: number | null; daemon: string | null; thread: string | null; reserved: string | null
  state: State; since: number; wanted: number; problem: string | null; stopping: string | null; claiming: number; resting: number; stopped: number | null; revived: number
  facts: string | null; catalog: string | null; projects: string | null; packed: string | null
}
/** What a sleep was gone into with (`Row.packed`): its owner's `pack`, the sign of that sleep, and the threads there were. */
type Packed = { pack: Json; sleep: string; threads: ThreadId[] }

/** How long each thing may take, in ms, and the waits before a failed one is tried again (the last repeated). */
export const TIMES = {
  /** An owner's answer: past it, it counts as a throw, and `look` says what came of it. */
  look: 10_000, start: 300_000, stop: 300_000, delete: 300_000,
  /** Before a machine whose owner couldn't say how it stands is asked about again. */
  gate: [5_000, 30_000, 120_000] as readonly number[],
  /** A link to one just started. */
  link: 180_000,
  /** How long its link may be gone before its copies answer for it: a drop it's back from in a moment changes nothing. */
  away: 5_000,
  /** The calls under way as it settles. */
  settle: 30_000,
  /** The copies of its threads. */
  copy: 60_000,
  /** What its owner gets ready for putting it away, before it stops. */
  pack: 90_000,
  /** What's under way with it, as the daemon stops. */
  closing: 2_000,
  /** Between looks at one that sleeps: it may be deleted at its provider with nobody writing to it. */
  check: 24 * 60 * 60_000,
  /** After it was stopped from here, before it's looked at once more: whether it stayed so. */
  stayed: 15 * 60_000,
  /** How soon after it was stopped from here one found running didn't stay stopped, rather than being started by somebody. */
  soon: 60 * 60_000,
  /** Before one that wouldn't stop is asked to again. */
  again: [60_000, 300_000, 900_000] as readonly number[],
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const kindOf = (error: unknown) => error instanceof RpcError ? error.kind : 'error'
const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.() })
const within = <T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(late()), ms) })]).finally(() => clearTimeout(timer))
}

/** What `ask` rejects with when nobody answers for a machine now: what was asked for stands, and is asked again once someone does. */
const UNOWNED = 'unowned'

/** How the machines of each extension are run, as it says (`machines.own`), while it's set up. `said`: what an extension is called. */
export function createOwners(said: (extension: string) => string) {
  const owners = new Map<string, { owner: MachineOwner; gone: Promise<never>; leave(error: Error): void; signal: AbortSignal }>()
  const listeners = new Set<(extension: string) => void>()
  const off = (extension: string) => new RpcError(UNOWNED, `${said(extension)} isn't on`)
  let closed = false
  return {
    said,
    set(extension: string, owner: MachineOwner): () => void {
      if (owners.has(extension)) throw new Error(`Extension ${extension} already says how its machines are run`)
      let leave!: (error: Error) => void
      const ended = new AbortController()
      const gone = new Promise<never>((_, reject) => { leave = (error) => { reject(error); ended.abort(error) } })
      gone.catch(() => {}) // Nobody may be asking as it goes.
      const entry = { owner, gone, leave, signal: ended.signal }
      owners.set(extension, entry)
      // Once its setup is over: it's asked nothing in the middle of it.
      queueMicrotask(() => { if (owners.get(extension) === entry) for (const listener of listeners) listener(extension) })
      return () => {
        leave(off(extension))
        if (owners.get(extension) !== entry) return
        owners.delete(extension)
        for (const listener of listeners) listener(extension)
      }
    },
    has: (extension: string) => owners.has(extension) && !closed,
    /**
     * Ask an extension about its machines. Rejects `unowned` when it isn't set up, or is torn down before it answers;
     * what it throws itself is `owner`, whatever it calls it (that a machine is gone is only ever `look`'s to say), as is
     * an answer that takes longer than `limit`. Either way out, the call's `signal` is aborted.
     */
    async ask<T>(extension: string, question: (owner: MachineOwner, call: OwnerCall) => Promise<T> | T, limit?: number): Promise<T> {
      const entry = closed ? undefined : owners.get(extension)
      if (!entry) throw off(extension)
      const over = new AbortController()
      const answer = (async () => question(entry.owner, { signal: AbortSignal.any([over.signal, entry.signal]) }))()
        .catch((error: unknown) => { throw new RpcError('owner', reason(error), error instanceof RpcError && error.hint ? { hint: error.hint } : {}) })
      const given = Promise.race([answer, entry.gone])
      if (limit === undefined) return given
      return within(given, limit, () => {
        const late = new RpcError('owner', `${said(extension)} didn't answer in ${limit < 120_000 ? `${limit / 1000}s` : `${limit / 60_000} minutes`}`)
        over.abort(late)
        return late
      })
    },
    /** As an extension comes, or goes. */
    onChange(listener: (extension: string) => void) { listeners.add(listener) },
    close() { closed = true; listeners.clear(); for (const [extension, { leave }] of owners) leave(off(extension)) },
  }
}
export type Owners = ReturnType<typeof createOwners>

/** What the threads' half says of a machine it has something under way with. */
export type MachineUse = {
  /** Why it has to stay up now: a start being made ready there, an archive at work. Nothing: it may rest. */
  stays?(machine: Owned): string | undefined
  /**
   * The user removes this machine, with the thread it belongs to if it does: start the job that archives and deletes it.
   * Called with the machine to itself: it reserves it and answers at once, throwing why it can't.
   */
  archive?(machine: Owned): void
  /** What a call to it is taken for by the threads' half instead of passed on (its thread archived, or started over), if it is. */
  takes?(machine: Owned, method: string, params: unknown): Promise<unknown> | undefined
  /** A machine is off the list for good, by its daemon's id. */
  gone?(daemon: string): void
  /** The threads being started here, and the first message each goes with. */
  starts?: Synthetic
  prompt?(start: ThreadId): HeldMessage | undefined
  /** Where a thread that isn't where it was is now. */
  where?(at: ThreadPlace): ThreadPlace | null
}

/** A machine, as this process has it. */
type Live = {
  id: string
  /** The last of its worker's queue. */
  tail: Promise<void>
  /** What's at it now, if anything: what's asked for inside it isn't queued behind it. */
  op?: object
  /** None may be made (`AtMachine.bar`). */
  barred?: boolean
  link?: OwnLink
  /** Which link's notifications are heard: one let go says nothing more. */
  token?: object
  follow?: ReturnType<CopyStore['follow']>
  /** The calls under way on its link, each with how to give up on it. */
  calls: Map<object, { over: Promise<unknown>; cut(error: Error): void }>
  /** Told as its link changes. */
  waiting: Set<() => void>
  waking?: Promise<void>
  /** Its owner is packing: given up as it's wanted up. */
  packing?: AbortController
  /** The channels open there for clients here: closed as it goes to sleep, or is put away. */
  channels: Set<Channel>
  /** Trying to stop it again; or, stopped, seeing whether it stayed so. */
  retry?: ReturnType<typeof setTimeout>
  tries: number
  /** Out of reach long enough for its copies to answer for it; and until it has been. */
  copied?: boolean
  leaving?: ReturnType<typeof setTimeout>
  /** What went wrong that it's up in spite of. */
  problem?: string
}

export type OwnedMachines = ReturnType<typeof createMachines>

export function createMachines({ carry, store, copies, queue, reach, owners, use = {}, times: given = {} }: {
  /** What each machine's daemon asks back over its link. */
  carry: Pick<Carry, 'features' | 'serve'>
  store: Store
  copies: CopyStore
  queue: Queue
  /** Unset, this daemon reaches no other machine: none can be owned. */
  reach: OwnReach | undefined
  owners: Owners
  use?: MachineUse
  times?: Partial<typeof TIMES>
}) {
  const times = { ...TIMES, ...given }
  const lives = new Map<string, Live>()
  const listeners = new Set<(machine: string, method: string, params: unknown) => void>()
  let closed = false
  let last: MachineEntry[] | undefined
  const { said } = owners
  const asleep = createAsleep({ copies, tell: (machine, method, params) => emit(machine, method, params) })
  /** Which operation what runs now is part of (`exclusive`). */
  const inside = new AsyncLocalStorage<object>()
  // Whoever hears of a change does what it does of its own accord: it's no part of the operation that made it.
  const emit = (machine: string, method: string, params: unknown) => inside.exit(() => { for (const listener of listeners) listener(machine, method, params) })

  const rows = () => store.all<Row>('SELECT * FROM machines ORDER BY rowid')
  const rowOf = (id: string) => store.all<Row>('SELECT * FROM machines WHERE id = ?', id)[0]
  const need = (id: string) => {
    const row = rowOf(id)
    if (!row) throw new RpcError('not_found', `No machine ${id} here`)
    return row
  }
  const write = (id: string, patch: Partial<Row>) => {
    // What was packed holds for the sleep it was packed for, and no longer.
    if (patch.state && !patch.packed) patch = { ...patch, packed: null }
    const keys = Object.keys(patch) as (keyof Row)[]
    store.run(`UPDATE machines SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`, ...keys.map((key) => patch[key] ?? null), id)
    changed()
  }
  /** The list changed: how a machine stands, or which there are. */
  const changed = () => emit('$machines', '$machines', null)
  const liveOf = (id: string): Live => {
    let live = lives.get(id)
    if (!live) lives.set(id, live = { id, tail: Promise.resolve(), calls: new Map(), channels: new Set(), waiting: new Set(), tries: 0 })
    return live
  }
  const ownedOf = (row: Row): Owned => ({
    id: row.id, owner: row.owner, label: row.label, kind: JSON.parse(row.kind) as MachineKind,
    ...(row.daemon ? { daemon: row.daemon } : {}), ...(row.thread ? { thread: row.thread } : {}), ...(row.reserved ? { reserved: row.reserved } : {}),
  })
  const routeOf = (row: Row): OwnRoute => ({ target: row.target, ...(row.command ? { command: row.command } : {}), ...(row.via ? { via: row.via } : {}) })
  const stateOf = (live: Live) => live.link?.entry().state
  /** What the user calls it: the thread it belongs to by its title, one kept by its name. */
  const labelOf = (row: Row) => (row.thread && (lives.get(row.id)?.follow?.info(row.thread)?.title || copies.info(row.id, row.thread)?.title)) || row.label
  const nounOf = (row: Row) => (JSON.parse(row.kind) as MachineKind).noun
  const goneError = (row: Row) => new RpcError('gone', `The ${nounOf(row)} is gone`)

  function entryOf(row: Row): MachineEntry {
    const live = lives.get(row.id)
    const link = live?.link?.entry()
    const facts = link?.state === 'connected' ? factsOf(link) : JSON.parse(row.facts ?? '{}') as Partial<MachineEntry>
    // Nobody to stop it, or to say it has: it can't be taken for stopped.
    const unstoppable = row.state === 'pausing' && !owners.has(row.owner) ? `Still running, and may cost: ${said(row.owner)} isn't on` : undefined
    const problem = unstoppable ?? row.stopping ?? row.problem
    const asked = Boolean(row.wanted) && owners.has(row.owner)
    const base = {
      ...facts, id: row.id, label: labelOf(row), owner: row.owner, kind: JSON.parse(row.kind) as MachineKind,
      ...(row.thread ? { thread: row.thread } : row.colour ? { colour: row.colour } : {}),
      remote: { route: reach?.route(routeOf(row)) ?? row.target, enabled: true, ssh: false },
    }
    if (row.state === 'deleting') return { ...base, state: 'disconnected', errorKind: 'deleting', error: `The ${nounOf(row)} is being deleted` }
    if (row.state === 'up') {
      const problems = [...(facts.problems ?? []), ...(live?.problem ? [live.problem] : []), ...(row.revived > 1 ? [`Running, and may cost: it was stopped from here ${row.revived} times, and ran again soon after`] : [])]
      return { ...base, ...(live?.copied ? { copied: true as const } : {}), state: link?.state ?? (reach ? 'connecting' : 'disconnected'), ...(link?.error ? { error: link.error } : {}), ...(link?.errorKind ? { errorKind: link.errorKind } : {}), ...(problems.length ? { problems } : {}) }
    }
    const unowned = row.wanted && !owners.has(row.owner) ? `${said(row.owner)} isn't on, so the ${nounOf(row)} can't be woken` : undefined
    return {
      ...base, state: row.state === 'waking' && !unowned || asked ? 'waking' : 'asleep',
      sleep: { since: row.since, ...(row.state === 'pausing' ? { pausing: true as const } : {}), ...(problem ?? unowned ? { problem: problem ?? unowned! } : {}) },
    }
  }
  const factsOf = ({ machine, features, extensions, version, keepsRunning, problems }: MachineEntry): Partial<MachineEntry> =>
    JSON.parse(JSON.stringify({ machine, features, extensions, version, keepsRunning, problems })) as Partial<MachineEntry>

  /** What the machines' daemons ask of this computer over their links, answered by their owners. */
  const asked = createAsked({
    ask: (id, question, limit) => owners.ask(need(id).owner, question, limit),
    may(id) {
      const row = need(id)
      // Awake, or being woken: what its scripts do as it wakes may ask. One that settles or is put away is let go of next.
      if (row.reserved || (row.state !== 'up' && row.state !== 'waking')) throw new RpcError('busy', 'This machine is being put to sleep or away')
    },
  })

  // ── Its link ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** How it stands at its provider, asked now. */
  const look = (row: Row): Promise<MachineStands> => owners.ask(row.owner, (owner, call) => owner.look(row.id, call), times.look)

  /** Before each time it's linked to: it runs, as its owner says. Never found out by reaching for it, which could wake it. */
  async function gate(id: string) {
    const row = need(id)
    let stands: MachineStands
    try { stands = await look(row) } catch (error) {
      if (kindOf(error) !== UNOWNED) console.error(`How machine ${labelOf(row)} stands couldn't be found out:`, error)
      throw new RpcError(kindOf(error), `Not connected to: ${kindOf(error) === UNOWNED ? reason(error) : `how it stands isn't known (${reason(error)})`}`)
    }
    if (stands === 'gone') throw goneError(row)
    if (stands === 'stopped') throw new RpcError('asleep', `The ${nounOf(row)} stopped by itself`)
  }

  /** Link to it, if nothing does. */
  function open(live: Live) {
    const row = rowOf(live.id)
    if (closed || !reach || !row || live.link || live.barred || row.claiming) return
    const token = live.token = {}
    // The link outlives the operation it's made in.
    const link = inside.exit(() => reach.link({
      id: row.id, label: labelOf(row), route: routeOf(row), ...(row.daemon ? { daemon: row.daemon } : {}),
      gate: () => gate(row.id), gateRetry: times.gate, features: carry.features, serve: (peer) => { carry.serve(row.id, peer); asked.serve(row.id, peer) },
      onEvent: (method, params) => { if (live.token === token) heard(live, method, params) },
    }))
    live.link = link
  }

  /** Let its link go: resolves once its ssh has ended. */
  async function unlink(live: Live) {
    const link = live.link
    delete live.link
    delete live.token
    live.follow?.stop()
    if (!link) return
    changed()
    await link.stop()
  }

  const ask = (live: Live): Ask => async (method, params) => {
    if (!live.link) throw new RpcError('disconnected', `${labelOf(need(live.id))} is not connected`)
    return live.link.call(method, params)
  }

  /** Found stopped, or gone, as its link was to be opened: seen to by its worker, unless that's what is asking. */
  function tend(live: Live) {
    const kind = live.link?.entry().errorKind
    if (live.op || closed || rowOf(live.id)?.state !== 'up' || (kind !== 'asleep' && kind !== 'gone')) return
    void exclusive(live.id, () => kind === 'gone' ? vanish(live) : doze(live)).catch((error: unknown) => {
      if (kindOf(error) !== 'gone' && kindOf(error) !== UNOWNED) console.error(`Machine ${live.id}:`, error)
    })
  }

  function heard(live: Live, method: string, params: unknown) {
    if (closed || !rowOf(live.id)) return
    if (live.follow?.heard(method, params)) return
    if (method === '$machines') {
      write(live.id, { facts: JSON.stringify(factsOf(params as MachineEntry)) })
      return
    }
    if (method !== '$connection') return emit(live.id, method, params)
    const entry = params as MachineEntry
    if (entry.state === 'connected') {
      reached(live)
      write(live.id, { facts: JSON.stringify(factsOf(entry)), daemon: entry.machine!.id })
      if (!live.op) void unrest(live)
      follow(live)
      void queue.pump(live.id)
    } else {
      live.follow?.stop()
      leaving(live)
    }
    // While its copies answer, a link coming or going ends none of the watches there.
    if (need(live.id).state === 'up' && !live.copied) emit(live.id, method, entry)
    else changed()
    for (const tell of [...live.waiting]) tell()
    tend(live)
  }

  /** Its link isn't there: its copies answer for it once it hasn't been for a while, if it ever was. */
  function leaving(live: Live) {
    live.leaving ??= setTimeout(() => {
      delete live.leaving
      const row = rowOf(live.id)
      if (closed || live.copied || !row?.daemon || row.state !== 'up' || stateOf(live) === 'connected') return
      live.copied = true
      turned(live)
      changed()
    }, times.away)
    live.leaving.unref?.()
  }
  /** It's answered for by its link, or as one that isn't up, from now. */
  function reached(live: Live) {
    clearTimeout(live.leaving)
    delete live.leaving
    if (!live.copied) return
    delete live.copied
    turned(live)
  }

  /** Follow what it's to be known by asleep: its threads, its models, its projects. */
  function follow(live: Live) {
    const failed = (what: string) => (error: unknown) => {
      if (closed || stateOf(live) !== 'connected') return
      console.error(`Copying ${what} of machine ${live.id}:`, error)
      live.problem = `Its ${what} couldn't be copied here: ${reason(error)}`
      changed()
    }
    delete live.problem
    live.follow?.stop()
    const following = live.follow = copies.follow(live.id, ask(live), { changed, projects: (value) => { if (rowOf(live.id)) write(live.id, { projects: JSON.stringify(value) }) }, failed(error) {
      failed('threads')(error)
      // While it's linked to, tried again: without it, its copies are only brought up to date as it sleeps.
      setTimeout(() => { if (live.follow === following && !closed && stateOf(live) === 'connected') follow(live) }, times.gate[0]).unref?.()
    } })
    void readCatalog(live).catch(failed('models'))
  }
  async function readCatalog(live: Live) {
    const catalog = await ask(live)('agent.models', {})
    if (rowOf(live.id)) write(live.id, { catalog: JSON.stringify(catalog) })
  }

  /** Wait until it's linked to: rejects with why it can't be, or, past `ms`, with why it wasn't yet. */
  function linked(live: Live, ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (settle: () => void) => { clearTimeout(timer); live.waiting.delete(check); settle() }
      const check = () => {
        if (closed) return end(() => reject(new RpcError(UNOWNED, 'The daemon is stopping')))
        const entry = live.link?.entry()
        if (!entry) return end(() => reject(new RpcError('disconnected', 'Its link was let go')))
        if (entry.state === 'connected') return end(resolve)
        // What no later try changes.
        const final = ['asleep', 'gone', UNOWNED, 'wrong_machine', 'duplicate_machine', 'version_mismatch'].includes(entry.errorKind ?? '') || entry.state === 'needs-login' || entry.state === 'host-key'
        if (final) end(() => reject(new RpcError(entry.errorKind ?? 'disconnected', entry.error ?? 'It can’t be connected to')))
      }
      const timer = setTimeout(() => end(() => reject(new RpcError('timeout', `It didn't answer in ${Math.round(ms / 1000)}s${live.link?.entry().error ? `: ${live.link.entry().error}` : ''}`))), ms)
      live.waiting.add(check)
      check()
    })
  }

  // ── Its worker ────────────────────────────────────────────────────────────────────────────────────────────────

  async function exclusive<T>(id: string, work: (at: AtMachine) => Promise<T>): Promise<T> {
    need(id)
    const live = liveOf(id)
    // Asked for by what's at it, or what that called: part of the same, not queued behind itself.
    if (live.op && inside.getStore() === live.op) return work(at(live))
    const done = live.tail.then(async () => {
      const row = rowOf(id)
      if (closed) throw new RpcError(UNOWNED, 'The daemon is stopping')
      if (!row) throw new RpcError('gone', `Machine ${id} is gone`)
      const op = live.op = {}
      try { return await inside.run(op, () => work(at(live))) } finally {
        delete live.op
        const left = closed ? undefined : rowOf(id)
        // What it left up is linked to, whatever it did with the link meanwhile, and at work again.
        if (left?.state === 'up') { open(live); tend(live); void unrest(live).then(() => queue.pump(id)) }
        else if (!left && !closed) forget(live)
      }
    })
    live.tail = done.then(() => {}, () => {})
    return done
  }
  /** As `exclusive`, for what's never part of another operation: a sleep asked for by what a wake called would wait for itself. */
  async function alone<T>(id: string, work: () => Promise<T>): Promise<T> {
    const live = lives.get(id)
    if (live?.op && inside.getStore() === live.op) throw new RpcError('busy', `Machine ${id} is in the middle of what asks this`)
    return exclusive(id, work)
  }

  const at = (live: Live): AtMachine => ({
    up: () => raise(live),
    call: (method, params, caller) => callAs(live, method, params, caller),
    models: () => ask(live)('agent.models', {}) as Promise<ModelCatalog>,
    threads: () => allThreads(ask(live)),
    async copyAll(threads) {
      const behind = await copies.pullAll(live.id, threads, ask(live), { every: true })
      if (!behind.length) return
      const title = (id: string) => threads.find((thread) => thread.id === id)?.title || id
      throw new RpcError('behind', `The conversation${behind.length === 1 ? '' : 's'} couldn't be copied here: ${behind.map(({ thread, why }) => `“${title(thread)}” (${why})`).join(', ')}`)
    },
    unlink: () => unlink(live),
    packed: () => packed(live),
    lost: () => lost(live),
    async bar() { live.barred = true; await unlink(live) },
    unbar() { delete live.barred },
    async settle() {
      await queue.settle(live.id)
      return queue.threads(live.id).map((thread) => ({ thread, messages: queue.held({ machine: live.id, thread }) }))
    },
    erase: () => erase(live),
  })

  /** Put its Superego to rest, so nothing begins there between the look at its threads and its stop; one too old goes without. Whether it was. */
  async function quiesce(live: Live) {
    if (!live.link?.has('start-once')) return false
    await callAs(live, 'machine.quiesce', {})
    return true
  }
  /** And back: a machine stopped as it rested may wake as it was. One that can't be told would refuse every message, so it's said, and tried again. */
  async function unrest(live: Live) {
    if (!rowOf(live.id)?.resting || stateOf(live) !== 'connected') return
    try {
      await callAs(live, 'machine.quiesce', { off: true })
      // What was held meanwhile couldn't go before this.
      void queue.pump(live.id)
    } catch (error) {
      if (closed || stateOf(live) !== 'connected') return
      console.error(`Bringing machine ${live.id} back from rest:`, error)
      live.problem = `It's up, but its threads can't start work yet: ${reason(error)}`
      changed()
      setTimeout(() => { if (!closed && !live.op) void unrest(live) }, times.gate[0]).unref?.()
    }
  }

  /** Every change between it and its copies: what was watched there ends, and is asked for again where it's answered now. */
  const turned = (live: Live) => { asleep.ended(live.id); emit(live.id, '$away', null) }

  /** Up and linked to: started if it's asleep, or turns out to be. */
  async function raise(live: Live): Promise<void> {
    const row = need(live.id)
    if (row.state === 'deleting') throw goneError(row)
    if (row.claiming) throw new RpcError('busy', 'It is still being taken over from machines.json')
    if (live.barred) throw new RpcError('busy', 'Nothing may link to it now')
    if (row.state !== 'up') return start(live)
    if (stateOf(live) === 'connected') return
    open(live)
    live.link?.nudge()
    try { await linked(live, times.link) } catch (error) {
      if (kindOf(error) === 'gone') await vanish(live)
      if (kindOf(error) !== 'asleep') throw error
      await doze(live)
      await start(live)
    }
  }

  /**
   * After its owner failed at something, or now and then: whether there's no such machine any more, as `look` alone can
   * say. Then it's let go of here, what's kept of it kept. One whose owner can't say is taken for there.
   */
  async function lost(live: Live): Promise<boolean> {
    if (await standing(live) !== 'gone') return false
    await vanish(live)
    return true
  }
  const standing = (live: Live) => look(need(live.id)).catch((error: unknown) => { console.error(`How machine ${live.id} stands:`, error); return undefined })

  /**
   * Look at one that sleeps. Gone, it's let go of. Running, it's up after all, and linked to: its owner puts it to sleep
   * again as it does any. One that's running again soon after each stop says it may cost.
   */
  async function lookIn(live: Live) {
    const stands = await standing(live)
    if (stands === 'gone') return vanish(live)
    const row = need(live.id)
    if (stands === 'stopped' && row.revived) write(row.id, { revived: 0 })
    if (stands !== 'running') return
    console.warn(`Machine ${row.id} runs, though it was asleep`)
    const soon = row.stopped !== null && Date.now() - row.stopped < times.soon
    write(row.id, { state: 'up', problem: null, stopping: null, revived: soon ? row.revived + 1 : 0 })
    turned(live)
  }

  /** Start it and link to it. One that can't be is stopped again, and says why. `failed`: told so before it is. */
  async function start(live: Live, failed: (error: unknown) => void = () => {}): Promise<void> {
    const { owner, id } = need(live.id)
    clearTimeout(live.retry)
    write(id, { state: 'waking', wanted: 1, problem: null, stopping: null })
    delete live.copied
    try {
      await owners.ask(owner, (how, call) => how.start(id, call), times.start)
      open(live)
      live.link?.nudge()
      await linked(live, times.link)
      delete live.problem
      if (rowOf(id)?.resting) await callAs(live, 'machine.quiesce', { off: true })
      await owners.ask(owner, (how, call) => how.started?.(id, call), times.start).catch((error: unknown) => {
        if (kindOf(error) === UNOWNED) throw error
        console.error(`Machine ${id}, once started:`, error)
        live.problem = `It's up, but what's done as it wakes failed: ${reason(error)}`
      })
      await copies.tellSeen(id, ask(live)).catch((error: unknown) => console.error(`Telling machine ${id} what was seen of its threads:`, error))
      write(id, { state: 'up', wanted: 0 })
      turned(live)
    } catch (error) {
      // Nobody to go on with: taken up from `waking` once there is.
      if (kindOf(error) === UNOWNED) { await unlink(live); throw error }
      if (kindOf(error) === 'gone') { await vanish(live); throw error }
      console.error(`Machine ${id} couldn't be woken:`, error)
      const row = need(id)
      if (await lost(live)) throw goneError(row)
      write(id, { wanted: 0, problem: `The ${nounOf(need(id))} couldn't be woken: ${reason(error)}` })
      failed(error)
      await rest(live)
      throw error
    }
  }

  /** Let its link go, then have it stopped. `unlinked`: told once nothing links to it. */
  async function rest(live: Live, unlinked: () => void = () => {}, pack?: Omit<Packed, 'sleep'>) {
    write(live.id, { state: 'pausing', since: Date.now(), stopping: null })
    await unlink(live)
    unlinked()
    live.tries = 0
    await stop(live, pack)
  }

  /** Have its owner stop it: until it has, it says so, and is asked again by itself. `pack`: kept with this sleep, if its owner says that holds. */
  async function stop(live: Live, pack?: Omit<Packed, 'sleep'>) {
    const row = need(live.id)
    const { owner, id } = row
    clearTimeout(live.retry)
    let stopped: Stopped | void = undefined
    try { stopped = await owners.ask(owner, (how, call) => pack ? how.stop(id, call, pack.pack) : how.stop(id, call), times.stop) } catch (error) {
      // Asked again once there's someone to ask.
      if (kindOf(error) === UNOWNED) return
      console.error(`Stopping machine ${id}:`, error)
      const stands = await look(row).catch((unknown: unknown) => { console.error(`How machine ${id} stands after that:`, unknown); return undefined })
      if (stands === 'gone') return vanish(live)
      if (stands !== 'stopped') {
        write(id, { stopping: `Still running, and may cost: ${reason(error)}` })
        live.retry = setTimeout(() => { if (!closed) void resume(live) }, times.again[Math.min(live.tries++, times.again.length - 1)])
        live.retry.unref?.()
        return
      }
    }
    live.tries = 0
    write(id, { state: 'asleep', stopping: null, stopped: Date.now(), packed: pack && stopped?.sleep ? JSON.stringify({ ...pack, sleep: stopped.sleep } satisfies Packed) : null })
    live.retry = setTimeout(() => peek(id), times.stayed)
    live.retry.unref?.()
  }

  /** Stopped, so it costs nothing should it not be deleted, then deleted: until `look`, or its owner, is certain. */
  async function erase(live: Live) {
    const row = need(live.id)
    if (row.state !== 'deleting') throw new Error(`Machine ${row.id} isn't being deleted`)
    clearTimeout(live.retry)
    await unlink(live)
    const stands = () => look(row).catch((error: unknown) => { if (kindOf(error) === UNOWNED) throw error; console.error(`How machine ${row.id} stands:`, error); return undefined })
    const now = await stands()
    if (now === 'gone') return
    if (now !== 'stopped') await owners.ask(row.owner, (how, call) => how.stop(row.id, call), times.stop).catch((error: unknown) => {
      if (kindOf(error) === UNOWNED) throw error
      console.error(`Stopping machine ${row.id} before it's deleted:`, error)
    })
    try { await owners.ask(row.owner, (how, call) => how.delete(row.id, call), times.delete) } catch (error) {
      if (kindOf(error) === UNOWNED || await stands() !== 'gone') throw error
    }
  }

  /** It stopped by itself: asleep from now. What its threads did since they were last copied isn't here. */
  async function doze(live: Live) {
    if (rowOf(live.id)?.state !== 'up' || stateOf(live) === 'connected') return
    live.follow?.stop('It stopped before its newest messages were copied here')
    await unlink(live)
    write(live.id, { state: 'asleep', since: Date.now(), problem: null, stopping: null, stopped: null })
    delete live.copied
    turned(live)
    // Written to meanwhile, or a message on its way that nobody knows the end of: it's woken for that, once this is over.
    inside.exit(() => setImmediate(() => { if (!closed) void resume(live) }))
  }

  /** Its provider has no such machine any more: what's here of its threads is kept for good, and it's off the list. */
  async function vanish(live: Live) {
    const row = need(live.id)
    const { noun, detail } = JSON.parse(row.kind) as MachineKind
    live.follow?.stop('It was gone before its newest messages were copied here')
    await unlink(live)
    const ended = (thread: ThreadId): ThreadEnded => {
      const at = copies.info(live.id, thread)?.copy?.at
      return { title: `The ${noun} is gone`, detail: `Deleted${detail ? ` at ${detail}` : ''}. The conversation is as of ${at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'when it was last here'}; its branches weren't brought here.` }
    }
    store.transaction(() => {
      const threads = queue.kept(live.id)
      for (const thread of threads) {
        const at = Date.now()
        copies.stub(live.id, { id: thread, title: row.label, cwd: '', createdAt: at, activeAt: at, project: { root: '', name: '' }, status: { state: 'idle' } }, 'It was gone before it was ever copied here')
      }
      copies.keep(live.id, ended)
      for (const thread of threads) {
        const to = copies.keptOf(live.id, thread)
        if (to) queue.giveBack({ machine: live.id, thread }, to, `The ${noun} is gone`)
      }
      gone(live.id)
    })

    turned(live)
    changed()
  }

  /** Its row out, and with it what's here of it: its threads' copies (those kept for good are no longer its), and what's held for them. */
  function gone(id: string) {
    const daemon = rowOf(id)?.daemon
    if (daemon) queueMicrotask(() => { if (!rowOf(id)) use.gone?.(daemon) })
    copies.drop(id)
    queue.dropAll(id)
    store.run('DELETE FROM machines WHERE id = ?', id)
  }

  /** A machine off the list: nothing of it goes on here. */
  function forget(live: Live) {
    clearTimeout(live.retry)
    clearTimeout(live.leaving)
    lives.delete(live.id)
    asked.forget(live.id)
    void unlink(live)
    changed()
  }

  /** Take up what its row says was under way: as the daemon starts, as its owner comes back, as a wait to try again ends. */
  async function resume(live: Live) {
    const row = rowOf(live.id)
    if (!row) return
    const again = (work: () => Promise<void>) => alone(live.id, work).catch((error: unknown) => {
      if (kindOf(error) !== UNOWNED && kindOf(error) !== 'gone') console.error(`Machine ${live.id}:`, error)
    })
    if (row.state === 'up') { open(live); live.link?.nudge(); return }
    // Being deleted, it's its job's to go on with.
    if (!owners.has(row.owner) || row.state === 'deleting') return
    // Written to, and this daemon stopped before it could wake it; or sent, and whether it arrived isn't known.
    const written = row.state === 'asleep' && queue.wants(live.id, { sending: row.problem !== null })
    if (row.wanted || row.state === 'waking' || written) return void wake(live.id).catch(() => { /* Said on its row. */ })
    if (row.state === 'pausing') return again(async () => { if (rowOf(live.id)?.state === 'pausing' && !rowOf(live.id)!.wanted) await stop(live) })
  }

  /**
   * Wake it, once whatever is under way with it is done: resolves as it's up. Asked again meanwhile, it's the same
   * wake. Without its owner it rejects, and is woken once that's back.
   */
  function wake(id: string): Promise<void> {
    const row = need(id)
    const live = liveOf(id)
    if (row.state === 'deleting') return Promise.reject(goneError(row))
    if (live.waking) return live.waking
    if (row.state === 'up' && stateOf(live) === 'connected' && !live.op) return Promise.resolve()
    if (row.state !== 'up') write(id, { wanted: 1 })
    live.packing?.abort(new RpcError('busy', 'It was written to as it went to sleep'))
    if (row.state !== 'up' && !owners.has(row.owner)) return Promise.reject(new RpcError(UNOWNED, `${said(row.owner)} isn't on, so the ${nounOf(row)} can't be woken`))
    const waking = live.waking = new Promise<void>((resolve, reject) => {
      const end = (settle: () => void) => { if (live.waking === waking) delete live.waking; settle() }
      alone(id, async () => {
        const now = need(id)
        if (now.state === 'up' || now.state === 'deleting') await raise(live)
        // Told as it fails: that it's then stopped again is no part of the answer.
        else await start(live, (error) => end(() => reject(error)))
        // What was held for it is sent first: not waited for past that by what comes next for it.
      }).then(() => queue.pump(id)).then(() => end(resolve), (error) => end(() => reject(error)))
    })
    waking.catch(() => {}) // Said on its row, whether anyone waits for it or not.
    return waking
  }

  /** What `extension` may do with a machine: only its own. */
  const its = (extension: string, id: string) => {
    const row = rowOf(id)
    if (!row || row.owner !== extension) throw new RpcError('not_found', `No machine ${id} of ${extension}'s`)
    return row
  }

  /** Put it to sleep (see `machines.sleep`): resolves once nothing here links to it, and then it's stopped. */
  function sleep(extension: string, id: string): Promise<Slept> {
    its(extension, id)
    const live = liveOf(id)
    return new Promise((resolve, reject) => {
      alone(id, async () => {
        const row = need(id)
        const behind = () => ({ behind: copies.threads(id).flatMap(({ id: thread, copy }) => copy?.behind ? [{ thread, why: copy.behind }] : []) })
        if (row.state === 'asleep' || row.state === 'pausing') return resolve(behind())
        if (row.state === 'deleting') throw goneError(row)
        if (row.claiming) throw new RpcError('busy', 'It is still being taken over from machines.json, so something else may link to it')
        const stays = use.stays?.(ownedOf(row)) ?? (queue.wants(id) ? 'A message is on its way to it' : undefined)
        if (stays) throw new RpcError('busy', stays)
        // Out of reach now, its threads can't be looked at: it may be at work.
        if (stateOf(live) !== 'connected') throw new RpcError('disconnected', `${labelOf(row)} is not connected, so its threads can't be copied here`)
        write(id, { state: 'settling', since: Date.now() })
        hangUp(live, 'It is going to sleep')
        turned(live)
        let pack: Omit<Packed, 'sleep'> | undefined
        try {
          await settled(live)
          let threads = await allThreads(ask(live))
          const working = threads.filter(isBusy)
          if (working.length) throw new RpcError('busy', working.length === 1 ? `“${working[0]!.title}” is ${working[0]!.status.state === 'blocked' ? 'waiting on the user' : 'working'} there` : `${working.length} threads are working there, or waiting on the user`)
          // Asked again once nothing there can begin: what went on until then is in what's copied.
          if (await quiesce(live)) threads = await allThreads(ask(live))
          await copyBefore(live, threads)
          live.follow?.stop()
          pack = await packUp(live, threads)
          if (rowOf(id)!.wanted || queue.wants(id)) throw new RpcError('busy', 'It was written to as it went to sleep')
          // What was asked since it settled was answered by the copies as they were before this: asked again, of what's here now.
          turned(live)
        } catch (error) {
          write(id, { state: 'up', wanted: 0 })
          turned(live)
          if (stateOf(live) === 'connected') { await unrest(live); follow(live) }
          throw error
        }
        await rest(live, () => resolve(behind()), pack)
      }).then(() => resolve({ behind: [] }), reject)
    })
  }

  /** The calls under way on its link, over; those that take too long are given up on (`undecided`). */
  async function settled(live: Live) {
    const calls = [...live.calls.values()]
    await Promise.race([Promise.allSettled(calls.map((call) => call.over)), delay(times.settle)])
    for (const call of live.calls.values()) call.cut(new RpcError('undecided', 'It went to sleep before it answered: it may have done it'))
  }

  /** Its threads' copies brought up to date before it stops; what isn't in time is behind, and says so. */
  async function copyBefore(live: Live, threads: ThreadInfo[]) {
    const late = Symbol()
    const done = await Promise.race([Promise.all([copies.pullAll(live.id, threads, ask(live)), readCatalog(live).catch((error: unknown) => console.error(`Copying machine ${live.id}'s models:`, error))]), delay(times.copy).then(() => late)])
    if (done === late) copies.late(live.id, threads, `Copying it here took longer than ${Math.round(times.copy / 1000)}s`)
  }

  /**
   * What its owner packs for it to be put away without being started, while it's still up and at rest, every thread copied
   * whole. It never keeps it up: one that fails, or takes too long, and it sleeps without.
   */
  async function packUp(live: Live, threads: ThreadInfo[]): Promise<Omit<Packed, 'sleep'> | undefined> {
    const row = need(live.id)
    const thread = row.thread ? threads.find((t) => t.id === row.thread) : undefined
    if (!row.resting || row.wanted || (row.thread && !thread) || !whole(live.id, threads.map((t) => t.id))) return undefined
    const packing = live.packing = new AbortController()
    try {
      const pack = await owners.ask(row.owner, (how, call) => {
        if (!how.pack || !how.slept) return undefined
        const given = new Promise<never>((_, reject) => { packing.signal.addEventListener('abort', () => reject(packing.signal.reason as Error), { once: true }) })
        return Promise.race([how.pack({ machine: row.id, ...(thread ? { thread } : {}), threads }, { signal: AbortSignal.any([call.signal, packing.signal]) }), given])
      }, times.pack)
      return pack === undefined || pack === null ? undefined : { pack, threads: threads.map((t) => t.id) }
    } catch (error) {
      if (!packing.signal.aborted && kindOf(error) !== UNOWNED) console.error(`Machine ${row.id} sleeps, and will be woken to be put away: what's there couldn't be brought here as it went:`, error)
      return undefined
    } finally { delete live.packing }
  }
  /** Whether each of these threads is copied here whole, and there's no other. */
  const whole = (id: string, threads: ThreadId[]) => {
    const here = copies.threads(id)
    return here.length === threads.length && here.every((t) => !t.copy?.behind && threads.includes(t.id))
  }
  async function packed(live: Live) {
    const row = need(live.id)
    if (row.state !== 'asleep' || !row.packed || queue.wants(row.id)) return undefined
    const { pack, sleep, threads } = JSON.parse(row.packed) as Packed
    if (!whole(row.id, threads)) return undefined
    let now: string | undefined
    try { now = await owners.ask(row.owner, (how, call) => how.slept?.(row.id, call), times.look) } catch (error) {
      if (kindOf(error) === UNOWNED) throw error
      console.error(`Whether machine ${row.id} has run since it went to sleep:`, error)
      return undefined
    }
    if (now === sleep) return { pack, threads: copies.threads(row.id) }
    console.warn(`Machine ${row.id} isn't known to be in the sleep it was packed for`)
    return undefined
  }

  /** Start it and stop it again, linked to by nothing. A wake asked for meanwhile goes on from there. */
  function refresh(extension: string, id: string): Promise<void> {
    its(extension, id)
    return alone(id, async () => {
      const live = liveOf(id)
      const row = need(id)
      // Up: it's used already.
      if (row.state !== 'asleep' || row.wanted) return
      write(id, { state: 'pausing' })
      const failed = await owners.ask(row.owner, (how, call) => how.start(id, call), times.start).then(() => undefined, (error: unknown) => ({ error }))
      if (need(id).wanted) return
      if (failed && kindOf(failed.error) === UNOWNED) throw failed.error
      if (failed && await lost(live)) throw goneError(row)
      await stop(live)
      if (failed) throw failed.error
    })
  }

  // ── What's asked of it ────────────────────────────────────────────────────────────────────────────────────────

  async function callAs(live: Live, method: string, params: unknown, caller: Caller = {}) {
    if (method === 'machine.quiesce') {
      const off = Boolean((params as { off?: boolean } | null)?.off)
      // Known before it's asked, and until it's undone: whatever cuts this short, it's undone once it's linked to again.
      if (!off) write(live.id, { resting: 1 })
      const answer = await ask(live)(method, params)
      if (off) write(live.id, { resting: 0 })
      return answer
    }
    const answer = await (caller.from || caller.extension ? ask(live)('relay.as', { caller, method, params }) : ask(live)(method, params))
    followed(live.id, method, params, answer)
    return answer
  }

  /** A call over its link, one it isn't put to sleep in the middle of. */
  async function through(live: Live, over: Promise<unknown>): Promise<unknown> {
    const key = {}
    let cut!: (error: Error) => void
    const given = new Promise<never>((_, reject) => { cut = reject })
    live.calls.set(key, { over, cut })
    try { return await Promise.race([over, given]) } finally { live.calls.delete(key) }
  }

  const ASLEEP = 'Ask the user to wake it.'
  const isAsleep = (row: Row) => new RpcError('asleep', `${labelOf(row)} is asleep`, { hint: ASLEEP })
  const archiving = () => new RpcError('busy', 'Archiving…')

  /** A call over its link, for anyone here: `asleep` when it isn't up, refused what writes while it's being archived. */
  async function call(id: string, method: string, params: unknown): Promise<unknown> {
    const row = need(id)
    const live = liveOf(id)
    if (row.state === 'deleting') throw goneError(row)
    if (row.state !== 'up') throw isAsleep(row)
    const inner = method === 'relay.as' ? params as { method: string; params: unknown } : { method, params }
    const { id: what } = meant(inner.method, inner.params)
    if (row.reserved && !READS.has(what)) throw archiving()
    const answer = await through(live, ask(live)(method, params))
    followed(id, inner.method, inner.params, answer)
    return answer
  }

  /** A thread there was started over, or handed off: what's held for it goes to the one that took its place. */
  function followed(machine: string, method: string, given: unknown, answer: unknown) {
    const { id, params } = meant(method, given)
    if (id !== 'thread.replace' && id !== 'thread.handoff') return
    const { created, thread } = answer as { created?: { id: ThreadId }; thread?: ThreadId }
    const next = created?.id ?? thread
    if (next && typeof params.thread === 'string') queue.follow({ machine, thread: params.thread }, next)
  }

  /** A channel of `kind` there, for a client here. */
  async function channel(id: string, kind: string, params: unknown): Promise<Channel> {
    const row = need(id)
    const live = liveOf(id)
    if (row.state === 'deleting') throw goneError(row)
    if (row.state !== 'up') throw isAsleep(row)
    if (row.reserved) throw archiving()
    if (!live.link) throw new RpcError('disconnected', `${labelOf(row)} is not connected`)
    const opened = await live.link.channel(kind, params)
    // Gone to sleep, or put away, while it opened.
    const now = rowOf(id)
    if (now?.state !== 'up' || now.reserved) { opened.abort('It is going to sleep'); throw now?.reserved ? archiving() : isAsleep(now ?? row) }
    live.channels.add(opened)
    const over = () => { live.channels.delete(opened) }
    // Both ways: one the machine has said its last on may still be written to.
    opened.closed.then(over, over)
    return opened
  }
  function hangUp(live: Live, why: string) { for (const open of [...live.channels]) open.abort(why) }

  /**
   * What's answered here of a call to a machine: what the threads' half takes, a message of the user's (held, or passed on
   * in its turn), and, while it isn't up, what its copies say. Undefined: it's for the machine itself (`call`).
   */
  function take(id: string, method: string, given: unknown, caller: Caller): Promise<unknown> | undefined {
    const row = need(id)
    if (row.state === 'deleting') return Promise.reject(goneError(row))
    const { id: what, params, exposure, agent } = meant(method, given, caller)
    const theirs = caller.from || caller.extension ? use.takes?.(ownedOf(row), 'relay.as', { caller, method, params: given }) : use.takes?.(ownedOf(row), method, given)
    if (theirs) return theirs
    if (what === 'thread.send') {
      const { thread, requestId, ...message } = params as { thread: string; requestId?: string } & Sent
      if (row.reserved) return Promise.reject(archiving())
      // An agent's isn't held, nor does it wake anything: it's told, and it doesn't overtake the user's.
      if (agent) {
        if (row.state !== 'up') return Promise.reject(isAsleep(row))
        return queue.held({ machine: id, thread }).length ? Promise.reject(new RpcError('busy', 'What the user wrote to it goes first, and is still waiting')) : undefined
      }
      return admit(row, thread, requestId, { ...message, ...(exposure ? { exposure } : {}) })
    }
    if (what === 'thread.withdraw' && !agent) return withdraw({ machine: id, thread: String(params.thread) }, String(params.submission), params.done === true)
    // Out of reach, an extension is told so: what it does next goes by how things are there, not by how they were.
    const away = row.state === 'up'
    if (away && (!lives.get(id)?.copied || caller.extension)) return undefined
    return (async () => {
      const answer = asleep.answer(id, row, what, params)
      if (!answer) throw away ? new RpcError('disconnected', `${labelOf(row)} is not connected`) : isAsleep(row)
      return answer.value
    })()
  }

  /** The user's message to a thread there: it wakes the machine, or finds its link, when that's what it waits for. */
  async function admit(row: Row, thread: string, requestId: string | undefined, message: Sent) {
    if (row.state === 'deleting') throw goneError(row)
    if (row.reserved) throw archiving()
    // To a thread that is there, as far as is known here: one never copied is its machine's to say.
    if (row.state !== 'up' && !copies.info(row.id, thread)) throw new RpcError('not_found', `No thread ${thread}`)
    if (copies.info(row.id, thread)?.archived && row.state !== 'up') throw new RpcError('archived', 'It is archived: unarchive it first')
    const answer = await queue.admit({ machine: row.id, thread }, requestId, message)
    if (queue.wants(row.id) && !ready(row.id)) inside.exit(() => { wake(row.id).catch((error: unknown) => console.error(`Waking machine ${row.id} for a message:`, error)) })
    return answer
  }

  /** The user's message to a thread there, by where it is: what was a start's, sent to it still. */
  const deliver = async ({ machine, thread }: ThreadPlace, requestId: string | undefined, message: Sent) => admit(need(machine), thread, requestId, message)

  /** Take back a message to a thread there: from the queue here, or, gone there, out of its own. */
  async function withdraw({ machine, thread }: ThreadPlace, submission: string, done = false): Promise<unknown> {
    const taken = await queue.withdraw({ machine, thread }, submission, done)
    if (taken && 'status' in taken) return taken
    // Said of one taken back here: nothing to take back there. Nor is one by an id only this queue gives.
    if (done || (!taken && !/^\d+$/.test(submission))) return { status: 'settled' }
    const row = need(machine)
    // Nothing waits its turn in a thread of a machine that sleeps.
    if (row.state !== 'up') return { status: 'settled' }
    return call(machine, 'thread.withdraw', { thread, submission: taken?.sent ?? submission })
  }

  /** Whether a machine takes what's held for it now. */
  const ready = (id: string) => {
    const row = rowOf(id)
    const live = lives.get(id)
    return row !== undefined && row.state === 'up' && !row.reserved && !row.resting && live !== undefined && stateOf(live) === 'connected'
  }
  const send = async ({ machine, thread }: ThreadPlace, id: string, { exposure, ...message }: Sent) => {
    const live = liveOf(machine)
    const params = { ...message, thread, requestId: id }
    const [method, given] = exposure ? ['action.run', { id: 'thread.send', params, exposure }] as const : ['thread.send', params] as const
    return through(live, ask(live)(method, given)) as Promise<{ submission: string }>
  }

  const change: Machines['change'] = (id, patch) => {
    if (patch === 'removed') {
      gone(id)
      const live = lives.get(id)
      // Once the transaction it's in is over, if it went through; its worker sees to it when it's at it.
      if (live) queueMicrotask(() => { if (!live.op && !rowOf(id)) forget(live) })
      changed()
      return
    }
    write(id, patch)
    if (patch.reserved) queueMicrotask(() => { const live = lives.get(id); if (live && rowOf(id)?.reserved) hangUp(live, 'Archiving…') })
    // Its thread isn't archived after all: what's written to it goes on.
    if (patch.reserved === null) setImmediate(() => { if (!closed && rowOf(id)) void queue.pump(id) })
  }

  const colours = () => rows().filter((row) => !row.thread).map((row) => row.colour ?? undefined)

  function insert(row: Pick<Row, 'id' | 'owner' | 'label' | 'kind' | 'target'> & Partial<Row>) {
    store.run('INSERT INTO machines (id, owner, label, kind, target, command, via, colour, daemon, thread, claiming, state, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.owner, row.label, row.kind, row.target, row.command ?? null, row.via ?? null, row.colour ?? null, row.daemon ?? null, row.thread ?? null, row.claiming ?? 0, 'up', Date.now())
    changed()
  }
  const reaching = () => {
    if (!reach) throw new RpcError('invalid', "This daemon reaches no other machines: the app keeps them, and this one wasn't given them")
    return reach
  }
  /** It's this daemon's alone from now: its line of `machines.json`, if it has one, is taken out, and until it is nothing is done with it. */
  async function takeOut(id: string) {
    const live = liveOf(id)
    try {
      await reaching().take(id, (error) => {
        if (error === undefined) return console.warn(`Machine ${id} was written back into machines.json, and is out of it again`)
        console.error(`Taking machine ${id} out of machines.json again:`, error)
        live.problem = `It's back in machines.json, and couldn't be taken out: ${reason(error)}`
        changed()
      })
    } catch (error) {
      if (closed || !rowOf(id)) return
      console.error(`Taking machine ${id} out of machines.json:`, error)
      live.problem = `It couldn't be taken out of machines.json yet: ${reason(error)}`
      changed()
      setTimeout(() => { if (!closed && rowOf(id)) void takeOut(id) }, times.gate[0]).unref?.()
      return
    }
    if (closed || !rowOf(id)?.claiming) return
    delete live.problem
    write(id, { claiming: 0 })
    open(live)
  }

  const machines: Machines = {
    get: (id) => { const row = rowOf(id); return row && ownedOf(row) },
    entry: (id) => { const row = rowOf(id); return row && entryOf(row) },
    exclusive, change, moveQueue: queue.moveQueue, held: queue.held, giveBack: queue.giveBack, drop: queue.drop,
    deleting(id) {
      const row = need(id)
      if (row.state === 'deleting') return
      write(id, { state: 'deleting', reserved: null, wanted: 0, problem: null, stopping: null })
      queueMicrotask(() => { const live = lives.get(id); if (live && rowOf(id)?.state === 'deleting') { turned(live); if (!live.op) void unlink(live) } })
    },
  }

  // As it starts: whatever `machines.json` says of a machine that's owned is out of it before anything links to it.
  for (const { id, state } of rows()) {
    if (reach) void takeOut(id)
    // Nothing was asked of its owner yet: it's as it was.
    if (state === 'settling') write(id, { state: 'up', wanted: 0 })
  }
  owners.onChange((extension) => {
    for (const row of rows()) if (row.owner === extension && owners.has(extension)) void resume(liveOf(row.id))
    check(extension)
    changed()
  })
  /** Look at those that sleep (an extension's, or all), asking their provider alone. */
  function check(extension?: string) {
    for (const { id, owner, state, wanted } of rows()) {
      if (state !== 'asleep' || wanted || !owners.has(owner) || (extension !== undefined && owner !== extension)) continue
      peek(id)
    }
  }
  function peek(id: string) {
    alone(id, async () => { const row = need(id); if (row.state === 'asleep' && !row.wanted) await lookIn(liveOf(id)) })
      .catch((error: unknown) => { if (!closed && kindOf(error) !== UNOWNED && kindOf(error) !== 'gone' && kindOf(error) !== 'not_found') console.error(`Looking at machine ${id}:`, error) })
  }
  const checking = setInterval(() => check(), times.check)
  checking.unref()

  return {
    ...machines,
    wake, sleep, refresh, call, take, withdraw, ready, send, channel, deliver,
    /** Link to those that are up. */
    begin() { for (const row of rows()) if (row.state === 'up') open(liveOf(row.id)) },
    has: (id: string) => rowOf(id) !== undefined,
    /** As the daemon ends, what there was: an extension asking then isn't told its machines are gone. */
    entries: () => last ?? rows().map(entryOf),
    offers(id: string, feature: string) {
      const live = lives.get(id)
      const row = rowOf(id)
      if (!row) return false
      if (live?.link && stateOf(live) === 'connected') return live.link.has(feature)
      return (JSON.parse(row.facts ?? '{}') as Partial<MachineEntry>).features?.includes(feature) ?? false
    },
    onEvent(listener: (machine: string, method: string, params: unknown) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** Its link dropped and made again; one asleep has none, and isn't woken by it. */
    reconnect(id: string) {
      if (need(id).state !== 'up') return
      void alone(id, async () => { if (rowOf(id)?.state === 'up') await unlink(liveOf(id)) }).catch((error: unknown) => console.error(`Machine ${id}:`, error))
    },
    /** git's way there, while it's up and linked to, with the machine to itself. */
    async git<T>(id: string, work: () => Promise<T>): Promise<T> {
      return exclusive(id, async () => {
        const row = need(id)
        if (row.state !== 'up') throw isAsleep(row)
        if (stateOf(liveOf(id)) !== 'connected') throw new RpcError('disconnected', `${labelOf(row)} isn't connected`)
        return work()
      })
    },
    transport: (id: string) => reaching().git(routeOf(need(id))),
    /** One of an extension's own, added (`machines.add` with a `kind`). */
    add(extension: string, { kind, thread, label, target, command, via }: MachineDraft): MachineEntry {
      const at = reaching()
      if (!kind) throw new RpcError('invalid', 'A machine of an extension’s own says its kind')
      const where = target?.trim() ?? ''
      if (!via && (!where || where.startsWith('-'))) throw new RpcError('invalid', 'An ssh target is needed, like user@host or a Host from ~/.ssh/config')
      // One machine a thread: asked again (its start prepared again, its extension reloaded meanwhile), it's the same.
      const has = thread ? rows().find((row) => row.owner === extension && row.thread === thread && row.state !== 'deleting') : undefined
      if (has) {
        if (has.target !== where || (has.via ?? undefined) !== via) throw new RpcError('conflict', `This thread has a ${nounOf(has)} already, at ${has.via ?? has.target}`)
        return entryOf(has)
      }
      const id = randomUUID()
      insert({
        id, owner: extension, label: label?.trim() || where || via!, kind: JSON.stringify(kind), target: where, command: command?.trim() || null, via: via ?? null,
        ...(thread ? { thread } : { colour: at.colour(colours()) }),
      })
      open(liveOf(id))
      return entryOf(need(id))
    },
    /**
     * Take over a machine this extension added to `machines.json` before it owned any: that line and no other (its id, and
     * the target the extension wrote down), under its id. Its row is in before its line goes, and used once it has.
     */
    claim(extension: string, { id, target, kind }: MachineClaim) {
      const row = rowOf(id)
      if (row) {
        if (row.owner !== extension) console.warn(`Machine ${id} isn't ${extension}'s to claim: it's ${row.owner}'s`)
        return
      }
      const line = reaching().line(id)
      if (!line || line.target !== target) {
        console.warn(`Machine ${id} isn't claimed for ${extension}: ${line ? `its target is ${line.target}, not ${target}` : 'it isn’t in machines.json'}`)
        return
      }
      insert({ id, owner: extension, kind: JSON.stringify(kind), ...line, colour: line.colour ?? reaching().colour(colours()), claiming: 1 })
      void takeOut(id)
    },
    /** A machine that belongs to a thread, kept as an ordinary one by this name. */
    async keep(id: string, name: string): Promise<void> {
      const may = () => {
        const row = need(id)
        if (!row.thread) throw new RpcError('invalid', `${labelOf(row)} is kept already`)
        if (row.reserved || isStart(row.thread)) throw new RpcError('busy', row.reserved ? 'Its thread is being archived' : 'Its thread is still being started')
        if (row.state === 'deleting') throw goneError(row)
      }
      may()
      if (!name.trim()) throw new RpcError('invalid', 'A kept machine needs a name')
      return alone(id, async () => { may(); write(id, { thread: null, label: name.trim(), colour: reaching().colour(colours()), packed: null }) })
    },
    /**
     * Remove it, as the user asks: a job of the threads' half brings home what's there, then deletes it. `thread`: the one
     * the asker saw it belong to (null: none, a kept one).
     */
    async remove(id: string, thread: ThreadId | null): Promise<void> {
      return alone(id, async () => {
        const row = need(id)
        if (row.state === 'deleting') throw goneError(row)
        if (row.thread !== thread) throw new RpcError('stale', row.thread ? `${labelOf(row)} belongs to a thread now` : `${labelOf(row)} is kept now, and stays when its thread is archived`)
        if (row.reserved || (row.thread && isStart(row.thread))) throw new RpcError('busy', row.reserved ? 'Archiving…' : 'Its thread is still being started')
        use.archive!(ownedOf(row))
      })
    },
    async close() {
      clearInterval(checking)
      last = rows().map(entryOf)
      closed = true
      owners.close()
      for (const live of lives.values()) {
        clearTimeout(live.retry)
        clearTimeout(live.leaving)
        for (const tell of [...live.waiting]) tell()
        for (const { cut } of live.calls.values()) cut(new RpcError('closed', 'The daemon is stopping'))
      }
      // What's at a machine now is over as its owner and its link are; a git going on there isn't waited out.
      await Promise.all([...lives.values()].map(async (live) => { await unlink(live); await Promise.race([live.tail, delay(times.closing)]) }))
    },
  }
}

/** What changes nothing there: still answered while a machine is being archived. What a window shows (`client.view`) is told as it changes, once. */
const READS = new Set([
  'client.view',
  'action.list', 'action.log', 'agent.models', 'artifact.read', 'extension.inspect', 'file.find', 'file.locate', 'file.read', 'file.stat', 'file.watch', 'image.read',
  'pane.resume', 'profile.module', 'profile.ui', 'settings.watch', 'thread.activity', 'thread.archived', 'thread.history', 'thread.lastAnswer', 'thread.list', 'thread.read',
  'thread.watch', 'threads.watch', 'unwatch', 'value.watch',
])
