// Lead's daemon half, for the threads of its profile (and of profiles extending it): the leads.
// - Lanes: lane_start (a child thread, without the thread tools, in a worktree if asked; beyond the cap, queued),
//   lane_send (one held note per working lane, delivered when it's free), lane_drop_note, lane_read, lane_dismiss_stall,
//   lane_list, lane_archive, lane_land. A lane may run on another machine this one reaches (`machine`): started there for the lead
//   (`parentAt`), in a worktree from this machine's main mirrored there, read and reported by the tick, landed here by
//   lane_land (land.ts; remote.ts has what those share).
// - The board (`lead.board`, scoped by lead): what each lane is doing, the watchdog's stalls (a working lane whose last
//   step is older than the setting; let be from the board or by lane_dismiss_stall), held notes, the queue,
//   each lane's changes (worktrees.status), its reports kept until dismissed, the plan and the decisions (board_*).
// - A tick (every 30s, and as a turn ends, a thread is archived or asks) keeps it current: it tells the lead of a stall
//   once and of a queued lane started, delivers held notes, records reports and starts queued lanes as slots free up.
import { createHash, randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, posix, relative, resolve, sep } from 'node:path'
import {
  arr, bool, defineAction, defineDaemonExtension, defineExtension, defineTool, describeReport, int, lit, obj, opt, RpcError, str, union,
  type Json, type MachineEntry, type ThreadActivity, type ThreadInfo, type Worktree, type WorktreeChanges, type WorktreeStatus,
} from 'superego'
import {
  about, BOARD, describe, EMPTY_BOARD, hasWork, LANDING, LANE_KINDS, LANES, LANES_MACHINE, LANES_PROFILE, MENTION, PANE, QUESTIONS, RETIRED, SETTINGS, STALLED_AFTER, STALLED_DEFAULT, type Board, type Decision,
  type DecisionOpen, type HeldNote, type Known, type Lane, type LaneActivity, type LaneLanding, type LeadPaused, type Plan, type Proof, type Question, type Report, type RemoteLane,
} from './shared.ts'
import { intentOf } from './intent.ts'
import { planOf, storedPlan, type PlanArgs } from './graph.ts'
import { clearStaleScratch, landingOf, lander, landTool, scratchIn, type LaneAt, type Mirrored } from './land.ts'
import { proofOf, type EntryLike } from './proof.ts'
import {
  isRemoteKey, landingFooter, laneMachine, machineError, machineNamed, mayRunOn, named, onMain, remoteKey, git, type Remote,
} from './remote.ts'

const MINUTE = 60_000
/** How often an archived lane in the plan is read again (its worktree) when nothing says it changed. */
const REREAD = 10 * MINUTE
const ANSWER_CLIP = 6_000
const REPORT_ANSWER = 4_000
/** How many of a lane's newest transcript entries its proof is read from. */
const PROOF_ENTRIES = 400
/** A decision's options take a number key each on the board, and Other… (an answer in words) the next: at most eight. */
const OPTIONS = 8
/** How many screenshots a decision shows, besides its options' own. */
const DECISION_IMAGES = 8

/** A file's path as given to the lead (relative to its folder, whole, or from home), whole. */
const wholePath = (folder: string, path: string) =>
  path === '~' ? homedir() : path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(folder, path)
/** Where `path` is, really, if it's a file there; else why not, in words. */
async function fileAt(path: string): Promise<{ real: string } | { problem: string }> {
  try {
    const info = await stat(path)
    return info.isFile() ? { real: await realpath(path) } : { problem: `${path} isn't a file` }
  } catch (error) {
    return { problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? `${path} isn't there` : `${path} can't be read: ${message(error)}` }
  }
}
/** `path` relative to `folder` when it's inside it (both real paths), else undefined. */
const inside = (folder: string, path: string) => path.startsWith(folder === sep ? folder : folder + sep) ? relative(folder, path) : undefined

/** A lane to start; `machine`, another machine's (once checked, by its daemon id). */
type Start = { prompt: string; title?: string; cwd?: string; profile?: string; worktree?: boolean; machine?: string }
/** A start waiting for a slot, by its id (named in the plan's lanes until it starts). */
type Launch = { id: string; project?: string; immediate?: boolean; warned?: boolean }
type Queued = { args: Start; at: number; id: string; launching?: Launch }
type Launching = Queued & { launching: Launch }
const marker = (id: string) => `Lane request: ${id}`
const retire = (s: State, request: Queued) => ({ ...s, queue: (s.queue ?? []).filter((q) => q.id !== request.id) })
/**
 * What the lead is to be told, kept until it has been (`State.outbox`); `wake`: it wakes the lead, else it's read on its
 * next turn; `quiet`: routine (a lane started from the queue, a machine back, a lane's report the lead acts on), so it
 * folds to a line in the thread and never makes it unread; `failed`: a lane failed (`Note.failed`), never routine.
 */
type Outgoing = { id: string; text: string; wake: boolean; quiet?: boolean; failed?: boolean }
/**
 * `reported`: by lane, the activity (activeAt) its last report was of, so each is recorded once, dismissed or not.
 * `warned`: by lane, the last step (`lastStep`) its stall was told of, so each stall is told once, restarts too.
 * `quiet`: by lane, a stall the user or the lead let be (its last step, `at`): off the board and out of what waits on
 * the user until the lane makes progress, or (`until`) until then, if it's still stalled.
 * `remote`: its lanes on other machines (`remoteKey`), each with what's been told of it. `unreachable`: by machine (its
 * daemon id), since when it couldn't be read; `awayTold`, those it's been told of, once each outage has lasted. Held
 * notes for a remote lane are by its key. `outbox`: what the tick recorded for the lead and hasn't told it yet: written
 * with the mark that it's been recorded (`reported`, `warned`…), dropped once it's told, so a tick stopped or failing in
 * between tells it on the next, once.
 */
export type State = {
  queue?: Queued[]
  held?: Record<string, HeldNote>
  /** Moved here before dispatch. Only a receipt or the user's resolution can remove it. */
  sending?: Record<string, HeldNote>
  reports?: Report[]
  reported?: Record<string, number>
  warned?: Record<string, number>
  quiet?: Record<string, Quiet>
  plan?: Plan
  decisions?: Decision[]
  remote?: Record<string, Remote>
  unreachable?: Record<string, number>
  awayTold?: string[]
  outbox?: Outgoing[]
  /** Structured pause on an external vendor quota/rate-limit rejection; cleared only by explicit user resume (`lead.resume`). */
  paused?: LeadPaused
  /** Quota rejection timestamps (`quota.at`) already resumed past, by thread id, so old failures don't re-pause. */
  quotaSeen?: Record<string, number>
  /** Local child lanes whose non-quota report arrived while paused (lane id → activeAt), to drain after restart if thread-reports' memory cleared. */
  pausedReports?: Record<string, number>
}

/** Its lanes whose last run failed, by key, as the board has them. */
type Failed = NonNullable<Board['failed']>
/** A stall let be: the lane's last step it was of, and until when, if not until the lane moves on. */
type Quiet = { at: number; until?: number }
/** Whether a stall since `since` is let be at `at`. */
const quieted = (q: Quiet | undefined, since: number, at: number) => Boolean(q && q.at === since && (q.until === undefined || at < q.until))

/**
 * A working lane's last step: the latest of its run's start (`activeAt`, which a run's steps don't move), its newest
 * messages' times and the tool call it's in now.
 */
export function lastStep(activeAt: number, entries: readonly EntryLike[], call: { since: number } | undefined) {
  const times = entries.flatMap((e) => (e.model ?? []).map((m) => (m as { timestamp?: unknown } | null)?.timestamp))
  return Math.max(activeAt, call?.since ?? 0, ...times.filter((t): t is number => typeof t === 'number'))
}
/** How many of a working lane's newest entries its last step is read from. */
const STEP_ENTRIES = 5

