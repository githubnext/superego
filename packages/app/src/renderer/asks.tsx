// Extensions' asks (`superego.asks`): what each waits on the user for in a thread, its face as blocks. Gathered per
// thread on a board (`AskBoard`), each extension's hook drawn once for it (`AskHosts`). A thread draws its own
// (`WaitingAsks`, through its board of them, waiting.tsx); any thread's (`useThreadAsks`: a lead's board) is watched
// window-wide (`WatchedAsks`, in the shell).
import { memo, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Ask } from './extension-api.ts'
import type { Waiting, WaitingBoard } from './waiting.tsx'
import { Contained } from './contained.tsx'
import { drawnIn, useRegistry, useRegistryVersion, type Owned, type Owner, type Registry, styleScope } from './registry.tsx'
import { useHidden, useMachines, useThreads } from './state.tsx'

/**
 * (API ^5.87) An ask as another thread's watcher has it (`useThreadAsks`): where it's from, the thread's machine (its id
 * in the window), the thread and the extension whose it is.
 */
export type ThreadAsk = Ask & { machine: string; thread: string; extension: string }

/** An ask as a board holds it: whose, and the host (an extension's hook for the thread) it came from. */
type Held = Ask & { owner: Owner; host: string }

// ── The board: what a thread's extensions ask now ─────────────────────────────────────────────────────────────────
export class AskBoard {
  private hosts = new Map<string, Held[]>()
  private listeners = new Set<() => void>()
  private sorted: Held[] = []
  version = 0

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

  /** What one extension's hook says now (none: it asks nothing). A key it gives twice is said, and the second left out. */
  publish(host: string, owner: Owner, asks: readonly Ask[] | undefined) {
    if (asks?.length) {
      const seen = new Set<string>()
      const kept = asks.filter((ask) => {
        if (!seen.has(ask.key)) return seen.add(ask.key)
        console.error(`Extension ${owner.extension}: two asks with the key "${ask.key}"; the second isn't shown`)
        return false
      })
      this.hosts.set(host, kept.map((ask) => ({ ...ask, owner, host })))
    } else if (!this.hosts.delete(host)) return
    // Oldest first; made at once, as each extension lists them.
    this.sorted = [...this.hosts.values()].flat().map((ask, order) => ({ ask, order })).sort((a, b) => a.ask.at - b.ask.at || a.order - b.order).map(({ ask }) => ask)
    this.version++
    for (const listener of this.listeners) listener()
  }

  /** Every ask, oldest first. */
  get list(): readonly Held[] { return this.sorted }
}

// ── Each extension's hook, drawn once for the thread ─────────────────────────────────────────────────────────────
type Entry = Registry['asks'][number]
const hostKeys = new WeakMap<object, string>()
let nextHost = 0
const hostKey = (entry: Entry) => {
  let key = hostKeys.get(entry)
  if (!key) hostKeys.set(entry, key = `${entry.owner.profile ?? ''}/${entry.owner.extension}/${++nextHost}`)
  return key
}

/** Every extension's `asks` hook for the thread, telling `board` what each says as it's drawn. */
export const AskHosts = memo(function AskHosts({ board, machine, thread }: { board: AskBoard; machine: MachineEntry; thread: ThreadInfo }) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  return (
    <>
      {drawnIn(registry.asks, { machine: machine.id, thread }).map((entry) => (
        <Contained key={hostKey(entry)} name={entry.owner.extension} scope={styleScope(entry.owner)}>
          <AskHost board={board} entry={entry} machine={machine} thread={thread} />
        </Contained>
      ))}
    </>
  )
})

function AskHost({ board, entry, machine, thread }: { board: AskBoard; entry: Owned<Entry>; machine: MachineEntry; thread: ThreadInfo }) {
  const asks = entry.use({ machine, thread })
  // Told each time it's drawn: what it says may hold new callbacks, whatever its words.
  useEffect(() => { board.publish(hostKey(entry), entry.owner, asks) })
  useEffect(() => () => board.publish(hostKey(entry), entry.owner, undefined), [board, entry])
  return null
}

// ── In its own thread ─────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The thread's asks, put on its board of them (`WaitingBoard`) to be drawn and answered, each extension's apart. One
 * without a reply holds the composer still, but says to answer it above.
 */
