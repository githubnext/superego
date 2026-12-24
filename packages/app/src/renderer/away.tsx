// What this computer's daemon says of threads that aren't at hand (protocol's away.ts), as the window reads it: the jobs
// the user follows (a start, an archive, a deletion) and the messages held for a thread, each by where the thread is
// (`placeKey`); and what the user does about them. All of it is asked of `local`, whichever machine the thread is on.
import { useCallback, useEffect, useState } from 'react'
import { HELD, JOBS, placeKey, type HeldMessage, type Job, type Json, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { doingOf, isCancelled, type Doing } from './away-threads.ts'
import type { Dispatch } from './actions.tsx'
import { resting } from './machine-state.ts'
import { has, untilValue, useValue } from './client.ts'
import { errorWords } from './each-thread.ts'
import type { ThreadDraft } from './history.ts'
import { useRegistry } from './registry.tsx'
import { sayFailure } from './sidebar/state.ts'
import { draftOf, takeStartBack } from './start-back.ts'
import { takeUp } from './taking.ts'
import { useMachinesIfAny, useSelection } from './state.tsx'

/** This computer (in a browser, the one serving the page), when its daemon has it (`away`). */
export function useHome() {
  const home = useMachinesIfAny().find((m) => m.id === 'local')
  return has(home, 'away') ? home : undefined
}

const NO_JOBS: Record<string, Job> = {}
/** Every job there is now, by its thread's place. */
export const useJobs = (): Record<string, Job> => useValue<Record<string, Job>>(useHome(), JOBS) ?? NO_JOBS
/** A thread's job, if it has one. */
export const useJob = (machine: string, thread: string): Job | undefined => useJobs()[placeKey({ machine, thread })]

/** Every thread's held messages, by its place. */
const NO_HELD: Record<string, HeldMessage[]> = {}
const useHeldAll = () => useValue<Record<string, HeldMessage[]>>(useHome(), HELD) ?? NO_HELD

/** What's being done about a thread, in a word (`doingOf`). */
export function useDoing(machine: MachineEntry | undefined, thread: ThreadInfo): Doing | undefined {
  const job = useJob(machine?.id ?? '', thread.id)
  const held = useHeldAll()
  return doingOf(machine, thread, job, Boolean(machine && held[placeKey({ machine: machine.id, thread: thread.id })]?.length))
}

/** The job a machine is being put away by: its thread's archive, or a kept one's deletion (under no thread). */
export function useMachineJob(machine: string): { key: string; job: Job } | undefined {
  const found = Object.entries(useJobs()).find(([key, job]) => key.startsWith(`${machine}/`) && job.what !== 'start')
  return found && { key: found[0], job: found[1] }
}

/**
 * Writing on a machine that couldn't be put away is going on with it: Keep working, and wait until it takes work again.
 * Rejects with why it doesn't. One that offers no such way is left as it is, to refuse for itself.
 */
export async function keepWorking(dispatch: Dispatch, { key, job }: { key: string; job: Job }) {
  const keep = job.choices?.find((c) => c.cancel)
  if (job.state !== 'failed' || !keep) return
  await dispatch('job.answer', { job: job.id, token: job.token, choice: keep.id }, { machine: 'local', source: 'composer' })
  const now = (await untilValue<Record<string, Job>>('local', JOBS, (jobs) => {
    const is = jobs?.[key]
    return !is || (is.token !== job.token && is.state !== 'running')
  }))?.[key]
  if (now) throw new Error(now.detail ? `${now.title}: ${now.detail}` : now.title)
}

/**
 * What the user asks of a thread that only its machine can do (start it over, compact it, hand it off): one at rest is
 * woken first, as by writing there. Resolves once it's up; rejects with why it can't be.
 */
export async function awake(dispatch: Dispatch, machine: Pick<MachineEntry, 'id' | 'state'> | undefined, source: string) {
  if (machine && resting(machine)) await dispatch('machine.wake', { id: machine.id }, { machine: 'local', source })
}

const NONE_HELD: HeldMessage[] = []
/** What's held here for a thread, oldest first. */
export const useHeldMessages = (machine: string, thread: string): readonly HeldMessage[] =>
  useValue<HeldMessage[]>(useHome(), HELD, { scope: placeKey({ machine, thread }) }) ?? NONE_HELD

/** Wake a machine as the user asks to; `failure`, why it couldn't be (its entry's `sleep.problem` says it too, once tried). */
export function useWake(machine: Pick<MachineEntry, 'id'>) {
  const dispatch = useRegistry().router.dispatch
  const [failure, setFailure] = useState<string>()
  const wake = useCallback(() => {
    setFailure(undefined)
    dispatch('machine.wake', { id: machine.id } satisfies Record<string, Json>, { machine: 'local', source: 'wake' }).catch((error: unknown) => {
      console.error(`Waking ${machine.id} failed`, error)
      setFailure(errorWords(error))
    })
  }, [dispatch, machine.id])
  return { wake, failure }
}

/**
 * A start the user gave up, shown: the draft it was made of again, in its place, with its messages in the box
 * (start-back.ts). What couldn't be brought back is said, and the start stays to try again; as it does while what was
 * made for it can't be deleted.
 */
export function useStartsGivenUp(open: (draft: ThreadDraft) => void) {
  const dispatch = useRegistry().router.dispatch
  const { selection, thread } = useSelection()
  const jobs = useValue<Record<string, Job>>(useHome(), JOBS)
  const held = useValue<Record<string, HeldMessage[]>>(useHome(), HELD)
  const key = selection && placeKey(selection)
  const up = Boolean(thread && key && jobs && held && isCancelled(thread, jobs[key]))
  // What a window that's gone was taking back, first.
  const home = useHome() !== undefined
  useEffect(() => { if (home) takeUp(dispatch).catch((error: unknown) => sayFailure('Threads', 'Couldn’t take back all of what was being taken back', error)) }, [home])
  useEffect(() => {
    if (!up || !thread || !key) return
    const draft = draftOf(thread)
    const messages = held?.[key] ?? []
    // Listed still for what was made for it, its messages taken back already: it says what's left, in its place.
    const only = jobs?.[key] !== undefined && !messages.length
    takeStartBack(thread, messages, dispatch)
      .catch((error: unknown) => sayFailure('Threads', `Couldn’t take back all of ${thread.title}`, error))
      .finally(() => { if (!only) open(draft) })
  }, [up, key])
}
