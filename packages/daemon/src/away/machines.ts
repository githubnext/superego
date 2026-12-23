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
//   deleting  its owner is asked to delete it until it's certain it's gone
import { randomUUID } from 'node:crypto'
import { isStart, PROJECTS, RpcError, type Caller, type Json, type MachineEntry, type MachineKind, type ModelCatalog, type ThreadEnded, type ThreadId, type ThreadInfo } from '@superegotools/protocol'
import type { MachineDraft, OwnLink, OwnReach, OwnRoute } from '../relay.ts'
import { allThreads, isBusy, type Ask, type CopyStore } from './copies.ts'
import type { MachineOwner, MachineStands, Slept } from './extension.ts'
import type { AtMachine, Machines, Owned, Store } from './parts.ts'

type State = 'up' | 'settling' | 'pausing' | 'asleep' | 'waking' | 'deleting'
type Row = {
  id: string; owner: string; label: string; kind: string; target: string; command: string | null; via: string | null
  colour: number | null; daemon: string | null; thread: string | null; reserved: string | null
  state: State; since: number; wanted: number; problem: string | null; stopping: string | null
  facts: string | null; catalog: string | null; projects: string | null
}

/** How long each thing may take, in ms, and the waits before a failed one is tried again (the last repeated). */
export const TIMES = {
  /** An owner's `look`. */
  look: 10_000,
  /** Before a machine whose owner couldn't say how it stands is asked about again. */
  gate: [5_000, 30_000, 120_000] as readonly number[],
  /** A link to one just started. */
  link: 180_000,
  /** The calls under way as it settles. */
  settle: 30_000,
  /** The copies of its threads. */
  copy: 60_000,
  /** What's under way with it, as the daemon stops. */
  closing: 2_000,
  /** Before one that wouldn't stop, or be deleted, is asked to again. */
  again: [60_000, 300_000, 900_000] as readonly number[],
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const kindOf = (error: unknown) => error instanceof RpcError ? error.kind : 'error'
/** An extension's name as a sentence starts with it: "Cloud machines". */
const said = (extension: string) => extension.charAt(0).toUpperCase() + extension.slice(1).replace(/-/g, ' ')
const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.() })
const within = <T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(late()), ms) })]).finally(() => clearTimeout(timer))
}

/** What `ask` rejects with when nobody answers for a machine now: what was asked for stands, and is asked again once someone does. */
const UNOWNED = 'unowned'

