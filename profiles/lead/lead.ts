// Lead's daemon half, for the threads of its profile (and of profiles extending it): the leads.
// - Lanes: lane_start (a child thread, in a worktree if asked; beyond the cap, queued),
//   lane_send (at once, a steer to a working lane; held while paused or the one slot is taken), lane_read, lane_dismiss_stall,
//   lane_list, lane_archive, lane_land. A lane may run on another machine this one reaches (`machine`): started there for the lead
//   (`parentAt`), in a worktree from this machine's main mirrored there, read and reported by the tick, landed here by
//   lane_land (land.ts; remote.ts has what those share).
// - The board (`lead.board`, scoped by lead): what each lane is doing, the watchdog's stalls (a working lane whose last
//   step is older than the setting; let be from the board or by lane_dismiss_stall), held notes, the queue,
//   each lane's changes (worktrees.status), its reports kept until dismissed, the plan and its questions (board_*); the
//   last plan cleared off it, in a line. Its pane opened as it fills (`showBoard`), and the one the lead opened closed
//   as it's empty again (`settle`), with a receipt in the lead's thread.
// - A tick (every 30s, and as a turn ends, a thread is archived or asks) keeps it current: it tells the lead of a stall
//   once and of a queued lane started, delivers held notes, records reports and starts queued lanes as slots free up.
// - Reviews: each lane's pull request or Change, bound to it and followed to its merge (reviewing.ts), which lands it
//   in place of lane_land; and the push rule (the user's grant, `lead.push`, from the board) in the lead's prompt.
import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import {
  defineAction, defineDaemonExtension, defineExtension, nullable, obj, RpcError, section, str,
  type Json, type MachineEntry, type ThreadActivity, type ThreadInfo, type WorktreeStatus,
} from 'superego'
import {
  about, BOARD, EMPTY_BOARD, finishedWords, isEmpty, LANES_PROFILE, PANE, RECEIPT, RETIRED, SETTINGS, STALLED_AFTER, STALLED_DEFAULT, type Board,
  type Finished, type HeldNote, type Known, type LanesAsleep, type LaneReview, type LeadPaused, type Plan, type Proof, type PushGrant, type PushRule, type Receipt, type Report,
} from './shared.ts'
import { createReviewing, type SeenLane } from './reviewing.ts'
import { pushPrompt, pushRuleFor, reviewName, withoutSecrets } from './review.ts'
import { finishedOf, nodesOf, storedPlan, type LiveLane } from './graph.ts'
import { clearStaleScratch, landingOf, lander, scratchIn, type LaneAt } from './land.ts'
import { proofOf, type EntryLike } from './proof.ts'
import { git, isRemoteKey, linkTo, machineError, machineNamed, mainCheckout, named, remoteKey, Resting, resting, type Remote } from './remote.ts'
import { createSlots, externalAgent, running } from './slots.ts'
import { createDelivery, marker, titleOf, type Queued, type Start } from './delivery.ts'
import { createRemoteLanes } from './remote-lanes.ts'
import { createQueueAdmitter } from './queue.ts'
import { createLaneTools } from './lane-tools.ts'
import { createBoardTools } from './board-tools.ts'
import { createBoardAsks, hasDecisions, type BoardAsksState } from './board-asks.ts'
import { registerActions } from './actions.ts'
import { registerQueries } from './queries.ts'
import { keyedLock } from './lock.ts'
import { createKnown } from './known.ts'
import { createLaneTick, onBoard, quieted, type Quiet } from './tick.ts'

const MINUTE = 60_000
/** How often the board's push rule (where each remote pushes) is read again. */
const PUSH_READ_MS = 30_000
/** How many of a lane's newest transcript entries its proof is read from. */
const PROOF_ENTRIES = 400

/**
 * What the lead is to be told, kept until it has been (`State.outbox`); `wake`: it wakes the lead, else it's read on its
 * next turn; `quiet`: routine (a lane started from the queue, a machine back, a lane's report the lead acts on), so it
 * folds to a line in the thread and never makes it unread; `failed`: a lane failed (`Note.failed`), never routine.
 */
type Outgoing = { takeover?: string; id: string; text: string; wake: boolean; quiet?: boolean; failed?: boolean; /** The decision the user's answer was kept as: told with what stands by then. */ kept?: string }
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
  /** What it asked the user on its board (board-asks.ts), and what an earlier Lead kept of those elsewhere, until brought along. */
  asks?: BoardAsksState['asks']
  decisions?: BoardAsksState['decisions']
  off?: BoardAsksState['off']
  remote?: Record<string, Remote>
  unreachable?: Record<string, number>
  awayTold?: string[]
  outbox?: Outgoing[]
  /** What of the outbox is being told, as one message under `key`: sealed before it's sent, so sent again after a stop it's the same one. */
  telling?: { key: string; ids: string[] }
  /** Of what was put there under a key, the latest: put there once. */
  relayed?: string[]
  /** Structured pause on an external vendor quota/rate-limit rejection; cleared only by explicit user resume (`lead.resume`). */
  paused?: LeadPaused
  /** The machine its project's lanes run on, asleep as one was to start there: on the board with Wake, until it's awake. */
  asleep?: LanesAsleep
  /** Quota rejection timestamps (`quota.at`) already resumed past, by thread id, so old failures don't re-pause. */
  quotaSeen?: Record<string, number>
  /** Local child lanes whose non-quota report arrived while paused (lane id → activeAt), to drain after restart if thread-reports' memory cleared. */
  pausedReports?: Record<string, number>
  /** The last plan cleared off the board, in a line: drawn under its Now line while it's empty. */
  last?: Finished
  /** Its lanes' reviews (a pull request or Change each lands through), by the lane's key: reviewing.ts's. */
  reviews?: Record<string, LaneReview>
  /** The user's grant to push its review branches without asking (`lead.push`): the remote, its URL pinned. */
  push?: PushGrant
  /**
   * The board's pane the lead opened (`showBoard`), by its id, until the board is empty again and it's closed. One the
   * user opened isn't: it stays. Closed by the user and opened again, it's another id, so it's theirs. `at`: when.
   */
  opened?: { pane: string; at: number }
}

