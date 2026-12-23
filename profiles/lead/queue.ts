// Queue admission for Lead's tick: reconciling in-flight launches whose confirmation was interrupted, dropping starts
// for machines no longer reached, and dispatching pending queued starts as each machine's slots free up.
import { randomUUID } from 'node:crypto'
import type { DaemonApi, MachineEntry, ThreadInfo } from 'superego'
import { laneMachine, resting } from './remote.ts'
import { externalAgent } from './slots.ts'
import { marker, retire, type Launching, type Queued, type Start } from './delivery.ts'

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export type QueueState = {
  queue?: Queued[]
}

export type QueueDeps<S extends QueueState> = {
  superego: DaemonApi
  state: { get(leadId: string): Promise<S | undefined> }
  live(id: string): Promise<ThreadInfo | undefined>
  linkOf(machine: string): MachineEntry | undefined
  post(leadId: string, words: string, options?: { mark?: (s: S) => S }): Promise<void>
  busyOf(leadId: string): Promise<number>
  prepareLane(leadThread: ThreadInfo, args: Start): Promise<() => Promise<ThreadInfo>>
  withSlots<T>(leadId: string, work: () => Promise<T>): Promise<T>
  slots: {
    laneCapOf(lead: ThreadInfo): number
    externalSlotBusy(leadId: string, at: number): Promise<boolean>
  }
  delivery: {
    findLaunch(leadId: string, request: Launching, link: MachineEntry | undefined): Promise<ThreadInfo | undefined>
    register(leadId: string, request: Launching, lane: ThreadInfo, label: string | undefined, fromQueue: boolean): Promise<unknown>
    uncertain(leadId: string, request: Launching, reason: string): Promise<string>
    dispatch(leadId: string, request: Launching, start: (id: string) => Promise<ThreadInfo>, label: string | undefined): Promise<
      | { status: 'started'; lane: ThreadInfo }
      | { status: 'refused'; problem: string }
      | { status: 'uncertain'; problem: string }
    >
  }
  remotes: {
    allowedOn(): string | null
    remoteBusy(leadId: string, link: MachineEntry): Promise<number>
    prepareRemote(
      leadThread: ThreadInfo,
      args: Start,
      link: MachineEntry & { machine: { id: string } },
      mark: (id: string) => string,
    ): Promise<{ start: (id: string) => Promise<ThreadInfo>; project: string; base: string }>
  }
}

export function createQueueAdmitter<S extends QueueState>({
  superego, state, live, linkOf, post, busyOf, prepareLane, withSlots, slots, delivery, remotes,
}: QueueDeps<S>) {
  /** Reconcile starts already marked launching; returns how many slots per machine remain reserved by uncertain ones. */
  async function reconcileLaunching(leadId: string, queue: readonly Queued[], problems: Record<string, string>) {
    const reserved = new Map<string, number>()
    for (const request of queue.filter((q): q is Launching => Boolean(q.launching))) {
      const where = request.args.machine ?? ''
      const link = where ? linkOf(where) : undefined
      let reason = 'no matching lane yet'
      try {
        if (where && link?.state !== 'connected') reason = resting(link) ? `${link!.label} is asleep` : `${where} is unreachable`
        else {
          const lane = await delivery.findLaunch(leadId, request, link)
          if (lane) {
            await delivery.register(leadId, request, lane, link?.label, true)
            continue
          }
        }
      } catch (error) { reason = message(error) }
      reserved.set(where, (reserved.get(where) ?? 0) + 1)
      problems[request.id] = await delivery.uncertain(leadId, request, reason)
    }
    return reserved
  }

  /**
   * Admit queued starts as slots free up: each machine's own (the cap is each machine's).
   * For an external-agent Lead, the parent itself holds the single execution slot while working, so queued local
   * lanes wait until the parent ends its turn and releases the slot.
   */
  return async function admitQueue(leadThread: ThreadInfo, at: number, isPaused: boolean, problems: Record<string, string>) {
    await withSlots(leadThread.id, async () => {
      const latestLead = externalAgent(leadThread) ? (await live(leadThread.id)) ?? leadThread : leadThread
      const most = slots.laneCapOf(latestLead)
      const free = new Map<string, number>()
      const queue = (await state.get(leadThread.id))?.queue ?? []
      const reserved = await reconcileLaunching(leadThread.id, queue, problems)
      if (isPaused) return

      for (const next of queue) {
        if (next.launching) continue
        const where = next.args.machine ?? ''
        const link = where ? linkOf(where) : undefined
        if (where && link?.state !== 'connected') {
          // Away for now: it waits for its machine. One no longer reached never starts.
          if (link && resting(link)) problems[next.id] = `It waits: ${link.label} is asleep, and starts it once you wake it`
          if (link || reserved.has(where)) continue
          await post(leadThread.id, `Dropped the queued "${next.args.title ?? next.id}": its machine (${where}) is no longer reached.`,
            { mark: (s) => ({ ...s, queue: (s.queue ?? []).filter((q) => q.id !== next.id) }) })
          continue
        }
        if (!free.has(where)) {
          if (!where && externalAgent(latestLead)) {
            free.set(where, (await slots.externalSlotBusy(leadThread.id, at)) ? 0 : 1)
          } else {
            const busy = link ? await remotes.remoteBusy(leadThread.id, link).catch((error: unknown) => {
              // It waits until they can be: said on its row.
              console.error(`lead: counting ${leadThread.id}'s lanes on ${link.label} failed:`, error)
              problems[next.id] = `It waits: its lanes on ${link.label} can't be counted (${message(error)})`
              return Infinity
            }) : await busyOf(leadThread.id)
            free.set(where, most - busy - (reserved.get(where) ?? 0))
          }
        }
        if (free.get(where)! <= 0) continue
        let prepared: { start: (id: string) => Promise<ThreadInfo>; project?: string }
        try {
          prepared = link
            ? await remotes.prepareRemote(latestLead, next.args, laneMachine(superego.machines.list(), where, remotes.allowedOn()), marker)
            : { start: await prepareLane(latestLead, next.args) }
        } catch (error) {
          console.error(`lead: preparing ${next.id} failed:`, error)
          await post(leadThread.id, `Couldn't start the queued "${next.args.title ?? next.id}": ${message(error)}`, { mark: (s) => retire(s, next) })
          continue
        }
        const launching = { id: randomUUID(), ...(prepared.project ? { project: prepared.project } : {}) }
        const result = await delivery.dispatch(leadThread.id, { ...next, launching }, prepared.start, link?.label)
        if (result.status === 'refused') continue
        free.set(where, free.get(where)! - 1)
        if (result.status === 'uncertain') problems[next.id] = result.problem
      }
    })
  }
}
