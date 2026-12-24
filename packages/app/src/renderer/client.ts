// The renderer's view of the daemons: typed calls per machine, and hooks that subscribe to live state and resubscribe
// whenever a machine reconnects.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { applyImmutable, type Op } from '@earendil-works/chord/delta'
import type { ConversationView } from '@earendil-works/pi-durable'
import { extensionVersion, offers, PROJECTS } from '@superegotools/protocol'
import type { Client, ClientInfo, Feature, Json, MethodName, Notifications, Params, Result, ThreadInfo, SettingsSnapshot } from '@superegotools/protocol'
import { isLive, isReadable } from './machine-state.ts'
import type { BridgeChannel, MachineEntry, MachineId, SuperegoBridge } from '../shared/bridge.ts'
import { useRegistry } from './registry.tsx'
import { APP } from '../shared/app-settings.ts'
import { clearProblem, reportProblem } from './machine-problems.ts'

declare global {
  interface Window { superego: SuperegoBridge }
}

export function machine(id: MachineId): Client {
  return {
    call: <M extends MethodName>(method: M, params: Params<M>) => window.superego.call(id, method, params) as Promise<Result<M>>,
    on: (event, listener) => window.superego.onEvent((e) => { if (e.machine === id && e.method === event) listener(e.params as never) }),
  }
}

/**
 * Whether a machine's daemon offers `feature`: a protocol feature added since its generation began (`FEATURES`),
 * `ext:<name>` for an extension set up there now and not switched off (a profile's from when the profile loads), or
 * `ext:<name>@<range>` for one at a version in a range (`ext:git@^1.2`; one that says no version counts as 0.0.0).
 * Kept current as the daemon says (`features.changed`); false until it has connected once.
 */
export const has = (machine: MachineEntry | undefined, feature: Feature | `ext:${string}`) => offers(machine, feature)

/** The version of a machine's `name` extension: `0.0.0` when it says none, undefined when it isn't there or is off. */
export const version = (machine: MachineEntry | undefined, name: string) => extensionVersion(machine, name)

/** The machines from the main process, live. The shell holds one subscription; extensions use `useMachines`. */
export function useMachineList(): MachineEntry[] {
  const [machines, setMachines] = useState<MachineEntry[]>([])
  useEffect(() => {
    let live = true
    void window.superego.machines().then((list) => { if (live) setMachines(list) })
    const off = window.superego.onEvent((event) => { if (event.method === '$machines') setMachines(event.params as MachineEntry[]) })
    return () => { live = false; off() }
  }, [])
  return machines
}

/**
 * A watch shared by everyone who wants it: one subscription per (machine, method, params), however many components
 * show it, held while any of them is mounted. It takes the snapshot, then folds notifications in; notifications that
 * arrive before the snapshot's response are folded in after it. Stale data stays while the machine is disconnected, and
 * it watches again when the machine is back, when the daemon stopped the watch itself (it cleared the thread), and
 * after a failed call: a while later, and sooner if something changes (a subscriber, the connection). A failed call is
 * said on the console, in its `state.error`, and on its machine's row in Settings until it next goes through.
 */
/** How long a watch whose call failed waits before trying again: at first, and at most (doubling in between). */
const RETRY_FIRST = 1_000
const RETRY_LAST = 30_000

/**
 * How a watch treats what it hears. `keep`: its last value outlives it (`KEPT` of them, the latest), and a watch of the
 * same thing made later starts from it, stale until its own answer comes: a page drawn again (a Settings tab gone back
 * to) shows what it had at once rather than nothing. `share`: each new value takes over the parts of the last that are
 * the same (`keepSame`), so what's drawn from those parts sees them unchanged. `answer`: its value from the watch
 * method's answer, for a method that answers other than `{ sub, value }` (`file.watch`'s `{ sub, content }`).
 */
export type WatchOptions = { keep?: boolean; share?: boolean; answer?: (result: any) => unknown }
/** How many ended watches' last values are kept (`WatchOptions.keep`). */
const KEPT = 64
const keptValues = new Map<string, unknown>()