/** Its lanes whose last run failed, by key, as the board has them. */
type Failed = NonNullable<Board['failed']>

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
  /** How often an archived lane's review is read from its forge (reviewing.ts's `ARCHIVED_MS` unless given). */
  archivedMs?: number
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)


const withoutKey = <T>(record: Record<string, T> | undefined, key: string) => {
  const { [key]: _, ...rest } = record ?? {}
  return rest
}

export function lead({ tickMs = 30_000, stallMs, cap, awayMs = 2 * MINUTE, failTells = 0, minuteMs = MINUTE, archivedMs }: LeadOptions = {}) {
  return defineDaemonExtension({
    ...about,
    // Declared, so Settings → Agents & Profiles → Lanes is there before any project's conversation has run.
    settings: [{
      id: 'lead', title: 'Lanes',
      settings: [
        { key: SETTINGS.cap, title: 'Lanes at once', description: "On each machine. More wait their turn. On Claude Agent or Antigravity, lanes run only on Lead's machine, one at a time, taking turns with Lead.", default: 4, type: { type: 'number', min: 1, max: 20, step: 1 } },
        {
          key: SETTINGS.machines, title: 'Lanes may run on',
          description: 'Other machines a project may start lanes on, by name, comma-separated; none for none. Empty: every machine this one reaches.',
          default: '', type: { type: 'string', placeholder: 'Every machine this one reaches' },
        },
      ],
    }],
    setup(superego) {
      const capOf = () => cap ?? superego.settings.get<number>(SETTINGS.cap)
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
      /** A repository's remotes and where each pushes (`git remote get-url --push --all`), without secrets; none outside one. */
      async function remotesOf(dir: string): Promise<{ name: string; urls: string[] }[] | undefined> {
        if (!await git(dir, 'rev-parse', '--git-dir').then(() => true, () => false)) return undefined
        const names = (await git(dir, 'remote')).split('\n').map((n) => n.trim()).filter(Boolean)
        return Promise.all(names.map(async (name) => ({
          name, urls: (await git(dir, 'remote', 'get-url', '--push', '--all', name)).split('\n').map(withoutSecrets).filter(Boolean),
        })))
      }
      /**
       * The push rule for a lead (its grant, `lead.push`), against where its repository's remotes push now (its main
       * checkout's): granted while the remote pushes to the one URL pinned, else a problem saying what changed, and
       * Lead asks. What can't be read is logged and said so. `offer`: with the remotes the board offers a grant of (else,
       * none granted, git isn't asked: the prompt's section reads it every turn).
       */
      async function pushRuleOf(leadThread: ThreadInfo, { offer = false } = {}): Promise<PushRule> {
        const grant = (await state.get(leadThread.id))?.push
        if (!grant && !offer) return {}
        const dir = leadThread.project.root || leadThread.cwd
        try {
          const remotes = await remotesOf(dir)
          if (!remotes) return grant ? { remote: grant.remote, problem: `${dir} isn't a git repository` } : {}
          const base = await mainCheckout(dir).then((m) => m.branch, () => undefined)
          return { ...pushRuleFor(grant, remotes.find((r) => r.name === grant?.remote)?.urls), remotes, ...(base ? { base } : {}) }
        } catch (error) {
          console.error(`lead: reading ${leadThread.id}'s remotes for its push rule failed:`, error)
          return grant ? { remote: grant.remote, problem: `its remotes couldn't be read: ${message(error)}` } : { problem: `its remotes couldn't be read: ${message(error)}` }
        }
      }
      /**
       * The push rule as the board shows it, with the remotes it offers: read again at most every `PUSH_READ_MS` (and
       * at once after a grant), not on every tick. The prompt's is read every turn.
       */
      const pushShown = new Map<string, { at: number; rule: PushRule }>()
      async function boardPush(leadThread: ThreadInfo) {
        const was = pushShown.get(leadThread.id)
        if (was && Date.now() - was.at < PUSH_READ_MS) return was.rule
        const rule = await pushRuleOf(leadThread, { offer: true })
        pushShown.set(leadThread.id, { at: Date.now(), rule })
        return rule
      }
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
       * (`facts.waiting`): its open questions, its stalled lanes and its failed ones. Counted again as its board changes.
       */
      const waiting = new Map<string, number>()
      const recount = (leadId: string) => {
        const b = boards.get(leadId)
        const now = (b.paused ? 1 : 0) + Object.keys(b.unconfirmed ?? {}).length + b.asks.filter((a) => !a.answer).length + Object.keys(b.stalled).length + (failedLanes.get(leadId) ?? 0)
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
      async function tell(leadId: string, words: string, wake: boolean, quiet: boolean, failed: boolean, key: string) {
        if (failing > 0) {
          failing--
          throw new Error('Telling the lead failed (failTells)')
        }
        const { woke, held } = await superego.threads.notice(leadId, { text: words, key, ...(wake ? { wake: true } : {}), ...(quiet && !failed ? { quiet: true } : {}), ...(failed ? { failed: true } : {}) })
        if (held) console.error(`lead: ${leadId} not woken: ${held}`)
        return woke
      }
      /**
       * Record what a lead is to be told, in its outbox, with `mark` (what says it's recorded: `reported`, `warned`…) in
       * the same write: told by `flush`, at the tick's end or the next's.
       */
      async function post(leadId: string, words: string, { wake = true, quiet = false, failed = false, mark, key, kept, takeover }: { takeover?: string; wake?: boolean; quiet?: boolean; failed?: boolean; key?: string; kept?: string; mark?: (s: State) => State | undefined } = {}) {
        await state.update(leadId, (s) => {
          const next = mark ? mark(s ?? {}) : s ?? {}
          if (!next) return s // The notice and its mark are obsolete together.
          return { ...next, ...(key === undefined ? {} : { relayed: [...next.relayed ?? [], key].slice(-100) }), outbox: [...(next.outbox ?? []), { id: randomUUID(), text: words, wake, ...(takeover ? { takeover } : {}), ...(quiet ? { quiet } : {}), ...(failed ? { failed } : {}), ...(kept ? { kept } : {}) }] }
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
        if (!externalAgent(leadThread)) await tellOutbox(leadId, false)
        else await withSlots(leadId, () => tellOutbox(leadId, true))
      }
      /** `flush`'s telling; `oneSlot`: an external-agent lead's, a wake taking its parent slot (none: not now). */
      async function tellOutbox(leadId: string, oneSlot: boolean) {
        const current = await state.get(leadId)
        if (current?.paused) return
        const all = current?.outbox ?? []
        if (!all.length) return
        const sealed = current?.telling && all.some((o) => current.telling!.ids.includes(o.id)) ? current.telling : { key: randomUUID(), ids: all.map((o) => o.id) }
        const out = all.filter((o) => sealed.ids.includes(o.id))
        const waking = out.some((o) => o.wake)
        const claimed = !oneSlot ? 'native' : waking ? await slots.claimParentSlot(leadId) : (await live(leadId) ? 'native' : 'gone')
        if (claimed === 'busy' || claimed === 'gone') return
        try {
          if (sealed !== current?.telling) await state.update(leadId, (s) => ({ ...s, telling: sealed }))
          const words = await Promise.all(out.map(async (o) => o.text + (o.kept ? await asks.supersededBy(leadId, o.kept) : '')))
          const woke = await tell(leadId, words.join('\n\n'), waking, out.every((o) => o.quiet), out.some((o) => o.failed), sealed.key)
          if (claimed === 'claimed' && !woke) slots.releaseClaim(leadId, leadId)
        } catch (error) {
          if (claimed === 'claimed') slots.releaseClaim(leadId, leadId)
          throw error
        }
        await state.update(leadId, ({ telling: _, ...s } = {}) => ({ ...s, outbox: (s.outbox ?? []).filter((o) => !sealed.ids.includes(o.id)) }))
      }
      /**
       * The user did something on the board the lead should hear of: their words, as a message.
       * When paused on a vendor usage limit, or when an external-agent Lead's single slot is occupied,
       * hold it in the outbox instead of waking into an exhausted plan or overlapping a running lane.
       */
      const relay = (leadId: string, words: string, key?: string, kept?: string) => inOrder(leadId, () => relayNow(leadId, words, key, kept))
      /** One at a time to each lead, as they come. */
      const inOrder = keyedLock()
      const relayNow = async (leadId: string, words: string, key?: string, kept?: string) => {
        const keyed = key === undefined ? {} : { key }
        const held = { wake: true, ...keyed, ...(kept === undefined ? {} : { kept }) }
        const now = async () => words + (kept === undefined ? '' : await asks.supersededBy(leadId, kept))
        // Told already, or waiting to be.
        if (key !== undefined && ((await state.get(leadId))?.relayed?.includes(key) || await superego.threads.sent(leadId, key))) return
        const leadThread = await live(leadId)
        const s = await state.get(leadId)
        // Behind whatever waits to be told: what the user said first is heard first.
        if (s?.paused || s?.outbox?.length) {
          await post(leadId, words, held)
          if (!s.paused) void poke()
          return
        }
        if (!leadThread || !externalAgent(leadThread)) {
          await superego.threads.send(leadId, await now(), { whenBusy: 'followUp', ...keyed })
          return
        }
        const queued = await withSlots(leadId, async () => {
          const claimed = await slots.claimParentSlot(leadId)
          if (claimed === 'busy') {
            await post(leadId, words, held)
            return true
          }
          if (claimed === 'gone') return false
          try {
            await superego.threads.send(leadId, await now(), { whenBusy: 'followUp', ...keyed })
            return false
          } catch (error) {
            if (claimed === 'claimed') slots.releaseClaim(leadId, leadId)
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

      const queuedOf = (s: State | undefined) => (s?.queue ?? []).map((q) => ({ id: q.id, title: titleOf(q), at: q.at }))
      /** When each of a lead's lanes there was last reported (Board.reported). */
      const reportedOf = (s: State | undefined) => {
        const reported = Object.fromEntries(Object.entries(s?.remote ?? {}).flatMap(([key, r]) => r.reported === undefined ? [] : [[key, r.reported]]))
        return Object.keys(reported).length ? { reported } : {}
      }
      /** Its lanes there that reported done, as reports (by key): what their Proof flags show, until landed here. */
      const remoteReportsOf = (s: State | undefined) => {
        const reports = Object.entries(s?.remote ?? {}).flatMap(([key, r]): Report[] => r.outcome === 'done' && r.reported !== undefined && !r.archived && !r.taken
          ? [{ id: key, title: r.title, at: r.reported, outcome: 'done', answer: r.said ?? '', work: true, merged: Boolean(r.landed), ...(r.proof ? { proof: r.proof } : {}) }]
          : [])
        return reports.length ? { remoteReports: reports } : {}
      }
      const remoteTakenOf = (s: State | undefined) =>
        Object.entries(s?.remote ?? {}).filter(([, r]) => r.taken && !r.archived).map(([key]) => key)
      /** What the board shows straight from a lead's state: the queue, held notes, reports, plan, its questions, when its lanes there were reported. */
      const kept = (s: State | undefined, asked: Board['asks']) => ({
        queued: queuedOf(s),
        held: s?.held ?? {},
        unconfirmed: delivery.unconfirmedOf(s),
        unavailable: delivery.unavailableOf(s),
        reports: s?.reports ?? [],
        // `decisions`: the same, for a window from before they were called asks, for a release.
        asks: asked, decisions: asked,
        ...(s?.plan ? { plan: s.plan } : {}),
        ...(s?.paused ? { paused: s.paused } : {}),
        ...(s?.asleep ? { asleep: s.asleep } : {}),
        ...(s?.last ? { last: s.last } : {}),
        ...(s?.unreachable && Object.keys(s.unreachable).length ? { unreachable: s.unreachable } : {}),
        ...(s?.reviews && Object.keys(s.reviews).length ? { reviews: s.reviews } : {}),
        ...reportedOf(s),
        ...remoteReportsOf(s),
      })
      /**
       * A lead's board as its state has it, changed one at a time: what reads the state and changes the board after (the
       * tick, keep, a stall let be) does so in turn, so none sets the board from a state read before another's change.
       */
      const withBoard = keyedLock()

      /**
       * Change a lead's state, and its board with it at once rather than on the next tick; `known`: what's just been
       * learnt of the plan's lanes, merged into the board's.
       */
      function keep(leadId: string, edit?: (s: State) => State, known?: Record<string, Known>) {
        return withBoard(leadId, async () => {
          if (edit) await state.update(leadId, (s) => edit(s ?? {}))
          const next = await state.get(leadId)
          const asked = await asks.of(leadId)
          board.update(leadId, (b) => {
            const { plan: _, paused: _p, asleep: _a, last: _l, taken: prevTaken, ...rest } = b ?? EMPTY_BOARD
            const merged = known && Object.fromEntries(Object.entries(known).map(([ref, k]) => [ref, { ...rest.known[ref], ...k }]))
            const taken = [...(prevTaken ?? []).filter((k) => !isRemoteKey(k)), ...remoteTakenOf(next)]
            return { ...rest, ...(merged ? { known: { ...rest.known, ...merged } } : {}), ...(taken.length ? { taken } : {}), ...kept(next, asked) }
          })
          return next
        })
      }

      /**
       * Clear a lead's board once the work is done: the reports of lanes done with (finished, failed or archived), the
       * answered questions and the plan, and the project's decisions from view (they stand: Decisions folds them away
       * there). Running lanes (stalled or asking too), open questions, held notes and queued
       * starts stay.
       */
      async function clear(leadId: string) {
        const at = Date.now()
        const lanes = (await superego.threads.list()).filter((t) => t.parent === leadId && !t.archived)
        const live = lanes.filter((t) => running(t, at)).map((t) => t.id)
        const { known } = boards.get(leadId)
        const asked = await asks.of(leadId)
        let decisions = 0
        let problem: string | undefined
        // The rest is cleared all the same: said in the thread, which stays as the board closes.
        try { if (hasDecisions(superego)) decisions = await superego.dispatch('decisions.clearFrom', { thread: leadId }) as number } catch (error) {
          problem = `The project's decisions are still in view on the board: clearing them from it failed: ${message(error)}`
          console.error(`lead: ${leadId}: ${problem}`)
          await superego.threads.notice(leadId, { text: problem, failed: true, agent: false })
            .catch((e: unknown) => superego.problem(`Saying clearing a board failed failed: ${message(e)}`))
        }
        const off = await asks.clear(leadId, () => true)
        let cleared = { reports: 0, asks: off, plan: false, decisions }
        await keep(leadId, ({ plan, ...s }) => {
          // The plan as it ends, kept in a line: what the board shows under Now once it's empty.
          const last = plan && finishedOf(plan, nodesOf({ plan, known, live: lanes.map((t) => liveLane(t, known, s, at)), reports: allReports(s), queued: queuedOf(s), asks: asked, ...(s.reviews ? { reviews: s.reviews } : {}) }), at)
          const reports = (s.reports ?? []).filter((r) => live.includes(r.id))
          // The reviews of lanes still here stay theirs; the rest go with the plan.
          const reviews = Object.fromEntries(Object.entries(s.reviews ?? {}).filter(([key]) => isRemoteKey(key) ? s.remote?.[key] : lanes.some((t) => t.id === key)))
          cleared = { reports: (s.reports ?? []).length - reports.length, asks: off, plan: Boolean(plan), decisions }
          return { ...s, reports, reviews, ...(last ? { last } : {}) }
        })
        await settle(leadId)
        return { ...cleared, ...(problem ? { problem } : {}) }
      }
      /** Its reports, here and there. */
      const allReports = (s: State) => [...(s.reports ?? []), ...(remoteReportsOf(s).remoteReports ?? [])]
      /** A lane here, as the graph takes it for the plan's line (`finishedOf`): at work, or at rest, merged or not. */
      const liveLane = (t: ThreadInfo, known: Record<string, Known>, s: State, at: number): LiveLane => ({
        id: t.id, title: t.title, state: running(t, at) ? 'working' : 'ready',
        merged: known[t.id]?.merged ?? s.reports?.find((r) => r.id === t.id)?.merged ?? null,
      })
      /**
       * The lanes whose reviews the tick reads: those here not archived, and archived ones bound already or named on the
       * plan (`review`). One that can't be read is logged and said on its row.
       */
      async function lanesReviewed(leadThread: ThreadInfo, lanes: ThreadInfo[], s: State | undefined, problems: Record<string, string>): Promise<SeenLane[]> {
        const ids = new Set([
          ...(s?.plan?.waves ?? []).flatMap((w) => w.lanes.filter((l) => l.review).map((l) => l.ref)),
          ...Object.keys(s?.reviews ?? {}),
        ].filter((id) => /^\d+$/.test(id) && !lanes.some((t) => t.id === id)))
        const archived: ThreadInfo[] = []
        for (const id of ids) {
          const t = await live(id, true).catch((error: unknown) => {
            console.error(`lead: reading archived lane ${id} for its review failed:`, error)
            problems[id] = `Its thread can't be read for its review: ${message(error)}`
            return undefined
          })
          if (t?.archived && t.parent === leadThread.id) archived.push(t)
        }
        return [...lanes, ...archived].map((info) => ({ key: info.id, info }))
      }

      /**
       * Whether the lead's board has nothing on it (shared.ts's `isEmpty`, as the pane says it), read now: never from a
       * tick's earlier snapshot, which a lane started since (and the board it opened) isn't in.
       */
      async function boardEmpty(leadId: string): Promise<boolean> {
        const s = await state.get(leadId)
        const thread = await live(leadId)
        const here = (await superego.threads.list()).filter((t) => t.parent === leadId && !t.archived)
        const asked = await asks.of(leadId)
        return isEmpty({
          plan: Boolean(s?.plan), asks: asked.length, reports: s?.reports?.length ?? 0, queued: s?.queue?.length ?? 0,
          lanes: here.length + Object.keys(s?.remote ?? {}).length,
          held: Object.keys(s?.held ?? {}).length + Object.keys(s?.sending ?? {}).length,
          paused: Boolean(s?.paused ?? s?.asleep), asking: thread?.status.state === 'blocked',
        })
      }

      /** Open the lead's board beside it, unless it's open already: the one it opens kept (`State.opened`), to close as it's empty. */
      async function showBoard(leadId: string) {
        try {
          const info = await superego.threads.get(leadId)
          if (info.panes?.some((p) => p.kind === PANE)) return
          const pane = await superego.dispatch('pane.open', { thread: leadId, kind: PANE }) as { id: string }
          await state.update(leadId, (s) => ({ ...s, opened: { pane: pane.id, at: Date.now() } }))
        } catch (error) {
          console.error(`lead: opening ${leadId}'s board failed:`, error)
        }
      }

      /**
       * Once a lead's board is empty again (board_clear, Clear board, its last lane archived), close the pane it
       * opened, if it's still open, and say so in its thread, with the plan it ended on and a way back (`RECEIPT`). A pane
       * the user opened stays (it shows only Now, and that line). Closing that fails is said in the thread, and logged.
       */
      async function settle(leadId: string) {
        if (!(await state.get(leadId))?.opened || !(await boardEmpty(leadId))) return
        let opened: State['opened']
        let last: Finished | undefined
        await state.update(leadId, (s) => {
          if (!s?.opened) return s
          const { opened: was, ...rest } = s
          opened = was
          // The plan it ended on: one cleared since it opened, not an older one.
          last = s.last && s.last.at >= was.at ? s.last : undefined
          return rest
        })
        if (!opened) return
        const { pane } = opened
        const thread = await live(leadId)
        if (!thread?.panes?.some((p) => p.id === pane)) return
        try {
          await superego.dispatch('pane.close', { thread: leadId, pane })
        } catch (error) {
          console.error(`lead: closing ${leadId}'s board failed:`, error)
          await superego.threads.notice(leadId, { text: `Closing [the board](pane:${PANE}) failed: ${message(error)}`, failed: true, agent: false })
            .catch((e: unknown) => superego.problem(`Saying closing a board failed failed: ${message(e)}`))
          return
        }
        const words = last ? `**${last.title}**: ${finishedWords(last)}. ` : ''
        await superego.threads.notice(leadId, {
          text: `${words}Closed [the board](pane:${PANE}).`, kind: RECEIPT, data: (last ? { last } : {}) satisfies Receipt as Json, quiet: true, agent: false,
        }).catch((error: unknown) => {
          console.error(`lead: saying ${leadId}'s board closed failed:`, error)
          superego.problem(`Saying a board closed failed: ${message(error)}`)
        })
      }

      const asks = createBoardAsks<State>({ superego, state, changed: (leadId) => keep(leadId), relay, ownLead: (id) => ownLead(id) })

      /** The lead whose tool call this is. */
      const leadOf = (conversationId: number) => {
        const id = superego.threads.of(conversationId)
        if (!id) throw new Error("Only a thread can use Lead's tools")
        return id
      }

      async function externalLaneProfile(leadThread: ThreadInfo, cwd: string, given: string | undefined): Promise<string | undefined> {
        const named = given || laneProfileOf(leadThread)
        if (!named) return undefined
        const where = given ? '' : ' (Project settings → Lanes run as)'
        const found = await superego.profiles.find(cwd, named)
        if (!found) throw new Error(`No profile ${named}${where} for ${cwd}`)
        if (found.mine) throw new Error(`Lanes can't run as a Lead, and ${named}${where} is one`)
        // Resolve only the selected non-Lead profile so unapproved/broken profiles surface instead of silently dropping
        // their instructions, while `profiles.find` above remains metadata-only.
        const resolved = await superego.profiles.resolve(cwd, named)
        if (!resolved) throw new Error(`No profile ${named}${where} for ${cwd}`)
        if (resolved.without.includes('thread-reports')) {
          throw new Error(`The ${named}${where} profile excludes thread-reports, which lanes need to report back to their Lead`)
        }
        const parentKind = leadThread.agent!.kind
        if (!resolved.agents.includes(parentKind)) {
          if (given) {
            throw new Error(`The ${named} profile can't run on ${leadThread.agent!.title}: lanes started by a ${leadThread.agent!.title} Lead run on the same agent and model as this thread`)
          }
          return undefined
        }
        return named
      }

      /**
       * Start a lane: as the profile given, else the one its project's setting names, else the folder's default unless that's a
       * Lead (then none). A Lead never starts another of itself: one named that is, or extends, a Lead is refused.
       *
       * For a Lead running on an external vendor agent (Claude Agent, Antigravity): always start the child on the same
       * installed agent, model and thinking as the parent (never switching runtimes or falling back to another provider).
       * An explicit lane profile (or `Project settings → Lanes run as`) is applied when it is allowed, valid, includes
       * `thread-reports`, is not a Lead, and permits the parent's agent kind; missing, unapproved, broken, Lead, or
       * `thread-reports`-excluding profiles are surfaced rather than silently dropped.
       */
      async function prepareLane(leadThread: ThreadInfo, { worktree, profile, ...args }: Start) {
        const cwd = args.cwd ?? leadThread.cwd
        const given = profile?.trim()
        if (externalAgent(leadThread)) {
          if (!superego.extensions().some((e) => e.name === 'thread-reports' && e.on)) {
            throw new Error("Can't start a lane: Thread reports isn't turned on here")
          }
          const model = leadThread.chosen?.model
          if (!model) {
            throw new Error(`Can't start a lane: this ${leadThread.agent!.title} Lead thread has no resolved model to inherit`)
          }
          if (!(await stat(cwd).then((s) => s.isDirectory(), () => false))) {
            throw new Error(`No folder ${cwd}`)
          }
          const laneProfile = await externalLaneProfile(leadThread, cwd, given)
          return (id?: string) => superego.threads.start({
            ...args, ...(id ? { prompt: `${args.prompt}\n\n${marker(id)}` } : {}), cwd, parent: leadThread.id,
            model, ...(leadThread.chosen?.thinking ? { thinking: leadThread.chosen.thinking } : {}),
            ...(laneProfile ? { profile: laneProfile } : { noProfile: true }),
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
          ...args, ...(id ? { prompt: `${args.prompt}\n\n${marker(id)}` } : {}), cwd, parent: leadThread.id, ...as,
          ...(worktree !== undefined ? { options: { worktrees: worktree } } : {}),
        })
      }

      /**
       * A lead's slots, taken one at a time: lane_start, queued starts, held-note deliveries, outbox wakes,
       * board relays, and thread-reports all serialize through this lock so external-agent Leads never exceed 1 slot.
       */
      const withSlots = keyedLock()
      /** How many of a lead's lanes take a slot now. */
      const busyOf = async (leadId: string, at = Date.now()) =>
        (await superego.threads.list()).filter((t) => t.parent === leadId && running(t, at)).length

      const slots = createSlots({ superego, state, live, capOf, withSlots })
      slots.registerMethods()

      /** Send a lane a message from its lead (signed as from it): at work, it steers, going in after its current step. */
      async function sendToLane(leadThread: ThreadInfo, laneId: string, body: string) {
        await superego.threads.send(laneId, body.trim(), { whenBusy: 'steer', from: leadThread.id })
      }

      // Lanes on other machines.
      const remoteCall = <T,>(link: string, method: string, params: unknown) => superego.machines.call(link, method, params) as Promise<T>
      /** The link to a machine, by its daemon id, if this one still reaches it. */
      const linkOf = (machine: string) => superego.machines.list().find((m) => m.machine?.id === machine)

      const delivery = createDelivery<State>({
        superego, state, keep, post, live, laneNow, claimLanes, remoteCall, withSlots, slots,
        renameAsked: (leadId, from, to) => asks.rename(leadId, from, to),
      })

      const knownOf = createKnown({ superego, live, worktreeOf })
      const reviewsNow = createReviewing<State>({ superego, state, ...(archivedMs !== undefined ? { archivedMs: { open: archivedMs, closed: archivedMs } } : {}) })
      const laneTick = createLaneTick<State>({
        superego, state, stallOf, activityOf, answerOf, triedTree, proofFor, claimLanes, delivery,
      })

      /** A lead's state with its remote lane `key` changed (as it was, where it's gone). */
      const withRemote = (s: State, key: string, change: (r: Remote) => Remote): State =>
        s.remote?.[key] ? { ...s, remote: { ...s.remote, [key]: change(s.remote[key]) } } : s
      /** A lead's state without its remote lane `key`: keep its notes recoverable even after it disappears. */
      const withoutRemote = (s: State, key: string): State =>
        ({ ...s, remote: withoutKey(s.remote, key), reports: (s.reports ?? []).filter((r) => r.id !== key) })

      /** Drop a lane there from the lead's state (and its kept report): archived or gone. */
      const forget = (leadId: string, key: string) => keep(leadId, (s) => withoutRemote(s, key))

      const remotes = createRemoteLanes<State>({
        superego, awayMs, state, keep, post, poke: () => poke(), remoteCall, linkOf, laneProfileOf, stallOf,
        claimLanes, proofFor, delivery,
        withRemote, withoutRemote,
      })

      const admitQueue = createQueueAdmitter<State>({
        superego, state, live, linkOf, post, busyOf, prepareLane, withSlots, slots, delivery, remotes,
      })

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
        if (found.link && resting(found.link)) throw new Resting(found.link)
        if (found.link?.state !== 'connected') throw new Error(`${found.label} is unreachable now (${found.link?.state ?? 'no longer reached'}): its lane ${named(found.remote, found.label)} can't be reached`)
        return found.link
      }

      // Only an affirmative per-lane answer permits sending or relaying. Older receivers, skipped
      // lookups and lanes without Thread reports cannot establish ownership.
      async function claimLanes(link: MachineEntry | undefined, threads: string[]) {
        type Claims = { taken: string[]; owned?: string[] }
        const method = 'thread-reports.claim'
        const request = link ? remoteCall<Claims>(link.id, method, { threads }) : superego.call(method, { threads }) as Promise<Claims>
        const answer = await request.catch((error: unknown) => {
          // Gone out of reach, or to sleep, as it was asked: nothing wrong with it.
          if (['disconnected', 'asleep'].includes(String((error as { kind?: unknown } | null)?.kind))) return null
          if (!superego.signal.aborted) superego.problem(`Checking lane ownership failed: ${message(link ? machineError(error, link.label) : error)}`)
          return null
        })
        if (!Array.isArray(answer?.taken)) return null
        return { taken: new Set(answer.taken), owned: Array.isArray(answer.owned) ? new Set(answer.owned) : undefined }
      }

      async function tick() {
        // Offering it failing keeps no lead from its tick: said where the extension's problems are.
        try { remotes.offerLanesMachine() } catch (error) { superego.problem(`Offering the machines lanes may run on as a project setting failed: ${message(error)}`) }
        const all = await superego.threads.list()
        const leads = (await superego.threads.list({ mine: true })).filter((t) => !t.archived)
        // Each machine the leads have lanes on, followed for their changes.
        const remoteOn = new Set<string>()
        for (const leadThread of leads) {
          for (const r of Object.values((await state.get(leadThread.id))?.remote ?? {})) {
            const link = linkOf(r.machine)
            if (link) remoteOn.add(link.id)
          }
          // One a lane waits on to be woken, to hear it's awake.
          const asleep = (await state.get(leadThread.id))?.asleep
          if (asleep && linkOf(asleep.machine)) remoteOn.add(asleep.link)
        }
        if (!superego.signal.aborted) remotes.follow(remoteOn)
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
          await inOrder(leadThread.id, () => flush(leadThread.id))
          if (externalAgent(leadThread) && !(await state.get(leadThread.id))?.paused && !await slots.externalSlotBusy(leadThread.id)) {
            if (superego.extensions().some((e) => e.name === 'thread-reports' && e.on)) {
              await superego.call('thread-reports.idle', { thread: leadThread.id })
            }
          }
        }
        if (failed) throw failed.error
      }

      /** The machine a lane waited on is awake, as the user made it: the lead told, to start it now. No longer reached, it's let go. */
      async function awake(leadId: string) {
        const asleep = (await state.get(leadId))?.asleep
        const link = asleep && linkOf(asleep.machine)
        if (!asleep || (link && link.state !== 'connected')) return
        const without = ({ asleep: _, ...s }: State): State => s
        if (link) await post(leadId, `${link.label} is awake: start "${asleep.title}" there now.`, { mark: without })
        else await keep(leadId, without)
      }

      async function tickLeadNow(leadThread: ThreadInfo, all: ThreadInfo[]) {
        const at = Date.now()
        // An answer the user gave as an earlier daemon stopped: kept and told now.
        await asks.settle(leadThread.id).catch((error: unknown) => { if (!superego.signal.aborted) superego.problem(`Telling the lead an answer from its board failed: ${message(error)}`) })
        const lanes = all.filter((t) => t.parent === leadThread.id && !t.archived)

        const isPaused = await slots.checkQuotaPause(leadThread, lanes)
        const { activity, stalled } = await laneTick.watch(leadThread, lanes, at)
        const problems: Record<string, string> = {}
        if (!isPaused) await laneTick.deliverHeld(leadThread, lanes, problems)
        await laneTick.recordReports(leadThread, lanes, at, isPaused, problems)
        const { changes, merged } = await laneTick.branches(lanes, problems)

        // Lanes on other machines: the watchdog, held notes and reports, each machine read once.
        const failed: Failed = Object.fromEntries(lanes.filter((l) => l.status.state === 'error')
          .map((l) => [l.id, { since: l.activeAt, title: l.title, ...(l.status.msg ? { msg: l.status.msg } : {}) }]))
        // Its lanes judged this tick: every one here, and those there whose machine was read.
        const judged = new Set(lanes.map((l) => l.id))
        const seenThere: SeenLane[] = []
        await remotes.tickRemote(leadThread, at, stalled, problems, failed, judged, seenThere)
        failedLanes.set(leadThread.id, Object.keys(failed).length)

        // Each lane's review (a pull request or Change it lands through), here and there.
        await reviewsNow(leadThread, [...await lanesReviewed(leadThread, lanes, await state.get(leadThread.id), problems), ...seenThere], problems)
        const push = await boardPush(leadThread)

        // A report's branch merged since (landed by lane_land, or by hand): kept so, its Proof flag gone with it.
        if (((await state.get(leadThread.id))?.reports ?? []).some((r) => r.branch && merged[r.id] !== undefined && r.merged !== merged[r.id])) {
          await state.update(leadThread.id, (s) => ({
            ...s, reports: (s?.reports ?? []).map((r) => r.branch && merged[r.id] !== undefined && r.merged !== merged[r.id] ? { ...r, merged: merged[r.id]! } : r),
          }))
        }

        await admitQueue(leadThread, at, isPaused, problems)
        await awake(leadThread.id)

        // What the lead itself is at, when it's a check, a build, a push…: the Now line says so.
        const ownCall = leadThread.status.state === 'working' ? await activityOf(leadThread.id) : undefined
        const own = ownCall && onBoard(ownCall)

        if (superego.signal.aborted) return
        // Read again, and the board set from it in turn: a question, plan, held note or stall let be since isn't lost
        // (nor a stall let be back) until the next tick.
        await withBoard(leadThread.id, async () => {
          const now = await state.get(leadThread.id)
          const asked = await asks.of(leadThread.id)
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
          const localClaim = lanes.length ? await claimLanes(undefined, lanes.map((l) => l.id)) : null
          const taken = [...(localClaim?.taken ?? []), ...remoteTakenOf(now)]
          board.set(leadThread.id, { activity, stalled, changes, problems, known, push, ...(taken.length ? { taken } : {}), ...(Object.keys(failed).length ? { failed } : {}), ...(own?.intent ? { own } : {}), ...kept(now, asked) })
        })
        await settle(leadThread.id)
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
        turnStart(thread) { slots.markTurnStart(thread) },
        turnEnd(thread) { slots.markTurnEnd(thread); void poke() },
        archived(thread) { slots.markTurnEnd(thread); void poke() },
        blocked(thread) { slots.clearClaim(thread); void poke() },
      })

      // Landing, lane_land's and the board's Land's: one lander, so the two take turns. Its scratch worktrees an earlier
      // daemon left (stopped mid-land) go first. Failing is only logged: they're left for the next start, and no land
      // needs them gone (each prunes what's registered of folders that are gone).
      void clearStaleScratch(scratchIn(superego.dir)).catch((error: unknown) => console.error("lead: clearing an earlier daemon's scratch worktrees failed:", error))
      const lands = lander({ superego, laneNow, mirror: remotes.mirror, poke, proof: proofNow })
      /** The review a lane lands through, if it's bound to one (by its key). */
      const reviewFor = async (leadId: string, thread: string, machine?: string) => {
        // Not found, it's refused: never read as "not bound", so nothing lands here that lands through its review.
        const found = await laneOf(leadId, thread, machine)
        return (await state.get(leadId))?.reviews?.[found.local ? found.local.id : found.key]
      }
      /**
       * Land a lane (lane_land's, Land's), its report kept as landed at once: its Proof flag goes. One bound to a review
       * isn't landed here: its merge lands it.
       */
      const land: typeof lands = async (leadId, thread, machine, options) => {
        // Bound to a review: its merge lands it, not a land here.
        const review = await reviewFor(leadId, thread, machine)
        if (review) {
          return {
            landed: Boolean(review.landed),
            text: review.landed
              ? `Nothing to land: this lane landed through ${reviewName(review)} (${review.url || review.key}), merged into ${review.landed.base}.`
              : `Not landed: this lane lands through ${reviewName(review)} (${review.url || review.key}), not here: it lands when that merges into its base. ` +
                (review.state === 'closed' ? 'It was closed without merging: reopen it, or open another and name it in board_plan\'s `review`.' : "Push its fixes to that review's branch."),
          }
        }
        const landed = await lands(leadId, thread, machine, options)
        if (landed.landed) {
          await laneOf(leadId, thread, machine).then((found) => keep(leadId, (s) => found.local
            ? { ...s, reports: (s.reports ?? []).map((r) => r.id === found.local.id && r.branch ? { ...r, merged: true } : r) }
            : withRemote(s, found.key, (r) => ({ ...r, landed: true }))), (error: unknown) => console.error(`lead: keeping ${thread} as landed failed:`, error))
        }
        return landed
      }
      const landingNow = landingOf({ superego, laneNow, proof: proofNow })
      /** Land in a lane's own thread: none for a lane bound to a review (its merge lands it). */
      const landing: typeof landingNow = async (leadId, thread, machine) => await reviewFor(leadId, thread, machine) ? null : landingNow(leadId, thread, machine)
      const laneTools = createLaneTools<State>({
        superego, leadOf, state, keep, boardEmpty, showBoard, poke, busyOf, prepareLane, withSlots,
        slots, remotes, delivery, laneNow, laneOf, linkOf, remoteCall, claimLanes, answerOf, proofFor,
        quietStall, forget, land, reviewFor,
      })
      const boardTools = createBoardTools<State>({
        superego, leadOf, state, keep, clear, asks, boardEmpty, showBoard, poke, live,
        remoteThreads: (id) => remotes.remoteThreads(id),
      })
      superego.agent(defineExtension({
        name: 'lead', tools: [...laneTools, ...boardTools],
        // The push rule as it stands now (the user's grant, against where its remote pushes): it changes only with those.
        sections: [section('lead_push', async ({ conversationId }) => {
          const id = superego.threads.of(conversationId)
          const thread = id ? await live(id) : undefined
          if (!thread) return ''
          const rule = await pushRuleOf(thread)
          // Changed since the board last read it (its remote repointed, say): the board says so now, not in a while.
          const shown = pushShown.get(thread.id)?.rule
          if (rule.remote && (shown?.remote !== rule.remote || shown.url !== rule.url || shown.problem !== rule.problem)) {
            pushShown.delete(thread.id)
            void poke()
          }
          return pushPrompt(rule, rule.base)
        })],
      }))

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
          send: async (leadThread: ThreadInfo, body: string): Promise<void> => remotes.sendToRemote(leadThread, link.id, lane.id, body),
        }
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

      registerQueries<State>({ superego, state, live, laneNow, ownLead, answerOf, triedTree, remotes })

      const clearTaken = (leadId: string, key: string) => withBoard(leadId, async () => {
        board.update(leadId, (b) => {
          if (!b.taken?.includes(key)) return b
          const next = b.taken.filter((k) => k !== key)
          const { taken: _, ...rest } = b
          return next.length ? { ...rest, taken: next } : rest
        })
      })

      registerActions<State>({
        superego, state, keep, clear, post, relay, asks, poke, ownLead, live, linkOf, laneNow, laneName,
        quietStall, claimLanes, answerOf, withSlots, delivery, land, landing, remoteCall, clearTaken,
        // Don’t remove a notice while flush is delivering its sealed batch.
        clearRemoteTaken: (id, key) => inOrder(id, () => keep(id, (s) => ({
          ...withRemote(s, key, ({ taken: _, ...r }) => ({ ...r, handbacks: (r.handbacks ?? 0) + 1 })),
          outbox: s.outbox?.filter((o) => o.takeover !== key),
        }))),
      })

      // The push grant: the user's, from the board, never an agent's (a thread's shell, an extension) nor a project's
      // files or settings. Pinned to where the remote pushes as it's given: one URL, said on the board as it's granted.
      superego.action(defineAction({
        id: 'lead.push', title: "Let Lead push its review branches without asking", expose: ['ui'], consent: true,
        description: "Let a Lead (`id`) publish and update its lanes' review branches on `remote` without asking, pinned to the one URL it pushes to now; null: it asks before every push again.",
        params: obj({ id: str(), remote: nullable(str({ minLength: 1 })) }),
        async run({ id, remote }) {
          const leadId = await ownLead(id)
          if (remote === null) {
            await keep(leadId, ({ push: _, ...s }) => s)
            pushShown.delete(leadId)
            void poke()
            return null
          }
          const leadThread = await live(leadId)
          if (!leadThread) throw new RpcError('not_found', `No Lead thread ${leadId}`)
          const dir = leadThread.project.root || leadThread.cwd
          const urls = (await remotesOf(dir))?.find((r) => r.name === remote)?.urls
          if (!urls?.length) throw new RpcError('not_found', `${dir} has no remote ${remote}`)
          if (urls.length > 1) throw new RpcError('invalid', `${remote} pushes to ${urls.length} URLs (${urls.join(', ')}): Lead may push to one alone`)
          const push: PushGrant = { remote, url: urls[0]!, at: Date.now() }
          await keep(leadId, (s) => ({ ...s, push }))
          pushShown.delete(leadId)
          void poke()
          return push
        },
      }))
    },
  })
}

export default lead()