export type LeadOptions = {
  /** How often it looks: the watchdog, live activity, held notes, reports and the queue. */
  tickMs?: number
  /** A working lane with no progress for this long is stalled: its project's setting (in minutes) unless given. */
  stallMs?: number
  /** Lanes at once, before lane_start queues: the setting unless given. */
  cap?: number
  /** How long a machine with lanes is out of reach before the lead is told (a laptop waking, its links not yet back, isn't). */
  awayMs?: number
  /** For tests: the first `n` times the tick tells a lead fail, as a tick stopped after recording what it tells would. */
  failTells?: number
  /** For tests: how long a minute of a stall put off lasts (Remind me, lane_dismiss_stall's `minutes`). */
  minuteMs?: number
}

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const linkTo = (t: { id: string; title: string }) => `[${t.title.replace(/[[\]]/g, '')}](thread:${t.id})`
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / MINUTE))} min`
/** A lane's tool call as the board has it: what its command is at, the command itself left out. */
const onBoard = ({ command, ...call }: ThreadActivity): LaneActivity => {
  const intent = command ? intentOf(command) : undefined
  return intent ? { ...call, intent } : call
}
/** The tool call a lane is in, in words: its tool, and what it's at. */
const callWords = (activity: LaneActivity) => `${activity.tool}${activity.subject ? ` (\`${activity.subject}\`)` : ''}`
const doing = (activity: LaneActivity | undefined) => activity ? `, in ${callWords(activity)}` : ''
/** A stall, as the lead is told it: one tool call running all along, or no progress at all. */
const stalledWords = (name: string, ms: number, activity: LaneActivity | undefined) => activity
  ? `${name} has been in ${callWords(activity)} for ${minutes(ms)}, with no other progress.`
  : `${name} has made no progress for ${minutes(ms)}.`
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
/** Names in words: "a, b and c". */
const listedNames = (names: readonly string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
/** A lane tool's `machine`: for a lane on another machine whose id a lane here (or on another) has too. */
const machineParam = () => opt(str({ description: "The lane's machine, for a lane on another machine whose id a lane here has too." }))
const clock = (at: number) => new Date(at).toTimeString().slice(0, 5)
/** What lane_start's `machine` may say for this one. */
const HERE = new Set(['here', 'local', 'this'])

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

type ThreadQuota = { reason: string; at: number; type?: string; resetsAt?: number }

/** Structured vendor quota rejection recorded by an external agent adapter on `thread.facts[kind].quota`, if any. */
function quotaOf(thread: ThreadInfo): ThreadQuota | undefined {
  const kind = thread.agent?.kind
  if (!kind) return undefined
  const fact = thread.facts?.[kind]
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return undefined
  const raw = (fact as { quota?: unknown }).quota
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { reason, at, type, resetsAt } = raw as Record<string, unknown>
  if (typeof reason !== 'string' || typeof at !== 'number') return undefined
  return {
    reason,
    at,
    ...(typeof type === 'string' ? { type } : {}),
    ...(typeof resetsAt === 'number' ? { resetsAt } : {}),
  }
}

/**
 * Find the newest unseen vendor quota rejection on an external-agent Lead or its local lanes on the same agent kind.
 * Returns undefined for native Superego Leads or when all rejections were already resumed past (`quotaSeen`).
 */
function detectQuotaPause(leadThread: ThreadInfo, lanes: readonly ThreadInfo[], current: State | undefined): LeadPaused | undefined {
  const kind = leadThread.agent?.kind
  if (!kind) return undefined
  const seen = current?.quotaSeen ?? {}
  let newest: LeadPaused | undefined
  for (const thread of [leadThread, ...lanes]) {
    if (thread.agent?.kind !== kind || thread.status.state !== 'error') continue
    const quota = quotaOf(thread)
    if (!quota || quota.at <= (seen[thread.id] ?? 0)) continue
    if (!newest || quota.at > newest.at) {
      newest = {
        kind: 'quota',
        agent: kind,
        agentTitle: leadThread.agent!.title,
        reason: quota.reason,
        at: quota.at,
        ...(quota.type ? { type: quota.type } : {}),
        ...(quota.resetsAt !== undefined ? { resetsAt: quota.resetsAt } : {}),
        source: { thread: thread.id, title: thread.title, role: thread.id === leadThread.id ? 'lead' : 'lane' },
      }
    }
  }
  return newest
}

export function lead({ tickMs = 30_000, stallMs, cap, awayMs = 2 * MINUTE, failTells = 0, minuteMs = MINUTE }: LeadOptions = {}) {
  return defineDaemonExtension({
    ...about,
    // Declared, so Settings → Agents & Profiles → Lanes is there before any project's conversation has run.
    settings: [{
      id: 'lead', title: 'Lanes',
      settings: [
        { key: SETTINGS.cap, title: 'Lanes at once', description: 'On each machine. More wait their turn.', default: 4, type: { type: 'number', min: 1, max: 20, step: 1 } },
        {
          key: SETTINGS.machines, title: 'Lanes may run on',
          description: 'Other machines a project may start lanes on, by name, comma-separated; none for none. Empty: every machine this one reaches.',
          default: '', type: { type: 'string', placeholder: 'Every machine this one reaches' },
        },
      ],
    }],
    setup(superego) {
      const capOf = () => cap ?? superego.settings.get<number>(SETTINGS.cap)
      /**
       * An external agent kind (Claude Agent, Antigravity) running this Lead thread, if any. External-agent Leads run
       * supervised local lanes one at a time on the parent's own installed agent, model and billing, releasing their
       * turn before a child starts; native Superego Leads are unchanged.
       */
      const externalAgent = (leadThread: ThreadInfo) => leadThread.agent?.kind
      const laneCapOf = (leadThread: ThreadInfo) => externalAgent(leadThread) ? 1 : capOf()
      /**
       * External-agent Lead threads currently inside an open turn (`turnStart` seen and `turnEnd` / `archived` not yet
       * seen). `deriveStatus` reports `blocked` over `working` when an open turn pauses for a vendor permission or
       * `ask_user`, so checking `status.state === 'working'` alone would drop the shared slot mid-turn, whereas
       * treating every `blocked` state as busy would deadlock auth waits or non-turn prompts with no open turn.
       */
      const openParentTurns = new Set<string>()
      const parentBusy = (leadThread: ThreadInfo) => Boolean(externalAgent(leadThread)) && (
        leadThread.status.state === 'working' ||
        (leadThread.status.state === 'blocked' && leadThread.status.kind !== 'auth' && openParentTurns.has(leadThread.id))
      )
      /** A lead's project's settings, if it's in one (and it's still here). */
      const projectOf = (leadThread: ThreadInfo) => {
        const id = leadThread.project.id
        if (!id) return undefined
        try { return superego.projects.get(id) } catch { return undefined }
      }
      /** How long a lead's lanes go without progress before they're stalled: its project's setting (Project settings → Stalled after). */
      const stallOf = (leadThread: ThreadInfo) => {
        if (stallMs !== undefined) return stallMs
        const minutes = projectOf(leadThread)?.settings[STALLED_AFTER]
        return (typeof minutes === 'number' ? minutes : STALLED_DEFAULT) * MINUTE
      }
      /** The profile a lead's lanes run as, unless it names one: its project's, this machine's (Project settings → Lanes run as). */
      const laneProfileOf = (leadThread: ThreadInfo) => {
        const named = projectOf(leadThread)?.machineSettings?.[superego.machine.id]?.[LANES_PROFILE]
        return typeof named === 'string' ? named.trim() || undefined : undefined
      }
      superego.projectSetting({
        key: LANES_PROFILE, title: 'Lanes run as', machine: true, profile: { nullLabel: "The folder's default" },
        description: "The profile this project's lanes started on this machine run as. If the folder's default runs lanes itself, they run with no profile.",
      })
      superego.projectSetting({
        key: STALLED_AFTER, title: 'Stalled after', schema: { type: 'integer', minimum: 1, maximum: 240 },
        description: `Minutes a lane goes without progress before the project's conversation is told. Not set: ${STALLED_DEFAULT}.`,
      })
      void carryOver().catch((error: unknown) => console.error('lead: carrying "Lanes run as" and "Stalled after" over into each project failed; tried again as it next starts:', error))

      /**
       * "Lanes run as" and "Stalled after" were this machine's settings: carried over once into each of its projects' own
       * (one a project has already stays), then retired, so none is left behind. A project made later starts unset.
       */
      async function carryOver() {
        const profile = superego.settings.get<Json>(RETIRED.profile) as Json | undefined
        const stalled = superego.settings.get<Json>(RETIRED.stalled) as Json | undefined
        if (profile === undefined && stalled === undefined) return
        const named = typeof profile === 'string' ? profile.trim() : ''
        const minutes = typeof stalled === 'number' && Number.isInteger(stalled) && stalled >= 1 && stalled <= 240 && stalled !== STALLED_DEFAULT ? stalled : undefined
        const carried: string[] = []
        for (const project of superego.projects.list()) {
          const here = named && project.machineSettings?.[superego.machine.id]?.[LANES_PROFILE] === undefined ? { here: { [LANES_PROFILE]: named } } : {}
          const settings = minutes !== undefined && project.settings[STALLED_AFTER] === undefined ? { settings: { [STALLED_AFTER]: minutes } } : {}
          if (!('here' in here) && !('settings' in settings)) continue
          await superego.projects.update(project.id, { ...here, ...settings })
          carried.push(project.name)
        }
        await superego.settings.retire(RETIRED.profile)
        await superego.settings.retire(RETIRED.stalled)
        if (carried.length) console.log(`lead: "Lanes run as" and "Stalled after" are each project's now: carried over into ${carried.join(', ')}`)
      }

      // Each lead's state, its plan read tolerantly as it's read (one a version before kept, as the plan it is now; one
      // that won't read, none, said once on the console): no stored shape reaches the board or the tools as it was.
      const stored = superego.state<State>()
      const unread = new Set<string>()
      const tidy = (leadId: string, s: State | undefined): State | undefined => {
        // Legacy snapshots need the same identity across reads before the next store edit persists it.
        for (const [key, note] of Object.entries(s?.held ?? {})) {
          if (!note.revision && s) {
            const revision = createHash('sha256').update(JSON.stringify(note)).digest('hex')
            s = { ...s, held: { ...s.held, [key]: { ...note, revision } } }
          }
        }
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
      superego.facts<State>(({ id, state: s }) => {
        const paused = s?.paused
        const quotaSeen = s?.quotaSeen?.[id]
        if (!paused && quotaSeen === undefined) return undefined
        return {
          ...(paused ? { paused } : {}),
          ...(quotaSeen !== undefined ? { quotaSeen } : {}),
        } as Json
      })
      /** What each lead's board shows besides what the window knows of threads. */
      const boards = superego.scopedValue<Board>(BOARD, EMPTY_BOARD)
      /** Each lead's lanes whose last run failed (here and on other machines), as its last tick found them. */
      const failedLanes = new Map<string, number>()
      /**
       * What waits on the user in each lead's thread besides its own status, as clients were last told it
       * (`facts.waiting`): its open decisions, its stalled lanes and its failed ones. Counted again as its board changes.
       */
      const waiting = new Map<string, number>()
      const recount = (leadId: string) => {
        const b = boards.get(leadId)
        const now = (b.paused ? 1 : 0) + Object.keys(b.unconfirmed ?? {}).length + b.decisions.filter((d) => !d.answer).length + Object.keys(b.stalled).length + (failedLanes.get(leadId) ?? 0)
        if ((waiting.get(leadId) ?? 0) === now) return
        if (now) waiting.set(leadId, now)
        else waiting.delete(leadId)
        superego.invalidate()
      }
      superego.waiting(({ id }) => waiting.get(id))
      const board = {
        set(leadId: string, next: Board) { boards.set(leadId, next); recount(leadId) },
        update(leadId: string, edit: (current: Board) => Board) { boards.update(leadId, edit); recount(leadId) },
        /** Forget a lead's board (a lead no longer: archived, or gone), and what waits in it. */
        forget(leadId: string) { boards.delete(leadId); failedLanes.delete(leadId); recount(leadId) },
        scopes: () => boards.scopes(),
      }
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

      /** Tell a lead what happened: woken to act on it, or (`wake` false) read on its next turn. */
      let failing = failTells
      async function tell(leadId: string, words: string, wake: boolean, quiet: boolean, failed: boolean) {
        if (failing > 0) {
          failing--
          throw new Error('Telling the lead failed (failTells)')
        }
        const { woke, held } = await superego.threads.notice(leadId, { text: words, ...(wake ? { wake: true } : {}), ...(quiet && !failed ? { quiet: true } : {}), ...(failed ? { failed: true } : {}) })
        if (held) console.error(`lead: ${leadId} not woken: ${held}`)
        return woke
      }
      /**
       * Record what a lead is to be told, in its outbox, with `mark` (what says it's recorded: `reported`, `warned`…) in
       * the same write: told by `flush`, at the tick's end or the next's.
       */
      async function post(leadId: string, words: string, { wake = true, quiet = false, failed = false, mark }: { wake?: boolean; quiet?: boolean; failed?: boolean; mark?: (s: State) => State } = {}) {
        await state.update(leadId, (s) => {
          const next = mark ? mark(s ?? {}) : s ?? {}
          return { ...next, outbox: [...(next.outbox ?? []), { id: randomUUID(), text: words, wake, ...(quiet ? { quiet } : {}), ...(failed ? { failed } : {}) }] }
        })
      }
      /**
       * Tell a lead what its outbox holds, as one message (waking it if any of it wakes; quiet if all of it is; a failure
       * if any of it is), then drop what was told.
       * For an external-agent Lead, waking the parent shares the single execution slot so it never overlaps a child lane.
       */
      async function flush(leadId: string) {
        const leadThread = await live(leadId)
        if (!leadThread) return
        if (!externalAgent(leadThread)) {
          const current = await state.get(leadId)
          if (current?.paused) return
          const out = current?.outbox ?? []
          if (!out.length) return
          await tell(leadId, out.map((o) => o.text).join('\n\n'), out.some((o) => o.wake), out.every((o) => o.quiet), out.some((o) => o.failed))
          const told = new Set(out.map((o) => o.id))
          await state.update(leadId, (s) => ({ ...s, outbox: (s?.outbox ?? []).filter((o) => !told.has(o.id)) }))
          return
        }
        await withSlots(leadId, async () => {
          const current = await state.get(leadId)
          if (current?.paused) return
          const out = current?.outbox ?? []
          if (!out.length) return
          const waking = out.some((o) => o.wake)
          const claimed = waking ? await claimParentSlot(leadId) : (await live(leadId) ? 'native' : 'gone')
          if (claimed === 'busy' || claimed === 'gone') return
          try {
            const woke = await tell(leadId, out.map((o) => o.text).join('\n\n'), waking, out.every((o) => o.quiet), out.some((o) => o.failed))
            if (claimed === 'claimed' && !woke) releaseSlotClaim(leadId, leadId)
          } catch (error) {
            if (claimed === 'claimed') releaseSlotClaim(leadId, leadId)
            throw error
          }
          const told = new Set(out.map((o) => o.id))
          await state.update(leadId, (s) => ({ ...s, outbox: (s?.outbox ?? []).filter((o) => !told.has(o.id)) }))
        })
      }
      /**
       * The user did something on the board the lead should hear of: their words, as a message.
       * When paused on a vendor usage limit, or when an external-agent Lead's single slot is occupied,
       * hold it in the outbox instead of waking into an exhausted plan or overlapping a running lane.
       */
      const relay = async (leadId: string, words: string) => {
        const leadThread = await live(leadId)
        if (!leadThread || !externalAgent(leadThread)) {
          if ((await state.get(leadId))?.paused) {
            await post(leadId, words, { wake: true })
            return
          }
          await superego.threads.send(leadId, words, { whenBusy: 'followUp' })
          return
        }
        const queued = await withSlots(leadId, async () => {
          const claimed = await claimParentSlot(leadId)
          if (claimed === 'busy') {
            await post(leadId, words, { wake: true })
            return true
          }
          if (claimed === 'gone') return false
          try {
            await superego.threads.send(leadId, words, { whenBusy: 'followUp' })
            return false
          } catch (error) {
            if (claimed === 'claimed') releaseSlotClaim(leadId, leadId)
            throw error
          }
        })
        if (queued) void poke()
      }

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
      /**
       * A lane's proof (proof.ts), from its transcript's newest `PROOF_ENTRIES` (oldest first): here, or through its
       * machine's link. Undefined when it can't be read: logged, and the report goes without.
       */
      async function proofFor(lane: string, answer: string | undefined, link?: MachineEntry): Promise<Proof | undefined> {
        try {
          let entries: EntryLike[]
          if (!link) entries = [...await superego.threads.entries(lane, PROOF_ENTRIES)].reverse()
          else {
            entries = []
            let before = Number.MAX_SAFE_INTEGER
            while (entries.length < PROOF_ENTRIES) {
              const page = await remoteCall<{ entries: EntryLike[]; more: boolean }>(link.id, 'thread.history', { thread: lane, before, limit: 200 })
              entries = [...page.entries, ...entries]
              if (!page.more || !page.entries.length) break
              before = Number(page.entries[0]!.id)
            }
          }
          return proofOf(entries, answer)
        } catch (error) {
          console.error(`lead: reading lane ${lane}'s proof${link ? ` on ${link.label}` : ''} failed:`, error)
          return undefined
        }
      }
      /** A lane's proof now, as lane_land weighs it: here, or there. */
      async function proofNow(at: LaneAt) {
        if (!at.remote) return proofFor(at.lane.id, await answerOf(at.lane.id))
        let said: { text: string | null }
        try {
          said = await remoteCall<{ text: string | null }>(at.remote.link.id, 'thread.lastAnswer', { thread: at.lane.id })
        } catch (error) {
          console.error(`lead: reading lane ${at.lane.id}'s answer on ${at.remote.label} for its proof failed:`, error)
          return undefined
        }
        return proofFor(at.lane.id, said.text ?? undefined, at.remote.link)
      }

      /** A lane's report as it stands: what it said (its answer, error or question), what its branch changed, its proof. */
      async function reportOf(lane: ThreadInfo, outcome: Report['outcome'], at: number): Promise<Report | undefined> {
        const answer = outcome === 'done' ? await answerOf(lane.id) : lane.status.msg
        // Idle with nothing said: not started yet, more likely than finished.
        if (!answer && lane.status.state === 'idle') return undefined
        const [tree, proof] = await Promise.all([triedTree(lane), proofFor(lane.id, answer)])
        return {
          id: lane.id, title: lane.title, at, outcome, answer: (answer ?? '').trim().slice(0, REPORT_ANSWER),
          ...(tree ? { branch: tree.branch, work: hasWork(tree), merged: tree.merged, ...(tree.changes.files.length ? { changes: tree.changes } : {}) } : {}),
          ...(proof ? { proof } : {}),
        }
      }

      const queuedOf = (s: State | undefined) => (s?.queue ?? []).map((q) => ({ id: q.id, title: q.args.title ?? q.args.prompt.slice(0, 60), at: q.at }))
      /** When each of a lead's lanes there was last reported (Board.reported). */
      const reportedOf = (s: State | undefined) => {
        const reported = Object.fromEntries(Object.entries(s?.remote ?? {}).flatMap(([key, r]) => r.reported === undefined ? [] : [[key, r.reported]]))
        return Object.keys(reported).length ? { reported } : {}
      }
      /** Its lanes there that reported done, as reports (by key): what their Proof cards show, until landed here. */
      const remoteReportsOf = (s: State | undefined) => {
        const reports = Object.entries(s?.remote ?? {}).flatMap(([key, r]): Report[] => r.outcome === 'done' && r.reported !== undefined && !r.archived && !r.taken
          ? [{ id: key, title: r.title, at: r.reported, outcome: 'done', answer: r.said ?? '', work: true, merged: Boolean(r.landed), ...(r.proof ? { proof: r.proof } : {}) }]
          : [])
        return reports.length ? { remoteReports: reports } : {}
      }
      // A persisted attempt with no live sender may have reached the lane. Never replay it on restart.
      const activeClaims = new Set<string>()
      /** What the board shows straight from a lead's state: the queue, held notes, reports, plan and decisions, when its lanes there were reported. */
      const kept = (s: State | undefined) => ({
        queued: queuedOf(s),
        held: s?.held ?? {},
        unconfirmed: Object.fromEntries(Object.entries(s?.sending ?? {}).filter(([, n]) => !activeClaims.has(n.revision))),
        unavailable: Object.keys(s?.held ?? {}).filter(key => {
          const r = s?.remote?.[key]
          return isRemoteKey(key) && (!r || r.taken || r.archived || s?.unreachable?.[r.machine])
        }),
        reports: s?.reports ?? [],
        decisions: s?.decisions ?? [],
        ...(s?.plan ? { plan: s.plan } : {}),
        ...(s?.paused ? { paused: s.paused } : {}),
        ...(s?.unreachable && Object.keys(s.unreachable).length ? { unreachable: s.unreachable } : {}),
        ...reportedOf(s),
        ...remoteReportsOf(s),
      })
      /** Work for a lead under one of its locks (`locks`), one at a time, in the order asked. */
      function locked<T>(locks: Map<string, Promise<unknown>>, leadId: string, work: () => Promise<T>): Promise<T> {
        const run = (locks.get(leadId) ?? Promise.resolve()).then(work)
        const held = run.catch(() => {}).finally(() => { if (locks.get(leadId) === held) locks.delete(leadId) })
        locks.set(leadId, held)
        return run
      }
      /**
       * A lead's board as its state has it, changed one at a time: what reads the state and changes the board after (the
       * tick, keep, a stall let be) does so in turn, so none sets the board from a state read before another's change.
       */
      const boardLocks = new Map<string, Promise<unknown>>()
      const withBoard = <T>(leadId: string, work: () => Promise<T>) => locked(boardLocks, leadId, work)

      /**
       * Change a lead's state, and its board with it at once rather than on the next tick; `known`: what's just been
       * learnt of the plan's lanes, merged into the board's.
       */
      function keep(leadId: string, edit?: (s: State) => State, known?: Record<string, Known>) {
        return withBoard(leadId, async () => {
          if (edit) await state.update(leadId, (s) => edit(s ?? {}))
          const next = await state.get(leadId)
          board.update(leadId, (b) => {
            const { plan: _, paused: _p, ...rest } = b ?? EMPTY_BOARD
            const merged = known && Object.fromEntries(Object.entries(known).map(([ref, k]) => [ref, { ...rest.known[ref], ...k }]))
            return { ...rest, ...(merged ? { known: { ...rest.known, ...merged } } : {}), ...kept(next) }
          })
          return next
        })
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

      /** Whether the lead's board currently has no work on it (no plan, paused state, decisions, reports, queued starts, or live lanes). */
      async function boardEmpty(leadId: string): Promise<boolean> {
        const s = await state.get(leadId)
        if (s?.paused || Object.keys(s?.held ?? {}).length || Object.keys(s?.sending ?? {}).length || s?.plan || s?.decisions?.length || s?.reports?.length || s?.queue?.length || Object.keys(s?.remote ?? {}).length) return false
        return !(await superego.threads.list()).some((t) => t.parent === leadId && !t.archived)
      }

      /** Open the lead's board beside it, unless it's open already. */
      async function showBoard(leadId: string) {
        try {
          const info = await superego.threads.get(leadId)
          if (info.panes?.some((p) => p.kind === PANE)) return
          await superego.dispatch('pane.open', { thread: leadId, kind: PANE })
        } catch (error) {
          console.error(`lead: opening ${leadId}'s board failed:`, error)
        }
      }

      /** The lead whose tool call this is. */
      const leadOf = (conversationId: number) => {
        const id = superego.threads.of(conversationId)
        if (!id) throw new Error("Only a thread can use Lead's tools")
        return id
      }

      /**
       * Start a lane: as the profile given, else the one its project's setting names, else the folder's default unless that's a
       * Lead (then none). A Lead never starts another of itself: one named that is, or extends, a Lead is refused.
       * Without the thread tools, always.
       *
       * For a Lead running on an external vendor agent (Claude Agent, Antigravity): always start the child on the same
       * installed agent, model and thinking as the parent (no profile override, no folder-default or project-setting
       * pinned profile override, no fallback to another provider), without thread-tools (no recursive delegation).
       */
      async function prepareLane(leadThread: ThreadInfo, { worktree, profile, ...args }: Start) {
        const cwd = args.cwd ?? leadThread.cwd
        const given = profile?.trim()
        if (externalAgent(leadThread)) {
          if (given) {
            throw new Error(`Lanes started by a ${leadThread.agent!.title} Lead run on the same agent and model as this thread, and can't override the profile (${given})`)
          }
          const model = leadThread.chosen?.model
          if (!model) {
            throw new Error(`Can't start a lane: this ${leadThread.agent!.title} Lead thread has no resolved model to inherit`)
          }
          if (!(await stat(cwd).then((s) => s.isDirectory(), () => false))) {
            throw new Error(`No folder ${cwd}`)
          }
          return (id?: string) => superego.threads.start({
            ...args, ...(id ? { prompt: `${args.prompt}\n\n${marker(id)}` } : {}), cwd, parent: leadThread.id, without: ['thread-tools'],
            model, ...(leadThread.chosen?.thinking ? { thinking: leadThread.chosen.thinking } : {}), noProfile: true,
            ...(worktree !== undefined ? { options: { worktrees: worktree } } : {}),
          })
        }
        const named = given || laneProfileOf(leadThread)
        if (named) {
          const found = await superego.profiles.find(cwd, named)
          const where = given ? '' : ' (Project settings → Lanes run as)'
          if (!found) throw new Error(`No profile ${named}${where} for ${cwd}`)
          if (found.mine) throw new Error(`Lanes can't run as a Lead, and ${named}${where} is one`)
        }
        const as = named ? { profile: named } : (await superego.profiles.defaultFor(cwd))?.mine ? { noProfile: true } : {}
        return (id?: string) => superego.threads.start({
          ...args, ...(id ? { prompt: `${args.prompt}\n\n${marker(id)}` } : {}), cwd, parent: leadThread.id, without: ['thread-tools'], ...as,
          ...(worktree !== undefined ? { options: { worktrees: worktree } } : {}),
        })
      }

      /**
       * A lead's slots, taken one at a time: lane_start, queued starts, held-note deliveries, outbox wakes,
       * board relays, and thread-reports all serialize through this lock so external-agent Leads never exceed 1 slot.
       */
      const slotLocks = new Map<string, Promise<unknown>>()
      const withSlots = <T>(leadId: string, work: () => Promise<T>) => locked(slotLocks, leadId, work)
      /** How many of a lead's lanes take a slot now. */
      const busyOf = async (leadId: string, at = Date.now()) =>
        (await superego.threads.list()).filter((t) => t.parent === leadId && running(t, at)).length

      const CLAIM_TTL = 10_000
      /**
       * For external-agent Leads, a slot claimed by a just-dispatched start/send/wake before `turnStart` flips
       * `status.state` to `'working'`. Cleared immediately once the target thread is working, gone, or its `activeAt`
       * advances past `beforeActiveAt` (meaning its turn already ran), or on dispatch error / TTL.
       */
      const slotClaimed = new Map<string, { thread?: string; beforeActiveAt?: number; at: number }>()
      const releaseSlotClaim = (leadId: string, thread?: string) => {
        const claim = slotClaimed.get(leadId)
        if (claim && (!thread || !claim.thread || claim.thread === thread)) slotClaimed.delete(leadId)
      }
      const clearSlotClaim = (thread: ThreadInfo) => {
        if (thread.parent) releaseSlotClaim(thread.parent, thread.id)
        releaseSlotClaim(thread.id, thread.id)
      }
      async function checkQuotaPause(leadThread: ThreadInfo, lanes: readonly ThreadInfo[]): Promise<boolean> {
        const before = await state.get(leadThread.id)
        const fresh = detectQuotaPause(leadThread, lanes, before)
        if (fresh && (!before?.paused || fresh.at > before.paused.at || fresh.source.thread !== before.paused.source.thread)) {
          await state.update(leadThread.id, (s) => ({ ...s, paused: fresh }))
          superego.invalidate()
        }
        return Boolean(fresh ?? before?.paused)
      }
      /**
       * Shared admission predicate for an external-agent Lead's single execution slot (called inside `withSlots`).
       * True when paused on quota, or when the parent, any local child lane, an unconfirmed local launch, or an
       * in-flight wake/send holds the slot.
       */
      async function externalSlotBusy(leadId: string, at = Date.now()): Promise<boolean> {
        const all = await superego.threads.list()
        const latestLead = all.find((t) => t.id === leadId && !t.archived)
        if (!latestLead || !externalAgent(latestLead)) return false
        const lanes = all.filter((t) => t.parent === leadId && !t.archived)
        if (await checkQuotaPause(latestLead, lanes)) return true
        const claim = slotClaimed.get(leadId)
        if (claim) {
          if (at - claim.at >= CLAIM_TTL) {
            slotClaimed.delete(leadId)
          } else if (claim.thread) {
            const target = all.find((t) => t.id === claim.thread && !t.archived)
            if (!target || target.status.state === 'working' || (claim.beforeActiveAt !== undefined && target.activeAt > claim.beforeActiveAt)) {
              slotClaimed.delete(leadId)
            } else {
              return true
            }
          } else {
            return true
          }
        }
        if (parentBusy(latestLead)) return true
        const current = await state.get(leadId)
        if ((current?.queue ?? []).some((q) => !q.args.machine && Boolean(q.launching))) return true
        if (lanes.some((t) => running(t, at))) return true
        return false
      }
      /**
       * Acquire the shared single execution slot for waking an external-agent Lead parent (called inside `withSlots`).
       * Reads the parent thread fresh inside the lock so `beforeActiveAt` is never stale from before a lock wait.
       */
      async function claimParentSlot(leadId: string): Promise<'claimed' | 'busy' | 'native' | 'gone'> {
        if ((await state.get(leadId))?.paused || await externalSlotBusy(leadId)) return 'busy'
        const latestLead = await live(leadId)
        if (!latestLead) return 'gone'
        if (!externalAgent(latestLead)) return 'native'
        if (parentBusy(latestLead)) return 'busy'
        slotClaimed.set(leadId, { thread: leadId, beforeActiveAt: latestLead.activeAt, at: Date.now() })
        return 'claimed'
      }

      // Shared admission methods used by `thread-reports` so child report wakes obey the exact same single-slot rule.
      superego.method('lead.claimSlot', async ({ id }) => {
        const isMine = (await superego.threads.list({ mine: true })).some((t) => t.id === id)
        if (!isMine) return { admitted: true, external: false }
        return withSlots(id, async () => {
          const claimed = await claimParentSlot(id)
          if (claimed === 'native' || claimed === 'gone') return { admitted: true, external: false }
          return { admitted: claimed === 'claimed', external: true }
        })
      }, { params: obj({ id: str() }) })
      superego.method('lead.releaseClaim', ({ id }) => {
        releaseSlotClaim(id, id)
        return null
      }, { params: obj({ id: str() }) })

      /** Send a lane a message from its lead (signed as from it). */
      async function sendToLane(leadThread: ThreadInfo, laneId: string, body: string) {
        await superego.threads.send(laneId, body.trim(), { whenBusy: 'followUp', from: leadThread.id })
      }

      // Lanes on other machines.
      const remoteCall = <T,>(link: string, method: string, params: unknown) => superego.machines.call(link, method, params) as Promise<T>
      /** The link to a machine, by its daemon id, if this one still reaches it. */
      const linkOf = (machine: string) => superego.machines.list().find((m) => m.machine?.id === machine)
      /** The "Lanes may run on" setting. */
      const allowedOn = () => superego.settings.get<string | null>(SETTINGS.machines)
      /** A message to a lane there from its lead, signed in words: a link would name a thread of that machine. */
      async function sendToRemote(leadThread: ThreadInfo, link: string, thread: string, body: string) {
        const text = `From the thread that started you, "${leadThread.title}" (thread ${leadThread.id} on ${superego.machine.name}):\n\n${body.trim()}`
        await remoteCall(link, 'thread.send', { thread, text, whenBusy: 'followUp' })
      }

      function drop(id: string, lane: string, revision: string, field: 'held' | 'sending') {
        return keep(id, s => {
          if (s[field]?.[lane]?.revision !== revision || activeClaims.has(revision)) {
            throw new RpcError('invalid', 'The note changed. Check the board again.')
          }
          return { ...s, [field]: withoutKey(s[field], lane) }
        })
      }

      // Free writers and card replies use the same slot as busy writers. Never overwrite an attempt.
      async function enqueue(lead: ThreadInfo, key: string, lane: ThreadInfo, body: string, replace = false) {
        if (lane.archived || (!isRemoteKey(key) && lane.parent !== lead.id)) throw new Error('Not an active lane of this lead')
        const revision = randomUUID()
        const next = await keep(lead.id, s => {
          const r = s.remote?.[key]
          if (isRemoteKey(key) && (!r || r.taken || r.archived)) throw new Error('This lane no longer belongs to the lead')
          const before = !replace && s.held?.[key]
          const note = { revision, at: Date.now(), count: before ? before.count + 1 : 1,
            text: before ? `${before.text}\n\n---\n\n${body.trim()}` : body.trim() }
          return { ...s, held: { ...s.held, [key]: note } }
        })
        const note = next?.held?.[key]
        if (note?.revision !== revision) return 'waiting' as const
        if (next?.sending?.[key]) return 'blocked' as const
        if (next?.paused) return { note, reason: 'paused' as const }
        if (lane.status.state === 'working' || lane.status.state === 'blocked') return { note, reason: 'lane' as const }
        const delivered = await deliver(lead, key, note)
        if (delivered === 'slot') return { note, reason: 'slot' as const }
        return delivered
      }

      // Handoff moves the remote registry, but the lane still names the lead that started it.
      // Follow only reciprocal handoff links, never a fork or another thread on this machine.
      async function continues(lead: ThreadInfo, owner: string) {
        const seen = new Set<string>()
        while (lead.id !== owner) {
          if (!lead.continues || seen.has(lead.id)) return false
          seen.add(lead.id)
          const previous = await superego.threads.get(lead.continues)
          if (previous.continuedIn !== lead.id) return false
          lead = previous
        }
        return true
      }

      // A handoff can move an active claim while its receipt is in flight. Match the attempt, not
      // the lane alone, in the same edit that consumes it. The move is atomic with respect to edits.
      async function acknowledge(id: string, key: string, revision: string) {
        for (;;) {
          let matched = false
          await keep(id, s => {
            if (s.sending?.[key]?.revision !== revision) return s
            matched = true
            return { ...s, sending: withoutKey(s.sending, key) }
          })
          if (matched) return
          const next = (await superego.threads.get(id)).continuedIn
          if (!next) return
          id = next
        }
      }

      // Preflight can be repeated safely. Only the winner of the subsequent compare-and-move can dispatch.
      async function deliver(lead: ThreadInfo, key: string, note: HeldNote): Promise<'sent' | 'blocked' | 'waiting' | 'slot'> {
        const id = lead.id
        const serialLocal = !isRemoteKey(key) && Boolean(externalAgent(lead))
        const run = async (): Promise<'sent' | 'blocked' | 'waiting' | 'slot'> => {
          if (serialLocal) {
            if ((await state.get(id))?.paused || await externalSlotBusy(id)) return 'slot'
          }
          let destination
          try {
            destination = await laneNow(id, key)
            const { lane, remote } = destination
            if (destination.key !== key || lane.archived || lane.status.state === 'working' || lane.status.state === 'blocked') return 'waiting'
            if (remote) {
              if (lane.without?.includes('thread-reports') || lane.id !== remote.remote.thread ||
                lane.parentAt?.machine !== superego.machine.id || !await continues(lead, lane.parentAt.thread)) return 'waiting'
            } else if (lane.parent !== id) return 'waiting'
            const ownership = await claimLanes(remote?.link, [lane.id])
            if (!ownership?.owned?.has(lane.id)) return 'waiting'
          } catch (error) {
            console.error(`lead: checking ${key} before sending failed:`, error)
            return 'waiting'
          }
          const revision = randomUUID()
          activeClaims.add(revision)
          try {
            const next = await keep(id, s => {
              if (s.paused) return s
              const r = s.remote?.[key]
              if (isRemoteKey(key) && (!r || r.taken || r.archived)) return s
              if (s.sending?.[key] || s.held?.[key]?.revision !== note.revision) return s
              return { ...s, held: withoutKey(s.held, key), sending: { ...s.sending, [key]: { ...note, revision } } }
            })
            if (next?.sending?.[key]?.revision !== revision || superego.signal.aborted) return 'waiting'
            if (serialLocal) slotClaimed.set(id, { thread: destination.lane.id, beforeActiveAt: destination.lane.activeAt, at: Date.now() })
            try {
              await destination.send(lead, note.text)
              await acknowledge(id, key, revision)
              return 'sent'
            } catch (error) {
              if (serialLocal) releaseSlotClaim(id, destination.lane.id)
              console.error(`lead: delivery to ${key} unconfirmed:`, error)
              activeClaims.delete(revision)
              await keep(id)
              await post(id, `Delivery to ${key} unconfirmed: ${message(error)}. Check the lane transcript and resolve on the board. Don't resend.`, { wake: false })
              return 'blocked'
            }
          } finally { activeClaims.delete(revision) }
        }
        return serialLocal ? withSlots(id, run) : run()
      }

      /** The commit of this machine's main each project was last mirrored at on each machine, by `machine:project`. */
      const mirrored = new Map<string, string>()
      const mirrorKey = (machine: string, project: string) => `${machine}:${project}`
      /**
       * Where main is, for a project's lanes on other machines: the main checkout of `from`'s repository (the lead's
       * folder), as the project's folder it is (`here`), on its main branch, else refused: a checkout on another branch
       * would mirror that branch as main.
       */
      async function mainHere(project: string, from: string) {
        const main = await onMain(from)
        const real = (path: string) => realpath(path).catch(() => path)
        const at = await real(main.path)
        const { paths, name } = superego.projects.get(project)
        for (const path of paths) if (await real(path) === at) return { ...main, here: path }
        throw new Error(`The main checkout ${main.path} isn't a folder of project ${name} here: add it (superego project path add ${main.path})`)
      }
      /**
       * This machine's main mirrored into a project's checkout there (`refs/superego/mirrors/<this machine's id>/main`),
       * which lanes there start from and rebase onto.
       */
      async function mirror(link: MachineEntry & { machine: { id: string } }, project: string, from: string): Promise<Mirrored> {
        // One at a time into each checkout there: two pushes of the ref at once would refuse each other.
        const key = mirrorKey(link.machine.id, project)
        const run = (mirroring.get(key) ?? Promise.resolve()).then(async () => {
          const { here } = await mainHere(project, from)
          const done = await superego.machines.git.mirror(link.id, { project, here }).catch((error: unknown) => { throw machineError(error, link.label) })
          mirrored.set(key, done.commit)
          return { ...done, here }
        })
        const settled = run.then(() => {}, () => {})
        mirroring.set(key, settled)
        void settled.then(() => { if (mirroring.get(key) === settled) mirroring.delete(key) })
        return run
      }
      const mirroring = new Map<string, Promise<void>>()
      /** Mirrors that failed, by `machine:project`, each said to its lead once until one works. */
      const mirrorFailed = new Set<string>()
      /** Mirror again where this machine's main moved since: lanes there rebase onto it. */
      async function remirror(leadThread: ThreadInfo, link: MachineEntry & { machine: { id: string } }, projects: string[]) {
        for (const project of new Set(projects)) {
          const key = mirrorKey(link.machine.id, project)
          try {
            const main = await mainHere(project, leadThread.project.root)
            if (mirrored.get(key) === await git(main.path, 'rev-parse', `refs/heads/${main.branch}`)) continue
            await mirror(link, project, leadThread.project.root)
            mirrorFailed.delete(key)
          } catch (error) {
            // A tick the daemon stopped under failed for that alone: nothing to say.
            if (superego.signal.aborted) return
            // Logged and told once, until a mirror goes through: it's tried on every tick meanwhile.
            if (!mirrorFailed.has(key)) {
              console.error(`lead: mirroring ${project}'s main on ${link.label} failed:`, error)
              await post(leadThread.id, `Mirroring main into ${link.label} failed, so lanes there can't rebase onto it: ${message(error)}`)
            }
            mirrorFailed.add(key)
          }
        }
      }
      /**
       * The profile a lane there runs as, as `prepareLane` picks it here: the one given, else its project's setting's, else that
       * folder's default there unless that's a Lead (then none). A Lead is refused.
       */
      async function remoteProfile(leadThread: ThreadInfo, link: MachineEntry, cwd: string, profile: string | undefined) {
        type Listed = { name: string; extensions?: string[] }
        const isLead = (p: Listed) => p.name === about.name || Boolean(p.extensions?.includes(about.name))
        const listed = () => remoteCall<Listed[]>(link.id, 'profile.list', { cwd })
        const given = profile?.trim()
        const name = given || laneProfileOf(leadThread)
        if (name) {
          const where = given ? '' : ' (Project settings → Lanes run as)'
          const found = (await listed()).find((p) => p.name === name)
          if (!found) throw new Error(`No profile ${name}${where} on ${link.label} for ${cwd}`)
          if (isLead(found)) throw new Error(`Lanes can't run as a Lead, and ${name}${where} is one`)
          return { profile: name }
        }
        const fallback = await remoteCall<{ profile?: string }>(link.id, 'profile.default', { cwd })
        if (!fallback.profile) return {}
        const found = (await listed()).find((p) => p.name === fallback.profile)
        return !found || isLead(found) ? { noProfile: true } : {}
      }
      const noWorktree = (label: string) =>
        new Error(`A lane on ${label} always works in a worktree there, from this machine's main mirrored there, so lane_land can land its branch here: leave out \`worktree\`, or start it here (machine: "here")`)
      /**
       * Start a lane on another machine: in the project's checkout there (a subfolder `cwd` as the same subfolder), for
       * this lead (`parentAt`), always in a worktree from this machine's main mirrored there, its brief saying how its
       * work lands. Never without a worktree: it lands by lane_land, from its branch, and without one it would start from
       * that machine's own main and work in its main checkout, with nothing here to land. Kept in the lead's state, so
       * it's known while the machine is away.
       */
      async function prepareRemote(leadThread: ThreadInfo, { worktree, profile, machine: _, ...args }: Start, link: ReturnType<typeof laneMachine>) {
        if (worktree === false) throw noWorktree(link.label)
        const project = leadThread.project.id
        if (!project) throw new Error(`A lane on another machine works in its project's checkout there, and ${leadThread.cwd} is in no project`)
        const cwd = args.cwd ?? leadThread.cwd
        // As each really is: a folder may be named through a link (macOS's /var is /private/var).
        const real = (path: string) => realpath(path).catch(() => path)
        const inside = relative(await real(leadThread.project.root), await real(cwd))
        if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${cwd} isn't in project ${leadThread.project.name}: a lane on ${link.label} works in its checkout there`)
        const main = await mirror(link, project, leadThread.project.root)
        const there = inside ? posix.join(main.path, ...inside.split(/[\\/]/)) : main.path
        const as = await remoteProfile(leadThread, link, there, profile)
        const prompt = `${args.prompt.trim()}\n\n${landingFooter(main.ref, superego.machine.name)}`
        const start = (id: string) => remoteCall<ThreadInfo>(link.id, 'thread.start', {
          prompt: `${prompt}\n\n${marker(id)}`, cwd: there, ...(args.title ? { title: args.title } : {}), ...as,
          // Without the thread tools, as lanes here, where that machine has them.
          ...(link.extensions?.some((e) => e.name === 'thread-tools') ? { without: ['thread-tools'] } : {}),
          parentAt: { machine: superego.machine.id, thread: leadThread.id },
          // The full ref: a branch there of the same short name would win over it.
          options: { worktrees: { base: main.ref } },
        })
        return { start, project, base: main.ref }
      }

      // The first message is durable on both old and new destinations. Only the opening input of a
      // child of this lead counts, never its title, a later mention or an answer quoting another brief.
      type Input = EntryLike & { kind?: string }
      async function opening(thread: string, link?: MachineEntry) {
        if (!link) {
          // Local entries are newest first and have no cursor. Don't mistake a later input for the first.
          for (let limit = 100; ; limit *= 2) {
            const entries = await superego.threads.entries(thread, limit)
            if (entries.length < limit) return entries.findLast((e) => e.kind === 'superego.message')
          }
        }
        let before = Number.MAX_SAFE_INTEGER
        let first: Input | undefined
        for (;;) {
          const page = await remoteCall<{ entries: Input[]; more: boolean }>(link.id, 'thread.history', { thread, before, limit: 200 })
          first = page.entries.find((e) => e.kind === 'superego.message') ?? first
          if (!page.more || !page.entries.length) return first
          before = Number(page.entries[0]!.id)
        }
      }

      async function findLaunch(leadId: string, request: Launching, link?: MachineEntry) {
        const suffix = `\n\n${marker(request.launching.id)}`
        const known = link ? (await state.get(leadId))?.remote : undefined
        for (const archived of [false, true]) {
          const threads = link ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', { archived }) : await superego.threads.list({ archived })
          for (const t of threads) {
            if (link ? t.parentAt?.machine !== superego.machine.id || t.parentAt.thread !== leadId : t.parent !== leadId) continue
            if (link ? known?.[remoteKey(request.args.machine!, t.id)] : t.createdAt < request.at) continue
            const input = await opening(t.id, link)
            const user = input?.model?.[0] as { role?: string; content?: string | { text?: string }[] } | undefined
            if (user?.role !== 'user') continue
            const words = typeof user.content === 'string' ? [user.content] : user.content?.map((block) => block.text)
            if (words?.some((word) => word?.endsWith(suffix))) return t
          }
        }
      }

      // Register, rename plan references, retire the reservation and (for queued or recovered
      // starts) enqueue its notice in one write. A stopped write leaves only observation to retry.
      async function register(leadId: string, request: Launching, lane: ThreadInfo, label?: string, recovered = false) {
        const launch = request.launching
        const machine = request.args.machine
        const renamed = (ref: string) => ref === request.id ? (machine ? lane.title : lane.id) : ref
        const mark = (s: State): State => ({
          ...retire(s, request),
          ...(machine ? { remote: { ...s.remote, [remoteKey(machine, lane.id)]: {
            machine, thread: lane.id, title: lane.title, project: launch.project!, at: Date.now(),
          } } } : {}),
          ...(s.plan ? { plan: { ...s.plan, waves: s.plan.waves.map((w) => ({ ...w, lanes: w.lanes.map((l) => ({ ...l, ref: renamed(l.ref), ...(l.after ? { after: l.after.map(renamed) } : {}) })) })) } } : {}),
          ...(s.decisions ? { decisions: s.decisions.map((d) => ({ ...d, about: d.about.map(renamed) })) } : {}),
        })
        if (launch.immediate && !recovered) return keep(leadId, mark)
        const source = launch.immediate ? '' : ' from the queue'
        await post(leadId, `Started ${label ? named(lane, label) : linkTo(lane)} (id ${lane.id})${source}.`, { wake: false, quiet: true, mark })
      }

      async function uncertain(leadId: string, request: Launching, reason: string) {
        const words = `Can't confirm whether "${request.args.title ?? request.id}" started: ${reason}. Holding its slot while I check. Don’t restart it. Only if you’ve verified it isn’t running, release the slot with \`superego do lead.releaseSlot --id ${leadId} --request ${request.id}\`.`
        if (!request.launching.warned) {
          console.error(`lead: ${leadId}: ${words}`)
          await post(leadId, words, { failed: true, wake: false, mark: (s) => ({ ...s, queue: s.queue?.map((q) =>
            q.id === request.id && q.launching ? { ...q, launching: { ...q.launching, warned: true } } : q) ?? [] }) })
        }
        return words
      }

      async function dispatch(leadId: string, request: Launching, start: (id: string) => Promise<ThreadInfo>, label?: string) {
        const launch = request.launching
        await state.update(leadId, (s) => {
          const queue = s?.queue ?? []
          if (launch.immediate) return { ...s, queue: [...queue, request] }
          if (!queue.some((q) => q.id === request.id && !q.launching)) throw new Error(`${request.id} is no longer waiting`)
          return { ...s, queue: queue.map((q) => q.id === request.id ? request : q) }
        })
        let lane: ThreadInfo
        const serialLocal = !request.args.machine && Boolean(externalAgent((await live(leadId)) ?? { agent: undefined } as ThreadInfo))
        if (serialLocal) slotClaimed.set(leadId, { at: Date.now() })
        try {
          lane = await start(launch.id)
          if (serialLocal) {
            if (lane.status.state === 'working') releaseSlotClaim(leadId)
            else slotClaimed.set(leadId, { thread: lane.id, beforeActiveAt: lane.activeAt, at: Date.now() })
          }
        } catch (error) {
          if (serialLocal) releaseSlotClaim(leadId)
          const reason = message(label ? machineError(error, label) : error)
          // No marker (including older machines): a missing reply isn't evidence of refusal.
          if (error instanceof RpcError && error.data?.threadNotCreated === true) {
            const problem = `Couldn't start "${request.args.title ?? request.id}": ${reason}`
            console.error(`lead: ${leadId}: ${problem}`)
            if (launch.immediate) await keep(leadId, (s) => retire(s, request))
            else await post(leadId, problem, { failed: true, mark: (s) => retire(s, request) })
            return { refused: true, problem }
          }
          return { problem: await uncertain(leadId, request, reason) }
        }
        try {
          await register(leadId, request, lane, label)
          return { lane }
        } catch (error) {
          return { problem: await uncertain(leadId, request, message(error)) }
        }
      }

      /** The machines a project's lanes may be set to run on (Project settings → Lanes run on). */
      // Only machines reached over ssh: git can't reach one reached through a command (`via`), so lanes can't run there.
      const lanesMachineChoices = () => superego.machines.list().filter((m) => m.machine && m.remote?.ssh && mayRunOn(allowedOn(), m))
      /** Project settings naming a machine that's no longer a choice, by `project:machine`: said once each. */
      const staleChoice = new Set<string>()
      /**
       * The machine a lane starts on: the one named (`here`: this one), else the one its project names for lanes on this
       * machine (Project settings → Lanes run on), else this one. Another machine is checked now (reached,
       * allowed, connected): one the project names is refused saying so, and how to start it here instead. One the
       * project names that's no longer among the choices (lanes may no longer run there, or it's no longer reached), whose
       * setting is then no longer offered to change, isn't used: this machine is, said once (`said`).
       */
      function laneMachineFor(leadThread: ThreadInfo, machine: string | undefined): { link?: ReturnType<typeof laneMachine>; said?: string } {
        const named = machine?.trim()
        if (externalAgent(leadThread)) {
          if (named && !HERE.has(named.toLowerCase())) {
            throw new Error(`Lanes started by a ${leadThread.agent!.title} Lead run locally on this machine; remote lanes (${named}) aren't supported here yet`)
          }
          return {}
        }
        if (named && HERE.has(named.toLowerCase())) return {}
        if (named) return { link: laneMachine(superego.machines.list(), named, allowedOn()) }
        const project = leadThread.project.id
        const fallback = project ? superego.projects.get(project).machineSettings?.[superego.machine.id]?.[LANES_MACHINE] : undefined
        if (typeof fallback !== 'string' || !fallback) return {}
        if (!lanesMachineChoices().some((m) => m.machine!.id === fallback)) {
          const key = `${project}:${fallback}`
          if (staleChoice.has(key)) return {}
          staleChoice.add(key)
          return { said: ` ${leadThread.project.name}'s lanes were set to run on a machine they may no longer run on (Project settings → Lanes run on), so it started here.` }
        }
        try {
          return { link: laneMachine(superego.machines.list(), fallback, allowedOn()) }
        } catch (error) {
          throw new Error(`${message(error)}. It's where ${leadThread.project.name}'s lanes run (Project settings → Lanes run on): name another with \`machine\`, or "here" for this one`)
        }
      }
      /** A lead's lanes there that take a slot now (ones it can't read count as taking one each). */
      async function remoteBusy(leadId: string, link: MachineEntry, at = Date.now()) {
        const mine = Object.values((await state.get(leadId))?.remote ?? {}).filter((r) => r.machine === link.machine?.id).map((r) => r.thread)
        if (!mine.length) return 0
        const there = await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {})
        return there.filter((t) => mine.includes(t.id) && running(t, at)).length
      }

      /** A lane of the lead's, here or there, by its id (and machine, where ids could be either's). */
      type Found =
        | { local: ThreadInfo; remote?: undefined }
        | { remote: Remote; key: string; label: string; link: MachineEntry | undefined; local?: undefined }
      async function laneOf(leadId: string, thread: string, machine?: string): Promise<Found> {
        const remote = (await state.get(leadId))?.remote ?? {}
        const found = (key: string, r: Remote): Found => {
          const link = linkOf(r.machine)
          return { remote: r, key, link, label: link?.label ?? r.machine }
        }
        if (!machine && isRemoteKey(thread) && remote[thread]) return found(thread, remote[thread])
        if (machine?.trim()) {
          const m = machineNamed(superego.machines.list(), machine)
          if (!m?.machine) throw new Error(`No machine ${machine} here`)
          const key = remoteKey(m.machine.id, thread)
          if (!remote[key]) throw new Error(`Thread ${thread} on ${m.label} isn't one of your lanes (a lane there you were told was archived or gone with nothing to land is let go)`)
          return found(key, remote[key])
        }
        const here = await live(thread, true)
        if (here?.parent === leadId) return { local: here }
        const there = Object.entries(remote).filter(([, r]) => r.thread === thread)
        if (there.length > 1) throw new Error(`Lanes on several machines are thread ${thread}: say which with \`machine\``)
        if (there.length === 1) return found(...there[0]!)
        if (here) return { local: here }
        throw new Error(`No lane ${thread}: no thread here, and none of your lanes on other machines (one you were told was archived or gone there with nothing to land is let go)`)
      }
      /** The link to a remote lane's machine, connected: else refused, saying it's away. */
      function reach(found: Extract<Found, { key: string }>) {
        if (found.link?.state !== 'connected') throw new Error(`${found.label} is unreachable now (${found.link?.state ?? 'no longer reached'}): its lane ${named(found.remote, found.label)} can't be reached`)
        return found.link
      }
      /** A lead's state with its remote lane `key` changed (as it was, where it's gone). */
      const withRemote = (s: State, key: string, change: (r: Remote) => Remote): State =>
        s.remote?.[key] ? { ...s, remote: { ...s.remote, [key]: change(s.remote[key]) } } : s
      /** A lead's state without its remote lane `key`: keep its notes recoverable even after it disappears. */
      const withoutRemote = (s: State, key: string): State =>
        ({ ...s, remote: withoutKey(s.remote, key), reports: (s.reports ?? []).filter((r) => r.id !== key) })

      /** Drop a lane there from the lead's state (and its kept report): archived or gone. */
      const forget = (leadId: string, key: string) => keep(leadId, (s) => withoutRemote(s, key))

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

      /**
       * A lead's lanes on other machines, each machine read once (`thread.list` there): this machine's main mirrored again
       * where it moved; held notes delivered to a lane that's free; the watchdog (a stall drawn, `stalled`, and told
       * once); a report (it finished, failed or asks) told once, waking the lead, as Thread reports does for a lane here.
       * What's told goes through the lead's outbox (`post`). A lane archived there is said: kept, with a report on the
       * board, while its work isn't landed here, else let go. A machine that can't be read is said unreachable once it
       * has been for `awayMs`, not for a blip: none of its lanes is judged meanwhile, so nothing stalls that was only out
       * of sight. Readable again after that, it's said back, without waking the lead for that alone. A lane that can't be
       * read is said on its row (`problems`).
       */
      async function tickRemote(leadThread: ThreadInfo, at: number, stalled: Board['stalled'], problems: Record<string, string>, failed: Failed, judged: Set<string>) {
        const leadId = leadThread.id
        const before = await state.get(leadId)
        const remote = Object.entries(before?.remote ?? {})
        const stall = stallOf(leadThread)
        for (const machine of new Set(remote.map(([, r]) => r.machine))) {
          if (superego.signal.aborted) return
          const lanes = remote.filter(([, r]) => r.machine === machine)
          const link = linkOf(machine)
          const label = link?.label ?? machine
          const since = before?.unreachable?.[machine]
          const told = before?.awayTold?.includes(machine) ?? false
          const there = link?.state === 'connected'
            ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {}).catch((error: unknown) => {
              // Logged as it goes away, not on every tick while it's away.
              if (since === undefined && !superego.signal.aborted) console.error(`lead: reading ${leadId}'s lanes on ${label} failed:`, error)
              return undefined
            })
            : undefined
          const theirs = lanes.length === 1 ? 'its lane there' : `its ${lanes.length} lanes there`
          if (!link?.machine || !there) {
            if (since === undefined) await state.update(leadId, (s) => ({ ...s, unreachable: { ...s?.unreachable, [machine]: at } }))
            else if (!told && at - since >= awayMs) {
              // The board says so too: nothing for the lead to do but wait.
              await post(leadId, `${label} is unreachable (since ${clock(since)}): ${theirs} can't be read until it's back.`,
                { wake: false, quiet: true, mark: (s) => ({ ...s, awayTold: [...(s.awayTold ?? []), machine] }) })
            }
            continue
          }
          if (since !== undefined) {
            const back = (s: State): State => ({ ...s, unreachable: withoutKey(s.unreachable, machine), awayTold: (s.awayTold ?? []).filter((m) => m !== machine) })
            // Back from an outage it was told of: said once, with what its lanes did meanwhile (below), not waking it for
            // this alone. Back from a blip: nothing to say.
            if (told) await post(leadId, `${label} is back (unreachable since ${clock(since)}): ${theirs} ${lanes.length === 1 ? 'is' : 'are'} read again.`, { wake: false, quiet: true, mark: back })
            else await state.update(leadId, (s) => back(s ?? {}))
          }
          await remirror(leadThread, link as MachineEntry & { machine: { id: string } }, lanes.map(([, r]) => r.project))
          const ownership = await claimLanes(link, lanes.map(([, r]) => r.thread))
          if (!ownership) {
            for (const [key] of lanes) problems[key] = 'Waiting to confirm lane ownership.'
            continue
          }
          for (const [key] of lanes) judged.add(key)
          let archived: Promise<ThreadInfo[]> | undefined
          for (const [key, r] of lanes) {
            // One lane's trouble doesn't keep the others from theirs: it's tried again on the next tick, and said on its row.
            try {
              const name = named(r, label)
              const lane = there.find((t) => t.id === r.thread)
              if (!lane) {
                await gone(leadId, key, r, link, label, archived ??= remoteCall<ThreadInfo[]>(link.id, 'thread.list', { archived: true }))
                continue
              }
              // Unarchived there: one of its lanes again, its kept report of being archived gone.
              if (r.archived) {
                await keep(leadId, (s) => ({ ...withRemote(s, key, ({ archived: _, ...rest }) => rest), reports: (s.reports ?? []).filter((x) => x.id !== key) }))
              }
              // The user's now (they wrote to it there): not reported, said once.
              if (r.taken || ownership.taken.has(r.thread)) {
                if (!r.taken) {
                  await post(leadId, `${name} is the user's now (they wrote to it on ${label}): it isn't reported to you any more.`,
                    { wake: false, quiet: true, mark: (s) => withRemote(s, key, (x) => ({ ...x, taken: true })) })
                }
                continue
              }
              if (!ownership.owned?.has(r.thread) || lane.parentAt?.machine !== superego.machine.id || !await continues(leadThread, lane.parentAt.thread)) {
                problems[key] = ownership.owned ? 'Lane ownership unconfirmed.' : `Update Superego on ${label} to confirm lane ownership.`
                continue
              }
              const { state: now } = lane.status
              if (now === 'error') failed[key] = { since: lane.activeAt, title: lane.title, ...(lane.status.msg ? { msg: lane.status.msg } : {}) }
              const current = await state.get(leadId)
              const note = current?.held?.[key]
              if (!current?.paused && note && !current.sending?.[key] && now !== 'working' && now !== 'blocked') {
                if (await deliver(leadThread, key, note) === 'waiting') problems[key] = 'Waiting to confirm lane access before sending.'
              }
              if (now === 'working') {
                if (at - lane.activeAt < stall) continue
                const [call, history] = await Promise.all([
                  remoteCall<{ activity: ThreadActivity | null }>(link.id, 'thread.activity', { thread: r.thread }).catch((error: unknown) => {
                    console.error(`lead: reading what ${name} is doing failed:`, error)
                    return { activity: null }
                  }),
                  remoteCall<{ entries: EntryLike[] }>(link.id, 'thread.history', { thread: r.thread, before: Number.MAX_SAFE_INTEGER, limit: STEP_ENTRIES }).catch((error: unknown) => {
                    console.error(`lead: reading ${name}'s last step failed:`, error)
                    return { entries: [] }
                  }),
                ])
                const since = lastStep(lane.activeAt, history.entries, call.activity ?? undefined)
                if (at - since < stall) continue
                const activity = call.activity ? onBoard(call.activity) : undefined
                stalled[key] = { since, title: lane.title, ...(activity ? { activity } : {}) }
                if (r.warned === since) continue
                if (quieted(before?.quiet?.[key], since, at)) {
                  await state.update(leadId, (s) => withRemote(s ?? {}, key, (x) => ({ ...x, warned: since })))
                  continue
                }
                await post(leadId, stalledWords(name, at - since, activity), { mark: (s) => withRemote(s, key, (x) => ({ ...x, warned: since })) })
                continue
              }
              const outcome = outcomeOf(lane, at)
              if (!outcome || (r.reported ?? -1) >= lane.activeAt) continue
              const answer = outcome === 'done'
                ? (await remoteCall<{ text: string | null }>(link.id, 'thread.lastAnswer', { thread: r.thread })).text ?? undefined
                : undefined
              // Idle with nothing said: not started yet, more likely than finished.
              if (!answer && now === 'idle') continue
              // In Thread reports' words, as a lane here's report would be, naming it as a lane there.
              const report = (await describeReport(lane, async () => answer, {}, name, '(lane_read has the rest.)')).named
              const proof = await proofFor(r.thread, answer, link)
              // An answer read after the first check can already be the user's. Confirm before publishing it.
              if (!(await claimLanes(link, [r.thread]))?.owned?.has(r.thread)) continue
              // Folded in the thread, as a lane's report here is: the lead's turn on it speaks if there's need. One that
              // errored is a failure, as Thread reports says a lane's here is: never folded away.
              // Kept for its Proof card too (Board.remoteReports): what it said, how it ended; landed again from here once more.
              const said = answer?.trim().slice(0, REPORT_ANSWER)
              await post(leadId, report, {
                quiet: outcome !== 'error', failed: outcome === 'error',
                mark: (s) => withRemote(s, key, ({ landed: _, ...x }) => ({ ...x, reported: lane.activeAt, title: lane.title, outcome, ...(said ? { said } : {}), ...(proof ? { proof } : {}) })),
              })
            } catch (error) {
              if (superego.signal.aborted) return
              console.error(`lead: the tick failed for ${leadId}'s lane ${key}:`, error)
              problems[key] = `The lead can't follow it: ${message(error)}`
            }
          }
        }
      }

      /**
       * A lead's lane gone from its machine's lanes (`archived`: that machine's archived threads). Archived there (or from
       * the board) with work not landed here: kept, a report of it on the board ("archived, not merged"), and the lead
       * told once, naming its branch, so the work isn't lost from sight. Archived with nothing to land, or gone: let go,
       * the lead told without being woken.
       */
      async function gone(leadId: string, key: string, r: Remote, link: MachineEntry, label: string, archived: Promise<ThreadInfo[]>) {
        const name = named(r, label)
        const thread = (await archived).find((t) => t.id === r.thread)
        if (!thread) {
          await post(leadId, `${name} is gone from ${label}: its thread isn't there any more, so it's no longer one of your lanes.`, { wake: false, quiet: true, mark: (s) => withoutRemote(s, key) })
          return
        }
        const tree = thread.facts?.worktrees ? await remoteCall<WorktreeStatus | null>(link.id, 'worktrees.status', { thread: r.thread }) : null
        const toLand = Boolean(tree && hasWork(tree) && !tree.merged)
        // Told already: kept for its work until it's landed (then let go, quietly), unarchived or let go.
        if (r.archived) {
          if (!toLand) await keep(leadId, (s) => withoutRemote(s, key))
          return
        }
        if (!tree || !toLand) {
          await post(leadId, `${name} was archived on ${label}${tree?.merged ? ', its work landed' : ''}: it's no longer one of your lanes.`, { wake: false, quiet: true, mark: (s) => withoutRemote(s, key) })
          return
        }
        const report: Report = {
          id: key, title: thread.title, at: Date.now(), outcome: endedOf(thread) === 'error' ? 'error' : 'done',
          answer: `Archived on ${label}, its branch ${tree.branch} not landed here.`,
          branch: tree.branch, work: true, merged: false, ...(tree.changes.files.length ? { changes: tree.changes } : {}),
        }
        await post(leadId, `${name} was archived on ${label}, but its branch ${tree.branch} isn't landed here (${plural(tree.ahead, 'commit')}). ` +
          `To land it, unarchive it there and lane_land it; to let its work go, lane_archive it.`, {
          mark: (s) => ({ ...withRemote(s, key, (x) => ({ ...x, archived: Date.now(), title: thread.title })), reports: [report, ...(s.reports ?? []).filter((x) => x.id !== key)] }),
        })
      }
      // Only an affirmative per-lane answer permits sending or relaying. Older receivers, skipped
      // lookups and lanes without Thread reports cannot establish ownership.
      async function claimLanes(link: MachineEntry | undefined, threads: string[]) {
        type Claims = { taken: string[]; owned?: string[] }
        const method = 'thread-reports.claim'
        const request = link ? remoteCall<Claims>(link.id, method, { threads }) : superego.call(method, { threads }) as Promise<Claims>
        const answer = await request.catch((error: unknown) => {
          if ((error as { kind?: unknown } | null)?.kind === 'disconnected') return null
          if (!superego.signal.aborted) superego.problem(`Checking lane ownership failed: ${message(link ? machineError(error, link.label) : error)}`)
          return null
        })
        if (!Array.isArray(answer?.taken)) return null
        return { taken: new Set(answer.taken), owned: Array.isArray(answer.owned) ? new Set(answer.owned) : undefined }
      }

      /**
       * The machines leads here have lanes on, followed live (`machines.watchThreads`, by link id): a change of one of
       * this machine's leads' lanes there (its state, a question, archived or gone), or the machine coming back, pokes
       * the tick at once rather than on its interval. What it last saw of them (`seen`): `away` while it's unreachable.
       */
      const following = new Map<string, { stop: () => void; seen?: string }>()
      /** What of a machine's threads moves the tick: each of this machine's leads' lanes there, as it stands. */
      const lanesThere = (threads: ThreadInfo[]) => threads
        .filter((t) => t.parentAt?.machine === superego.machine.id)
        .map((t) => `${t.id}:${t.status.state}:${t.status.kind ?? ''}:${t.archived ? 'archived' : ''}`).sort().join(',')
      function follow(machines: Set<string>) {
        for (const [link, watch] of following) {
          if (machines.has(link)) continue
          watch.stop()
          following.delete(link)
        }
        for (const link of machines) {
          if (following.has(link)) continue
          const watch: { stop: () => void; seen?: string } = { stop: () => {} }
          following.set(link, watch)
          watch.stop = superego.machines.watchThreads(link, (threads) => {
            const seen = threads ? lanesThere(threads) : 'away'
            const was = watch.seen
            watch.seen = seen
            // Its first look (the tick that started it has read it), or gone away (the interval's tick says so, if it
            // stays away: a blip isn't told): nothing to do now.
            if (was === undefined || seen === was || seen === 'away') return
            void poke()
          })
        }
      }

      async function tick() {
        // Offering it failing keeps no lead from its tick: said where the extension's problems are.
        try { offerLanesMachine() } catch (error) { superego.problem(`Offering the machines lanes may run on as a project setting failed: ${message(error)}`) }
        const all = await superego.threads.list()
        const leads = (await superego.threads.list({ mine: true })).filter((t) => !t.archived)
        // Each machine the leads have lanes on, followed for their changes.
        const remoteOn = new Set<string>()
        for (const leadThread of leads) {
          for (const r of Object.values((await state.get(leadThread.id))?.remote ?? {})) {
            const link = linkOf(r.machine)
            if (link) remoteOn.add(link.id)
          }
        }
        if (!superego.signal.aborted) follow(remoteOn)
        for (const leadThread of leads) {
          if (superego.signal.aborted) return
          // One lead's trouble doesn't keep the others from their tick; it's said on its board until a tick goes through.
          // A tick the daemon stopped under (its threads closed as it shuts down or restarts) failed for that alone:
          // nothing to say.
          try {
            await tickLead(leadThread, all)
          } catch (error) {
            if (superego.signal.aborted) return
            console.error(`lead: the tick failed for ${leadThread.id}:`, error)
            board.update(leadThread.id, (b) => ({ ...(b ?? EMPTY_BOARD), failing: `The board can't keep up: ${message(error)}. It tries again shortly.` }))
          }
        }
        for (const id of board.scopes()) if (!leads.some((l) => l.id === id)) board.forget(id)
      }

      /**
       * A lead's tick, then what it recorded for the lead told (`flush`): what an earlier tick recorded and didn't get to
       * tell too, failed or stopped under. Not as the daemon stops: the next start tells it.
       */
      async function tickLead(leadThread: ThreadInfo, all: ThreadInfo[]) {
        let failed: { error: unknown } | undefined
        try { await tickLeadNow(leadThread, all) } catch (error) { failed = { error } }
        if (!superego.signal.aborted) {
          await flush(leadThread.id)
          if (externalAgent(leadThread) && !(await state.get(leadThread.id))?.paused && !await externalSlotBusy(leadThread.id)) {
            if (superego.extensions().some((e) => e.name === 'thread-reports' && e.on)) {
              await superego.call('thread-reports.idle', { thread: leadThread.id })
            }
          }
        }
        if (failed) throw failed.error
      }

      async function tickLeadNow(leadThread: ThreadInfo, all: ThreadInfo[]) {
        const at = Date.now()
        const lanes = all.filter((t) => t.parent === leadThread.id && !t.archived)
        const notes: string[] = []

        // What each working lane is doing, and the watchdog over them.
        const activity: Board['activity'] = {}
        const stalled: Board['stalled'] = {}
        const stall = stallOf(leadThread)
        const before = await state.get(leadThread.id)
        const freshPause = detectQuotaPause(leadThread, lanes, before)
        if (freshPause && (!before?.paused || freshPause.at > before.paused.at || freshPause.source.thread !== before.paused.source.thread)) {
          await state.update(leadThread.id, (s) => ({ ...s, paused: freshPause }))
          superego.invalidate()
        }
        const isPaused = Boolean(freshPause ?? before?.paused)
        const told = before?.warned ?? {}
        const warned: Record<string, number> = {}
        for (const lane of lanes) {
          if (lane.status.state !== 'working') continue
          const call = await activityOf(lane.id)
          const now = call && onBoard(call)
          if (now) activity[lane.id] = now
          if (at - lane.activeAt < stall) continue
          const entries = await superego.threads.entries(lane.id, STEP_ENTRIES).catch((error: unknown) => {
            console.error(`lead: reading ${lane.id}'s last step failed:`, error)
            return []
          })
          const since = lastStep(lane.activeAt, entries, call)
          if (at - since < stall) continue
          stalled[lane.id] = { since, title: lane.title, ...(now ? { activity: now } : {}) }
          warned[lane.id] = since
          if (told[lane.id] === since || quieted(before?.quiet?.[lane.id], since, at)) continue
          notes.push(stalledWords(linkTo(lane), at - since, now))
        }
        // Kept with the lead, with what it's told of them: a stall told before a restart isn't told again.
        if (JSON.stringify(told) !== JSON.stringify(warned) || notes.length) {
          await state.update(leadThread.id, (s) => ({ ...s, warned, outbox: [...(s?.outbox ?? []), ...notes.map((text) => ({ id: randomUUID(), text, wake: true }))] }))
        }

        const problems: Record<string, string> = {}
        const current = await state.get(leadThread.id)
        if (!isPaused) {
          for (const lane of lanes) {
            const note = current?.held?.[lane.id]
            if (note && !current.sending?.[lane.id] && lane.status.state !== 'working' && lane.status.state !== 'blocked') {
              const delivered = await deliver(leadThread, lane.id, note)
              if (delivered === 'waiting') problems[lane.id] = 'Waiting to confirm lane access before sending.'
              if (externalAgent(leadThread) && (delivered === 'sent' || delivered === 'slot')) break
            }
          }
        }

        // Reports: a lane that answered, failed or came to ask something since it was last reported.
        const liveIds = new Set(lanes.map((l) => l.id))
        for (const lane of lanes) {
          const outcome = outcomeOf(lane, at)
          if (!outcome || ((await state.get(leadThread.id))?.reported?.[lane.id] ?? -1) >= lane.activeAt) continue
          const report = await reportOf(lane, outcome, at)
          if (!report) continue
          if (!(await claimLanes(undefined, [lane.id]))?.owned?.has(lane.id)) {
            problems[lane.id] = 'Lane ownership unconfirmed.'
            continue
          }
          const holdReport = isPaused && Boolean(externalAgent(leadThread)) && !quotaOf(lane)
          await state.update(leadThread.id, (s) => ({
            ...s,
            reports: [report, ...(s?.reports ?? []).filter((r) => r.id !== lane.id)],
            reported: Object.fromEntries([...Object.entries(s?.reported ?? {}).filter(([id]) => liveIds.has(id)), [lane.id, lane.activeAt]]),
            ...(holdReport ? { pausedReports: { ...s?.pausedReports, [lane.id]: lane.activeAt } } : {}),
          }))
        }

        // What each worktree lane's branch has changed so far, and whether it's merged.
        const changes: Record<string, WorktreeChanges> = {}
        const merged: Record<string, boolean> = {}
        for (const lane of lanes) {
          const status = await triedTree(lane, problems)
          if (status?.changes.files.length) changes[lane.id] = status.changes
          if (status) merged[lane.id] = status.merged
        }

        // Lanes on other machines: the watchdog, held notes and reports, each machine read once.
        const failed: Failed = Object.fromEntries(lanes.filter((l) => l.status.state === 'error')
          .map((l) => [l.id, { since: l.activeAt, title: l.title, ...(l.status.msg ? { msg: l.status.msg } : {}) }]))
        // Its lanes judged this tick: every one here, and those there whose machine was read.
        const judged = new Set(lanes.map((l) => l.id))
        await tickRemote(leadThread, at, stalled, problems, failed, judged)
        failedLanes.set(leadThread.id, Object.keys(failed).length)

        // A report's branch merged since (landed by lane_land, or by hand): kept so, its Proof card gone with it.
        if (((await state.get(leadThread.id))?.reports ?? []).some((r) => r.branch && merged[r.id] !== undefined && r.merged !== merged[r.id])) {
          await state.update(leadThread.id, (s) => ({
            ...s, reports: (s?.reports ?? []).map((r) => r.branch && merged[r.id] !== undefined && r.merged !== merged[r.id] ? { ...r, merged: merged[r.id]! } : r),
          }))
        }

        // Queued starts, as slots free up: each machine's own (the cap is each machine's).
        // For an external-agent Lead, the parent itself holds the single execution slot while working, so queued local
        // lanes wait until the parent ends its turn and releases the slot.
        await withSlots(leadThread.id, async () => {
          const latestLead = externalAgent(leadThread) ? (await live(leadThread.id)) ?? leadThread : leadThread
          const most = laneCapOf(latestLead)
          const free = new Map<string, number>()
          const reserved = new Map<string, number>()
          const queue = (await state.get(leadThread.id))?.queue ?? []
          for (const request of queue.filter((q): q is Launching => Boolean(q.launching))) {
            const where = request.args.machine ?? ''
            const link = where ? linkOf(where) : undefined
            let reason = 'no matching lane yet'
            try {
              if (where && link?.state !== 'connected') reason = `${where} is unreachable`
              else {
                const lane = await findLaunch(leadThread.id, request, link)
                if (lane) {
                  await register(leadThread.id, request, lane, link?.label, true)
                  continue
                }
              }
            } catch (error) { reason = message(error) }
            reserved.set(where, (reserved.get(where) ?? 0) + 1)
            problems[request.id] = await uncertain(leadThread.id, request, reason)
          }
          if (isPaused) return
          for (const next of queue) {
            if (next.launching) continue
            const where = next.args.machine ?? ''
            const link = where ? linkOf(where) : undefined
            if (where && link?.state !== 'connected') {
              // Away for now: it waits for its machine. One no longer reached never starts.
              if (link || reserved.has(where)) continue
              await post(leadThread.id, `Dropped the queued "${next.args.title ?? next.id}": its machine (${where}) is no longer reached.`,
                { mark: (s) => ({ ...s, queue: (s.queue ?? []).filter((q) => q.id !== next.id) }) })
              continue
            }
            if (!free.has(where)) {
              if (!where && externalAgent(latestLead)) {
                free.set(where, (await externalSlotBusy(leadThread.id, at)) ? 0 : 1)
              } else {
                const busy = link ? await remoteBusy(leadThread.id, link).catch((error: unknown) => {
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
                ? await prepareRemote(latestLead, next.args, laneMachine(superego.machines.list(), where, allowedOn()))
                : { start: await prepareLane(latestLead, next.args) }
            } catch (error) {
              console.error(`lead: preparing ${next.id} failed:`, error)
              await post(leadThread.id, `Couldn't start the queued "${next.args.title ?? next.id}": ${message(error)}`, { mark: (s) => retire(s, next) })
              continue
            }
            const launching = { id: randomUUID(), ...(prepared.project ? { project: prepared.project } : {}) }
            const result = await dispatch(leadThread.id, { ...next, launching }, prepared.start, link?.label)
            if (result.refused) continue
            free.set(where, free.get(where)! - 1)
            if (result.problem) problems[next.id] = result.problem
          }
        })

        // What the lead itself is at, when it's a check, a build, a push…: the Now line says so.
        const ownCall = leadThread.status.state === 'working' ? await activityOf(leadThread.id) : undefined
        const own = ownCall && onBoard(ownCall)

        if (superego.signal.aborted) return
        // Read again, and the board set from it in turn: a decision, plan, held note or stall let be since isn't lost
        // (nor a stall let be back) until the next tick.
        await withBoard(leadThread.id, async () => {
          const now = await state.get(leadThread.id)
          // Stalls let be stay off the board; one lets go as its lane moves on, its time is up, or the lane is gone. A
          // lane there whose machine wasn't read keeps its.
          const quiet: Record<string, Quiet> = {}
          for (const [key, q] of Object.entries(now?.quiet ?? {})) {
            if (judged.has(key) ? !quieted(q, stalled[key]?.since ?? -1, at) : !now?.remote?.[key]) continue
            quiet[key] = q
            delete stalled[key]
          }
          if (JSON.stringify(quiet) !== JSON.stringify(now?.quiet ?? {})) {
            await state.update(leadThread.id, (s) => {
              const { quiet: _, ...rest } = s ?? {}
              return Object.keys(quiet).length ? { ...rest, quiet } : rest
            })
          }
          const known = await knownOf(leadThread, now?.plan, all, merged, problems)
          board.set(leadThread.id, { activity, stalled, changes, problems, known, ...(Object.keys(failed).length ? { failed } : {}), ...(own?.intent ? { own } : {}), ...kept(now) })
        })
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
        turnStart(thread) {
          if (externalAgent(thread)) openParentTurns.add(thread.id)
          clearSlotClaim(thread)
        },
        turnEnd(thread) {
          openParentTurns.delete(thread.id)
          clearSlotClaim(thread)
          void poke()
        },
        archived(thread) {
          openParentTurns.delete(thread.id)
          clearSlotClaim(thread)
          void poke()
        },
        blocked(thread) {
          clearSlotClaim(thread)
          void poke()
        },
      })

      // Landing, lane_land's and the board's Land's: one lander, so the two take turns. Its scratch worktrees an earlier
      // daemon left (stopped mid-land) go first. Failing is only logged: they're left for the next start, and no land
      // needs them gone (each prunes what's registered of folders that are gone).
      void clearStaleScratch(scratchIn(superego.dir)).catch((error: unknown) => console.error("lead: clearing an earlier daemon's scratch worktrees failed:", error))
      const lands = lander({ superego, laneNow, mirror, poke, proof: proofNow })
      /** Land a lane (lane_land's, Land's), its report kept as landed at once: its Proof card goes. */
      const land: typeof lands = async (leadId, thread, machine, options) => {
        const landed = await lands(leadId, thread, machine, options)
        if (landed.landed) {
          await laneOf(leadId, thread, machine).then((found) => keep(leadId, (s) => found.local
            ? { ...s, reports: (s.reports ?? []).map((r) => r.id === found.local.id && r.branch ? { ...r, merged: true } : r) }
            : withRemote(s, found.key, (r) => ({ ...r, landed: true }))), (error: unknown) => console.error(`lead: keeping ${thread} as landed failed:`, error))
        }
        return landed
      }
      const landing = landingOf({ superego, laneNow, proof: proofNow })
      superego.agent(defineExtension({ name: 'lead', tools: [...laneTools(), ...boardTools()] }))

      // The machine a project's lanes start on when lane_start names none, each machine's own: picked (Project settings)
      // from those this one reaches over ssh and lanes may run on, declared again as they change (on the tick, the first
      // as the daemon half starts). None to pick: not offered at all.
      let lanesMachines = ''
      let withdrawLanesMachine: (() => void) | undefined
      function offerLanesMachine() {
        const choices = lanesMachineChoices().map((m) => ({ const: m.machine!.id, title: m.label }))
        const now = JSON.stringify(choices)
        if (now === lanesMachines) return
        lanesMachines = now
        if (!choices.length) { withdrawLanesMachine?.(); withdrawLanesMachine = undefined; return }
        withdrawLanesMachine = superego.projectSetting({
          key: LANES_MACHINE, title: 'Lanes run on', machine: true, schema: { anyOf: choices },
          description: "The machine this project's conversation here starts its lanes on, unless it names another. Not set: this machine.",
        })
      }
      /** A lane here or there, as the tools read it now: how it's named, its state, and how to reach it. */
      async function laneNow(leadId: string, thread: string, machine?: string) {
        const found = await laneOf(leadId, thread, machine)
        if (found.local) {
          const lane = found.local
          return {
            key: lane.id, lane, name: linkTo(lane), remote: undefined,
            activity: () => activityOf(lane.id),
            send: async (leadThread: ThreadInfo, body: string) => sendToLane(leadThread, lane.id, body),
          }
        }
        const link = reach(found)
        const { thread: lane, answer } = await remoteCall<{ thread: ThreadInfo; answer: string | null }>(link.id, 'thread.read', { thread: found.remote.thread })
        return {
          key: found.key, lane, name: named(found.remote, found.label), remote: { ...found, link, answer: answer ?? undefined },
          activity: async () => (await remoteCall<{ activity: ThreadActivity | null }>(link.id, 'thread.activity', { thread: lane.id }).catch((error: unknown) => {
            console.error(`lead: reading what ${lane.id} on ${found.label} is doing failed:`, error)
            return { activity: null }
          })).activity ?? undefined,
          send: async (leadThread: ThreadInfo, body: string) => sendToRemote(leadThread, link.id, lane.id, body),
        }
      }

      function laneTools() {
        return [
          defineTool({
            name: 'lane_start',
            description: 'Start a lane: a child thread working on its brief (`prompt`), in a worktree of its own with `worktree: true`. ' +
              'Beyond the lane cap it queues, and answers a queue id to name it by in board_plan. Lanes go without thread tools: ' +
              "they can't message each other. `profile`: what it runs as, if not the usual. `machine`: another machine this one " +
              "reaches (its name), to run it there, in the project's checkout there, always in a worktree (`worktree: false` is " +
              "refused there) that starts from this machine's main, mirrored there; lane_land lands its work here. " +
              'Without it, the machine the project names for lanes ' +
              '(Project settings), else this one; "here" for this one. The cap is each machine\'s.',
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
              if (externalAgent(leadThread)) openParentTurns.add(leadThread.id)
              const at = Date.now()
              // Another machine's, checked now and named by its daemon id from here on (queued too).
              const { link, said = '' } = laneMachineFor(leadThread, machine)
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
                const parentSlot = !link && (parentBusy(leadThread) || Boolean(externalAgent(leadThread) && slotClaimed.has(leadThread.id))) ? 1 : 0
                const busy = reserved + parentSlot + (link ? await remoteBusy(leadThread.id, link, at) : await busyOf(leadThread.id, at))
                const queued = pending.length - reserved
                const most = laneCapOf(leadThread)
                if (!current?.paused && busy < most && !pending.length) {
                  if (!link) {
                    const lane = await (await prepareLane(leadThread, args))()
                    return { busy, parentSlot, queued, most, wasEmpty, lane, name: linkTo(lane) }
                  }
                  const { start, project, base } = await prepareRemote(leadThread, args, link)
                  const id = randomUUID()
                  const { lane, problem } = await dispatch(leadThread.id, { id, args, at, launching: { id, project, immediate: true } }, start, link.label)
                  if (!lane) throw new Error(problem)
                  return { busy, parentSlot, queued, most, wasEmpty, lane, name: named(lane, link.label), base }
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
            description: 'Send a lane a follow-up. A lane that is free gets it now. One working or waiting on the user gets it as ' +
              'one held note, delivered when it is free: more sends add to the note, `replace: true` replaces it.',
            parameters: obj({ thread: str({ minLength: 1 }), text: str({ minLength: 1 }), replace: opt(bool()), machine: machineParam() }),
            async execute({ thread: laneId, text: body, replace, machine }, api) {
              const id = leadOf(api.conversationId)
              const leadThread = await superego.threads.get(id)
              if (externalAgent(leadThread)) openParentTurns.add(leadThread.id)
              const { key, lane, name, activity } = await laneNow(id, laneId, machine)
              if (lane.archived) throw new Error(`${name} is archived; unarchive it first.`)

              const held = await enqueue(leadThread, key, lane, body, replace)
              if (held === 'sent') {
                void poke()
                return text(`Sent to ${name}.`)
              }
              if (held === 'blocked') return text(`Delivery to ${name} pending or unconfirmed. Check the board. Don't resend.`)
              if (held === 'waiting') return text(`Saved a note for ${name}. Check the board for delivery. Don't resend.`)
              const noteWords = held.note.count > 1 ? `Added to the held note (${held.note.count} in it)` : replace ? 'Replaced the held note' : 'Held your note'
              if (held.reason === 'paused') {
                return text(`${name} is paused on a usage limit. ${noteWords}: it goes after the user resumes on the board. ` +
                  'No need to send again; lane_drop_note cancels it.')
              }
              if (held.reason === 'slot') {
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
            description: "Cancel a working lane's held note before it is delivered.",
            parameters: obj({ thread: str({ minLength: 1 }), machine: machineParam() }),
            async execute({ thread: laneId, machine }, api) {
              const id = leadOf(api.conversationId)
              const held = (await state.get(id))?.held ?? {}
              // Its key without reaching it: a note for a lane whose machine is away can be dropped too.
              const key = !machine && held[laneId] ? laneId : await laneOf(id, laneId, machine).then((f) => f.local ? f.local.id : f.key)
              if (!held[key]) return text(`No note held for ${laneId}.`)
              await drop(id, key, held[key].revision, 'held')
              return text(`Dropped the note held for ${laneId}.`)
            },
          }),
          defineTool({
            name: 'lane_read',
            description: "Read a lane: its status, folder, the tool call it's in, any held note, the screenshots it showed or looked " +
              "at (whole paths, to pass on: board_ask's images), and its last answer. Doesn't wait, and needn't: " +
              "lanes report on their own as they finish, fail or ask, so don't poll them (lane_read again, `sleep`); end your turn.",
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
            description: "Clear a stalled lane's flag (off the board, and the project no longer needs the user for it) once you've " +
              'found it fine: a long test or build, say. Until it stalls anew; with `minutes`, flagged again then if it has ' +
              "made no progress meanwhile (you aren't told again).",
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
            description: "List this lead's lanes, running and queued, here and on other machines: status, folder and any held note.",
            parameters: obj({}),
            async execute(_, api) {
              const id = leadOf(api.conversationId)
              const mine = (await state.get(id)) ?? {}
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
                  const how = !there ? `unknown (${label} is unreachable)` : lane ? `${lane.status.state}, ${lane.cwd}`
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
            description: "Archive a finished lane (and its worktree, if nothing in it is uncommitted; its branch too, once it's landed). " +
              "Not one that's working or waiting.",
            parameters: obj({ thread: str({ minLength: 1 }), machine: machineParam() }),
            async execute({ thread: laneId, machine }, api) {
              const id = leadOf(api.conversationId)
              const { key, lane, name, remote } = await laneNow(id, laneId, machine)
              if (lane.status.state === 'working' || lane.status.state === 'blocked') {
                throw new Error(`${name} is ${lane.status.state === 'working' ? 'working' : 'waiting on the user'}: it can't be archived now.`)
              }
              // Archived there already (you were told, its work not landed): let go of, its branch left there.
              if (remote && lane.archived) {
                await forget(id, key)
                return text(`Let go of ${name}: it was archived on ${remote.label} already, and its branch stays there, not landed.`)
              }
              const { notes } = remote
                ? await remoteCall<{ notes: Record<string, string> }>(remote.link.id, 'thread.archive', { thread: lane.id })
                : await superego.threads.archive(lane.id)
              if (remote) await forget(id, key)
              void poke()
              const extra = Object.values(notes ?? {}).filter(Boolean).join('; ')
              return text(`Archived ${name}.${extra ? ` ${extra}` : ''}`)
            },
          }),
          landTool({ leadOf, land }),
        ]
      }

      /**
       * Let a lane's stall be (by its key), as the board has it now: off the board and out of what waits on the user until
       * the lane makes progress, or for `snooze` minutes. False when it isn't stalled.
       */
      function quietStall(leadId: string, key: string, snooze?: number) {
        return withBoard(leadId, async () => {
          const stall = boards.get(leadId).stalled[key]
          if (!stall) return false
          const q: Quiet = { at: stall.since, ...(snooze ? { until: Date.now() + snooze * minuteMs } : {}) }
          await state.update(leadId, (s) => ({ ...s, quiet: { ...s?.quiet, [key]: q } }))
          board.update(leadId, (b) => ({ ...b, stalled: withoutKey(b.stalled, key) }))
          return true
        })
      }
      /** A lane of a lead's by its key, as the lead is told of it: a link to one here, named for one there. */
      async function laneName(leadId: string, key: string) {
        const r = (await state.get(leadId))?.remote?.[key]
        if (r) return named(r, linkOf(r.machine)?.label ?? r.machine)
        const lane = await live(key, true).catch(() => undefined)
        return lane ? linkTo(lane) : `lane ${key}`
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
        // A lane there's by its key, `<machine's daemon id>/<thread>` (`remoteKey`), as the board mentions it: a thread
        // id has no slash, so the last one splits it.
        const slash = id.lastIndexOf('/')
        const asking = slash < 0
          ? await live(id).then((lane) => lane?.parent === thread.id ? { lane, name: linkTo(lane) } : undefined)
          : await laneNow(thread.id, id.slice(slash + 1), id.slice(0, slash)).then(({ lane, name }) => ({ lane, name }), (error: unknown) => {
            // Gone, or its machine away: not mentioned, as a lane here that's gone isn't; said on the console.
            console.error(`lead: reading the lane ${id} mentioned in ${thread.id} failed:`, error)
            return undefined
          })
        if (!asking || asking.lane.status.state !== 'blocked') return undefined
        const { lane, name } = asking
        return `${name} (id ${lane.id}) waits on the user${lane.status.msg ? `: ${JSON.stringify(lane.status.msg)}` : ''}. ` +
          'It is answered on the board, or in the lane; what you agree on, the user picks there.'
      }, { noun: "lane's question" })
      superego.method(QUESTIONS, async ({ id }): Promise<Question[]> => {
        await ownLead(id)
        const decisions = ((await state.get(id))?.decisions ?? []).filter((d) => !d.answer)
        const asks = (t: ThreadInfo) => !t.archived && t.status.state === 'blocked' && t.status.kind !== 'auth'
        const lanes = (await superego.threads.list()).filter((t) => t.parent === id && asks(t))
        const label = (t: ThreadInfo) => t.status.msg?.split('\n')[0] ?? 'Waiting on you'
        const there = (await remoteThreads(id)).flatMap(({ label: on, lanes }) => lanes.flatMap(({ key, lane }) => lane && asks(lane)
          ? [{ kind: MENTION.laneAsk, id: key, label: label(lane), detail: `${lane.title} on ${on}` } satisfies Question]
          : []))
        return [
          ...decisions.map((d): Question => ({ kind: MENTION.decision, id: d.id, label: d.question, detail: d.options.map((o) => o.label).join(' · ') })),
          ...lanes.map((t): Question => ({ kind: MENTION.laneAsk, id: t.id, label: label(t), detail: t.title })),
          ...there,
        ]
      }, { params: obj({ id: str() }) })

      /**
       * A lead's lanes on other machines, each machine read once (`thread.list` there): by machine, its label and whether
       * it could be read (`there`), and each lane's thread there (none: archived or gone, or its machine unreadable).
       */
      async function remoteThreads(leadId: string) {
        const remote = Object.entries((await state.get(leadId))?.remote ?? {})
        return Promise.all([...new Set(remote.map(([, r]) => r.machine))].map(async (machine) => {
          const link = linkOf(machine)
          const label = link?.label ?? machine
          const there = link?.state === 'connected'
            ? await remoteCall<ThreadInfo[]>(link.id, 'thread.list', {}).catch((error: unknown) => {
              console.error(`lead: reading ${leadId}'s lanes on ${label} failed:`, error)
              return undefined
            })
            : undefined
          const lanes = remote.filter(([, r]) => r.machine === machine)
            .map(([key, r]) => ({ key, r, lane: there?.find((t) => t.id === r.thread && !t.archived) }))
          return { machine, link, label, there: there !== undefined, lanes }
        }))
      }
      /**
       * The lanes of `leadId` named in `names` (ids, keys or titles) that wait on the user's answer to their own question,
       * here or on another machine, as links (`named`, for one there).
       */
      async function lanesAsking(leadId: string, names: readonly string[]): Promise<string[]> {
        if (!names.length) return []
        const asks = (t: ThreadInfo) => !t.archived && t.status.state === 'blocked' && t.status.kind !== 'auth'
        const is = (name: string, ...those: string[]) => those.some((t) => t.trim().toLowerCase() === name.trim().toLowerCase())
        const here = (await superego.threads.list()).filter((t) => t.parent === leadId && asks(t) && names.some((n) => is(n, t.id, t.title)))
        const there = (await remoteThreads(leadId)).flatMap(({ label, lanes }) => lanes.flatMap(({ key, r, lane }) =>
          lane && asks(lane) && names.some((n) => is(n, key, lane.id, lane.title)) ? [named(r, label)] : []))
        return [...here.map(linkTo), ...there]
      }
      /**
       * What a decision shows (board_ask's `images`, its options' and `open`), checked: each file on this machine, as a
       * whole path (given relative to the lead's folder, whole, or from home). A page for a Browser pane is served from
       * a thread's folder only (the artifact fence): one in the lead's is given relative to it; one in a lane's worktree
       * names the lane (`thread`) whose folder serves it. Anything not there, or a page in neither, is refused, saying why.
       */
      async function lookOf(leadId: string, images: readonly string[], options: readonly (string | undefined)[], opening: DecisionOpen | undefined) {
        const lead = await superego.threads.get(leadId)
        const problems: string[] = []
        const checked = async (path: string) => {
          const found = await fileAt(wholePath(lead.cwd, path))
          if ('problem' in found) problems.push(found.problem)
          return 'real' in found ? found.real : path
        }
        const shots = await Promise.all(images.map(checked))
        const looks = await Promise.all(options.map((p) => p === undefined ? undefined : checked(p)))
        let open: DecisionOpen | undefined
        if (opening) {
          const { path, thread: _, ...rest } = opening.params ?? {}
          if (path !== undefined && typeof path !== 'string') problems.push('`open.params.path` must be a path')
          if (typeof path !== 'string') open = opening
          else {
            const found = await fileAt(wholePath(lead.cwd, path))
            if ('problem' in found) problems.push(found.problem)
            else if (opening.kind !== 'browser') open = { ...opening, params: { ...rest, path: found.real } }
            else {
              const folders = [lead, ...(await superego.threads.list()).filter((t) => t.parent === leadId)]
              let served: { path: string; thread?: string } | undefined
              for (const t of folders) {
                const folder = await realpath(t.cwd).catch(() => undefined)
                const within = folder && inside(folder, found.real)
                if (within) { served = { path: within, ...(t.id === leadId ? {} : { thread: t.id }) }; break }
              }
              if (!served) problems.push(`${found.real} is in neither your folder nor a lane's: a Browser pane shows a page from a thread's folder only`)
              else open = { ...opening, params: { ...rest, ...served } }
            }
          }
        }
        if (problems.length) throw new Error(`Not on the board: ${problems.join('; ')}. Give files on this machine (relative to your folder, or whole).`)
        return { images: shots, options: looks, open }
      }
      /**
       * Its lanes on other machines, as the board draws them: each lane's last answer in a line, its worktree (whether
       * it has work and that's merged: in the mirror of this machine's main there, which lane_land moves), and the tool
       * call it's in; a machine that can't be read, its lanes as last kept (`unread`).
       */
      async function remoteLanes(leadId: string): Promise<Lane[]> {
        const machines = await remoteThreads(leadId)
        return (await Promise.all(machines.map(({ machine, link, label, there, lanes }) => Promise.all(lanes.map(async ({ key, r, lane }): Promise<Lane | undefined> => {
          const known: RemoteLane = { machine, label, thread: r.thread, title: r.title }
          if (!there || !link) return { id: key, answer: null, work: null, merged: null, remote: { ...known, unread: true } }
          // Archived there with work not landed: its kept report draws it. Else gone there: the tick lets it go.
          if (!lane) return r.archived ? { id: key, answer: null, work: true, merged: false, remote: { ...known, archived: true } } : undefined
          const problems: string[] = []
          const read = <T,>(what: string, method: string): Promise<T | undefined> => remoteCall<T>(link.id, method, { thread: lane.id }).catch((error: unknown) => {
            console.error(`lead: reading ${what} of ${leadId}'s lane ${lane.id} on ${label} failed:`, error)
            problems.push(`Its ${what} can't be read: ${message(error)}`)
            return undefined
          })
          const working = lane.status.state === 'working'
          const [said, tree, call] = await Promise.all([
            working ? undefined : read<{ text: string | null }>('answer', 'thread.lastAnswer'),
            lane.facts?.worktrees ? read<WorktreeStatus | null>('worktree', 'worktrees.status') : undefined,
            working ? read<{ activity: ThreadActivity | null }>('tool call', 'thread.activity') : undefined,
          ])
          return {
            id: key, answer: said?.text?.split('\n').find((l) => l.trim())?.slice(0, 160) ?? null,
            work: tree ? hasWork(tree) : null, merged: tree ? tree.merged : null,
            ...(r.proof ? { proof: r.proof } : {}), ...(said?.text ? { said: said.text.trim().slice(0, REPORT_ANSWER) } : {}),
            remote: {
              ...known, title: lane.title,
              ...(call?.activity ? { activity: onBoard(call.activity) } : {}),
              ...(tree?.changes.files.length ? { changes: tree.changes } : {}),
              ...(problems.length ? { problem: problems.join('; ') } : {}),
            },
          }
        }))))).flat().filter((l) => l !== undefined)
      }

      // Each lane's last answer in a line, and whether its branch is merged; reported lanes' too, archived or not.
      superego.method(LANES, async ({ id }): Promise<Lane[]> => {
        await ownLead(id)
        const lanes = (await superego.threads.list()).filter((t) => t.parent === id)
        // A lane there's report (archived there) is drawn with its lanes there.
        const gone = ((await state.get(id))?.reports ?? []).filter((r) => r.branch && !isRemoteKey(r.id) && !lanes.some((l) => l.id === r.id))
        const archived = (await Promise.all(gone.map((r) => superego.threads.get(r.id).catch((error: unknown) => {
          console.error(`lead: reading lane ${r.id} failed:`, error)
          return undefined
        })))).filter((t) => t !== undefined)
        const here = await Promise.all([...lanes, ...archived].map(async (lane): Promise<Lane> => {
          const answer = lane.archived ? undefined : await answerOf(lane.id)
          const tree = await triedTree(lane)
          return {
            id: lane.id, answer: answer?.split('\n').find((l) => l.trim())?.slice(0, 160) ?? null,
            work: tree ? hasWork(tree) : null, merged: tree ? tree.merged : null,
          }
        }))
        return [...here, ...await remoteLanes(id)]
      }, { params: obj({ id: str() }) })

      // The board's buttons and keys: the user's, from a window, refused to a thread (`from`) and to an extension (`by`:
      // here, or another machine's through its link).
      const byUser = (context: { from?: string; by?: string }, what: string) => {
        if (context.from) throw new RpcError('forbidden', `A thread can't ${what}`)
        if (context.by) throw new RpcError('forbidden', `An extension (${context.by}) can't ${what}`)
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
          await keep(id, ({ paused: _, pausedReports: _pr, ...s }) => ({ ...s, quotaSeen: seen }))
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
              const lane = await findLaunch(id, held, link).catch((error: unknown) => {
                warning = ` Couldn't verify the start: ${message(error)}`
                console.error(`lead: ${id}: ${request}:${warning}`)
              })
              if (lane) return register(id, held, lane, link?.label, true)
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
          await drop(id, lane, revision, unconfirmed ? 'sending' : 'held')
          if (unconfirmed) void poke()
          return null
        },
      }))

      // A stall let be from the board: Ignore (until the lane stalls anew), or Remind me in… (`minutes`). The lead is told,
      // without being woken, so it doesn't bring it up.
      superego.action(defineAction({
        id: 'lead.quietStall', title: "Let a lane's stall be", expose: ['ui'],
        params: obj({ id: str(), lane: str(), minutes: opt(int({ minimum: 1, maximum: 24 * 60 })), on: opt(union([lit('board'), lit('card')])) }),
        async run({ id, lane, minutes: snooze, on = 'board' }, context) {
          byUser(context, "let a lane's stall be for the user")
          await ownLead(id)
          if (!await quietStall(id, lane, snooze)) return null
          const name = await laneName(id, lane)
          const where = on === 'card' ? "On its Stalled card" : 'On the board'
          await post(id, snooze ? `${where}, the user put off ${name}'s stall for ${minutes(snooze * MINUTE)}: it's flagged again then if it's still stalled.`
            : on === 'card' ? `${where}, the user said ${name}'s stall is fine.` : `${where}, the user ignored ${name}'s stall.`, { wake: false, quiet: true })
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
        async run({ id }, context) {
          byUser(context, 'clear the board for the user')
          await clear(await ownLead(id))
          return null
        },
      }))

      // The user answers a decision, on the board or on its card in the lead's thread (`on`, the board unless said): kept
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

      /**
       * Whether `lane` is one of `leadId`'s lanes: a thread here it started, or (`there`, by its machine's daemon id) one
       * it keeps on another machine. Land reaches no other thread.
       */
      async function ownLane(leadId: string, lane: string, there: string | undefined) {
        if (there) return Boolean((await state.get(leadId))?.remote?.[remoteKey(there, lane)])
        return (await live(lane, true))?.parent === leadId
      }

      // Land, the board's (a lane on another machine that's done) or in the lane's own thread (`on: 'lane'`, a lane here
      // or there, the user's in it): lane_land's path, the lead told how it went.
      superego.action(defineAction({
        id: 'lead.land', title: "Land a lane's work", expose: ['ui'],
        // `there`: the lane's machine (its daemon id), as `lead.relay`'s.
        params: obj({ id: str(), lane: str(), there: opt(str()), on: opt(union([lit('board'), lit('lane'), lit('card')])) }),
        async run({ id, lane, there, on = 'board' }, context) {
          byUser(context, on === 'board' ? 'land a lane from the board' : 'land a lane')
          await ownLead(id)
          if (!await ownLane(id, lane, there)) throw new RpcError('not_found', `Thread ${lane}${there ? ` on ${linkOf(there)?.label ?? there}` : ''} isn't one of this lead's lanes`)
          // The user's, having seen where its proof falls short on the board or above Land in the lane: theirs to weigh.
          const landed = await land(id, lane, there, { anyway: true })
          await relay(id, `${on === 'lane' ? "In the lane's own thread" : on === 'card' ? "On the lane's Proof card" : 'On the board'}, the user pressed Land: ${landed.text}`)
          return landed
        },
      }))

      // The user's words to a lane from its card (a Proof card's Send back, a stalled or failed lane's reply): sent to
      // the lane (held as lane_send holds a note, while it works or asks), and the lead told, so it doesn't land it.
      superego.action(defineAction({
        id: 'lead.sendBack', title: 'Send a lane your words from its card', expose: ['ui'],
        params: obj({ id: str(), lane: str(), there: opt(str()), text: str({ minLength: 1 }), card: union([lit('proof'), lit('stalled'), lit('failed')]) }),
        async run({ id, lane, there, text: words, card }, context) {
          byUser(context, 'write to a lane for the user')
          if (!words.trim()) throw new RpcError('invalid', 'Nothing to send the lane: write what it should do')
          await ownLead(id)
          if (!await ownLane(id, lane, there)) throw new RpcError('not_found', `Thread ${lane}${there ? ` on ${linkOf(there)?.label ?? there}` : ''} isn't one of this lead's lanes`)
          const leadThread = await superego.threads.get(id)
          const { key, lane: now, name } = await laneNow(id, lane, there)
          const body = words.trim()
          const result = await enqueue(leadThread, key, now, body)
          const how = result === 'sent'
            ? 'sent it'
            : result === 'blocked'
              ? 'delivery pending or unconfirmed; check the board, don’t resend'
              : typeof result === 'object' && result.reason === 'paused'
                ? 'held it while paused on a usage limit'
                : typeof result === 'object' && result.reason === 'slot'
                  ? 'held it for when a slot is free'
                  : 'held it for when the lane is free'
          void poke()
          const where = card === 'proof' ? `On ${name}'s Proof card, the user sent it back instead of landing it` : `On ${name}'s ${card === 'stalled' ? 'Stalled' : 'Failed'} card, the user wrote to it`
          // The lane has accepted the reply. A failure to notify the lead must not offer a retry of the card.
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

      /**
       * Title a lead's thread after its plan (board_plan's title), so the project's row says what it's on, unless the user
       * titled it (`threads.rename` leaves theirs). What went wrong, for the tool's answer (and logged); nothing when it's
       * titled so already, or now, or the user's title stays.
       */
      async function retitle(leadId: string, title: string): Promise<string> {
        try {
          const thread = await superego.threads.get(leadId)
          if (thread.title !== title.trim()) await superego.threads.rename(leadId, title)
          return ''
        } catch (error) {
          console.error(`lead: titling ${leadId} after its plan failed:`, error)
          return ` Titling this thread "${title.trim()}" failed: ${message(error)}`
        }
      }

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
              const wasEmpty = await boardEmpty(leadId)
              const plan = planOf(args as PlanArgs, Date.now(), titles)
              await keep(leadId, (s) => ({ ...s, plan }), known)
              if (wasEmpty) await showBoard(leadId)
              void poke()
              const retitled = plan.title ? await retitle(leadId, plan.title) : ''
              const lanes = plan.waves.reduce((n, w) => n + w.lanes.length, 0)
              const gone = missed.length
                ? ` ${missed.length === 1 ? `Thread ${missed[0]} isn't` : `Threads ${missed.join(', ')} aren't`} on this machine: drawn as ` +
                  `"Thread <id>", muted. If one is a name rather than a thread, give it a \`title\`.`
                : ''
              return text(`The board shows ${plural(plan.waves.length, 'wave')}, ${plural(lanes, 'lane')}.${gone}${retitled}`)
            },
          }),
          defineTool({
            name: 'board_ask',
            description: 'Put a decision to the user on the board, with options they pick by number (or answer in words). ' +
              "It doesn't wait: their answer comes as a message, \"Decision <id>: <question> → <answer>\". `about`: the lanes " +
              'it concerns (ids or titles). This is the one place it\'s asked: the board draws it, and so does a card at the ' +
              'end of your thread, one question answered in either. Don\'t write the question out again in your message or ' +
              'ask it again with ask_user: say it\'s on the board. A lane waiting on its own question is asked on the board ' +
              'already: don\'t ask it again.\n' +
              'A decision about something visual shows it, so the user needn\'t go looking: `images`, screenshots of what ' +
              'it\'s about; each option\'s `image`, how that option looks (A/B/C side by side); `open`, a pane the user ' +
              'opens from it, as show_ui\'s open block: the mockup page ({ label: "Open the mockups", kind: "browser", params: ' +
              '{ path } }) or a file (kind "editor"). Paths are files on this machine: relative to your folder, whole, or a ' +
              'lane\'s (lane_read lists the screenshots a lane showed, whole paths to pass on; a page in a lane\'s worktree is ' +
              'shown from its folder). Each is checked here: one that isn\'t there is refused.',
            parameters: obj({
              question: str({ minLength: 1 }),
              options: arr(union([str({ minLength: 1 }), obj({
                label: str({ minLength: 1 }), description: opt(str()),
                image: opt(str({ minLength: 1, description: 'A screenshot of this option: a path on this machine.' })),
              })]), { maxItems: OPTIONS }),
              about: opt(arr(str())),
              images: opt(arr(str({ minLength: 1 }), { maxItems: DECISION_IMAGES, description: 'Screenshots of what the decision is about: paths on this machine.' })),
              open: opt(obj({
                label: str({ minLength: 1 }), kind: str({ minLength: 1 }),
                params: opt(obj({}, { open: true, description: "That kind's params, as pane_open takes them ({ path } for a browser page or an editor)." })),
              })),
            }),
            async execute({ question, options, about: concerns, images, open: opening }, api) {
              const leadId = leadOf(api.conversationId)
              const look = await lookOf(leadId, images ?? [], options.map((o) => typeof o === 'string' ? undefined : o.image), opening as DecisionOpen | undefined)
              // A lane asking the user itself is asked on the board already: one question, answered once.
              const asking = await lanesAsking(leadId, concerns ?? [])
              if (asking.length) {
                throw new Error(`${listedNames(asking)} ${asking.length === 1 ? 'waits' : 'wait'} on the user's answer to ${asking.length === 1 ? 'its own question' : 'their own questions'}, ` +
                  "on the board already (on its row, and in the lane): that's where it's answered, and you're told how. Don't ask it again. " +
                  'To pass on what you know, lane_send it; ask about it once its question is answered.')
              }
              const wasEmpty = await boardEmpty(leadId)
              const id = randomUUID().replaceAll('-', '')
              const decision: Decision = {
                id, question, about: concerns ?? [], at: Date.now(), call: api.callId,
                options: options.map((o, i) => typeof o === 'string' ? { label: o } : {
                  label: o.label, ...(o.description ? { description: o.description } : {}), ...(look.options[i] ? { image: look.options[i] } : {}),
                }),
                ...(look.images.length ? { images: look.images } : {}), ...(look.open ? { open: look.open } : {}),
              }
              await keep(leadId, (s) => ({ ...s, decisions: [...(s.decisions ?? []), decision] }))
              if (wasEmpty) await showBoard(leadId)
              return text(`Decision ${id} is on the board, and on its card at the end of this thread. The user's answer comes as a message. ` +
                "Don't repeat the question in your reply or ask it again: say it's on the board.")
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
