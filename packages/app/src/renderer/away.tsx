// What this computer's daemon says of threads that aren't at hand (protocol's away.ts), as the window reads it: the jobs
// the user follows (a start, an archive, a deletion) and the messages held for a thread, each by where the thread is
// (`placeKey`); and what the user does about them. All of it is asked of `local`, whichever machine the thread is on.
import { useCallback, useEffect, useState } from 'react'
import { HELD, JOBS, placeKey, type Feature, type HeldMessage, type Job, type Json, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { doingOf, isCancelled, type Doing } from './away-threads.ts'
import type { Dispatch } from './actions.tsx'
import { has, untilValue, useValue } from './client.ts'
import { errorWords } from './each-thread.ts'
import type { ThreadDraft } from './history.ts'
import { useRegistry } from './registry.tsx'
import { sayFailure } from './sidebar/state.ts'
import { draftOf, takeStartBack } from './start-back.ts'
import { useMachinesIfAny, useSelection } from './state.tsx'

/** What a daemon that has it announces: owned machines, copies and held messages (`away`), places and jobs (`places`), starts asked once (`start-once`). */
export const hasAway = (machine: MachineEntry | undefined, feature: 'away' | 'places' | 'start-once') => has(machine, feature as Feature)

/** This computer (in a browser, the one serving the page), when its daemon has `feature`. */
export function useHome(feature: 'away' | 'places') {
  const home = useMachinesIfAny().find((m) => m.id === 'local')
  return hasAway(home, feature) ? home : undefined
}

const NO_JOBS: Record<string, Job> = {}
/** Every job there is now, by its thread's place. */
export const useJobs = (): Record<string, Job> => useValue<Record<string, Job>>(useHome('places'), JOBS) ?? NO_JOBS
/** A thread's job, if it has one. */
export const useJob = (machine: string, thread: string): Job | undefined => useJobs()[placeKey({ machine, thread })]

/** Every thread's held messages, by its place. */
const NO_HELD: Record<string, HeldMessage[]> = {}
const useHeldAll = () => useValue<Record<string, HeldMessage[]>>(useHome('away'), HELD) ?? NO_HELD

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

const NONE_HELD: HeldMessage[] = []
/** What's held here for a thread, oldest first. */
export const useHeldMessages = (machine: string, thread: string): readonly HeldMessage[] =>
  useValue<HeldMessage[]>(useHome('away'), HELD, { scope: placeKey({ machine, thread }) }) ?? NONE_HELD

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
 * (start-back.ts). What couldn't be brought back is said, and the start stays to try again.
 */
export function useStartsGivenUp(open: (draft: ThreadDraft) => void) {
  const dispatch = useRegistry().router.dispatch
  const { selection, thread } = useSelection()
  const jobs = useValue<Record<string, Job>>(useHome('places'), JOBS)
  const held = useValue<Record<string, HeldMessage[]>>(useHome('away'), HELD)
  const key = selection && placeKey(selection)
  const up = Boolean(thread && key && jobs && held && isCancelled(thread, jobs[key]))
  useEffect(() => {
    if (!up || !thread || !key) return
    const draft = draftOf(thread)
    takeStartBack(thread, held?.[key] ?? [], dispatch)
      .catch((error: unknown) => sayFailure('Threads', `Couldn’t take back all of ${thread.title}`, error))
      .finally(() => open(draft))
  }, [up, key])
}