export class SharedWatch<T> {
  /** The value and why the last call failed, replaced (not changed) as either changes. */
  state: WatchState<T> = NO_WATCH
  get value() { return this.state.value }
  readonly listeners = new Set<() => void>()
  /** Whether each of its users wants it running now (connected, say): it runs while any of them does. */
  readonly #wanted = new Map<object, boolean>()
  #stop: (() => void) | undefined
  #offMachines: (() => void) | undefined
  #offline = false
  /** Trying again after a failed call, and how long it waits next time. */
  #retry: ReturnType<typeof setTimeout> | undefined
  #retryIn = RETRY_FIRST
  #release: ReturnType<typeof setTimeout> | undefined
  #ended = false
  /** Its last failure is on its machine's row (`reportProblem`), to clear once it goes through or ends. */
  #reported = false
  readonly id: string
  readonly machineId: MachineId
  readonly method: string
  readonly params: unknown
  readonly fold: (value: T, method: string, params: any) => T
  readonly events: (keyof Notifications)[]
  readonly options: WatchOptions
  constructor(id: string, machineId: MachineId, method: string, params: unknown, fold: (value: T, method: string, params: any) => T, events: (keyof Notifications)[], options: WatchOptions = {}) {
    this.id = id; this.machineId = machineId; this.method = method; this.params = params; this.fold = fold; this.events = events; this.options = options
    if (options.keep && keptValues.has(id)) this.state = { value: keptValues.get(id) as T, kept: true }
    // Made while rendering: a render that never commits never subscribes, and leaves nothing behind.
    this.#release = setTimeout(() => { if (!this.listeners.size) this.#end() }, 1000)
  }

  subscribe = (listener: () => void) => {
    clearTimeout(this.#release)
    // Ended before it was subscribed (a render that took long to commit): it's the watch again, unless another is.
    if (this.#ended) {
      this.#ended = false
      if (!watches.has(this.id)) watches.set(this.id, this)
    }
    this.listeners.add(listener)
    // Follow the bridge directly: React can batch a drop and return, and a preload never drops demand.
    if (this.machineId !== APP) this.#offMachines ??= window.superego.onEvent((event) => {
      if (event.method !== '$machines') return
      const offline = !(event.params as MachineEntry[]).some((m) => m.id === this.machineId && isReadable(m))
      if (offline === this.#offline) return
      this.#offline = offline
      this.#update()
    })
    this.#run()
    return () => {
      this.listeners.delete(listener)
      // Let go a moment later: a component remounting (a key change, StrictMode) keeps the same subscription.
      if (!this.listeners.size) this.#release = setTimeout(() => { if (!this.listeners.size) this.#end() }, 1000)
    }
  }

  /** Whether `user` wants it running now. */
  want(user: object, wanted: boolean) {
    this.#wanted.set(user, wanted)
    this.#update()
  }

  /** `user` no longer has a say: it stops if nobody left wants it (after a moment, so a user changing its mind in one commit doesn't restart it). */
  unwant(user: object) {
    this.#wanted.delete(user)
    queueMicrotask(() => this.#update())
  }

  get #on() { return !this.#offline && [...this.#wanted.values()].some(Boolean) }

  #update() {
    if (this.#on) this.#run()
    else this.#stop?.()
  }

  /** A new value, sharing what's the same as the last with it (`share`). */
  #heard(next: T) {
    const value = this.options.share && this.value !== undefined ? keepSame(this.value, next) : next
    if (Object.is(value, this.state.value) && this.state.error === undefined && !this.state.kept) return
    this.#set({ value })
  }