export function WaitingAsks({ board, waiting, machine, thread }: { board: AskBoard; waiting: WaitingBoard; machine: MachineEntry; thread: ThreadInfo }) {
  useSyncExternalStore(board.subscribe, () => board.version, () => board.version)
  const published = useRef(new Set<string>())
  useEffect(() => {
    const byHost = new Map<string, { owner: Owner; list: Waiting[] }>()
    for (const held of board.list) {
      const group = byHost.get(held.host) ?? { owner: held.owner, list: [] }
      byHost.set(held.host, group)
      group.list.push(asWaiting(held, machine, thread))
    }
    for (const host of published.current) if (!byHost.has(host)) waiting.publish(host, OWNERLESS, undefined)
    for (const [host, { owner, list }] of byHost) waiting.publish(host, owner, list)
    published.current = new Set(byHost.keys())
  }, [board.version, machine, thread, waiting])
  useEffect(() => () => { for (const host of published.current) waiting.publish(host, OWNERLESS, undefined) }, [waiting])
  return null
}
const OWNERLESS: Owner = { extension: '', optional: true }

/** An ask as its thread draws and answers it: its title the question, its face under it, its kind and actions about it. */
function asWaiting(ask: Held, machine: MachineEntry, thread: ThreadInfo): Waiting {
  return {
    // Its title as written (a command, a path), not Markdown.
    id: ask.key, at: ask.at, line: ask.title, ...(ask.title ? { question: <span className="superego-selectable">{ask.title}</span> } : {}),
    ...(ask.aside ? { aside: true } : {}),
    ...(ask.options ? { options: ask.options } : {}),
    ...(ask.safe !== undefined ? { safe: ask.safe } : {}),
    ...(ask.pick ? { pick: ask.pick } : {}),
    ...(ask.reply ? { reply: ask.reply } : {}),
    shown: {
      draft: `${thread.id}/${ask.owner.extension}/${ask.key}`, kind: ask.kind, ...(ask.tone ? { tone: ask.tone } : {}), face: ask.face,
      ...(ask.form ? { form: ask.form } : {}), actions: ask.actions ?? [], extension: ask.owner.extension, machine, thread,
    },
  }
}

// ── Any thread's: watched window-wide ────────────────────────────────────────────────────────────────────────────
type Watched = { machine: string; thread: string; board: AskBoard; users: number; stop: () => void }

/** The threads whose asks are wanted, by `machine\nthread`: each held while anything mounted wants it. */
const watched = new Map<string, Watched>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version++; for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** Hold the thread `key` (`machine\nthread`) watched while mounted. */
function useWatching(key: string) {
  useEffect(() => {
    let entry = watched.get(key)
    if (!entry) {
      const [machine, thread] = key.split('\n') as [string, string]
      const board = new AskBoard()
      watched.set(key, entry = { machine, thread, board, users: 0, stop: board.subscribe(changed) })
    }
    entry.users++
    changed()
    const held = entry
    return () => {
      held.users--
      // Let go of once nothing's taken it again: a key changing and back keeps it.
      queueMicrotask(() => {
        if (held.users > 0 || watched.get(key) !== held) return
        held.stop()
        watched.delete(key)
        changed()
      })
    }
  }, [key])
}

/**
 * (API ^5.87) What thread `thread` on machine `machine` (its id) waits on the user for, shown or not: every extension's
 * asks there, oldest first. Answer one with its own `pick`, `reply.send` or `form.send` (saying `from` where), which
 * reject with why they couldn't (yours to say).
 */
export function useThreadAsks(machine: string, thread: string): readonly ThreadAsk[] {
  const key = `${machine}\n${thread}`
  useWatching(key)
  const now = useSyncExternalStore(subscribe, () => version, () => version)
  return useMemo(() => (watched.get(key)?.board.list ?? []).map(({ owner, host: _host, ...ask }) => ({ ...ask, machine, thread, extension: owner.extension })), [now, key])
}

/** The hooks of every thread watched (`useThreadAsks`), each drawn once. */
export function WatchedAsks() {
  useSyncExternalStore(subscribe, () => version, () => version)
  return <>{[...watched.entries()].map(([key, entry]) => <WatchedThread key={key} entry={entry} />)}</>
}

/** One thread's hooks, once its machine and the thread are known to the window. */
function WatchedThread({ entry }: { entry: Watched }) {
  const machine = useMachines().find((m) => m.id === entry.machine)
  const listed = useThreads(entry.machine)
  const hidden = useHidden(entry.machine)
  const thread = listed?.find((t) => t.id === entry.thread) ?? hidden?.find((t) => t.id === entry.thread)
  if (!machine || !thread) return null
  return <AskHosts board={entry.board} machine={machine} thread={thread} />
}
