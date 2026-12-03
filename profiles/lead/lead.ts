// Lead's daemon half, for the threads of its profile (and of profiles extending it): the leads.
// - Lanes: lane_start (a child thread, without the thread tools, in a worktree if asked; beyond the cap, queued),
//   lane_send (one held note per working lane, delivered when it's free), lane_drop_note, lane_read, lane_list,
//   lane_archive.
// - The board (`lead.board`, scoped by lead): what each lane is doing, the watchdog's stalls, held notes, the queue,
//   each lane's changes (worktrees.status), its reports kept until dismissed, the plan and the decisions (board_*).
// - A tick (every 30s, and as a turn ends, a thread is archived or asks) keeps it current: it tells the lead of a stall
//   once and of a queued lane started, delivers held notes, records reports and starts queued lanes as slots free up.
import { randomUUID } from 'node:crypto'
import {
  arr, bool, defineAction, defineDaemonExtension, defineExtension, defineTool, lit, obj, opt, RpcError, str, union,
  type ThreadActivity, type ThreadInfo, type Worktree, type WorktreeChanges, type WorktreeStatus,
} from 'superego'
import {
  about, BOARD, describe, EMPTY_BOARD, hasWork, LANE_KINDS, LANES, LEAD_THREAD, MENTION, QUESTIONS, SETTINGS, type Board, type Decision,
  type HeldNote, type Known, type Lane, type LaneActivity, type Plan, type Question, type Report,
} from './shared.ts'
import { intentOf } from './intent.ts'
import { planOf, storedPlan, type PlanArgs } from './graph.ts'

const MINUTE = 60_000
/** How often an archived lane in the plan is read again (its worktree) when nothing says it changed. */
const REREAD = 10 * MINUTE
const ANSWER_CLIP = 6_000
const REPORT_ANSWER = 4_000
/** A decision's options take a number key each on the board, and Other… (an answer in words) the next: at most eight. */
const OPTIONS = 8

type Start = { prompt: string; title?: string; cwd?: string; profile?: string; worktree?: boolean }
/** A start waiting for a slot, by its id (named in the plan's lanes until it starts). */
type Queued = { args: Start; at: number; id: string }
/**
 * `reported`: by lane, the activity (activeAt) its last report was of, so each is recorded once, dismissed or not.
 * `warned`: by lane, the activity (activeAt) its last stall was told of, so each stall is told once, restarts too.
 */
type State = {
  queue?: Queued[]
  held?: Record<string, HeldNote>
  reports?: Report[]
  reported?: Record<string, number>
  warned?: Record<string, number>
  plan?: Plan
  decisions?: Decision[]
}

