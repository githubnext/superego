// Lead's lane_* tools: starting (or queueing), sending/dropping held notes, reading, dismissing stalls, listing,
// archiving, and landing lanes, here or on another machine.
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import {
  bool, defineTool, int, obj, opt, str,
  type DaemonApi, type MachineEntry, type ThreadActivity, type ThreadInfo,
} from 'superego'
import { describe, type HeldNote, type LaneActivity, type LaneReview, type LanesAsleep, type LeadPaused, type Proof } from './shared.ts'
import { reviewName, waitsOnReview } from './review.ts'
import { landTool, type lander, type LaneAt } from './land.ts'
import { linkTo, named, Resting, resting, type Remote } from './remote.ts'
import { externalAgent } from './slots.ts'
import { marker, type EnqueueResult, type Launching, type Queued, type Start } from './delivery.ts'
import { noWorktree } from './remote-lanes.ts'
import { callWords, minutes, onBoard, outcomeOf } from './tick.ts'

const MINUTE = 60_000
const ANSWER_CLIP = 6_000

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const doing = (activity: LaneActivity | undefined) => activity ? `, in ${callWords(activity)}` : ''
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const wholePath = (folder: string, path: string) =>
  path === '~' ? homedir() : path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(folder, path)
/** A lane tool's `machine`: for a lane on another machine whose id a lane here (or on another) has too. */
const machineParam = () => opt(str({ description: "The lane's machine, where its id is ambiguous." }))

export type LaneToolsState = {
  queue?: Queued[]
  held?: Record<string, HeldNote>
  sending?: Record<string, HeldNote>
  remote?: Record<string, Remote>
  paused?: LeadPaused
  asleep?: LanesAsleep
}

export type FoundLane =
  | { local: ThreadInfo; remote?: undefined }
  | { remote: Remote; key: string; label: string; link: MachineEntry | undefined; local?: undefined }

export type LaneNow = LaneAt & {
  activity(): Promise<ThreadActivity | undefined>
  remote?: NonNullable<LaneAt['remote']> & { answer?: string }
}

export type LaneToolsDeps<S extends LaneToolsState> = {
  superego: DaemonApi
  leadOf(conversationId: number): string
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
  keep(leadId: string, edit?: (s: S) => S): Promise<S | undefined>
  boardEmpty(leadId: string): Promise<boolean>
  showBoard(leadId: string): Promise<void>
  poke(): unknown
  busyOf(leadId: string, at?: number): Promise<number>
  prepareLane(leadThread: ThreadInfo, args: Start): Promise<() => Promise<ThreadInfo>>
  withSlots<T>(leadId: string, work: () => Promise<T>): Promise<T>
  slots: {
    markParentActive(lead: ThreadInfo): void
    parentBusy(lead: ThreadInfo): boolean
    hasClaim(leadId: string): boolean
    laneCapOf(lead: ThreadInfo): number
  }
  remotes: {
    laneMachineFor(leadThread: ThreadInfo, requested: string | undefined): { link?: MachineEntry & { machine: { id: string } }; said?: string }
    remoteBusy(leadId: string, link: MachineEntry, at?: number): Promise<number>
    prepareRemote(
      leadThread: ThreadInfo,
      args: Start,
      link: MachineEntry & { machine: { id: string } },
      mark: (id: string) => string,
    ): Promise<{ start: (id: string) => Promise<ThreadInfo>; project: string; base: string }>
  }
  delivery: {
    dispatch(leadId: string, request: Launching, start: (id: string) => Promise<ThreadInfo>, label: string | undefined): Promise<
      | { status: 'started'; lane: ThreadInfo }
      | { status: 'refused'; problem: string }
      | { status: 'uncertain'; problem: string }
    >
    enqueue(leadThread: ThreadInfo, key: string, lane: ThreadInfo, body: string, replace?: boolean): Promise<EnqueueResult>
    drop(leadId: string, key: string, revision: string, from: 'held' | 'sending'): Promise<unknown>
  }
  laneNow(leadId: string, thread: string, machine?: string): Promise<LaneNow>
  laneOf(leadId: string, thread: string, machine?: string): Promise<FoundLane>
  linkOf(machine: string): MachineEntry | undefined
  remoteCall<T>(link: string, method: string, params: unknown): Promise<T>
  claimLanes(link: MachineEntry | undefined, threads: string[]): Promise<{ taken: Set<string>; owned?: Set<string> } | null>
  answerOf(threadId: string): Promise<string | undefined>
  proofFor(lane: string, answer: string | undefined, link?: MachineEntry): Promise<Proof | undefined>
  quietStall(leadId: string, key: string, snooze?: number): Promise<boolean>
  forget(leadId: string, key: string): Promise<unknown>
  land: ReturnType<typeof lander>
  /** The review a lane lands through, if it's bound to one; refused for a lane that isn't the lead's. */
  reviewFor(leadId: string, thread: string, machine?: string): Promise<LaneReview | undefined>
}