/** How the machines of each extension are run, as it says (`machines.own`), while it's set up. */
export function createOwners() {
  const owners = new Map<string, { owner: MachineOwner; gone: Promise<never>; leave(error: Error): void }>()
  const listeners = new Set<(extension: string) => void>()
  const off = (extension: string) => new RpcError(UNOWNED, `${said(extension)} isn't on`)
  let closed = false
  return {
    set(extension: string, owner: MachineOwner): () => void {
      if (owners.has(extension)) throw new Error(`Extension ${extension} already says how its machines are run`)
      let leave!: (error: Error) => void
      const gone = new Promise<never>((_, reject) => { leave = reject })
      gone.catch(() => {})
      const entry = { owner, gone, leave }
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
     * what it throws itself is `owner`, whatever it calls it: that a machine is gone is only ever `look`'s to say.
     */
    async ask<T>(extension: string, question: (owner: MachineOwner) => Promise<T> | T): Promise<T> {
      const entry = closed ? undefined : owners.get(extension)
      if (!entry) throw off(extension)
      const answer = (async () => question(entry.owner))().catch((error: unknown) => { throw new RpcError('owner', reason(error), error instanceof RpcError && error.hint ? { hint: error.hint } : {}) })
      return Promise.race([answer, entry.gone])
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
  /** Archive the thread a machine belongs to, and the machine with it. */
  archive?(machine: Owned): Promise<void>
}

/** A machine, as this process has it. */
type Live = {
  id: string
  /** The last of its worker's queue; whether one is at it. */
  tail: Promise<void>
  busy: boolean
  link?: OwnLink
  /** Which link's notifications are heard: one let go says nothing more. */
  token?: object
  follow?: ReturnType<CopyStore['follow']>
  /** The calls under way on its link, each with how to give up on it. */
  calls: Map<object, { over: Promise<unknown>; cut(error: Error): void }>
  /** Told as its link changes. */
  waiting: Set<() => void>
  waking?: Promise<void>
  /** Trying to stop, or delete, it again. */
  retry?: ReturnType<typeof setTimeout>
  tries: number
  /** What went wrong that it's up in spite of. */
  problem?: string
}

export type OwnedMachines = ReturnType<typeof createMachines>

export function createMachines({ store, copies, queue, reach, owners, use = {}, times: given = {} }: {
  store: Store
  copies: CopyStore
  queue: Pick<Machines, 'moveQueue' | 'held' | 'giveBack'>
  /** Unset, this daemon reaches no other machine: none can be owned. */
  reach: OwnReach | undefined
  owners: Owners
  use?: MachineUse
  times?: Partial<typeof TIMES>
}) {
  const times = { ...TIMES, ...given }
  const lives = new Map<string, Live>()
  const listeners = new Set<(machine: string, method: string, params: unknown) => void>()
  const emit = (machine: string, method: string, params: unknown) => { for (const listener of listeners) listener(machine, method, params) }
  let closed = false

  const rows = () => store.all<Row>('SELECT * FROM machines ORDER BY rowid')
  const rowOf = (id: string) => store.all<Row>('SELECT * FROM machines WHERE id = ?', id)[0]
  const need = (id: string) => {
    const row = rowOf(id)
    if (!row) throw new RpcError('not_found', `No machine ${id} here`)
    return row
  }
  const write = (id: string, patch: Partial<Row>) => {
    const keys = Object.keys(patch) as (keyof Row)[]
    store.run(`UPDATE machines SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`, ...keys.map((key) => patch[key] ?? null), id)
    changed()
  }
  /** The list changed: how a machine stands, or which there are. */
  const changed = () => emit('$machines', '$machines', null)
  const liveOf = (id: string): Live => {
    let live = lives.get(id)
    if (!live) lives.set(id, live = { id, tail: Promise.resolve(), busy: false, calls: new Map(), waiting: new Set(), tries: 0 })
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
    const problem = row.stopping ?? row.problem
    const asked = Boolean(row.wanted) && owners.has(row.owner)
    const base = {
      ...facts, id: row.id, label: labelOf(row), owner: row.owner, kind: JSON.parse(row.kind) as MachineKind,
      ...(row.thread ? { thread: row.thread } : row.colour ? { colour: row.colour } : {}),
      remote: { route: reach?.route(routeOf(row)) ?? row.target, enabled: true, ssh: false },
    }
    if (row.state === 'deleting') return { ...base, state: 'disconnected', errorKind: 'deleting', error: row.stopping ?? `The ${nounOf(row)} is being deleted` }
    if (row.state === 'up') {
      const problems = [...(facts.problems ?? []), ...(live?.problem ? [live.problem] : [])]
      return { ...base, state: link?.state ?? (reach ? 'connecting' : 'disconnected'), ...(link?.error ? { error: link.error } : {}), ...(link?.errorKind ? { errorKind: link.errorKind } : {}), ...(problems.length ? { problems } : {}) }
    }
    const unowned = row.wanted && !owners.has(row.owner) ? `${said(row.owner)} isn't on, so the ${nounOf(row)} can't be woken` : undefined
    return {
      ...base, state: row.state === 'waking' && !unowned || asked ? 'waking' : 'asleep',
      sleep: { since: row.since, ...(row.state === 'pausing' ? { pausing: true as const } : {}), ...(problem ?? unowned ? { problem: problem ?? unowned! } : {}) },
    }
  }
  const factsOf = ({ machine, features, extensions, version, keepsRunning, problems }: MachineEntry): Partial<MachineEntry> =>
    JSON.parse(JSON.stringify({ machine, features, extensions, version, keepsRunning, problems })) as Partial<MachineEntry>

  // ── Its link ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** How it stands at its provider, asked now. */
  const look = (row: Row): Promise<MachineStands> => within(owners.ask(row.owner, (owner) => owner.look(row.id)), times.look,
    () => new RpcError('timeout', `${said(row.owner)} didn't say how the ${nounOf(row)} stands in ${times.look / 1000}s`))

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
    if (closed || !reach || !row || live.link) return
    const token = live.token = {}
    const link = reach.link({
      id: row.id, label: labelOf(row), route: routeOf(row), ...(row.daemon ? { daemon: row.daemon } : {}),
      gate: () => gate(row.id), gateRetry: times.gate,
      onEvent: (method, params) => { if (live.token === token) heard(live, method, params) },
    })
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
    if (live.busy || closed || rowOf(live.id)?.state !== 'up' || (kind !== 'asleep' && kind !== 'gone')) return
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
      write(live.id, { facts: JSON.stringify(factsOf(entry)), daemon: entry.machine!.id })
      follow(live)
    } else live.follow?.stop()
    emit(live.id, method, { ...entry, state: entryOf(need(live.id)).state })
    for (const tell of [...live.waiting]) tell()
    tend(live)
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
    const following = live.follow = copies.follow(live.id, ask(live), { changed, failed(error) {
      failed('threads')(error)
      // While it's linked to, tried again: without it, its copies are only brought up to date as it sleeps.
      setTimeout(() => { if (live.follow === following && !closed && stateOf(live) === 'connected') follow(live) }, times.gate[0]).unref?.()
    } })
    void readFacts(live).catch(failed('models and projects'))
  }
  async function readFacts(live: Live) {
    const [catalog, projects] = await Promise.all([
      ask(live)('agent.models', {}),
      (ask(live)('value.watch', { key: PROJECTS }) as Promise<{ sub: string; value: Json }>).then(({ sub, value }) => { void ask(live)('unwatch', { sub }).catch(() => {}); return value }),
    ])
    if (rowOf(live.id)) write(live.id, { catalog: JSON.stringify(catalog), projects: JSON.stringify(projects) })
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
    const done = live.tail.then(async () => {
      const row = rowOf(id)
      if (closed) throw new RpcError(UNOWNED, 'The daemon is stopping')
      if (!row) throw new RpcError('gone', `Machine ${id} is gone`)
      live.busy = true
      try { return await work(at(live)) } finally {
        live.busy = false
        // What it left up is linked to, whatever it did with the link meanwhile.
        const left = closed ? undefined : rowOf(id)
        if (left?.state === 'up') { open(live); tend(live) }
        else if (!left && !closed) forget(live)
      }
    })
    live.tail = done.then(() => {}, () => {})
    return done
  }

  const at = (live: Live): AtMachine => ({
    up: () => raise(live),
    look: () => look(need(live.id)),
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
  })

  /** Every change between it and its copies: what was watched there ends, and is asked for again where it's answered now. */
  const turned = (live: Live) => emit(live.id, '$away', null)

  /** Up and linked to: started if it's asleep, or turns out to be. */
  async function raise(live: Live): Promise<void> {
    const row = need(live.id)
    if (row.state === 'deleting') throw goneError(row)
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

  /** Start it and link to it. One that can't be is stopped again, and says why. `failed`: told so before it is. */
  async function start(live: Live, failed: (error: unknown) => void = () => {}): Promise<void> {
    const { owner, id } = need(live.id)
    clearTimeout(live.retry)
    write(id, { state: 'waking', wanted: 1, problem: null, stopping: null })
    try {
      await owners.ask(owner, (how) => how.start(id))
      open(live)
      live.link?.nudge()
      await linked(live, times.link)
      delete live.problem
      await owners.ask(owner, (how) => how.started?.(id)).catch((error: unknown) => {
        if (kindOf(error) === UNOWNED) throw error
        console.error(`Machine ${id}, once started:`, error)
        live.problem = `It's up, but what's done as it wakes failed: ${reason(error)}`
      })
      write(id, { state: 'up', wanted: 0 })
      turned(live)
    } catch (error) {
      // Nobody to go on with: taken up from `waking` once there is.
      if (kindOf(error) === UNOWNED) { await unlink(live); throw error }
      if (kindOf(error) === 'gone') { await vanish(live); throw error }
      console.error(`Machine ${id} couldn't be woken:`, error)
      write(id, { wanted: 0, problem: `The ${nounOf(need(id))} couldn't be woken: ${reason(error)}` })
      failed(error)
      await rest(live)
      throw error
    }
  }

  /** Let its link go, then have it stopped. `unlinked`: told once nothing links to it. */
  async function rest(live: Live, unlinked: () => void = () => {}) {
    write(live.id, { state: 'pausing', since: Date.now(), stopping: null })
    await unlink(live)
    unlinked()
    live.tries = 0
    await stop(live)
  }

  /** Have its owner do what ends with the machine stopped, or deleted; until it's done, tried again by itself. */
  async function untilDone(live: Live, what: 'stop' | 'delete', problem: (why: string) => string, done: () => void | Promise<void>) {
    const { owner, id } = need(live.id)
    clearTimeout(live.retry)
    try { await owners.ask(owner, (how) => how[what](id)) } catch (error) {
      // Asked again once there's someone to ask.
      if (kindOf(error) === UNOWNED) return
      console.error(`Machine ${id} (${what}):`, error)
      write(id, { stopping: problem(reason(error)) })
      live.retry = setTimeout(() => { if (!closed && rowOf(id)) void resume(live) }, times.again[Math.min(live.tries++, times.again.length - 1)])
      live.retry.unref?.()
      return
    }
    live.tries = 0
    await done()
  }
  const stop = (live: Live) => untilDone(live, 'stop', (why) => `Still running, and may cost: ${why}`, () => write(live.id, { state: 'asleep', stopping: null }))
  const erase = (live: Live) => untilDone(live, 'delete', (why) => `The ${nounOf(need(live.id))} isn't deleted yet: ${why}`, () => {
    store.transaction(() => {
      copies.drop(live.id)
      store.run('DELETE FROM held WHERE machine = ?', live.id)
      store.run('DELETE FROM machines WHERE id = ?', live.id)
    })
    changed()
  })

  /** It stopped by itself: asleep from now. What its threads did since they were last copied isn't here. */
  async function doze(live: Live) {
    if (rowOf(live.id)?.state !== 'up' || stateOf(live) === 'connected') return
    live.follow?.stop('It stopped before its newest messages were copied here')
    await unlink(live)
    write(live.id, { state: 'asleep', since: Date.now(), problem: null, stopping: null })
    turned(live)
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
      const threads = store.all<{ thread: string }>('SELECT DISTINCT thread FROM held WHERE machine = ?', live.id)
      copies.keep(live.id, ended)
      for (const { thread } of threads) {
        const to = copies.keptOf(live.id, thread)
        if (to) queue.giveBack({ machine: live.id, thread }, to, `The ${noun} is gone`)
      }
      store.run('DELETE FROM machines WHERE id = ?', live.id)
    })
    turned(live)
    changed()
  }

  /** A machine off the list: nothing of it goes on here. */
  function forget(live: Live) {
    clearTimeout(live.retry)
    lives.delete(live.id)
    void unlink(live)
    changed()
  }

  /** Take up what its row says was under way: as the daemon starts, as its owner comes back, as a wait to try again ends. */
  async function resume(live: Live) {
    const row = rowOf(live.id)
    if (!row) return
    const again = (work: () => Promise<void>) => exclusive(live.id, work).catch((error: unknown) => {
      if (kindOf(error) !== UNOWNED && kindOf(error) !== 'gone') console.error(`Machine ${live.id}:`, error)
    })
    if (row.state === 'up') { open(live); live.link?.nudge(); return }
    if (!owners.has(row.owner)) return
    if (row.state === 'deleting') return again(async () => { if (rowOf(live.id)?.state === 'deleting') await erase(live) })
    if (row.wanted || row.state === 'waking') return void wake(live.id).catch(() => { /* Said on its row. */ })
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
    if (row.state === 'up' && stateOf(live) === 'connected' && !live.busy) return Promise.resolve()
    if (row.state !== 'up') write(id, { wanted: 1 })
    if (row.state !== 'up' && !owners.has(row.owner)) return Promise.reject(new RpcError(UNOWNED, `${said(row.owner)} isn't on, so the ${nounOf(row)} can't be woken`))
    const waking = live.waking = new Promise<void>((resolve, reject) => {
      const end = (settle: () => void) => { if (live.waking === waking) delete live.waking; settle() }
      exclusive(id, async () => {
        const now = need(id)
        if (now.state === 'up' || now.state === 'deleting') await raise(live)
        // Told as it fails: that it's then stopped again is no part of the answer.
        else await start(live, (error) => end(() => reject(error)))
      }).then(() => end(resolve), (error) => end(() => reject(error)))
    })
    waking.catch(() => {})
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
      exclusive(id, async () => {
        const row = need(id)
        const behind = () => ({ behind: copies.threads(id).flatMap(({ id: thread, copy }) => copy?.behind ? [{ thread, why: copy.behind }] : []) })
        if (row.state === 'asleep' || row.state === 'pausing') return resolve(behind())
        const stays = use.stays?.(ownedOf(row))
        if (stays) throw new RpcError('busy', stays)
        // Out of reach now, its threads can't be looked at: it may be at work.
        if (stateOf(live) !== 'connected') throw new RpcError('disconnected', `${labelOf(row)} is not connected, so its threads can't be copied here`)
        write(id, { state: 'settling', since: Date.now() })
        turned(live)
        try {
          await settled(live)
          const threads = await allThreads(ask(live))
          const working = threads.filter(isBusy)
          if (working.length) throw new RpcError('busy', working.length === 1 ? `“${working[0]!.title}” is ${working[0]!.status.state === 'blocked' ? 'waiting on the user' : 'working'} there` : `${working.length} threads are working there, or waiting on the user`)
          live.follow?.stop()
          await copyBefore(live, threads)
          if (rowOf(id)!.wanted) throw new RpcError('busy', 'It was written to as it went to sleep')
        } catch (error) {
          write(id, { state: 'up', wanted: 0 })
          turned(live)
          if (stateOf(live) === 'connected') follow(live)
          throw error
        }
        await rest(live, () => resolve(behind()))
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
    const done = await Promise.race([Promise.all([copies.pullAll(live.id, threads, ask(live)), readFacts(live).catch((error: unknown) => console.error(`Copying machine ${live.id}'s models and projects:`, error))]), delay(times.copy).then(() => late)])
    if (done === late) copies.late(live.id, threads, `Copying it here took longer than ${Math.round(times.copy / 1000)}s`)
  }

  /** Start it and stop it again, linked to by nothing. A wake asked for meanwhile goes on from there. */
  function refresh(extension: string, id: string): Promise<void> {
    its(extension, id)
    return exclusive(id, async () => {
      const live = liveOf(id)
      const row = need(id)
      // Up: it's used already.
      if (row.state !== 'asleep' || row.wanted) return
      write(id, { state: 'pausing' })
      const failed = await owners.ask(row.owner, (how) => how.start(id)).then(() => undefined, (error: unknown) => ({ error }))
      if (need(id).wanted) return
      if (failed && kindOf(failed.error) === UNOWNED) throw failed.error
      await stop(live)
      if (failed) throw failed.error
    })
  }

  // ── What's asked of it ────────────────────────────────────────────────────────────────────────────────────────

  async function callAs(live: Live, method: string, params: unknown, caller: Caller = {}) {
    if (!caller.from && !caller.extension) return ask(live)(method, params)
    return ask(live)('relay.as', { caller, method, params })
  }

  /** A call over its link, for anyone here: `asleep` when it isn't up, refused what writes while it's being archived. */
  async function call(id: string, method: string, params: unknown): Promise<unknown> {
    const row = need(id)
    const live = liveOf(id)
    if (row.state === 'deleting') throw goneError(row)
    if (row.state !== 'up') throw new RpcError('asleep', `${labelOf(row)} is asleep`, { hint: 'Ask the user to wake it.' })
    const meant = method === 'relay.as' ? (params as { method?: string }).method ?? '' : method
    if (row.reserved && !READS.has(meant)) throw new RpcError('busy', 'Archiving…')
    const key = {}
    let cut!: (error: Error) => void
    const given = new Promise<never>((_, reject) => { cut = reject })
    const over = ask(live)(method, params)
    live.calls.set(key, { over, cut })
    try { return await Promise.race([over, given]) } finally { live.calls.delete(key) }
  }

  const change: Machines['change'] = (id, patch) => {
    if (patch === 'removed') {
      store.run('DELETE FROM machines WHERE id = ?', id)
      const live = lives.get(id)
      // Once the transaction it's in is over, if it went through; its worker sees to it when it's at it.
      if (live) queueMicrotask(() => { if (!live.busy && !rowOf(id)) forget(live) })
      changed()
      return
    }
    write(id, patch)
  }

  const kept = () => rows().filter((row) => !row.thread).map((row) => row.colour ?? undefined)

  function insert(row: Pick<Row, 'id' | 'owner' | 'label' | 'kind' | 'target'> & Partial<Row>) {
    store.run('INSERT INTO machines (id, owner, label, kind, target, command, via, colour, daemon, thread, state, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.owner, row.label, row.kind, row.target, row.command ?? null, row.via ?? null, row.colour ?? null, row.daemon ?? null, row.thread ?? null, 'up', Date.now())
    changed()
  }
  const reaching = () => {
    if (!reach) throw new RpcError('invalid', "This daemon reaches no other machines: the app keeps them, and this one wasn't given them")
    return reach
  }
  /** It's this daemon's alone from now: whatever `machines.json` says of it is taken out. */
  const take = (id: string) => reaching().take(id, (error) => console.error(`Taking machine ${id} out of machines.json:`, error))

  const machines: Machines = {
    get: (id) => { const row = rowOf(id); return row && ownedOf(row) },
    entry: (id) => { const row = rowOf(id); return row && entryOf(row) },
    exclusive, change, ...queue,
  }

  // As it starts: whatever `machines.json` says of a machine that's owned is out of it before anything links to it.
  for (const { id, state } of rows()) {
    if (reach) take(id)
    // Nothing was asked of its owner yet: it's as it was.
    if (state === 'settling') write(id, { state: 'up' })
  }
  owners.onChange((extension) => {
    for (const row of rows()) if (row.owner === extension && owners.has(extension)) void resume(liveOf(row.id))
    changed()
  })

  return {
    ...machines,
    wake, sleep, refresh, call,
    /** Link to those that are up. */
    begin() { for (const row of rows()) if (row.state === 'up') open(liveOf(row.id)) },
    has: (id: string) => rowOf(id) !== undefined,
    entries: () => rows().map(entryOf),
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
      void exclusive(id, async () => { if (rowOf(id)?.state === 'up') await unlink(liveOf(id)) }).catch((error: unknown) => console.error(`Machine ${id}:`, error))
    },
    /** git's way there, while it's up and linked to, with the machine to itself. */
    async git<T>(id: string, work: () => Promise<T>): Promise<T> {
      return exclusive(id, async () => {
        const row = need(id)
        if (row.state !== 'up') throw new RpcError('asleep', `${labelOf(row)} is asleep`, { hint: 'Ask the user to wake it.' })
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
      const id = randomUUID()
      insert({
        id, owner: extension, label: label?.trim() || where || via!, kind: JSON.stringify(kind), target: where, command: command?.trim() || null, via: via ?? null,
        ...(thread ? { thread } : { colour: at.colour(kept()) }),
      })
      open(liveOf(id))
      return entryOf(need(id))
    },
    /**
     * Take over a machine this extension added to `machines.json` before it owned any: that line and no other (its id, and
     * the target the extension wrote down), under its id. Its row is in before its line goes.
     */
    claim(extension: string, { id, target }: { id: string; target: string }, kind: MachineKind) {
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
      insert({ id, owner: extension, kind: JSON.stringify(kind), ...line, colour: line.colour ?? reaching().colour(kept()) })
      // The link made from the file goes first: it's one machine, linked to once.
      take(id)
      open(liveOf(id))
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
      return exclusive(id, async () => { may(); write(id, { thread: null, label: name.trim(), colour: reaching().colour(kept()) }) })
    },
    /** Delete it, as the user asks: one that belongs to a thread goes with that, archived. */
    async remove(id: string): Promise<void> {
      const row = need(id)
      if (row.thread) {
        if (!use.archive) throw new RpcError('not_built', "Archiving a machine's thread: this Superego can't yet")
        return use.archive(ownedOf(row))
      }
      await exclusive(id, async () => {
        const live = liveOf(id)
        // Written first: from here it's never linked to again, whatever happens.
        write(id, { state: 'deleting', wanted: 0, stopping: null })
        turned(live)
        await unlink(live)
        live.tries = 0
        await erase(live)
      })
      const left = rowOf(id)?.stopping
      if (left) throw new RpcError('undecided', `${left}. It's tried again until it is.`)
    },
    async close() {
      closed = true
      owners.close()
      for (const live of lives.values()) {
        clearTimeout(live.retry)
        for (const tell of [...live.waiting]) tell()
        for (const { cut } of live.calls.values()) cut(new RpcError('closed', 'The daemon is stopping'))
      }
      // What's at a machine now is over as its owner and its link are; a git going on there isn't waited out.
      await Promise.all([...lives.values()].map(async (live) => { await unlink(live); await Promise.race([live.tail, delay(times.closing)]) }))
    },
  }
}

/** What reads only: still answered while a machine is being archived. */
const READS = new Set([
  'action.list', 'action.log', 'agent.models', 'artifact.read', 'extension.inspect', 'file.find', 'file.locate', 'file.read', 'file.stat', 'file.watch', 'image.read',
  'pane.resume', 'profile.module', 'profile.ui', 'settings.watch', 'thread.activity', 'thread.archived', 'thread.history', 'thread.lastAnswer', 'thread.list', 'thread.read',
  'thread.watch', 'threads.watch', 'unwatch', 'value.watch',
])
