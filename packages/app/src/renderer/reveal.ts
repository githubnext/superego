// Showing a thread at a place in it: a tool call (`thread.select`'s `call`) or a question it asks (`ask`). The window
// selects the thread; its body, once it has it, opens the run the call is folded in, loads earlier messages until it
// finds it, scrolls it into view and lights it (thread-body.tsx). One at a time: a later one takes over.
import { createContext, useSyncExternalStore } from 'react'

/** Where in a thread: a tool call by its id, or an ask (a question it waits on the user for) by its id. */
export type RevealTarget = { call: string } | { ask: string }

type Pending = { machine: string; thread: string; target: RevealTarget; done(): void; fail(error: Error): void }

/** How long a thread has to show the place before it's given up on, said as a failure. */
const GIVE_UP_MS = 15_000

let pending: Pending | undefined
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

/**
 * Ask the thread's body to show `target` once it's drawn: settles once it's in view, or rejects saying why it can't
 * (not in the thread, or not drawn in time). A later one takes over: this one then settles as done.
 */
export function reveal(machine: string, thread: string, target: RevealTarget): Promise<void> {
  pending?.done()
  return new Promise<void>((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer)
      if (pending === me) { pending = undefined; changed() }
    }
    const me: Pending = {
      machine, thread, target,
      done: () => { settle(); resolve() },
      fail: (error) => { settle(); reject(error) },
    }
    const timer = setTimeout(() => me.fail(new Error("The thread didn't show it in time")), GIVE_UP_MS)
    pending = me
    changed()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The place asked to be shown in this thread, if any: its body shows it and calls `done` (or `fail`). */
export function useReveal(machine: string, thread: string): Pending | undefined {
  const now = useSyncExternalStore(subscribe, () => pending)
  return now && now.machine === machine && now.thread === thread ? now : undefined
}

/** The call a transcript is asked to show: the run it's folded in opens, and it's marked (`data-call`) to scroll to. */
export const RevealCall = createContext<string | undefined>(undefined)