export function createLaneTools<S extends LaneToolsState>({
  superego, leadOf, state, keep, boardEmpty, showBoard, poke, busyOf, prepareLane, withSlots,
  slots, remotes, delivery, laneNow, laneOf, linkOf, remoteCall, claimLanes, answerOf, proofFor,
  quietStall, forget, land, reviewFor,
}: LaneToolsDeps<S>) {
  return [
    defineTool({
      name: 'lane_start',
      description: 'Start a lane: a child thread on the brief `prompt`, in its own worktree with `worktree: true`. Past ' +
        'the lane cap (per machine) it queues, answering a queue id to name it by in board_plan. `profile`: what it runs ' +
        "as, if not the usual. `machine`: a machine this one reaches, by name, to run it in the project's checkout there, " +
        "always in a worktree (`worktree: false` refused) started from this machine's main, mirrored; lane_land lands it " +
        'here. Left out: the project\'s lane machine (Project settings), else this one; "here": this one.',
      executionMode: 'sequential',
      parameters: obj({
        prompt: str({ minLength: 1 }),
        title: opt(str()),
        cwd: opt(str()),
        worktree: opt(bool()),
        profile: opt(str()),
        machine: opt(str()),
      }),
      async execute({ machine, ...rest }: Start, api) {
        const leadThread = await superego.threads.get(leadOf(api.conversationId))
        slots.markParentActive(leadThread)
        const at = Date.now()
        // Another machine's, checked now and named by its daemon id from here on (queued too).
        const { link, said = '' } = await (async () => remotes.laneMachineFor(leadThread, machine))().catch(async (error: unknown) => {
          // Where the project's lanes run, and no machine named: the board says so too, with Wake.
          if (error instanceof Resting && !machine?.trim()) {
            const { id: link, label, machine: daemon } = error.machine
            const wasEmpty = await boardEmpty(leadThread.id)
            await keep(leadThread.id, (s) => ({ ...s, asleep: { machine: daemon!.id, link, label, title: rest.title ?? rest.prompt.slice(0, 60), at } }))
            if (wasEmpty) await showBoard(leadThread.id)
            void poke()
          }
          throw error
        })
        // Started somewhere: what couldn't be is past.
        if ((await state.get(leadThread.id))?.asleep) await keep(leadThread.id, ({ asleep: _, ...s }) => s as S)
        if (link && rest.worktree === false) throw noWorktree(link.label)
        const args: Start = link ? { ...rest, machine: link.machine.id } : rest
        // Validate admission eagerly for external-agent Leads so invalid profile overrides, missing models, or
        // nonexistent folders fail right here rather than queuing a doomed request.
        if (!link && externalAgent(leadThread)) await prepareLane(leadThread, args)
        const where = link ? ` on ${link.label}` : ''
        type Started = { busy: number; parentSlot: number; queued: number; most: number; wasEmpty: boolean; paused?: boolean; name?: string; lane?: ThreadInfo; base?: string; id?: string }
        const { busy, parentSlot, queued, most, wasEmpty, paused, name, lane, base, id } = await withSlots(leadThread.id, async (): Promise<Started> => {
          const wasEmpty = await boardEmpty(leadThread.id)
          const current = await state.get(leadThread.id)
          const pending = (current?.queue ?? []).filter((q) => q.args.machine === args.machine)
          const reserved = pending.filter((q) => q.launching).length
          const parentSlot = !link && (slots.parentBusy(leadThread) || Boolean(externalAgent(leadThread) && slots.hasClaim(leadThread.id))) ? 1 : 0
          const busy = reserved + parentSlot + (link ? await remotes.remoteBusy(leadThread.id, link, at) : await busyOf(leadThread.id, at))
          const queued = pending.length - reserved
          const most = slots.laneCapOf(leadThread)
          if (!current?.paused && busy < most && !pending.length) {
            if (!link) {
              const lane = await (await prepareLane(leadThread, args))()
              return { busy, parentSlot, queued, most, wasEmpty, lane, name: linkTo(lane) }
            }
            const { start, project, base } = await remotes.prepareRemote(leadThread, args, link, marker)
            const id = randomUUID()
            const started = await delivery.dispatch(leadThread.id, { id, args, at, launching: { id, project, immediate: true } }, start, link.label)
            if (started.status !== 'started') throw new Error(started.problem)
            return { busy, parentSlot, queued, most, wasEmpty, lane: started.lane, name: named(started.lane, link.label), base }
          }
          const id = `queued-${randomUUID().slice(0, 8)}`
          await keep(leadThread.id, (s) => ({ ...s, queue: [...(s.queue ?? []), { args, at, id }] }))
          return { busy, parentSlot, queued, most, wasEmpty, ...(current?.paused ? { paused: true } : {}), id }
        })
        if (wasEmpty) await showBoard(leadThread.id)
        void poke()
        if (lane) {
          const from = base ? ` Its worktree starts from ${base}, this machine's main mirrored there; lane_land lands it once it reports.` : ''
          return text(`Started ${name} (id ${lane.id}).${from} ${busy + 1} of ${most} lanes at work${where}.${said}`)
        }
        if (paused) {
          return text(`Queued as ${id}: lanes are paused on a usage limit until the user resumes on the board. ` +
            `Name it ${id} in board_plan's lanes; once it starts, it's its thread's.${said}`)
        }
        if (parentSlot && busy === 1 && !queued) {
          return text(`Queued as ${id}: waiting for this turn to finish before starting (1 concurrent slot). End your turn so it can start; you'll be told when it reports. ` +
            `Name it ${id} in board_plan's lanes; once it starts, it's its thread's.${said}`)
        }
        const lanesBusy = busy - parentSlot
        return text(`Queued as ${id}: ${lanesBusy} of ${most} lanes at work${where}${queued ? `, ${queued} queued before it` : ''}. It starts when one finishes, and you'll be told. ` +
          `Name it ${id} in board_plan's lanes; once it starts, it's its thread's.${said}`)
      },
    }),
    defineTool({
      name: 'lane_send',
      description: "Send a lane a follow-up: now if it's free; if it's working or waiting on the user, as one held note " +
        "delivered once it's free. More sends add to the note; `replace: true` replaces it.",
      parameters: obj({ thread: str({ minLength: 1 }), text: str({ minLength: 1 }), replace: opt(bool()), machine: machineParam() }),
      async execute({ thread: laneId, text: body, replace, machine }, api) {
        const id = leadOf(api.conversationId)
        const leadThread = await superego.threads.get(id)
        slots.markParentActive(leadThread)
        const { key, lane, name, activity } = await laneNow(id, laneId, machine)
        if (lane.archived) throw new Error(`${name} is archived; unarchive it first.`)

        const result = await delivery.enqueue(leadThread, key, lane, body, replace)
        if (result.status === 'sent') {
          void poke()
          return text(`Sent to ${name}.`)
        }
        if (result.status === 'blocked') return text(`Delivery to ${name} pending or unconfirmed. Check the board. Don't resend.`)
        if (result.status === 'waiting') return text(`Saved a note for ${name}. Check the board for delivery. Don't resend.`)
        const noteWords = result.note.count > 1 ? `Added to the held note (${result.note.count} in it)` : replace ? 'Replaced the held note' : 'Held your note'
        if (result.reason === 'paused') {
          return text(`${name} is paused on a usage limit. ${noteWords}: it goes after the user resumes on the board. ` +
            'No need to send again; lane_drop_note cancels it.')
        }
        if (result.reason === 'slot') {
          return text(`${name} is waiting for the single execution slot. ${noteWords}: it goes as one message when the slot is free (end your turn so it can run). ` +
            'No need to send again; lane_drop_note cancels it.')
        }
        const now = Date.now()
        const how = lane.status.state === 'blocked'
          ? 'is waiting on the user'
          : `is working (last progress ${minutes(now - lane.activeAt)} ago${doing(await activity())})`
        return text(`${name} ${how}. ${noteWords}: it goes as one message when the lane is free. ` +
          'No need to send again; lane_drop_note cancels it.')
      },
    }),
    defineTool({
      name: 'lane_drop_note',
      description: "Cancel a lane's held note before delivery.",
      parameters: obj({ thread: str({ minLength: 1 }), machine: machineParam() }),
      async execute({ thread: laneId, machine }, api) {
        const id = leadOf(api.conversationId)
        const held = (await state.get(id))?.held ?? {}
        // Its key without reaching it: a note for a lane whose machine is away can be dropped too.
        const key = !machine && held[laneId] ? laneId : await laneOf(id, laneId, machine).then((f) => f.local ? f.local.id : f.key)
        if (!held[key]) return text(`No note held for ${laneId}.`)
        await delivery.drop(id, key, held[key].revision, 'held')
        return text(`Dropped the note held for ${laneId}.`)
      },
    }),
    defineTool({
      name: 'lane_read',
      description: "A lane's status, folder, current tool call, held note, the screenshots it showed or looked at (whole " +
        "paths, for board_ask's images) and its last answer. Doesn't wait: lanes report on their own, so don't poll.",
      parameters: obj({ thread: str({ minLength: 1 }), machine: machineParam() }),
      async execute({ thread: laneId, machine }, api) {
        const id = leadOf(api.conversationId)
        const { key, lane, name, remote, activity } = await laneNow(id, laneId, machine)
        let answer: string | undefined
        if (remote) {
          if (!(await claimLanes(remote.link, [lane.id]))?.owned?.has(lane.id)) throw new Error('Lane ownership unconfirmed.')
          answer = remote.answer
          // Read as it stands: a report of this same state isn't told again.
          if (outcomeOf(lane, Date.now())) {
            await state.update(id, (s) => s?.remote?.[key] && (s.remote[key].reported ?? -1) < lane.activeAt
              ? { ...s, remote: { ...s.remote, [key]: { ...s.remote[key], reported: lane.activeAt } } }
              : s)
          }
        } else {
          answer = await answerOf(lane.id)
          if (!(await claimLanes(undefined, [lane.id]))?.owned?.has(lane.id)) throw new Error('Lane ownership unconfirmed.')
          await superego.threads.noteRead(id, lane)
        }
        const now = lane.status.state === 'working' ? await activity() : undefined
        const notes = await state.get(id)
        const held = notes?.held?.[key]
        const claim = notes?.sending?.[key]
        // Its screenshots as whole paths: here, to pass on (board_ask); there, named as on its machine.
        const shots = (await proofFor(lane.id, answer, remote?.link))?.shots.map((p) => wholePath(lane.cwd, p)) ?? []
        return text([
          `${name} (id ${lane.id}): ${lane.status.state}${lane.status.msg ? `: ${lane.status.msg}` : ''}`,
          ...(remote ? [`Machine: ${remote.label}`] : []),
          `Folder: ${lane.cwd}`,
          ...(now ? [`In: ${describe(onBoard(now))}`] : []),
          ...(shots.length ? [`Screenshots${remote ? ` (on ${remote.label}, not this machine)` : ''}: ${shots.join(', ')}`] : []),
          ...(claim ? [`Delivery pending or unconfirmed; don't resend: ${claim.text}`] : []),
          ...(held ? [`Held note (${held.count}): ${held.text}`] : []),
          '',
          answer ? answer.slice(0, ANSWER_CLIP) : '(no answer yet)',
        ].join('\n'))
      },
    }),
    defineTool({
      name: 'lane_dismiss_stall',
      description: "Clear a lane's stall (off the board, no longer waiting on the user) until it stalls anew. With " +
        "`minutes`, flagged again then if it made no progress meanwhile, without telling you.",
      parameters: obj({ thread: str({ minLength: 1 }), minutes: opt(int({ minimum: 1, maximum: 24 * 60 })), machine: machineParam() }),
      async execute({ thread: laneId, minutes: snooze, machine }, api) {
        const id = leadOf(api.conversationId)
        const found = await laneOf(id, laneId, machine)
        const key = found.local ? found.local.id : found.key
        const name = found.local ? linkTo(found.local) : named(found.remote, found.label)
        if (!await quietStall(id, key, snooze)) return text(`${name} isn't stalled.`)
        return text(snooze ? `Cleared ${name}'s stall for ${minutes(snooze * MINUTE)}.` : `Cleared ${name}'s stall until it stalls again.`)
      },
    }),
    defineTool({
      name: 'lane_list',
      description: "This lead's lanes, running and queued, here and on other machines: status, folder, held notes.",
      parameters: obj({}),
      async execute(_, api) {
        const id = leadOf(api.conversationId)
        const mine: LaneToolsState = (await state.get(id)) ?? {}
        const lines = (await superego.threads.list()).filter((t) => t.parent === id && !t.archived).map((t) => {
          const held = mine.held?.[t.id]
          return `- ${linkTo(t)} (id ${t.id}): ${t.status.state}, ${t.cwd}${held ? ` [${plural(held.count, 'note')} held]` : ''}`
        })
        const remote = Object.entries(mine.remote ?? {})
        for (const machine of new Set(remote.map(([, r]) => r.machine))) {
          const link = linkOf(machine)
          const label = link?.label ?? machine
          const there = link?.state === 'connected'
            ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {}).catch((error: unknown) => {
              console.error(`lead: listing ${id}'s lanes on ${label} failed:`, error)
              return undefined
            })
            : undefined
          for (const [key, r] of remote.filter(([, r]) => r.machine === machine)) {
            const lane = there?.find((t) => t.id === r.thread)
            const held = mine.held?.[key]
            const how = !there ? `unknown (${label} is ${resting(link) ? 'asleep: ask the user to wake it' : 'unreachable'})` : lane ? `${lane.status.state}, ${lane.cwd}`
              : r.archived ? 'archived there, its work not landed here' : 'archived or gone'
            lines.push(`- ${named(r, label)} (id ${r.thread}, on ${label}): ${how}${held ? ` [${plural(held.count, 'note')} held]` : ''}`)
          }
        }
        for (const key of Object.keys(mine.sending ?? {})) lines.push(`- ${key}: delivery pending or unconfirmed. Check the board; don't resend.`)
        for (const q of mine.queue ?? []) {
          const on = q.args.machine ? ` on ${linkOf(q.args.machine)?.label ?? q.args.machine}` : ''
          lines.push(`- ${q.args.title ?? q.args.prompt.slice(0, 60)} (${q.id}): ${q.launching ? 'start unconfirmed' : 'queued'}${on}`)
        }
        return text(lines.length ? lines.join('\n') : 'No lanes running or queued.')
      },
    }),
    defineTool({
      name: 'lane_archive',
      description: 'Archive a finished lane, its worktree unless it has uncommitted work, and its branch once landed. ' +
        "Refused while it works or waits, and while its review (a pull request or Change it lands through) is open: " +
        'keep it until that merges, so review fixes have their lane. `anyway: true` archives it all the same; its review ' +
        'is still followed, and lands it as it merges.',
      parameters: obj({ thread: str({ minLength: 1 }), machine: machineParam(), anyway: opt(bool()) }),
      async execute({ thread: laneId, machine, anyway }, api) {
        const id = leadOf(api.conversationId)
        const { key, lane, name, remote } = await laneNow(id, laneId, machine)
        if (lane.status.state === 'working' || lane.status.state === 'blocked') {
          throw new Error(`${name} is ${lane.status.state === 'working' ? 'working' : 'waiting on the user'}: it can't be archived now.`)
        }
        const review = await reviewFor(id, laneId, machine)
        const waiting = review && waitsOnReview(review)
        if (waiting && !anyway) {
          throw new Error(`${name} lands through ${reviewName(review)} (${review.url || review.key}), which isn't merged yet: ` +
            "keep it until it merges, so review fixes have their lane (`anyway: true` archives it now; its review is still followed and lands it).")
        }
        // Archived there already (you were told, its work not landed): let go of, its branch left there.
        if (remote && lane.archived) {
          await forget(id, key)
          return text(`Let go of ${name}: it was archived on ${remote.label} already, and its branch stays there, not landed.`)
        }
        const { notes } = remote
          ? await remoteCall<{ notes: Record<string, string> }>(remote.link.id, 'thread.archive', { thread: lane.id })
          : await superego.threads.archive(lane.id)
        // There, a lane whose review is still to merge is kept (archived) and followed, to land when it merges.
        if (remote && !waiting) await forget(id, key)
        void poke()
        const extra = Object.values(notes ?? {}).filter(Boolean).join('; ')
        const followed = waiting ? ` ${reviewName(review)} is still followed: it lands the lane when it merges.` : ''
        return text(`Archived ${name}.${followed}${extra ? ` ${extra}` : ''}`)
      },
    }),
    landTool({ leadOf, land }),
  ]
}
