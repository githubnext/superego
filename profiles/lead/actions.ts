// Lead's user-triggered actions (`lead.*`) and the per-lane `lead.landing` method: resuming a quota-paused lead,
// releasing an unconfirmed slot, dropping held notes, quieting stalls, dismissing/clearing the board, answering
// decisions and lane questions, landing a lane, and sending a lane back.
import {
  arr, bool, defineAction, describeReport, int, lit, obj, opt, RpcError, str, union,
  type DaemonApi, type MachineEntry, type ThreadInfo,
} from 'superego'
import { LANDING, type Decision, type HeldNote, type LaneLanding, type LeadPaused, type Plan, type Report } from './shared.ts'
import type { lander, landingOf } from './land.ts'
import { named, remoteKey, type Remote } from './remote.ts'
import { quotaOf } from './slots.ts'
import { retire, type Launching, type Queued } from './delivery.ts'
import type { LaneNow } from './lane-tools.ts'

const MINUTE = 60_000
const linkTo = (t: { id: string; title: string }) => `[${t.title.replace(/[[\]]/g, '')}](thread:${t.id})`
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / MINUTE))} min`
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export type ActionsState = {
  queue?: Queued[]
  reports?: Report[]
  plan?: Plan
  decisions?: Decision[]
  remote?: Record<string, Remote>
  paused?: LeadPaused
  quotaSeen?: Record<string, number>
  pausedReports?: Record<string, number>
}

export type ActionsDeps<S extends ActionsState> = {
  superego: DaemonApi
  state: { get(leadId: string): Promise<S | undefined> }
  keep(leadId: string, edit?: (s: S) => S): Promise<S | undefined>
  clear(leadId: string): Promise<{ reports: number; decisions: number; plan: boolean }>
  post(leadId: string, words: string, options?: { wake?: boolean; quiet?: boolean; failed?: boolean; mark?: (s: S) => S }): Promise<void>
  relay(leadId: string, words: string): Promise<void>
  poke(): unknown
  ownLead(id: string): Promise<string>
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  linkOf(machine: string): MachineEntry | undefined
  laneNow(leadId: string, thread: string, machine?: string): Promise<LaneNow>
  laneName(leadId: string, key: string): Promise<string>
  quietStall(leadId: string, key: string, snooze?: number): Promise<boolean>
  claimLanes(link: MachineEntry | undefined, threads: string[]): Promise<{ taken: Set<string>; owned?: Set<string> } | null>
  answerOf(threadId: string): Promise<string | undefined>
  withSlots<T>(leadId: string, work: () => Promise<T>): Promise<T>
  delivery: {
    findLaunch(leadId: string, request: Launching, link: MachineEntry | undefined): Promise<ThreadInfo | undefined>
    register(leadId: string, request: Launching, lane: ThreadInfo, label: string | undefined, fromQueue: boolean): Promise<void>
    drop(leadId: string, key: string, revision: string, from: 'held' | 'sending'): Promise<void>
    enqueue(leadThread: ThreadInfo, key: string, lane: ThreadInfo, body: string, replace?: boolean): Promise<
      | { status: 'sent' }
      | { status: 'blocked' }
      | { status: 'waiting' }
      | { status: 'held'; note: HeldNote; reason: 'busy' | 'paused' | 'slot' }
    >
  }
  land: ReturnType<typeof lander>
  landing: ReturnType<typeof landingOf>
}

export function registerActions<S extends ActionsState>({
  superego, state, keep, clear, post, relay, poke, ownLead, live, linkOf, laneNow, laneName,
  quietStall, claimLanes, answerOf, withSlots, delivery, land, landing,
}: ActionsDeps<S>) {
  // The board's buttons and keys: the user's, from a window, refused to a thread (`from`) and to an extension (`by`:
  // here, or another machine's through its link).
  const byUser = (context: { from?: string; by?: string }, what: string) => {
    if (context.from) throw new RpcError('forbidden', `A thread can't ${what}`)
    if (context.by) throw new RpcError('forbidden', `An extension (${context.by}) can't ${what}`)
  }

  /**
   * Whether `lane` is one of `leadId`'s lanes: a thread here it started, or (`there`, by its machine's daemon id) one
   * it keeps on another machine. Land reaches no other thread.
   */
  async function ownLane(leadId: string, lane: string, there: string | undefined) {
    if (there) return Boolean((await state.get(leadId))?.remote?.[remoteKey(there, lane)])
    return (await live(lane, true))?.parent === leadId
  }

  superego.action(defineAction({
    id: 'lead.resume',
    title: 'Resume a Lead paused on a usage limit',
    description: 'Clear a usage-limit pause so queued lanes, held notes, and pending notices can proceed. Never automatically resubmits failed or partial turns.',
    expose: ['ui', 'cli'],
    params: obj({ id: str() }),
    async run({ id }, context) {
      byUser(context, 'resume a paused lead')
      await ownLead(id)
      const before = await state.get(id)
      if (!before?.paused) return { resumed: false }
      const leadThread = await superego.threads.get(id)
      const all = await superego.threads.list()
      const lanes = all.filter((x) => x.parent === id && !x.archived)
      const seen: Record<string, number> = { ...(before.quotaSeen ?? {}) }
      for (const t of [leadThread, ...lanes]) {
        const q = quotaOf(t)
        if (q) seen[t.id] = Math.max(seen[t.id] ?? 0, q.at)
      }
      seen[before.paused.source.thread] = Math.max(seen[before.paused.source.thread] ?? 0, before.paused.at)
      const pausedReports = before.pausedReports ?? {}
      await keep(id, ({ paused: _, pausedReports: _pr, ...s }) => ({ ...s, quotaSeen: seen }) as S)
      superego.invalidate()
      const idleResult = await superego.call('thread-reports.idle', { thread: id })
        .catch(() => ({ pending: [] })) as { pending?: string[] } | undefined
      const pendingInReports = new Set(idleResult?.pending ?? [])
      for (const [laneId, activeAt] of Object.entries(pausedReports)) {
        if (pendingInReports.has(laneId)) continue
        const lane = lanes.find((l) => l.id === laneId)
        if (!lane || lane.archived || lane.activeAt !== activeAt || quotaOf(lane)) continue
        if (superego.threads.parentRead(lane)) continue
        if (!(await claimLanes(undefined, [lane.id]))?.owned?.has(lane.id)) continue
        const text = (await describeReport(lane, () => answerOf(lane.id), {})).named
        const failed = lane.status.state === 'error'
        await post(id, text, { wake: true, quiet: !failed, failed })
      }
      void poke()
      return { resumed: true }
    },
  }))

  superego.action(defineAction({
    id: 'lead.releaseSlot', title: 'Release an unconfirmed lane’s slot without stopping or restarting it', expose: ['cli'],
    params: obj({ id: str(), request: str() }),
    async run({ id, request }, context) {
      byUser(context, 'release a lane slot')
      await ownLead(id)
      await withSlots(id, async () => {
        const held = (await state.get(id))?.queue?.find((q): q is Launching => q.id === request && Boolean(q.launching))
        if (!held) throw new RpcError('not_found', `No unconfirmed start ${request}`)
        const where = held.args.machine
        const link = where ? linkOf(where) : undefined
        let warning = ''
        if (!where || link?.state === 'connected') {
          // Only the user's explicit release can stand in for a failed lookup, never for registration.
          const lane = await delivery.findLaunch(id, held, link).catch((error: unknown) => {
            warning = ` Couldn't verify the start: ${message(error)}`
            console.error(`lead: ${id}: ${request}:${warning}`)
          })
          if (lane) return delivery.register(id, held, lane, link?.label, true)
        }
        await post(id, `Released the slot for "${held.args.title ?? request}" at your request.${warning}`, {
          wake: false, mark: (s) => retire(s, held),
        })
      })
      void poke()
      return null
    },
  }))

  superego.action(defineAction({
    id: 'lead.dropNote', title: "Drop a lane's held note", expose: ['ui'],
    params: obj({ id: str(), lane: str(), revision: str(), unconfirmed: opt(bool()) }),
    async run({ id, lane, revision, unconfirmed }, context) {
      byUser(context, "drop a lane's note from the board")
      await ownLead(id)
      await delivery.drop(id, lane, revision, unconfirmed ? 'sending' : 'held')
      if (unconfirmed) void poke()
      return null
    },
  }))

  // A stall let be from the board: Ignore (until the lane stalls anew), or Remind me in… (`minutes`). The lead is told,
  // without being woken, so it doesn't bring it up.
  superego.action(defineAction({
    id: 'lead.quietStall', title: "Let a lane's stall be", expose: ['ui'],
    params: obj({ id: str(), lane: str(), minutes: opt(int({ minimum: 1, maximum: 24 * 60 })) }),
    async run({ id, lane, minutes: snooze }, context) {
      byUser(context, "let a lane's stall be for the user")
      await ownLead(id)
      if (!await quietStall(id, lane, snooze)) return null
      const name = await laneName(id, lane)
      await post(id, snooze ? `On the board, the user put off ${name}'s stall for ${minutes(snooze * MINUTE)}: it's flagged again then if it's still stalled.`
        : `On the board, the user ignored ${name}'s stall.`, { wake: false, quiet: true })
      void poke()
      return null
    },
  }))

  // A report or an answered decision off the board (with neither: every report and answered decision).
  superego.action(defineAction({
    id: 'lead.dismiss', title: 'Dismiss a report or an answered decision', expose: ['ui'],
    params: obj({ id: str(), lane: opt(str()), decision: opt(str()) }),
    async run({ id, lane, decision }, context) {
      byUser(context, 'dismiss what the board shows')
      await ownLead(id)
      const all = lane === undefined && decision === undefined
      await keep(id, (s) => ({
        ...s,
        reports: (s.reports ?? []).filter((r) => !all && r.id !== lane),
        decisions: (s.decisions ?? []).filter((d) => all ? !d.answer : d.id !== decision),
      }))
      return null
    },
  }))

  // What's landed off the board, as the window draws it: those lanes out of the plan (and out of what waits on them),
  // their reports and the answered decisions only about them; what's open or planned stays. The lead is told, as
  // the board's answers reach it, so it plans without them.
  superego.action(defineAction({
    id: 'lead.clearLanded', title: "Clear what's landed off the board", expose: ['ui'],
    params: obj({ id: str(), lanes: arr(obj({ ref: opt(str()), thread: opt(str()), title: str() }), { minItems: 1 }) }),
    async run({ id, lanes }, context) {
      byUser(context, "clear the board for the user")
      await ownLead(id)
      const refs = lanes.flatMap((l) => l.ref ? [l.ref] : [])
      const threads = lanes.flatMap((l) => l.thread ? [l.thread] : [])
      const names = [...refs, ...threads, ...lanes.map((l) => l.title)]
      const namedMatch = (name: string) => names.some((n) => same(n, name))
      await keep(id, (s) => {
        const plan = s.plan && {
          ...s.plan,
          waves: s.plan.waves
            .map((w) => ({ ...w, lanes: w.lanes.filter((l) => !refs.includes(l.ref) && !threads.includes(l.ref)).map((l) => l.after ? { ...l, after: l.after.filter((a) => !namedMatch(a)) } : l) }))
            .filter((w) => w.lanes.length),
        }
        return {
          ...s,
          ...(plan ? { plan } : {}),
          reports: (s.reports ?? []).filter((r) => !threads.includes(r.id)),
          decisions: (s.decisions ?? []).filter((d) => !d.answer || !d.about.length || !d.about.every(namedMatch)),
        }
      })
      await relay(id, `On the board, the user cleared what's landed: ${lanes.map((l) => l.thread ? linkTo({ id: l.thread, title: l.title }) : `"${l.title}"`).join(', ')}. ` +
        "They're off the plan now; leave them out when you plan again.")
      return null
    },
  }))

  superego.action(defineAction({
    id: 'lead.clear', title: 'Clear the board: settled reports, answered decisions and the plan', expose: ['ui'],
    params: obj({ id: str() }),
    async run({ id }, context) {
      byUser(context, 'clear the board for the user')
      await clear(await ownLead(id))
      return null
    },
  }))

  // The user answers a decision, on the board or in the lead's thread (`on`, the board unless said): kept
  // as answered, and the lead told. The window's alone: no thread answers as the user.
  superego.action(defineAction({
    id: 'lead.decide', title: 'Answer a decision on the board', expose: ['ui'],
    params: obj({ id: str(), decision: str(), text: str({ minLength: 1 }), on: opt(union([lit('board'), lit('thread')])) }),
    async run({ id, decision, text: answer, on = 'board' }, context) {
      byUser(context, "answer the board's decisions for the user")
      await ownLead(id)
      const asked = (await state.get(id))?.decisions?.find((d) => d.id === decision)
      if (!asked) throw new RpcError('not_found', 'That decision is no longer on the board')
      if (asked.answer) throw new RpcError('invalid', 'That decision is already answered')
      const words = answer.trim()
      await keep(id, (s) => ({
        ...s, decisions: (s.decisions ?? []).map((d) => d.id === decision ? { ...d, answer: { text: words, at: Date.now(), by: 'user' as const, on } } : d),
      }))
      await relay(id, `Decision ${decision}: ${asked.question}\n→ ${words}`)
      return null
    },
  }))

  // The user answered a lane's question on the board: the lead hears how.
  superego.action(defineAction({
    id: 'lead.relay', title: "Tell the lead how a lane's question was answered", expose: ['ui'],
    // `there`: the daemon id of the lane's machine, for one on another (not `machine`, which the window takes as where the action runs).
    params: obj({ id: str(), lane: str(), question: str(), text: str(), there: opt(str()) }),
    async run({ id, lane, question, text: answer, there }, context) {
      byUser(context, 'answer for the user')
      await ownLead(id)
      // A lane there by its title as kept; a lane gone since by its id.
      const remote = there ? (await state.get(id))?.remote?.[remoteKey(there, lane)] : undefined
      const thread = there ? undefined : await superego.threads.get(lane).catch(() => undefined)
      const name = there ? named(remote ?? { title: `Thread ${lane}`, thread: lane }, linkOf(there)?.label ?? there) : thread ? linkTo(thread) : lane
      await relay(id, `On the board, the user answered ${name}${question ? `: ${question}` : ''}\n→ ${answer}`)
      return null
    },
  }))

  // Land, the board's (a lane on another machine that's done) or in the lane's own thread (`on: 'lane'`, a lane here
  // or there, the user's in it): lane_land's path, the lead told how it went.
  superego.action(defineAction({
    id: 'lead.land', title: "Land a lane's work", expose: ['ui'],
    // `there`: the lane's machine (its daemon id), as `lead.relay`'s.
    params: obj({ id: str(), lane: str(), there: opt(str()), on: opt(union([lit('board'), lit('lane')])) }),
    async run({ id, lane, there, on = 'board' }, context) {
      byUser(context, on === 'board' ? 'land a lane from the board' : 'land a lane')
      await ownLead(id)
      if (!await ownLane(id, lane, there)) throw new RpcError('not_found', `Thread ${lane}${there ? ` on ${linkOf(there)?.label ?? there}` : ''} isn't one of this lead's lanes`)
      // The user's, having seen where its proof falls short on the board or above Land in the lane: theirs to weigh.
      const landed = await land(id, lane, there, { anyway: true })
      await relay(id, `${on === 'lane' ? "In the lane's own thread" : 'On the board'}, the user pressed Land: ${landed.text}`)
      return landed
    },
  }))

  // The user's words to a lane from its row on the board (a Proof's Send back, a stalled or failed lane's reply, by
  // `flag`): sent to the lane (held as lane_send holds a note, while it works or asks), and the lead told, so it
  // doesn't land it.
  superego.action(defineAction({
    id: 'lead.sendBack', title: 'Send a lane your words from the board', expose: ['ui'],
    params: obj({ id: str(), lane: str(), there: opt(str()), text: str({ minLength: 1 }), flag: union([lit('proof'), lit('stalled'), lit('failed')]) }),
    async run({ id, lane, there, text: words, flag }, context) {
      byUser(context, 'write to a lane for the user')
      if (!words.trim()) throw new RpcError('invalid', 'Nothing to send the lane: write what it should do')
      await ownLead(id)
      if (!await ownLane(id, lane, there)) throw new RpcError('not_found', `Thread ${lane}${there ? ` on ${linkOf(there)?.label ?? there}` : ''} isn't one of this lead's lanes`)
      const leadThread = await superego.threads.get(id)
      const { key, lane: now, name } = await laneNow(id, lane, there)
      const body = words.trim()
      const result = await delivery.enqueue(leadThread, key, now, body)
      const how = result.status === 'sent'
        ? 'sent it'
        : result.status === 'blocked'
          ? 'delivery pending or unconfirmed; check the board, don’t resend'
          : result.status === 'held' && result.reason === 'paused'
            ? 'held it while paused on a usage limit'
            : result.status === 'held' && result.reason === 'slot'
              ? 'held it for when a slot is free'
              : 'held it for when the lane is free'
      void poke()
      const where = flag === 'proof' ? `On the board, the user sent ${name} back instead of landing it` : `On the board, the user wrote to ${name} about its ${flag === 'stalled' ? 'stall' : 'failure'}`
      // The lane has accepted the reply. A failure to notify the lead must not offer a retry of it.
      try {
        await relay(id, `${where} (${how}):\n→ ${body}`)
      } catch (error) {
        const text = `Reply for ${name} saved. Couldn't notify the lead: ${message(error)}. Don't send the reply again.`
        console.error(`lead: ${text}`, error)
        await superego.threads.notice(id, { text, failed: true, agent: false }).catch((failure: unknown) => {
          console.error('lead: showing the relay failure failed:', failure)
          superego.problem(`${text} Couldn't show this in the thread: ${message(failure)}`)
        })
      }
      return null
    },
  }))

  // How a lane's work stands for landing, for Land in its own thread: none for a thread that isn't one of its lanes.
  superego.method(LANDING, async ({ id, lane, there }): Promise<LaneLanding | null> => {
    await ownLead(id)
    if (!await ownLane(id, lane, there)) return null
    return landing(id, lane, there)
  }, { params: obj({ id: str(), lane: str(), there: opt(str()) }) })
}