export type LeadOptions = {
  /** How often it looks: the watchdog, live activity, held notes, reports and the queue. */
  tickMs?: number
  /** A working lane with no progress for this long is stalled: the setting (in minutes) unless given. */
  stallMs?: number
  /** Lanes at once, before lane_start queues: the setting unless given. */
  cap?: number
}

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const linkTo = (t: { id: string; title: string }) => `[${t.title.replace(/[[\]]/g, '')}](thread:${t.id})`
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / MINUTE))} min`
/** A lane's tool call as the board has it: what its command is at, the command itself left out. */
const onBoard = ({ command, ...call }: ThreadActivity): LaneActivity => {
  const intent = command ? intentOf(command) : undefined
  return intent ? { ...call, intent } : call
}
const doing = (activity: LaneActivity | undefined) => activity ? `, in ${activity.tool}${activity.subject ? ` (\`${activity.subject}\`)` : ''}` : ''
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Whether it takes a slot: working, waiting on the user, or just started and not yet going. */
const running = (t: ThreadInfo, now: number) => !t.archived &&
  (t.status.state === 'working' || t.status.state === 'blocked' || (t.status.state === 'idle' && now - t.createdAt < MINUTE && t.activeAt <= t.createdAt))

/** How a lane stands as a report, if it's one: it answered, failed, or waits on a question. Not while it works or signs in. */
function outcomeOf(t: ThreadInfo, now: number): Report['outcome'] | undefined {
  const { state, kind } = t.status
  if (state === 'working' || (state === 'blocked' && kind === 'auth') || (state === 'idle' && running(t, now))) return undefined
  return state === 'blocked' ? 'question' : state === 'error' ? 'error' : 'done'
}

/** Schedules' list of a thread's schedules (`schedules.list`), as much of each as the board reads. */
const SCHEDULES = 'schedules.list'
const SCHEDULES_EXTENSION = 'schedules'
type Schedule = { id: string; label: string; next: number | null; paused: boolean; ended?: unknown }
/** A thread's id, as against a title: the plan names lanes by either. */
const idLike = (ref: string) => /^\d+$/.test(ref)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** How a thread ended, if it can be told: it finished (a run of its own done), or failed. */
const endedOf = (t: ThreadInfo): Known['ended'] =>
  t.status.state === 'error' ? 'error' : t.status.state === 'done' || (t.status.state === 'idle' && t.activeAt > t.createdAt) ? 'done' : undefined

const withoutKey = <T>(record: Record<string, T> | undefined, key: string) => {
  const { [key]: _, ...rest } = record ?? {}
  return rest
}

export function lead({ tickMs = 30_000, stallMs, cap }: LeadOptions = {}) {
  return defineDaemonExtension({
    ...about,
    // Declared, so Settings → Lead is there before any Lead thread has run.
    settings: [{
      id: 'lead', title: 'Lead',
      settings: [
        { key: SETTINGS.cap, title: 'Lanes at once', description: 'More wait their turn.', default: 4, type: { type: 'number', min: 1, max: 20, step: 1 } },
        { key: SETTINGS.stalled, title: 'Stalled after', description: 'Minutes without progress before the lead is told.', default: 15, type: { type: 'number', min: 1, max: 240, step: 1 } },
        {
          key: SETTINGS.profile, title: 'Lanes run as', description: "If the folder's default is a Lead, lanes run with no profile instead.",
          default: null, type: { type: 'profile', nullLabel: "The folder's default" },
        },
      ],
    }],
    setup(superego) {
      const capOf = () => cap ?? superego.settings.get<number>(SETTINGS.cap)
      const stallOf = () => stallMs ?? superego.settings.get<number>(SETTINGS.stalled) * MINUTE

      // Each lead's state, its plan read tolerantly as it's read (one a version before kept, as the plan it is now; one
      // that won't read, none, said once on the console): no stored shape reaches the board or the tools as it was.
      const stored = superego.state<State>()
      const unread = new Set<string>()
      const tidy = (leadId: string, s: State | undefined): State | undefined => {
        if (!s?.plan) return s
        const { plan, problem } = storedPlan(s.plan)
        if (problem && !unread.has(leadId)) {
          unread.add(leadId)
          console.warn(`lead: ${leadId}'s stored plan can't be read (${problem}): the board shows none until it plans again`)
        }
        const { plan: _, ...rest } = s
        return plan ? { ...rest, plan } : rest
      }
      const state = {
        get: async (leadId: string) => tidy(leadId, await stored.get(leadId)),
        update: (leadId: string, edit: (s: State | undefined) => State | undefined) => stored.update(leadId, (s) => edit(tidy(leadId, s))),
      }
      /** What each lead's board shows besides what the window knows of threads. */
      const board = superego.scopedValue<Board>(BOARD, EMPTY_BOARD)
      const answerOf = (id: string) => superego.threads.lastAnswer(id).catch((error: unknown) => {
        console.error(`lead: reading ${id}'s answer failed:`, error)
        return undefined
      })
      const activityOf = (id: string) => superego.threads.activity(id).catch((error: unknown) => {
        console.error(`lead: reading what ${id} is doing failed:`, error)
        return undefined
      })

      /** This machine's thread `id`, unless it's gone (or archived, unless `archived`). */
      async function live(id: string, archived = false) {
        const thread = await superego.threads.get(id).catch((error: unknown) => {
          if (error instanceof RpcError && error.kind === 'not_found') return undefined
          throw error
        })
        return thread && (archived || !thread.archived) ? thread : undefined
      }

      /** Tell a lead what happened, and wake it to act on it. */
      async function tell(leadId: string, words: string) {
        const { held } = await superego.threads.notice(leadId, { text: words, wake: true })
        if (held) console.error(`lead: ${leadId} not woken: ${held}`)
      }
      /** The user did something on the board the lead should hear of: their words, as a message. */
      const relay = (leadId: string, words: string) => superego.threads.send(leadId, words, { whenBusy: 'followUp' })

      /** A lane's worktree as it stands (worktrees.status): undefined for one without; rejects when git can't tell. */
      async function worktreeOf(t: ThreadInfo): Promise<WorktreeStatus | undefined> {
        if (!t.facts?.worktrees) return undefined
        return (await superego.call('worktrees.status', { thread: t.id }) as WorktreeStatus | null) ?? undefined
      }
      /** Its worktree, or undefined when it can't be read: logged, and said on its row where there is one (`problems`). */
      const triedTree = (t: ThreadInfo, problems?: Record<string, string>) => worktreeOf(t).catch((error: unknown) => {
        console.error(`lead: reading ${t.id}'s worktree failed:`, error)
        if (problems) problems[t.id] = `Its worktree can't be read: ${message(error)}`
        return undefined
      })
      /** A lane's report as it stands: what it said (its answer, error or question) and what its branch changed. */
      async function reportOf(lane: ThreadInfo, outcome: Report['outcome'], at: number): Promise<Report | undefined> {
        const answer = outcome === 'done' ? await answerOf(lane.id) : lane.status.msg
        // Idle with nothing said: not started yet, more likely than finished.
        if (!answer && lane.status.state === 'idle') return undefined
        const tree = await triedTree(lane)
        return {
          id: lane.id, title: lane.title, at, outcome, answer: (answer ?? '').trim().slice(0, REPORT_ANSWER),
          ...(tree ? { branch: tree.branch, work: hasWork(tree), merged: tree.merged, ...(tree.changes.files.length ? { changes: tree.changes } : {}) } : {}),
        }
      }

      const queuedOf = (s: State | undefined) => (s?.queue ?? []).map((q) => ({ id: q.id, title: q.args.title ?? q.args.prompt.slice(0, 60), at: q.at }))
      /** What the board shows straight from a lead's state: the queue, held notes, reports, plan and decisions. */
      const kept = (s: State | undefined) => ({
        queued: queuedOf(s),
        held: s?.held ?? {},
        reports: s?.reports ?? [],
        decisions: s?.decisions ?? [],
        ...(s?.plan ? { plan: s.plan } : {}),
      })
      /**
       * Change a lead's state, and its board with it at once rather than on the next tick; `known`: what's just been
       * learnt of the plan's lanes, merged into the board's.
       */
      async function keep(leadId: string, edit: (s: State) => State, known?: Record<string, Known>) {
        await state.update(leadId, (s) => edit(s ?? {}))
        const next = await state.get(leadId)
        board.update(leadId, (b) => {
          const { plan: _, ...rest } = b ?? EMPTY_BOARD
          const merged = known && Object.fromEntries(Object.entries(known).map(([ref, k]) => [ref, { ...rest.known[ref], ...k }]))
          return { ...rest, ...(merged ? { known: { ...rest.known, ...merged } } : {}), ...kept(next) }
        })
        return next
      }

      /**
       * Clear a lead's board once the work is done: the reports of lanes done with (finished, failed or archived), the
       * answered decisions and the plan. Running lanes (stalled or asking too), open decisions, held notes and queued
       * starts stay.
       */
      async function clear(leadId: string) {
        const at = Date.now()
        const live = (await superego.threads.list()).filter((t) => t.parent === leadId && running(t, at)).map((t) => t.id)
        let cleared = { reports: 0, decisions: 0, plan: false }
        await keep(leadId, ({ plan, ...s }) => {
          const reports = (s.reports ?? []).filter((r) => live.includes(r.id))
          const decisions = (s.decisions ?? []).filter((d) => !d.answer)
          cleared = { reports: (s.reports ?? []).length - reports.length, decisions: (s.decisions ?? []).length - decisions.length, plan: Boolean(plan) }
          return { ...s, reports, decisions }
        })
        return cleared
      }

      /** The lead whose tool call this is. */
      const leadOf = (conversationId: number) => {
        const id = superego.threads.of(conversationId)
        if (!id) throw new Error("Only a thread can use Lead's tools")
        return id
      }

      /**
       * Start a lane: as the profile given, else the one the setting names, else the folder's default unless that's a
       * Lead (then none). A Lead never starts another of itself: one named that is, or extends, a Lead is refused.
       * Without the thread tools, always.
       */
      async function startLane(leadThread: ThreadInfo, { worktree, profile, ...args }: Start) {
        const cwd = args.cwd ?? leadThread.cwd
        const given = profile?.trim()
        const named = given || superego.settings.get<string | null>(SETTINGS.profile)?.trim()
        if (named) {
          const found = await superego.profiles.find(cwd, named)
          const where = given ? '' : ' (Settings → Lead → Lanes run as)'
          if (!found) throw new Error(`No profile ${named}${where} for ${cwd}`)
          if (found.mine) throw new Error(`Lanes can't run as a Lead, and ${named}${where} is one`)
        }
        const as = named ? { profile: named } : (await superego.profiles.defaultFor(cwd))?.mine ? { noProfile: true } : {}
        return await superego.threads.start({
          ...args, cwd, parent: leadThread.id, without: ['thread-tools'], ...as,
          ...(worktree !== undefined ? { options: { worktrees: worktree } } : {}),
        })
      }

      /**
       * A lead's slots, taken one at a time: lane_start and the queue's turn each count what runs and start in it,
       * so the two never start a lane over the cap together.
       */
      const slotLocks = new Map<string, Promise<unknown>>()
      function withSlots<T>(leadId: string, work: () => Promise<T>): Promise<T> {
        const run = (slotLocks.get(leadId) ?? Promise.resolve()).then(work)
        const held = run.catch(() => {}).finally(() => { if (slotLocks.get(leadId) === held) slotLocks.delete(leadId) })
        slotLocks.set(leadId, held)
        return run
      }
      /** How many of a lead's lanes take a slot now. */
      const busyOf = async (leadId: string, at = Date.now()) =>
        (await superego.threads.list()).filter((t) => t.parent === leadId && running(t, at)).length

      /** Send a lane a message from its lead (signed as from it). */
      async function sendToLane(leadThread: ThreadInfo, laneId: string, body: string) {
        await superego.threads.send(laneId, body.trim(), { whenBusy: 'followUp', from: leadThread.id })
      }

      /**
       * Archived lanes of plans, as last read: read again only once archived anew or said merged elsewhere
       * (`worktrees.merged`, on its worktree's facts), or every 10 minutes, not on every tick.
       */
      const archivedKnown = new Map<string, { key: string; at: number; known: Known }>()
      /** Plan lanes naming a thread that isn't here, logged once each; leads told schedules is off, once each. */
      const missing = new Set<string>()
      const schedulesOff = new Set<string>()
      /** What's known of an archived thread: how it ended, whether its worktree has work of its own and that's merged. */
      async function archivedOf(thread: ThreadInfo, at: number): Promise<Known> {
        const tree = thread.facts?.worktrees as Worktree | undefined
        const key = `${thread.archivedAt ?? ''}:${tree?.merged ?? ''}`
        const cached = archivedKnown.get(thread.id)
        if (cached && cached.key === key && at - cached.at < REREAD) return cached.known
        const status = await worktreeOf(thread)
        const ended = endedOf(thread)
        const known: Known = {
          ...(ended ? { ended } : {}),
          work: status ? hasWork(status) : null,
          ...(status ? { merged: status.merged } : {}),
        }
        archivedKnown.set(thread.id, { key, at, known })
        return known
      }
      /**
       * What the window can't see of the plan's lanes: each thread's title (archived ones too), how an archived one
       * ended and whether its work is merged (`merged`: the live lanes', this tick's), and a scheduled lane's next check,
       * from the lead's schedules (or its own thread's), each by its label or id. What can't be read is said on the
       * lane's row (`problems`).
       */
      async function knownOf(leadThread: ThreadInfo, plan: Plan | undefined, inUse: ThreadInfo[], merged: Record<string, boolean>, problems: Record<string, string>) {
        const known: Record<string, Known> = {}
        if (!plan) return known
        const at = Date.now()
        const schedulesOn = superego.extensions().some((e) => e.name === SCHEDULES_EXTENSION && e.on)
        const schedulesOf = new Map<string, Promise<Schedule[]>>()
        const scheduled = (thread: string) => {
          if (!schedulesOf.has(thread)) schedulesOf.set(thread, superego.call(SCHEDULES, { thread }) as Promise<Schedule[]>)
          return schedulesOf.get(thread)!
        }
        for (const lane of plan.waves.flatMap((w) => w.lanes)) {
          const { ref } = lane
          const k: Known = {}
          try {
            const thread = inUse.find((t) => t.id === ref) ?? (idLike(ref) ? await live(ref, true) : undefined)
            if (thread) {
              k.title = thread.title
              k.thread = true
              if (thread.archived) Object.assign(k, { archived: true }, await archivedOf(thread, at))
              else {
                archivedKnown.delete(ref)
                if (merged[ref] !== undefined) k.merged = merged[ref]
              }
            } else if (idLike(ref)) {
              k.missing = true
              if (!missing.has(ref)) console.error(`lead: ${leadThread.id}'s plan names thread ${ref}, which isn't on this machine`)
              missing.add(ref)
            }
            if (lane.kind === 'scheduled' && !schedulesOn) {
              k.schedulesOff = true
              if (!schedulesOff.has(leadThread.id)) console.error(`lead: ${leadThread.id}'s plan has a scheduled lane, but the schedules extension is off`)
              schedulesOff.add(leadThread.id)
            } else if (lane.kind === 'scheduled') {
              schedulesOff.delete(leadThread.id)
              const match = (list: Schedule[]) => list.find((s) => !s.ended && s.id === ref) ?? list.find((s) => !s.ended && same(s.label, lane.title ?? ref))
              const s = match(await scheduled(leadThread.id)) ?? (thread ? match(await scheduled(thread.id)) : undefined)
              if (s) {
                k.next = s.paused ? null : s.next
                k.schedule = s.label
                if (s.id === ref) k.title ??= s.label
              }
            }
          } catch (error) {
            console.error(`lead: reading ${leadThread.id}'s plan lane ${ref} failed:`, error)
            problems[ref] = `It can't be read: ${message(error)}`
          }
          known[ref] = k
        }
        return known
      }

      async function tick() {
        const all = await superego.threads.list()
        const leads = (await superego.threads.list({ mine: true })).filter((t) => !t.archived)
        for (const leadThread of leads) {
          if (superego.signal.aborted) return
          // One lead's trouble doesn't keep the others from their tick. A tick the daemon stopped under (its threads
          // closed as it shuts down or restarts) failed for that alone: nothing to say.
          try { await tickLead(leadThread, all) } catch (error) { if (!superego.signal.aborted) console.error(`lead: the tick failed for ${leadThread.id}:`, error) }
        }
        for (const id of board.scopes()) if (!leads.some((l) => l.id === id)) board.delete(id)
      }

      async function tickLead(leadThread: ThreadInfo, all: ThreadInfo[]) {
        const at = Date.now()
        const lanes = all.filter((t) => t.parent === leadThread.id && !t.archived)
        const notes: string[] = []

        // What each working lane is doing, and the watchdog over them.
        const activity: Board['activity'] = {}
        const stalled: Board['stalled'] = {}
        const stall = stallOf()
        const told = (await state.get(leadThread.id))?.warned ?? {}
        const warned: Record<string, number> = {}
        for (const lane of lanes) {
          if (lane.status.state !== 'working') continue
          const call = await activityOf(lane.id)
          const now = call && onBoard(call)
          if (now) activity[lane.id] = now
          if (at - lane.activeAt < stall) continue
          stalled[lane.id] = { since: lane.activeAt, ...(now ? { activity: now } : {}) }
          warned[lane.id] = lane.activeAt
          if (told[lane.id] === lane.activeAt) continue
          notes.push(`${linkTo(lane)} has made no progress for ${minutes(at - lane.activeAt)}${doing(now)}.`)
        }
        // Kept with the lead: a stall told before a restart isn't told again.
        if (JSON.stringify(told) !== JSON.stringify(warned)) await state.update(leadThread.id, (s) => ({ ...s, warned }))

        // Held notes: dropped for lanes gone; delivered, as one message, to a lane that's free.
        for (const [laneId, held] of Object.entries((await state.get(leadThread.id))?.held ?? {})) {
          const lane = lanes.find((l) => l.id === laneId)
          if (lane && (lane.status.state === 'working' || lane.status.state === 'blocked')) continue
          await state.update(leadThread.id, (s) => ({ ...s, held: withoutKey(s?.held, laneId) }))
          if (!lane) continue
          try {
            await sendToLane(leadThread, lane.id, held.text)
          } catch (error) {
            notes.push(`Couldn't deliver the held note to ${linkTo(lane)}: ${message(error)}`)
          }
        }

        // Reports: a lane that answered, failed or came to ask something since it was last reported.
        const liveIds = new Set(lanes.map((l) => l.id))
        for (const lane of lanes) {
          const outcome = outcomeOf(lane, at)
          if (!outcome || ((await state.get(leadThread.id))?.reported?.[lane.id] ?? -1) >= lane.activeAt) continue
          const report = await reportOf(lane, outcome, at)
          if (!report) continue
          await state.update(leadThread.id, (s) => ({
            ...s,
            reports: [report, ...(s?.reports ?? []).filter((r) => r.id !== lane.id)],
            reported: Object.fromEntries([...Object.entries(s?.reported ?? {}).filter(([id]) => liveIds.has(id)), [lane.id, lane.activeAt]]),
          }))
        }

        // What each worktree lane's branch has changed so far, and whether it's merged.
        const changes: Record<string, WorktreeChanges> = {}
        const problems: Record<string, string> = {}
        const merged: Record<string, boolean> = {}
        for (const lane of lanes) {
          const status = await triedTree(lane, problems)
          if (status?.changes.files.length) changes[lane.id] = status.changes
          if (status) merged[lane.id] = status.merged
        }

        // Queued starts, as slots free up.
        await withSlots(leadThread.id, async () => {
          let slots = capOf() - await busyOf(leadThread.id)
          let queue = (await state.get(leadThread.id))?.queue ?? []
          while (slots > 0 && queue.length) {
            const [next, ...rest] = queue as [Queued, ...Queued[]]
            queue = rest
            await state.update(leadThread.id, (s) => ({ ...s, queue: (s?.queue ?? []).filter((q) => q.id !== next.id) }))
            try {
              const lane = await startLane(leadThread, next.args)
              // Its lane in the plan, named by its queue id, is the thread's now; so is what waits on it.
              const named = (ref: string) => ref === next.id ? lane.id : ref
              await state.update(leadThread.id, (s) => ({
                ...s,
                ...(s?.plan ? { plan: { ...s.plan, waves: s.plan.waves.map((w) => ({ ...w, lanes: w.lanes.map((l) => ({ ...l, ref: named(l.ref), ...(l.after ? { after: l.after.map(named) } : {}) })) })) } } : {}),
                ...(s?.decisions ? { decisions: s.decisions.map((d) => ({ ...d, about: d.about.map(named) })) } : {}),
              }))
              notes.push(`Started ${linkTo(lane)} (id ${lane.id}) from the queue${rest.length ? `; ${rest.length} still queued` : ''}.`)
              slots--
            } catch (error) {
              notes.push(`Couldn't start the queued "${next.args.title ?? next.id}": ${message(error)}`)
            }
          }
        })

        // What the lead itself is at, when it's a check, a build, a push…: the Now line says so.
        const ownCall = leadThread.status.state === 'working' ? await activityOf(leadThread.id) : undefined
        const own = ownCall && onBoard(ownCall)

        if (superego.signal.aborted) return
        // Read again: a decision, plan or held note may have come since, and the board shouldn't lose it until the next tick.
        const now = await state.get(leadThread.id)
        const known = await knownOf(leadThread, now?.plan, all, merged, problems)
        board.set(leadThread.id, { activity, stalled, changes, problems, known, ...(own?.intent ? { own } : {}), ...kept(now) })
        if (notes.length) await tell(leadThread.id, notes.join('\n\n'))
      }

      // One tick at a time; a failed one is logged and the next tries again. A poke during a tick has one more run
      // after it, so what changed after the tick read its state isn't left for the next interval.
      let ticking: Promise<void> | undefined
      let again = false
      const poke = () => {
        if (ticking) {
          again = true
          return ticking
        }
        ticking = (async () => {
          do {
            again = false
            // As a lead's own tick, one the daemon stopped under has nothing to say.
            await tick().catch((error) => { if (!superego.signal.aborted) console.error('lead: the tick failed:', error) })
          } while (again && !superego.signal.aborted)
        })().finally(() => { ticking = undefined })
        return ticking
      }
      const timer = setInterval(poke, tickMs)
      // Not awaited: setup stays quick, and doesn't wait on threads (whose profiles may be loading).
      const first = setTimeout(poke, 0)
      superego.signal.addEventListener('abort', () => { clearInterval(timer); clearTimeout(first) })
      // Promptly as a turn ends, a thread asks or is archived: held notes, reports and the queue move on at once.
      superego.thread({
        started: claiming(true),
        turnStart: claiming(false),
        turnEnd() { void poke() },
        archived() { void poke() },
        blocked() { void poke() },
      })

      superego.agent(defineExtension({ name: 'lead', tools: [...laneTools(), ...boardTools()] }))

      // Each machine's lead of a project is remembered by the project, as that machine's own setting (the Projects
      // sidebar opens it): a Lead thread at a project's top level is it as it starts there, and one used where this
      // machine names none (or one archived or gone) becomes it then. Another machine's lead is never touched. Failing
      // to remember it is the extension's problem, for the user to see (Settings, `superego extensions`).
      superego.projectSetting({
        key: LEAD_THREAD, title: 'Lead thread', schema: str(), machine: true,
        description: "The thread that leads this project on this machine, by its id: a Lead thread started here becomes it.",
      })
      const leadHere = (id: string) => superego.projects.get(id).machineSettings?.[superego.machine.id]?.[LEAD_THREAD]
      async function claim(t: ThreadInfo, always: boolean) {
        const id = t.project.id
        if (!id || t.parent) return
        const named = leadHere(id)
        if (named === t.id) return
        if (!always && typeof named === 'string' && named && await live(named)) return
        await superego.projects.update(id, { here: { [LEAD_THREAD]: t.id } })
      }
      function claiming(always: boolean) {
        return (t: ThreadInfo) => void claim(t, always).catch((error: unknown) => superego.problem(`Remembering ${t.title} (${t.id}) as its project's lead failed: ${message(error)}`))
      }
      // As the daemon starts: a project this machine names no lead of takes its most recently used Lead thread here (at
      // the project's top level, not archived), so each machine keeps the lead it had before leads were each machine's,
      // not only the machine the project's shared `leadThread` named (the one that claimed it last). That one isn't
      // asked: thread ids are each machine's, so it may name another machine's thread of an id this one has too.
      // The shared one goes, unless another machine names it as its own (that machine's start clears it): moved here,
      // left by another machine (each takes its own), or gone and archived everywhere.
      void (async () => {
        const mine = (await superego.threads.list({ mine: true })).filter((t) => !t.archived && !t.parent && t.project.id)
        for (const project of superego.projects.list()) {
          if (superego.signal.aborted) return
          try {
            const before = project.settings[LEAD_THREAD]
            const ours = mine.filter((t) => t.project.id === project.id).sort((a, b) => b.activeAt - a.activeAt)
            const adopt = leadHere(project.id) ? undefined : ours[0]
            const elsewhere = Object.entries(project.machineSettings ?? {}).some(([machine, own]) => machine !== superego.machine.id && own[LEAD_THREAD] === before)
            const clear = before !== undefined && !elsewhere
            if (!adopt && !clear) continue
            await superego.projects.update(project.id, {
              ...(clear ? { settings: { [LEAD_THREAD]: null } } : {}),
              ...(adopt ? { here: { [LEAD_THREAD]: adopt.id } } : {}),
            })
          } catch (error) {
            superego.problem(`Finding project ${project.name}'s lead on this machine failed: ${message(error)}`)
          }
        }
      })().catch((error: unknown) => superego.problem(`Finding each project's lead on this machine failed: ${message(error)}`))

      function laneTools() {
        return [
          defineTool({
            name: 'lane_start',
            description: 'Start a lane: a child thread working on its brief (`prompt`), in a worktree of its own with `worktree: true`. ' +
              'Beyond the lane cap it queues, and answers a queue id to name it by in board_plan. Lanes go without thread tools: ' +
              "they can't message each other. `profile`: what it runs as, if not the usual.",
            executionMode: 'sequential',
            parameters: obj({
              prompt: str({ minLength: 1 }),
              title: opt(str()),
              cwd: opt(str()),
              worktree: opt(bool()),
              profile: opt(str()),
            }),
            async execute(args: Start, api) {
              const leadThread = await superego.threads.get(leadOf(api.conversationId))
              const at = Date.now()
              const { busy, queued, most, lane, id } = await withSlots(leadThread.id, async (): Promise<{ busy: number; queued: number; most: number; lane?: ThreadInfo; id?: string }> => {
                const busy = await busyOf(leadThread.id, at)
                const queued = ((await state.get(leadThread.id))?.queue ?? []).length
                const most = capOf()
                if (busy < most && !queued) return { busy, queued, most, lane: await startLane(leadThread, args) }
                const id = `queued-${randomUUID().slice(0, 6)}`
                await keep(leadThread.id, (s) => ({ ...s, queue: [...(s.queue ?? []), { args, at, id }] }))
                return { busy, queued, most, id }
              })
              void poke()
              if (lane) return text(`Started ${linkTo(lane)} (id ${lane.id}). ${busy + 1} of ${most} lanes at work.`)
              return text(`Queued as ${id}: ${busy} of ${most} lanes at work${queued ? `, ${queued} queued before it` : ''}. It starts when one finishes, and you'll be told. ` +
                `Name it ${id} in board_plan's lanes; once it starts, it's its thread's.`)
            },
          }),
          defineTool({
            name: 'lane_send',
            description: 'Send a lane a follow-up. A lane that is free gets it now. One working or waiting on the user gets it as ' +
              'one held note, delivered when it is free: more sends add to the note, `replace: true` replaces it.',
            parameters: obj({ thread: str({ minLength: 1 }), text: str({ minLength: 1 }), replace: opt(bool()) }),
            async execute({ thread: laneId, text: body, replace }, api) {
              const id = leadOf(api.conversationId)
              const leadThread = await superego.threads.get(id)
              const lane = await superego.threads.get(laneId)
              if (lane.archived) throw new Error(`${linkTo(lane)} is archived; unarchive it first.`)

              // Free: delivered now (and a stale held note dropped).
              if (lane.status.state !== 'working' && lane.status.state !== 'blocked') {
                await keep(id, (s) => s.held?.[laneId] ? { ...s, held: withoutKey(s.held, laneId) } : s)
                await sendToLane(leadThread, lane.id, body)
                void poke()
                return text(`Sent to ${linkTo(lane)}.`)
              }

              // Busy: one held note, never a pile in its inbox.
              const now = Date.now()
              let held!: HeldNote
              await keep(id, (s) => {
                const before = s.held?.[laneId]
                held = !before || replace
                  ? { text: body.trim(), at: now, count: 1 }
                  : { text: `${before.text}\n\n---\n\n${body.trim()}`, at: now, count: before.count + 1 }
                return { ...s, held: { ...(s.held ?? {}), [laneId]: held } }
              })
              const how = lane.status.state === 'blocked'
                ? 'is waiting on the user'
                : `is working (last progress ${minutes(now - lane.activeAt)} ago${doing(await activityOf(lane.id))})`
              const note = held.count > 1 ? `Added to the held note (${held.count} in it)` : replace ? 'Replaced the held note' : 'Held your note'
              return text(`${linkTo(lane)} ${how}. ${note}: it goes as one message when the lane is free. ` +
                'No need to send again; lane_drop_note cancels it.')
            },
          }),
          defineTool({
            name: 'lane_drop_note',
            description: "Cancel a working lane's held note before it is delivered.",
            parameters: obj({ thread: str({ minLength: 1 }) }),
            async execute({ thread: laneId }, api) {
              const id = leadOf(api.conversationId)
              if (!(await state.get(id))?.held?.[laneId]) return text(`No note held for ${laneId}.`)
              await keep(id, (s) => ({ ...s, held: withoutKey(s.held, laneId) }))
              return text(`Dropped the note held for ${laneId}.`)
            },
          }),
          defineTool({
            name: 'lane_read',
            description: "Read a lane: its status, folder, the tool call it's in, any held note, and its last answer. Doesn't wait.",
            parameters: obj({ thread: str({ minLength: 1 }) }),
            async execute({ thread: laneId }, api) {
              const id = leadOf(api.conversationId)
              const lane = await superego.threads.get(laneId)
              const answer = await answerOf(lane.id)
              await superego.threads.noteRead(id, lane)
              const now = lane.status.state === 'working' ? await activityOf(lane.id) : undefined
              const held = (await state.get(id))?.held?.[lane.id]
              return text([
                `${linkTo(lane)} (id ${lane.id}): ${lane.status.state}${lane.status.msg ? `: ${lane.status.msg}` : ''}`,
                `Folder: ${lane.cwd}`,
                ...(now ? [`In: ${describe(now)}`] : []),
                ...(held ? [`Held note (${held.count}): ${held.text}`] : []),
                '',
                answer ? answer.slice(0, ANSWER_CLIP) : '(no answer yet)',
              ].join('\n'))
            },
          }),
          defineTool({
            name: 'lane_list',
            description: "List this lead's lanes, running and queued: status, folder and any held note.",
            parameters: obj({}),
            async execute(_, api) {
              const id = leadOf(api.conversationId)
              const mine = (await state.get(id)) ?? {}
              const lines = (await superego.threads.list()).filter((t) => t.parent === id && !t.archived).map((t) => {
                const held = mine.held?.[t.id]
                return `- ${linkTo(t)} (id ${t.id}): ${t.status.state}, ${t.cwd}${held ? ` [${plural(held.count, 'note')} held]` : ''}`
              })
              for (const q of mine.queue ?? []) lines.push(`- ${q.args.title ?? q.args.prompt.slice(0, 60)} (${q.id}): queued`)
              return text(lines.length ? lines.join('\n') : 'No lanes running or queued.')
            },
          }),
          defineTool({
            name: 'lane_archive',
            description: "Archive a finished lane (and its worktree, if nothing in it is uncommitted). Not one that's working or waiting.",
            parameters: obj({ thread: str({ minLength: 1 }) }),
            async execute({ thread: laneId }, api) {
              const id = leadOf(api.conversationId)
              const lane = await superego.threads.get(laneId)
              if (lane.status.state === 'working' || lane.status.state === 'blocked') {
                throw new Error(`${linkTo(lane)} is ${lane.status.state === 'working' ? 'working' : 'waiting on the user'}: it can't be archived now.`)
              }
              const { notes } = await superego.threads.archive(lane.id)
              await keep(id, (s) => s.held?.[lane.id] ? { ...s, held: withoutKey(s.held, lane.id) } : s)
              void poke()
              const extra = Object.values(notes).filter(Boolean).join('; ')
              return text(`Archived ${linkTo(lane)}.${extra ? ` ${extra}` : ''}`)
            },
          }),
        ]
      }

      /** `id`, if it's one of this half's leads: the board's reads and buttons reach no other thread. */
      async function ownLead(id: string) {
        if (!(await superego.threads.list({ mine: true })).some((t) => t.id === id)) throw new RpcError('not_found', `No Lead thread ${id}`)
        return id
      }

      // What the board asks, mentioned in a lead's message (the user talking it over in their own words): the agent is
      // told what it asks, its options and what it's about, and how to settle it.
      const optionsLine = (options: Decision['options']) => options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ` (${o.description})` : ''}`).join('; ')
      superego.mention(MENTION.decision, async ({ id, thread }) => {
        const asked = (await state.get(thread.id))?.decisions?.find((d) => d.id === id)
        if (!asked) return undefined
        return `${JSON.stringify(asked.question)}, asked with board_ask${asked.about.length ? `, about ${asked.about.map((a) => JSON.stringify(a)).join(', ')}` : ''}. ` +
          `Options: ${optionsLine(asked.options)}. ` +
          (asked.answer ? `Answered: ${JSON.stringify(asked.answer.text)}.` : `Open: once settled with the user, board_close it (id: ${JSON.stringify(id)}) with what was decided.`)
      }, { noun: 'decision on your board' })
      superego.mention(MENTION.laneAsk, async ({ id, thread }) => {
        const lane = await live(id)
        if (!lane || lane.parent !== thread.id || lane.status.state !== 'blocked') return undefined
        return `${linkTo(lane)} (id ${lane.id}) waits on the user${lane.status.msg ? `: ${JSON.stringify(lane.status.msg)}` : ''}. ` +
          'It is answered on the board, or in the lane; what you agree on, the user picks there.'
      }, { noun: "lane's question" })
      superego.method(QUESTIONS, async ({ id }): Promise<Question[]> => {
        await ownLead(id)
        const decisions = ((await state.get(id))?.decisions ?? []).filter((d) => !d.answer)
        const lanes = (await superego.threads.list()).filter((t) => t.parent === id && !t.archived && t.status.state === 'blocked' && t.status.kind !== 'auth')
        return [
          ...decisions.map((d): Question => ({ kind: MENTION.decision, id: d.id, label: d.question, detail: d.options.map((o) => o.label).join(' · ') })),
          ...lanes.map((t): Question => ({ kind: MENTION.laneAsk, id: t.id, label: t.status.msg?.split('\n')[0] ?? 'Waiting on you', detail: t.title })),
        ]
      }, { params: obj({ id: str() }) })

      // Each lane's last answer in a line, and whether its branch is merged; reported lanes' too, archived or not.
      superego.method(LANES, async ({ id }): Promise<Lane[]> => {
        await ownLead(id)
        const lanes = (await superego.threads.list()).filter((t) => t.parent === id)
        const gone = ((await state.get(id))?.reports ?? []).filter((r) => r.branch && !lanes.some((l) => l.id === r.id))
        const archived = (await Promise.all(gone.map((r) => superego.threads.get(r.id).catch((error: unknown) => {
          console.error(`lead: reading lane ${r.id} failed:`, error)
          return undefined
        })))).filter((t) => t !== undefined)
        return Promise.all([...lanes, ...archived].map(async (lane) => {
          const answer = lane.archived ? undefined : await answerOf(lane.id)
          const tree = await triedTree(lane)
          return {
            id: lane.id, answer: answer?.split('\n').find((l) => l.trim())?.slice(0, 160) ?? null,
            work: tree ? hasWork(tree) : null, merged: tree ? tree.merged : null,
          }
        }))
      }, { params: obj({ id: str() }) })

      // The board's buttons and keys.
      superego.action(defineAction({
        id: 'lead.dropNote', title: "Drop a lane's held note", expose: ['ui'],
        params: obj({ id: str(), lane: str() }),
        async run({ id, lane }) {
          await ownLead(id)
          await keep(id, (s) => s.held?.[lane] ? { ...s, held: withoutKey(s.held, lane) } : s)
          return null
        },
      }))

      // A report or an answered decision off the board (with neither: every report and answered decision).
      superego.action(defineAction({
        id: 'lead.dismiss', title: 'Dismiss a report or an answered decision', expose: ['ui'],
        params: obj({ id: str(), lane: opt(str()), decision: opt(str()) }),
        async run({ id, lane, decision }) {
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
          if (context.from) throw new RpcError('forbidden', "A thread can't clear the board for the user")
          await ownLead(id)
          const refs = lanes.flatMap((l) => l.ref ? [l.ref] : [])
          const threads = lanes.flatMap((l) => l.thread ? [l.thread] : [])
          const names = [...refs, ...threads, ...lanes.map((l) => l.title)]
          const named = (name: string) => names.some((n) => same(n, name))
          await keep(id, (s) => {
            const plan = s.plan && {
              ...s.plan,
              waves: s.plan.waves
                .map((w) => ({ ...w, lanes: w.lanes.filter((l) => !refs.includes(l.ref) && !threads.includes(l.ref)).map((l) => l.after ? { ...l, after: l.after.filter((a) => !named(a)) } : l) }))
                .filter((w) => w.lanes.length),
            }
            return {
              ...s,
              ...(plan ? { plan } : {}),
              reports: (s.reports ?? []).filter((r) => !threads.includes(r.id)),
              decisions: (s.decisions ?? []).filter((d) => !d.answer || !d.about.length || !d.about.every(named)),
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
        async run({ id }) {
          await clear(await ownLead(id))
          return null
        },
      }))

      // The user answers a decision: kept as answered, and the lead told. The window's alone: no thread answers as the user.
      superego.action(defineAction({
        id: 'lead.decide', title: 'Answer a decision on the board', expose: ['ui'],
        params: obj({ id: str(), decision: str(), text: str({ minLength: 1 }) }),
        async run({ id, decision, text: answer }, context) {
          if (context.from) throw new RpcError('forbidden', "A thread can't answer the board's decisions for the user")
          await ownLead(id)
          const asked = (await state.get(id))?.decisions?.find((d) => d.id === decision)
          if (!asked) throw new RpcError('not_found', 'That decision is no longer on the board')
          if (asked.answer) throw new RpcError('invalid', 'That decision is already answered')
          const words = answer.trim()
          await keep(id, (s) => ({
            ...s, decisions: (s.decisions ?? []).map((d) => d.id === decision ? { ...d, answer: { text: words, at: Date.now(), by: 'user' as const } } : d),
          }))
          await relay(id, `Decision ${decision}: ${asked.question}\n→ ${words}`)
          return null
        },
      }))

      // The user answered a lane's question on the board: the lead hears how.
      superego.action(defineAction({
        id: 'lead.relay', title: "Tell the lead how a lane's question was answered", expose: ['ui'],
        params: obj({ id: str(), lane: str(), question: str(), text: str() }),
        async run({ id, lane, question, text: answer }, context) {
          if (context.from) throw new RpcError('forbidden', "A thread can't answer for the user")
          await ownLead(id)
          // A lane gone since is named by its id.
          const thread = await superego.threads.get(lane).catch(() => undefined)
          await relay(id, `On the board, the user answered ${thread ? linkTo(thread) : lane}${question ? `: ${question}` : ''}\n→ ${answer}`)
          return null
        },
      }))

      function boardTools() {
        return [
          defineTool({
            name: 'board_plan',
            description: "Lay out the work on the board, the user's overview, drawn as a git graph: what landed on main, the " +
              'lanes at work branching off it, and the plan below, each lane merging into what waits on it. A title, a line on ' +
              'where it stands, and the waves in order, each with its lanes. A lane is a thread id, a queued start\'s id (it ' +
              'becomes the thread\'s as it starts), or a short title for one not started yet (plan again with its id once it ' +
              'is); as a string, or `{ ref, … }` to say more:\n' +
              '- `after`: the lanes it waits on (refs or titles). Left out, it waits on every lane of the wave before; `[]`, on ' +
              'nothing. Name what each waits on rather than putting odds and ends in a catch-all wave.\n' +
              '- `kind: \'gate\'`: it waits on the user\'s OK (a push, a release). Drawn "not asked yet" until you board_ask ' +
              'about it (`about: [its ref]`); the question is drawn on it, and once answered it shows decided, the answer under it. ' +
              "It's passed when you say so: plan it again with `landed: true` once it's through.\n" +
              '- `kind: \'scheduled\'` with `when`: it waits on the world ("when the mirror has 7.1.2"); its next check comes ' +
              'from your schedule whose label is its title (or whose id is its ref).\n' +
              '- `title`: its name, where the thread\'s isn\'t right (or for a title that looks like an id: "2026").\n' +
              '- `landed: true` (or `{ sha }`): done outside a lane (a step of your own, release notes), or before the plan.\n' +
              "A lane's thread shows landed by itself once its work is merged; done once it finished with nothing to land. " +
              'What a lane waits on comes before it in the plan. Replaces the last plan.',
            parameters: obj({
              title: opt(str()), summary: opt(str()),
              waves: arr(obj({
                title: opt(str()),
                lanes: arr(union([str({ minLength: 1 }), obj({
                  ref: str({ minLength: 1 }),
                  title: opt(str({ minLength: 1 })),
                  after: opt(arr(str({ minLength: 1 }))),
                  kind: opt(union(LANE_KINDS.map((k) => lit(k)))),
                  when: opt(str()),
                  landed: opt(union([lit(true), obj({ sha: str({ minLength: 1 }) })])),
                })])),
              })),
            }),
            async execute(args, api) {
              const leadId = leadOf(api.conversationId)
              // A lane named by its thread's id may be waited on by the thread's title, and is drawn by it at once.
              const titles: Record<string, string> = {}
              const known: Record<string, Known> = {}
              const missed: string[] = []
              for (const w of (args as PlanArgs).waves) {
                for (const lane of w.lanes) {
                  const ref = (typeof lane === 'string' ? lane : lane.ref).trim()
                  if (!idLike(ref)) continue
                  const thread = await live(ref, true)
                  if (thread) {
                    titles[ref] = thread.title
                    known[ref] = { title: thread.title, thread: true, ...(thread.archived ? { archived: true } : {}) }
                  } else if (typeof lane === 'string' || !lane.title) {
                    known[ref] = { missing: true }
                    missed.push(ref)
                  }
                }
              }
              const plan = planOf(args as PlanArgs, Date.now(), titles)
              await keep(leadId, (s) => ({ ...s, plan }), known)
              void poke()
              const lanes = plan.waves.reduce((n, w) => n + w.lanes.length, 0)
              const gone = missed.length
                ? ` ${missed.length === 1 ? `Thread ${missed[0]} isn't` : `Threads ${missed.join(', ')} aren't`} on this machine: drawn as ` +
                  `"Thread <id>", muted. If one is a name rather than a thread, give it a \`title\`.`
                : ''
              return text(`The board shows ${plural(plan.waves.length, 'wave')}, ${plural(lanes, 'lane')}.${gone}`)
            },
          }),
          defineTool({
            name: 'board_ask',
            description: 'Put a decision to the user on the board, with options they pick by number (or answer in words). ' +
              "It doesn't wait: their answer comes as a message, \"Decision <id>: <question> → <answer>\". `about`: the lanes " +
              'it concerns (ids or titles).',
            parameters: obj({
              question: str({ minLength: 1 }),
              options: arr(union([str({ minLength: 1 }), obj({ label: str({ minLength: 1 }), description: opt(str()) })]), { maxItems: OPTIONS }),
              about: opt(arr(str())),
            }),
            async execute({ question, options, about: concerns }, api) {
              const id = randomUUID().slice(0, 6)
              const decision: Decision = {
                id, question, about: concerns ?? [], at: Date.now(), call: api.callId,
                options: options.map((o) => typeof o === 'string' ? { label: o } : { label: o.label, ...(o.description ? { description: o.description } : {}) }),
              }
              await keep(leadOf(api.conversationId), (s) => ({ ...s, decisions: [...(s.decisions ?? []), decision] }))
              return text(`Decision ${id} is on the board. The user's answer comes as a message.`)
            },
          }),
          defineTool({
            name: 'board_close',
            description: 'Close a decision on the board that was settled in chat or no longer matters: shown answered, with the note.',
            parameters: obj({ id: str(), note: opt(str()) }),
            async execute({ id, note }, api) {
              const leadId = leadOf(api.conversationId)
              const asked = (await state.get(leadId))?.decisions?.find((d) => d.id === id)
              if (!asked) throw new Error(`No decision ${id} on the board`)
              if (asked.answer) return text(`Decision ${id} was already answered: ${asked.answer.text}`)
              await keep(leadId, (s) => ({
                ...s, decisions: (s.decisions ?? []).map((d) => d.id === id ? { ...d, answer: { text: note?.trim() || 'Settled', at: Date.now(), by: 'lead' as const } } : d),
              }))
              return text(`Closed decision ${id}.`)
            },
          }),
          defineTool({
            name: 'board_clear',
            description: 'Clear the board once the work is done: settled reports, answered decisions and the plan. Running lanes and open questions stay.',
            parameters: obj({}),
            async execute(_, api) {
              const { reports, decisions, plan } = await clear(leadOf(api.conversationId))
              const what = [reports && plural(reports, 'report'), decisions && plural(decisions, 'answered decision'), plan && 'the plan'].filter(Boolean)
              return text(what.length ? `Cleared ${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]} from the board.` : 'Nothing to clear.')
            },
          }),
        ]
      }
    },
  })
}

export default lead()
