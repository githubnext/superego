// How near a machine is, in the two ways the window needs to know, and in no other:
//
// - readable: its threads can be read and written to. It's connected, or it sleeps (or wakes): this computer's daemon
//   then answers from its copies and holds what's written (protocol's away.ts). So is one of an extension's out of reach
//   that the daemon answers for so (`copied`). Lists, transcripts, models, sending.
// - live: it's there to do something now. Actions, panes, extensions' slots, a profile's UI, terminals, its settings.
//
// Every place that asks after a machine's `state` asks one of these. A thread can be out of reach by itself too: one
// shown from a copy, one still being made (`isStart`), one kept when its machine went (`isKept`). `isLive` takes the
// thread for that.
import { isAway, isShared, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'

type Stated = Pick<MachineEntry, 'state' | 'copied'>

/** Its threads can be read and written to: connected, asleep or waking, or out of reach and answered for here. */
export const isReadable = (machine: Stated | undefined) =>
  machine?.state === 'connected' || resting(machine) || machine?.copied === true

/** A thread can be started on it: it's up, or can be woken. One out of reach can't say it has. */
export const canStart = (machine: Stated | undefined) => machine?.state === 'connected' || resting(machine)

/** The thread is told by its own machine, not from a copy, and is a thread there: not a start, nor one kept here alone. */
export const atHand = (thread: Pick<ThreadInfo, 'id' | 'copy'>) => !thread.copy && !isAway(thread.id)

/** It can be asked to do something now: connected, and (given one) the thread is at hand there. */
export const isLive = (machine: Stated | undefined, thread?: Pick<ThreadInfo, 'id' | 'copy'>) =>
  machine?.state === 'connected' && (!thread || atHand(thread))

/** At rest, or on its way up. */
export const resting = (machine: Stated | undefined) => machine?.state === 'asleep' || machine?.state === 'waking'

/** It can be asked to do something, its machine woken for it first (`awake`, away.tsx): up, or a thread there that's shown from its copy meanwhile. */
export const isWakeable = (machine: Stated | undefined, thread: Pick<ThreadInfo, 'id' | 'copy'>) =>
  isLive(machine, thread) || (resting(machine) && !isAway(thread.id))

/**
 * The thread as it is with its machine up, where it can be woken: for what's offered now and waits for it (the pane
 * menu). Up already, its thread's copy is on its way out. Any other is itself.
 */
export const asAwake = (machine: Stated | undefined, thread: ThreadInfo): ThreadInfo => {
  if (!thread.copy || thread.copy.ended || isAway(thread.id) || !(resting(machine) || machine?.state === 'connected')) return thread
  const { copy: _, ...awake } = thread
  return awake
}

/** The machines any thread may start on or go to: not one that belongs to a thread. */
export const sharedOf = <M extends Pick<MachineEntry, 'thread'>>(machines: readonly M[]) => machines.filter(isShared)

/** What one is called in a sentence: "the VM", as its kind says; else its name. */
export const nounOf = (machine: Pick<MachineEntry, 'label' | 'kind' | 'thread'>) =>
  machine.kind && !isShared(machine) ? `the ${machine.kind.noun}` : machine.label

/** Machines named as they're shown: one that belongs to a thread goes by that thread's title, wherever it is (a start's is here). */
export function named(machines: readonly MachineEntry[], titleOf: (machine: string, thread: string) => string | undefined): MachineEntry[] {
  return machines.map((m) => {
    const title = m.thread === undefined ? undefined : titleOf(m.id, m.thread) ?? titleOf('local', m.thread)
    return title === undefined || title === m.label ? m : { ...m, label: title }
  })
}