  #set(state: WatchState<T>) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  #run() {
    if (this.#stop || !this.#on || !this.listeners.size) return
    clearTimeout(this.#retry)
    this.#retry = undefined
    const client = machine(this.machineId)
    // Asking (what's heard meanwhile kept, to fold in after the answer), then watching its subscription, until stopped.
    let run: { phase: 'asking'; early: { method: string; params: any }[] } | { phase: 'watching'; sub: string } | { phase: 'stopped' } = { phase: 'asking', early: [] }
    const offs = this.events.map((event) => client.on(event, (params: any) => {
      if (run.phase === 'asking') run.early.push({ method: event, params })
      else if (run.phase === 'watching' && params.sub === run.sub && this.value !== undefined) this.#heard(this.fold(this.value, event, params))
    }))
    // Ended by the daemon (it cleared the thread): watched again, even if it ends before its answer comes.
    offs.push(client.on('watch.end', (params) => {
      if (params.reason !== 'stopped') return
      if (run.phase === 'asking') { run.early.push({ method: 'watch.end', params }); return }
      if (run.phase !== 'watching' || params.sub !== run.sub) return
      stop()
      this.#run()
    }))
    const stop = () => {
      if (run.phase === 'stopped') return
      const was = run
      run = { phase: 'stopped' }
      if (this.#stop === stop) this.#stop = undefined
      for (const off of offs) off()
      if (was.phase === 'watching') void client.call('unwatch', { sub: was.sub }).catch(() => {})
      // A fast reconnect reuses this watch before release. Its last answer belongs to the stopped subscription.
      if (this.options.keep && this.value !== undefined && !this.state.kept) this.#set({ ...this.state, kept: true })
    }
    this.#stop = stop
    ;(client.call as (method: string, params: unknown) => Promise<{ sub: string; value?: T }>)(this.method, this.params).then((result) => {
      if (run.phase !== 'asking') { void client.call('unwatch', { sub: result.sub }).catch(() => {}); return }
      const { early } = run
      if (early.some((heard) => heard.method === 'watch.end' && heard.params.sub === result.sub)) {
        stop()
        this.#run()
        return
      }
      run = { phase: 'watching', sub: result.sub }
      this.#retryIn = RETRY_FIRST
      if (this.#reported) { this.#reported = false; clearProblem(this.machineId, this.#what) }
      let next = (this.options.answer ? this.options.answer(result) : result.value) as T
      for (const { method, params } of early) if (params.sub === result.sub) next = this.fold(next, method, params)
      this.#heard(next)
    }).catch((error: unknown) => {
      if (run.phase === 'stopped') return
      // Not watching: tried again a while later (or at the next change: a subscriber, the connection), however it
      // failed, rather than showing what it had for good. What it had stays meanwhile, with why.
      stop()
      // Said on the console, and (unless only the connection dropped: its machine's state says that) on the machine's
      // row in Settings until it next goes through or ends.
      if ((error as { kind?: string } | undefined)?.kind === 'disconnected') console.error(`${this.method} failed`, error)
      else { this.#reported = true; reportProblem(this.machineId, this.#what, error) }
      this.#set({ value: this.value, error: error instanceof Error ? error : new Error(String(error)), ...(this.state.kept ? { kept: true } : {}) })
      if (this.#ended) return
      this.#retry = setTimeout(() => { this.#retry = undefined; this.#run() }, this.#retryIn)
      this.#retryIn = Math.min(this.#retryIn * 2, RETRY_LAST)
    })
  }

  /** What it watches, as its machine's row says it failed: `Watching value.watch {"key":"x"}`. */
  get #what() {
    const params = stableStringify(this.params)
    return `Watching ${this.method}${params === '{}' ? '' : ` ${params}`}`
  }

  /** Ended now if nothing listens (the window it was for is gone), rather than a moment later. */
  endUnheard() { if (!this.listeners.size) this.#end() }

  #end() {
    // Once: its release timer, still due after the window ended it (`resetClient`), would keep its value again.
    if (this.#ended) return
    clearTimeout(this.#release)
    clearTimeout(this.#retry)
    this.#stop?.()
    this.#offMachines?.()
    this.#offMachines = undefined
    this.#offline = false
    this.#ended = true
    // Not watching any more, so not failing either.
    if (this.#reported) { this.#reported = false; clearProblem(this.machineId, this.#what) }
    if (this.options.keep && this.value !== undefined) {
      keptValues.delete(this.id)
      keptValues.set(this.id, this.value)
      for (const oldest of keptValues.keys()) { if (keptValues.size <= KEPT) break; keptValues.delete(oldest) }
    }
    // Only itself: a watch made since, for the same thing, stays.
    if (watches.get(this.id) === this) watches.delete(this.id)
  }
}

/**
 * A watch as a component has it: its value (undefined until the first answer), why the last call failed, if it did, and
 * `kept` while that value is from an earlier subscription (`WatchOptions.keep`), even on the same watch.
 */
export type WatchState<T> = { value: T | undefined; error?: Error; kept?: true }
const NO_WATCH: WatchState<never> = { value: undefined }

const watches = new Map<string, SharedWatch<any>>()
const watchKey = (machineId: MachineId, method: string, params: unknown) => `${machineId}\u0000${method}\u0000${stableStringify(params)}`

export function sharedWatch<T>(machineId: MachineId, method: string, params: unknown, fold: (value: T, method: string, params: any) => T, events: (keyof Notifications)[], options?: WatchOptions): SharedWatch<T> {
  const id = watchKey(machineId, method, params)
  let watch = watches.get(id) as SharedWatch<T> | undefined
  if (!watch) watches.set(id, watch = new SharedWatch(id, machineId, method, params, fold, events, options))
  return watch
}

/**
 * `next`, with every part of it that's the same as `last`'s (deeply equal JSON) being `last`'s own: unchanged parts
 * keep their identity, so what compares them (React.memo, an effect's dependencies) sees them unchanged. `last`
 * itself when nothing changed.
 */
export function keepSame<T>(last: T, next: T): T {
  if (Object.is(last, next)) return last
  if (!last || !next || typeof last !== 'object' || typeof next !== 'object' || Array.isArray(last) !== Array.isArray(next)) return next
  if (Array.isArray(next)) {
    const before = last as unknown[]
    const shared = next.map((item, i) => i < before.length ? keepSame(before[i], item) : item)
    return (shared.length === before.length && shared.every((item, i) => item === before[i]) ? last : shared) as T
  }
  const before = last as Record<string, unknown>
  const shared: Record<string, unknown> = {}
  let same = Object.keys(before).length === Object.keys(next).length
  for (const [key, value] of Object.entries(next)) {
    shared[key] = key in before ? keepSame(before[key], value) : value
    if (shared[key] !== before[key] || !(key in before)) same = false
  }
  return (same ? last : shared) as T
}

/**
 * Per-id structural sharing for an array of keyed items (such as `ThreadInfo[]`): each item is compared against the
 * previous item with the same `id` (regardless of reordering), keeping the previous object reference when deeply
 * equal. If the resulting array has identical item references in the exact same order, returns `last`.
 */
export function keepSameById<T extends { id: string }>(last: T[], next: T[]): T[] {
  if (last === next) return last
  const byId = new Map<string, T>()
  for (const item of last) byId.set(item.id, item)
  let same = last.length === next.length
  const shared = next.map((item, i) => {
    const prev = byId.get(item.id)
    const kept = prev !== undefined ? keepSame(prev, item) : item
    if (same && kept !== last[i]) same = false
    return kept
  })
  return same ? last : shared
}

/**
 * Watch `method` with `params` on a machine while `connected` (undefined params: nothing to watch), folding in its
 * notifications (`events`) with `fold`. Every component watching the same thing shares one subscription, which runs
 * while any of them has it connected.
 */
function useWatch<T>(
  machineId: MachineId, connected: boolean, method: string, params: object | undefined,
  fold: (value: T, method: string, params: any) => T,
  events: (keyof Notifications)[], options?: WatchOptions,
): T | undefined {
  return useWatchState(machineId, connected, method, params, fold, events, options).value
}

/** `useWatch`, with why its last call failed: for a component that says so rather than wait for good. */
export function useWatchState<T>(
  machineId: MachineId, connected: boolean, method: string, params: object | undefined,
  fold: (value: T, method: string, params: any) => T,
  events: (keyof Notifications)[], options?: WatchOptions,
): WatchState<T> {
  const watch = params === undefined ? undefined : sharedWatch(machineId, method, params, fold, events, options)
  const user = useRef({}).current
  useEffect(() => {
    if (!watch) return
    watch.want(user, connected)
    return () => watch.unwant(user)
  }, [watch, connected])
  // A server render (a test's) draws what it shows now, as the window would.
  const state = () => watch?.state ?? NO_WATCH
  return useSyncExternalStore(watch?.subscribe ?? noSubscription, state, state)
}
const noSubscription = () => () => {}

/** What a watch shows now, outside React, if anything is watching it (else undefined). */
export function watched<T>(machineId: MachineId, method: string, params: object): T | undefined {
  return watches.get(watchKey(machineId, method, params))?.value as T | undefined
}

const replace = <T,>(_value: T, _method: string, params: { value: T }) => params.value
const replaceById = <T extends { id: string }>(value: T[], _method: string, params: { value: T[] }) => keepSameById(value, params.value)

export const useThreads = (machineId: MachineId, connected: boolean) =>
  useWatch<ThreadInfo[]>(machineId, connected, 'threads.watch', {}, replaceById, ['threads.changed'])

/** The threads on `machineId` that no list shows (extensions' own, like the Superego agent's): for showing one that's selected. */
export const useHiddenThreads = (machineId: MachineId, connected: boolean) =>
  useWatch<ThreadInfo[]>(machineId, connected, 'threads.watch', { hidden: true }, replaceById, ['threads.changed'])

/**
 * The snoozed threads on `machineId` (`thread-snooze`), which its list leaves out: for the Snoozed list, and showing one
 * that's selected. Nothing is watched on a machine without them (undefined `params`).
 */
export const useSnoozedThreads = (machine: MachineEntry, connected: boolean) =>
  useWatch<ThreadInfo[]>(machine.id, connected, 'threads.watch', has(machine, 'thread-snooze') ? { snoozed: true } : undefined, replaceById, ['threads.changed'])

/**
 * A live value an extension's daemon half publishes (`superego.value`, `superego.scopedValue`), on a machine while it's
 * connected (none: nothing to watch): undefined until heard, null until the extension that publishes it is set up there (a profile's, before the
 * profile loads). Watched again (drawn again, the machine back), it shows the last value heard until the new one comes.
 * `scope`: only its part in that scope (a thread's, by its id), heard only as that part changes: a
 * scoped value's value there, a plain value's entry of that key.
 *
 *   const queue = useValue<Build[]>(machine, 'builds.queue', { scope: thread.id })
 */
export function useValue<T>(machine: MachineEntry | undefined, key: string, { scope }: { scope?: string } = {}): T | null | undefined {
  return useValueState<T>(machine, key, { scope }).value
}

/** A live value including watch failures and whether the answer came from an earlier subscription. */
export function useValueState<T>(machine: MachineEntry | undefined, key: string, { scope }: { scope?: string } = {}): WatchState<T | null> {
  const params = machine && (scope !== undefined ? { key, scope } : { key })
  return useWatchState<Json>(machine?.id ?? '', key === PROJECTS ? isReadable(machine) : isLive(machine), 'value.watch', params, foldValue(key), ['value.changed'], KEEP) as WatchState<T | null>
}
const foldValue = (key: string) => (value: Json, _method: string, params: Notifications['value.changed']) => params.key === key ? params.value : value

const KEEP: WatchOptions = { keep: true }

/**
 * `useValue`, but undefined until this watch's own answer: not the last value an earlier watch heard, which may be out
 * of date (for what mustn't show meanwhile what that value has since ruled out).
 */
export function useHeardValue<T>(machine: MachineEntry | undefined, key: string, { scope }: { scope?: string } = {}): T | null | undefined {
  const state = useValueState<T>(machine, key, { scope })
  return state.kept ? undefined : state.value
}

/** Wait for one of a machine's live values to be as `check` says, whatever's drawn meanwhile: what it is then. */
export function untilValue<T>(machineId: MachineId, key: string, check: (value: T | null) => boolean): Promise<T | null> {
  const watch = sharedWatch<T | null>(machineId, 'value.watch', { key }, foldValue(key) as never, ['value.changed'], KEEP)
  const holder = {}
  return new Promise((resolve) => {
    const look = () => {
      const { value, kept } = watch.state
      if (value === undefined || kept || !check(value)) return false
      off()
      watch.unwant(holder)
      resolve(value)
      return true
    }
    const off = watch.subscribe(() => { look() })
    if (!look()) watch.want(holder, true)
  })
}

/** Call any method on a machine, including an extension's own (`<extension>.<method>`). */
export const call = <R = unknown,>(machineId: MachineId, method: string, params: unknown = {}) => window.superego.call(machineId, method, params) as Promise<R>

/**
 * Open a channel of `kind` (an extension's `<name>.<kind>`) on a machine's daemon: a byte stream both ways, such as a
 * terminal's (see BridgeChannel). Refused where the bridge has none, and in a browser for another machine than the one
 * serving the page if that one is too old to carry it.
 */
export function channel(machineId: MachineId, kind: string, params: unknown = {}): Promise<BridgeChannel> {
  if (!window.superego.channel) return Promise.reject(new Error('This window can\'t open channels'))
  return window.superego.channel(machineId, kind, params)
}

/** A method's answer as a component has it: the last one, why the last call failed, and whether one is under way. */
export type MethodState<R> = {
  /** The last answer (kept while it's read again, and after a call that failed). */
  data: R | undefined
  /** Why the last call failed; cleared by the next answer. */
  error: Error | undefined
  /** A call is under way. */
  loading: boolean
  /** Call it again now (after a button changed what it reads, say). */
  refetch(): void
}

/** JSON with every object's keys in order: `{ a, b }` and `{ b, a }` ask the same thing. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : v)
}

/** A method's answer as the window keeps it, replaced (not changed) as it changes. */
type Answer = { data: unknown; has: boolean; error: Error | undefined; loading: boolean }
const NO_ANSWER: Answer = { data: undefined, has: false, error: undefined, loading: false }

/**
 * One (machine, method, params)'s answer, shared by every component and preload that asks it: the last answer, kept
 * after the call that asked it is over, and the call under way, which anyone asking meanwhile joins.
 */
export class CachedMethod {
  state: Answer = NO_ANSWER
  readonly listeners = new Set<() => void>()
  /** When the latest call started (`Date.now()`), for throttling; never: -Infinity. */
  startedAt = -Infinity
  #asked = 0
  #under: Promise<void> | undefined
  readonly key: string
  readonly machineId: MachineId
  readonly method: string
  readonly params: unknown
  readonly #cache: MethodCache
  constructor(cache: MethodCache, key: string, machineId: MachineId, method: string, params: unknown) {
    this.#cache = cache; this.key = key; this.machineId = machineId; this.method = method; this.params = params
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    this.#cache.touch(this)
    return () => { this.listeners.delete(listener) }
  }

  /** Answered, without error, less than `ms` ago (or being asked now): no need to ask again. */
  fresh(ms: number) {
    return this.state.loading || (this.state.has && !this.state.error && Date.now() - this.startedAt < ms)
  }

  /**
   * Call it: joins the call under way, unless `again` (something changed since that call started: its answer may be
   * out of date), when a new one starts and an answer to an older call is dropped. Never rejects: a failure is logged
   * and kept as the answer's `error`, beside the last data.
   */
  ask(again = false): Promise<void> {
    if (this.#under && !again) return this.#under
    const asked = ++this.#asked
    this.startedAt = Date.now()
    if (!this.state.loading) this.#set({ ...this.state, loading: true })
    const under: Promise<void> = (window.superego.call(this.machineId, this.method, this.params) as Promise<unknown>).then(
      (data) => { if (asked === this.#asked) this.#set({ data, has: true, error: undefined, loading: false }) },
      (failure: unknown) => {
        const error = failure instanceof Error ? failure : new Error(String(failure))
        console.error(`${this.method} failed`, error)
        if (asked === this.#asked) this.#set({ ...this.state, error, loading: false })
      },
    ).finally(() => { if (this.#under === under) this.#under = undefined })
    this.#under = under
    return under
  }

  #set(state: Answer) {
    this.state = state
    for (const listener of this.listeners) listener()
  }
}

/**
 * Methods' answers, the most recently asked `size` of them: an older one goes as a new one comes, unless a component
 * shows it or it's being asked.
 */
export class MethodCache {
  readonly #entries = new Map<string, CachedMethod>()
  readonly size: number
  constructor(size: number) { this.size = size }

  /** The answer to `method` with `params` on a machine: the kept one, or a new one, not asked yet. */
  get(machineId: MachineId, method: string, params: unknown): CachedMethod {
    const key = `${machineId}\u0000${method}\u0000${stableStringify(params)}`
    let entry = this.#entries.get(key)
    if (entry) this.touch(entry)
    else {
      this.#entries.set(key, entry = new CachedMethod(this, key, machineId, method, params))
      this.#trim(entry)
    }
    return entry
  }

  /** Whether it holds an answer for `key` (its machine, method and params, as `get` makes them). */
  has(machineId: MachineId, method: string, params: unknown) {
    return this.#entries.has(`${machineId}\u0000${method}\u0000${stableStringify(params)}`)
  }

  /** `entry` was used: the last to go. One dropped meanwhile comes back, unless another has taken its place. */
  touch(entry: CachedMethod) {
    const kept = this.#entries.get(entry.key)
    if (kept && kept !== entry) return
    this.#entries.delete(entry.key)
    this.#entries.set(entry.key, entry)
    this.#trim(entry)
  }

  clear() { this.#entries.clear() }

  /** Down to its size if it can be, `latest` (just used) kept. */
  #trim(latest: CachedMethod) {
    for (const [key, entry] of this.#entries) {
      if (this.#entries.size <= this.size) return
      if (entry !== latest && !entry.listeners.size && !entry.state.loading) this.#entries.delete(key)
    }
  }
}

/** The window's methods' answers: `useMethod`'s and `preloadMethod`'s. */
export const methodCache = new MethodCache(100)

/** How long after a call starts `useMethod` waits before calling again for `refresh`, by default. */
const THROTTLE = 1_000

/**
 * Call a method on a machine ahead of a component that will show it (its pane, hovered in a menu), so it opens with its
 * answer. A call under way, or an answer from the last second, is used as it is. Never rejects: a failure is logged
 * and shown by the component that asks it.
 */
export function preloadMethod(machineId: MachineId, method: string, params: object = {}): Promise<void> {
  const entry = methodCache.get(machineId, method, params)
  return entry.fresh(THROTTLE) ? Promise.resolve() : entry.ask()
}

/**
 * Call a method on a machine (an extension's own: `<extension>.<method>`) and keep its answer, for a component. Answers
 * are kept for the window (the last 100 asked), so a component shows the last one at once as it mounts, or as what it
 * asks changes, and calls again behind it (stale while revalidating); every component asking the same thing at once
 * shares one call. It calls as it mounts, again whenever the machine, the method or `params` (compared as JSON, keys in
 * any order) change, on `refetch()`, and as `refresh` changes, at most once every `throttleMs` (1000 by default: a
 * working thread's `activeAt` ticks far faster) and always after the last change. An answer to a call made before the
 * latest is dropped. A failed call keeps the last answer, with `error`. Asking something new it has no answer for yet,
 * it keeps showing the last thing's until the answer comes. `enabled: false` (the machine not connected, the extension
 * not there: `has(machine, 'ext:x@^1')`) calls nothing and keeps what it had; once it's true again, it calls.
 *
 *   const { data, error, loading } = useMethod<{ text: string }>(machine.id, 'notes.read', { id: thread.id },
 *     { enabled: has(machine, 'ext:notes@^1'), refresh: thread.activeAt })
 */
export function useMethod<R = unknown>(
  machineId: MachineId, method: string, params: object = {},
  { enabled = true, refresh, throttleMs = THROTTLE }: { enabled?: boolean; refresh?: unknown; throttleMs?: number } = {},
): MethodState<R> {
  const entry = methodCache.get(machineId, method, params)
  const answer = useSyncExternalStore(entry.subscribe, () => entry.state)
  // What it showed last: shown while something new it asks has no answer yet.
  const shown = useRef<unknown>(undefined)
  useEffect(() => { if (answer.has) shown.current = answer.data })
  const [asked, setAsked] = useState(0)
  // Why it calls: what changed since the last time it looked.
  const was = useRef<{ entry?: CachedMethod; enabled?: boolean; refresh?: unknown; asked?: number }>({})
  useEffect(() => {
    const before = was.current
    was.current = { entry, enabled, refresh, asked }
    if (!enabled) return
    // Mounted, asking something else, or enabled again: what's kept shows, and it's asked again unless just answered.
    if (before.entry !== entry || !before.enabled) { if (!entry.fresh(throttleMs)) void entry.ask(); return }
    if (before.asked !== asked) { void entry.ask(true); return }
    if (Object.is(before.refresh, refresh)) return
    // Moved on: called again once the last call is `throttleMs` old, for the latest change only.
    const wait = entry.startedAt + throttleMs - Date.now()
    if (wait <= 0) { void entry.ask(true); return }
    const timer = setTimeout(() => void entry.ask(true), wait)
    return () => clearTimeout(timer)
  }, [entry, enabled, refresh, asked])
  const refetch = useMemo(() => () => setAsked((n) => n + 1), [])
  return { data: (answer.has ? answer.data : shown.current) as R | undefined, error: answer.error, loading: answer.loading, refetch }
}

const foldThread = (value: ConversationView, method: string, params: Notifications['watch.ops']) =>
  method === 'watch.ops' ? applyImmutable(value, params.ops as Op[]) : value
const THREAD_EVENTS: (keyof Notifications)[] = ['watch.ops']

export const useThreadView = (machineId: MachineId, connected: boolean, id: string | undefined) =>
  useWatch<ConversationView>(machineId, connected, 'thread.watch', id === undefined ? undefined : { thread: id }, foldThread, THREAD_EVENTS)

/** A thread's transcript, watched (and the watch kept) while it's held; let go, it ends as any watch nobody uses does. */
function holdThread(machineId: MachineId, thread: string): () => void {
  const watch = sharedWatch<ConversationView>(machineId, 'thread.watch', { thread }, foldThread, THREAD_EVENTS)
  const holder = {}
  const off = watch.subscribe(() => {})
  watch.want(holder, true)
  let held = true
  return () => {
    if (!held) return
    held = false
    watch.unwant(holder)
    off()
  }
}

/** How many threads shown lately keep their transcripts watched, so going back to one draws it at once. */
export const RECENT_THREADS = 8

type Kept = { machineId: MachineId; thread: string; hidden: boolean; release(): void }
/** The threads shown lately, the latest last, by machine and id. */
const recent = new Map<string, Kept>()
const threadKey = (machineId: MachineId, thread: string) => `${machineId}\u0000${thread}`
let following: (() => void) | undefined

/**
 * A thread shown (its transcript drawn): its watch is kept on after it's put away, as one of the last `RECENT_THREADS`
 * shown, the oldest let go as another comes. One whose machine disconnects, or that leaves its machine's list
 * (archived, deleted), is let go then.
 */
export function keepThreadWarm(machineId: MachineId, thread: Pick<ThreadInfo, 'id' | 'hidden' | 'archived'>) {
  if (thread.archived) return forgetThread(machineId, thread.id)
  const key = threadKey(machineId, thread.id)
  const kept = recent.get(key)
  if (kept) { recent.delete(key); recent.set(key, kept) }
  else recent.set(key, { machineId, thread: thread.id, hidden: Boolean(thread.hidden), release: holdThread(machineId, thread.id) })
  for (const [oldest, { release }] of recent) {
    if (recent.size <= RECENT_THREADS) break
    recent.delete(oldest)
    release()
  }
  follow()
}

/** Let a recent thread's watch go now (archived, say). */
export function forgetThread(machineId: MachineId, thread: string) {
  const key = threadKey(machineId, thread)
  recent.get(key)?.release()
  recent.delete(key)
}

/** The threads whose watches are kept, oldest first (`machine\0thread`). */
export const warmThreads = () => [...recent.keys()]

/**
 * The window going (a test's window unmounted): every thread kept or preloaded let go, and every answer kept dropped,
 * as a real window's go with its page.
 */
export function resetClient() {
  for (const { release } of recent.values()) release()
  recent.clear()
  for (const release of [...preloads]) release()
  following?.()
  following = undefined
  methodCache.clear()
  // Watches nothing listens to any more: the next window hears each value afresh, not this one's last.
  for (const watch of [...watches.values()]) watch.endUnheard()
  keptValues.clear()
}

/** While any thread is kept: let go those of a machine that disconnects, and those that leave their machine's list. */
function follow() {
  if (following) return
  following = window.superego.onEvent((event) => {
    if (event.method === '$machines') {
      const on = new Set((event.params as MachineEntry[]).filter(isReadable).map((m) => m.id))
      for (const kept of [...recent.values()]) if (!on.has(kept.machineId)) forgetThread(kept.machineId, kept.thread)
    } else if (event.method === 'threads.changed') {
      // After the lists' own watches have folded it in.
      queueMicrotask(() => {
        for (const kept of [...recent.values()]) {
          if (kept.machineId !== event.machine) continue
          const list = watched<ThreadInfo[]>(kept.machineId, 'threads.watch', kept.hidden ? { hidden: true } : {})
          if (list && !list.some((t) => t.id === kept.thread)) forgetThread(kept.machineId, kept.thread)
        }
      })
    }
  })
}

/** How many threads pointed at are watched ahead at once: another pointed at lets the first of them go. */
const PRELOADS = 2
const preloads: (() => void)[] = []

/**
 * A thread pointed at (its row in the sidebar), about to be shown: its transcript watched ahead, until the returned
 * function lets it go. At most `PRELOADS` at once, the oldest let go for a new one.
 */
export function preloadThread(machineId: MachineId, thread: string): () => void {
  const release = holdThread(machineId, thread)
  const done = () => {
    const at = preloads.indexOf(done)
    if (at >= 0) preloads.splice(at, 1)
    release()
  }
  preloads.push(done)
  while (preloads.length > PRELOADS) preloads[0]!()
  return done
}

/** How long something pointed at waits before it's preloaded, and how long it's kept after the pointer leaves. */
const DWELL = 100
const LINGER = 5_000

/**
 * Preload something as the pointer rests on it (its row): `preload` is called once the pointer has stayed `DWELL` ms,
 * and what it returns (a release) a while after the pointer leaves, or as the component goes. Undefined: nothing to
 * preload (its machine not connected, say). Spread what it returns on the element.
 */
export function useHoverPreload(preload: (() => (() => void) | void) | undefined) {
  const latest = useRef(preload)
  latest.current = preload
  const timers = useRef<{ dwell?: ReturnType<typeof setTimeout>; linger?: ReturnType<typeof setTimeout>; release?: (() => void) | undefined; held: boolean }>({ held: false })
  const letGo = () => {
    const t = timers.current
    clearTimeout(t.dwell); clearTimeout(t.linger)
    t.release?.()
    timers.current = { held: false }
  }
  useEffect(() => letGo, [])
  return useMemo(() => ({
    onPointerEnter() {
      const t = timers.current
      clearTimeout(t.linger)
      if (t.held || !latest.current) return
      clearTimeout(t.dwell)
      t.dwell = setTimeout(() => {
        t.held = true
        t.release = latest.current?.() ?? undefined
      }, DWELL)
    },
    onPointerLeave() {
      const t = timers.current
      clearTimeout(t.dwell)
      if (t.held) t.linger = setTimeout(letGo, LINGER)
    },
  }), [])
}

/**
 * A file on a machine as it changes on disk (`file.watch`), whoever changes it: its content (null: gone), and `editor`,
 * the subscription to save through (`file.saveEditor`) when the daemon lets this window edit it as its editor.
 */
export type WatchedFile = { content: string | null; editor?: string }
export const useFileWatch = (machineId: MachineId, connected: boolean, thread: string, path: string) =>
  useWatchState<WatchedFile>(machineId, connected, 'file.watch', { thread, path }, foldFile, ['file.changed'], FILE)
const foldFile = (value: WatchedFile, _method: string, params: Notifications['file.changed']) => ({ ...value, content: params.content })
const FILE: WatchOptions = { answer: (result: { sub: string; content: string | null; editor?: boolean }) => ({ content: result.content, ...(result.editor ? { editor: result.sub } : {}) }) }

/** Who is using a machine now: its daemon's clients, and why asking failed. */
export const useClients = (machineId: MachineId, connected: boolean) =>
  useWatchState<ClientInfo[]>(machineId, connected, 'clients.watch', {}, replace, ['clients.changed'])

/**
 * A machine's settings (or the app's: `APP`), while `connected`: kept as they were while it isn't, and shown at once
 * when drawn again (the last snapshot heard, until the new one comes). A new snapshot keeps the sections and settings
 * that didn't change as they were (`keepSame`), so only what changed draws again.
 */
export const useSettings = (machineId: MachineId, connected: boolean) =>
  useWatch<SettingsSnapshot>(machineId, connected, 'settings.watch', {}, replace, ['settings.changed'], SETTINGS)
const SETTINGS: WatchOptions = { keep: true, share: true }

/**
 * One of the app's settings (those UI halves declare with `superego.appSettings`, or the core's), and a way to change it.
 * Undefined until the app's settings have loaded.
 */
export function useAppSetting<T extends Json>(key: string): [T | undefined, (value: T) => Promise<unknown>] {
  const snapshot = useSettings(APP, true)
  const dispatch = useRegistry().router.dispatch
  return [snapshot?.values[key] as T | undefined, (value: T) => dispatch('app.settings.set', { key, value }, { machine: APP })]
}
