// Another thread's asks, for a pane or a view (`useThreadAsks`): what that thread waits on the user for, as its
// transcript shows it (every extension's `asks`, oldest first), to show and answer elsewhere (a lead's board answering
// its lanes' questions). Each thread asked about gets a board of its own here, its extensions' hooks drawn once for it
// window-wide (`WatchedAsks`, in the shell) while anything asks, and let go of once nothing does.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Ask } from './extension-api.ts'
import { AskBoard, AskHosts } from './asks.tsx'
import { useHidden, useMachines, useThreads } from './state.tsx'

type Watched = { machine: string; thread: string; board: AskBoard; users: number }

/** The threads asked about, by `machine\nthread`; those with no users yet were only drawn, not mounted. */
const watched = new Map<string, Watched>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version++; for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/**
 * What thread `thread` on `machine` waits on the user for now: every extension's asks (`Ask`: the agent's questions
 * and forms, permissions asked for), oldest first, as its transcript shows them; none while it waits on nothing.
 * Answer one with its own `pick(index)` or `reply.send(text)`, which reject with why they couldn't (yours to say).
 */
export function useThreadAsks(machine: MachineEntry, thread: string): readonly Ask[] {
  const key = `${machine.id}\n${thread}`
  const board = useMemo(() => {
    const found = watched.get(key)
    if (found) return found.board
    const made = { machine: machine.id, thread, board: new AskBoard(), users: 0 }
    watched.set(key, made)
    return made.board
  }, [key])
  useEffect(() => {
    // Let go of meanwhile (the last other user gone between this drawing and now): held again, with this board.
    let entry = watched.get(key)
    if (entry?.board !== board) watched.set(key, entry = { machine: machine.id, thread, board, users: 0 })
    entry.users++
    if (entry.users === 1) changed()
    return () => {
      entry.users--
      if (entry.users > 0 || watched.get(key) !== entry) return
      watched.delete(key)
      changed()
    }
  }, [key, board])
  useSyncExternalStore(board.subscribe, () => board.version, () => board.version)
  return board.list
}

/** The hooks of every thread asked about (`useThreadAsks`), each drawn once, window-wide. */
export function WatchedAsks() {
  useSyncExternalStore(subscribe, () => version, () => version)
  return <>{[...watched.entries()].filter(([, entry]) => entry.users > 0).map(([key, entry]) => <WatchedThread key={key} entry={entry} />)}</>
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
