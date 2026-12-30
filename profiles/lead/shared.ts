// What Lead is, for both halves (spread into each), and what they share: the board's value and its shapes.
import type { Json, ThreadActivity, WorktreeChanges, WorktreeStatus } from 'superego'
import type { Intent } from './intent.ts'

export const about = {
  name: 'lead', api: '^5.106', title: 'Lead',
  panes: {
    'lead-board': {
      about: "the user's overview of this thread's work, drawn as a git graph: what landed on main above a Now " +
        "line, lanes at work branching off it and merging back where they're needed, the plan below; what needs the user " +
        "(questions from board_ask, gates, lanes' questions, stalls, failures) drawn on its lane, with its options; no params",
      instead: 'it shows what board_plan and board_ask keep, and the lanes',
      // One board a thread, whatever params it's opened with (`key` names none).
      key: [],
      // Open in every lead thread, and told of in the lead's instructions: naming it with each message says nothing.
      quiet: true,
    },
  },
}

/** Whether a lane is named by its queue id: a start still waiting for a slot. */
export const isQueuedId = (ref: string) => ref.startsWith('queued-')

/** What the board shows besides what the window knows of threads, scoped by the lead's thread. */
export const BOARD = 'lead.board'
/** The board pane's kind. */
export const PANE = 'lead-board'
/** The method: each lane's last answer in a line, and whether its work is merged (`Lane[]`). */
export const LANES = 'lead.lanes'
/**
 * The mentions of what the board asks, for the user to talk it over with the lead in their own words: `@board-ask:<id>`,
 * a question of the board's own (board_ask); `@lane-ask:<lane id>`, what a lane asks the user (a lane on another
 * machine by its key, `remoteKey`). A decision is pointed at by its number, as anywhere (`@decision:D9`, the Decisions extension's).
 */
export const BOARD_ASK = 'board-ask'
export const LANE_ASK = 'lane-ask'
/** The method: what the board asks the user now, as mentions offer them (`Question[]`). */
export const QUESTIONS = 'lead.questions'
/** A question on the board as `@` offers it: its mention's kind and id, and what it asks. */
export type Question = { kind: typeof BOARD_ASK | typeof LANE_ASK; id: string; label: string; detail?: string }

/**
 * The project setting naming the machine a lead starts the project's lanes on when lane_start names none (its daemon
 * id), each machine's own: one of those it reaches and lanes may run on (Settings → Agents & Profiles → Lanes). Unset: the lead's own.
 */
export const LANES_MACHINE = 'leadLanesMachine'
/** The project setting naming the profile its lanes run as, each machine's own (profiles are). Unset: the folder's default. */
export const LANES_PROFILE = 'leadLanesProfile'
/** The project setting of minutes a lane goes without progress before it counts as stalled. Unset: `STALLED_DEFAULT`. */
export const STALLED_AFTER = 'leadStalledAfter'
export const STALLED_DEFAULT = 15
/**
 * The user's grant to push a lead's review branches without asking (`lead.push`, from the board, never an agent's):
 * the remote and the one URL it pushed to when they gave it, pinned. Kept with the lead (`State.push`), so neither a
 * repository's files, a project setting, nor another machine can give it.
 */
export type PushGrant = { remote: string; url: string; at: number }

/**
 * The push rule as a lead's prompt and the board say it: `remote`, the remote granted, and `url`, the URL pinned for it
 * while that's still exactly where it pushes; else `problem` says what changed (or what couldn't be read), and Lead asks
 * as if none were granted. `remotes`: the repository's remotes and where each pushes now (credentials left out), for the
 * board to offer a grant; `base`, the repository's main branch, never pushed. None granted: Lead asks before every push.
 */
export type PushRule = { remote?: string; url?: string; problem?: string; base?: string; remotes?: { name: string; urls: string[] }[] }

/**
 * Settings, a section "Lanes" on Agents & Profiles (`superego.settings`): lanes at once (on each machine), and the other
 * machines lanes may run on.
 */
export const SETTINGS = { cap: 'lead.cap', machines: 'lead.laneMachines' } as const
/** The settings that were this machine's and are each project's now: carried over once, then retired. */
export const RETIRED = { stalled: 'lead.stalledAfter', profile: 'lead.laneProfile' } as const

/**
 * A lane's report as the board keeps it until dismissed: how it ended, what it said, and for a lane with a worktree,
 * its branch, whether it has work of its own (`work`), what it changed and whether that's merged.
 */
export type Report = {
  id: string; title: string; at: number; outcome: 'done' | 'error' | 'question'; answer: string
  branch?: string; work?: boolean; changes?: WorktreeChanges; merged?: boolean
  /** What it ran to show its work is done, read off its transcript (proof.ts). */
  proof?: Proof
}

/**
 * A check a lane ran (a test, a type check, smoke, look or another check the project names: proof.ts), as it last ended: `ok`, and `last`, a failure's last
 * line; `unknown`, piped without `pipefail` and its output saying neither, so how it ended can't be told; `stale`, it ran
 * before the lane's last edit. `at`: when it ended.
 */
export type ProofCheck = { command: string; ok: boolean; at: number; last?: string; unknown?: true; stale?: true }
/**
 * A lane's proof (proof.ts): its checks, the screenshots it showed or looked at (paths on its machine), the checks its
 * report names that it never ran (`unrun`), and when it last edited a file.
 */
export type Proof = { checks: ProofCheck[]; shots: string[]; unrun?: string[]; edited?: number }

/**
 * An answer offered to a question on the board, with a line about it where the label needs one; `image`, what it looks
 * like (a screenshot's whole path on the lead's machine).
 */
export type AskOption = { label: string; description?: string; image?: string }

/**
 * A pane a question links to (a mockup's page, a file), as show_ui's `open` block: its `kind` and that kind's params. A
 * Browser pane's page in a lane's worktree names that lane (`thread`, its params'), whose folder serves it.
 */
export type AskOpen = { label: string; kind: string; params?: { [key: string]: Json } }

/**
 * What the lead asked the user on its board (board_ask): the question, its options, the lanes it's about (ids or
 * titles), what it's about to look at (`images`, screenshots' whole paths on the lead's machine; each option's own;
 * `open`, a pane: the mockup), the lead's tool call that asked it (`call`), and its answer once given: by the user (`on`
 * the board, or in the lead's thread: one ask, drawn in both), or by the lead closing it (board_close). `decision`: it
 * asks for a defining decision, so the user's answer is kept as theirs (`kept`, its id), in
 * place of what `replaces` names.
 */
export type BoardAsk = {
  id: string; question: string; options: AskOption[]; about: string[]; at: number; call?: string
  images?: string[]; open?: AskOpen
  decision?: { replaces?: string }
  answer?: { text: string; at: number; by: 'user' | 'lead'; on?: 'board' | 'thread' }
  kept?: string
  /** Answered, and the lead not yet told (nor the answer kept): done once it is. */
  pending?: true
}
/**
 * One as the board draws it: answered, the number its decision goes by (`name`) and what stands instead where that
 * changed since (`now`); open, what its answer would replace as that stands now (`replacing`).
 */
export type DrawnAsk = BoardAsk & { name?: string; now?: { name?: string; choice: string }; replacing?: { id: string; words: string } }

/**
 * An open question on the board as an ask of the lead's thread (`Ask.key`): at the end of the thread, beside the
 * conversation (`aside`), the same one the board draws.
 */
export const boardAsk = (id: string) => `board:${id}`

/**
 * What the lead flags about a lane on the board (board.tsx's `useLaneFlags`), by key: its report as Proof, the lane
 * stalled or failed.
 */
export const proofFlag = (lane: string) => `proof:${lane}`
export const stalledFlag = (lane: string) => `stalled:${lane}`
export const failedFlag = (lane: string) => `failed:${lane}`

/** A lane's key (a thread here by its id; one there by `remoteKey`) as the actions take it: its thread, and `there`, its machine's daemon id. */
export const laneParams = (key: string): { lane: string; there?: string } => {
  const slash = key.lastIndexOf('/')
  return slash < 0 ? { lane: key } : { lane: key.slice(slash + 1), there: key.slice(0, slash) }
}

/**
 * What a lane in the plan is: a lane's work (a thread, the default), a gate (it waits on the user's OK: a question
 * board_ask put `about` it, drawn on it, its answer under it once given; passed once the plan says it landed), or something scheduled (it waits on the world:
 * `when`, its next check from the lead's schedules).
 */
export type LaneKind = 'lane' | 'gate' | 'scheduled'
export const LANE_KINDS: readonly LaneKind[] = ['lane', 'gate', 'scheduled']

/**
 * A lane in the plan. `ref`: a thread's id, a queued start's (until it starts, when it becomes its thread's), a
 * schedule's id (`s_…`, scheduled), or a title for one not started yet. `title`: its name, where the thread's isn't
 * the right one. `after`: the lanes it waits on (their refs or titles), each earlier in the plan; left out, every lane
 * of the wave before; `[]`, none. `when`: a scheduled one's condition, in words. `landed`: done before the plan was
 * drawn, or done by the lead, where nothing else says so (`{ sha }`: its commit).
 */
export type PlanLane = {
  ref: string; title?: string; after?: string[]; kind?: LaneKind; when?: string; landed?: true | { sha: string }
  /**
   * The review its work lands through, where Lead opened it itself (or there's more than one): a pull request's or
   * Change's URL, `owner/repo#12` or `#12`. Kept across plans that leave it out. `base`: the branch it's to merge into,
   * where that isn't main.
   */
  review?: string; base?: string
}

/** The work as the lead lays it out (board_plan): a title, a line on where it stands, its waves of lanes in order. */
export type Plan = { title?: string; summary?: string; waves: { title?: string; lanes: PlanLane[] }[]; at: number }

/**
 * What the daemon knows of a lane in the plan that the window can't see, by its ref: its thread's title (archived
 * ones too; `missing`, an id no thread here has), how it ended (`ended`: finished or failed; left out, it can't be
 * told), whether its worktree has work of its own (`work`: commits on its branch; null, it has no worktree; left out,
 * unknown) and whether that's merged, and a scheduled one's next check (`next`: null while paused; `schedule`: the
 * schedule's label; `schedulesOff`: the schedules extension isn't on, so there's none to read).
 */
export type Known = {
  title?: string; thread?: boolean; archived?: boolean; missing?: boolean
  ended?: 'done' | 'error'; work?: boolean | null; merged?: boolean
  next?: number | null; schedule?: string; schedulesOff?: true
}

/** A forge a lane's review is on: GitHub (a pull request) or Reforge (a Change). */
export type ReviewProvider = 'github' | 'reforge'

/**
 * A lane's review, bound to it (review.ts's `bindReview`): by its own branch's one review (`bound: 'branch'`), or named
 * by Lead on the plan (`'lead'`). As its thread's facts last had it: its state, checks and review verdict; `unavailable`,
 * why that isn't known (gh missing, not found, followed by no thread here). `landed`: merged into the base it was meant
 * for (`base`, the plan's, else the repository's default branch), confirmed, its head then; kept for good, the lane
 * landed by it. `elsewhere`: merged into another base than `against`, the one it was meant for then (looked at again
 * once that changes), so not landed. `unrelated`: merged, but not this lane's work (opened before the lane, or its
 * head not on the lane's branch), so not landed. `newer`: landed, but the lane has work since its head. `untold`:
 * landed, but telling its worktree so failed, tried again. `read`: when an archived lane's review was last read from
 * its forge (on a slow cadence: its thread's facts aren't kept current any more).
 */
export type LaneReview = {
  provider: ReviewProvider; key: string; repo: string; number: number; url: string; bound: 'branch' | 'lead'
  title?: string
  state?: 'draft' | 'open' | 'merged' | 'closed'
  checks: 'passing' | 'failing' | 'pending' | 'none'; failing: number
  review: 'approved' | 'changes' | 'required' | 'none'
  unavailable?: string
  landed?: { base: string; head?: string; at: number }
  elsewhere?: string
  against?: string
  unrelated?: string
  newer?: true
  untold?: true
  read?: number
}

/** A message for a lane held while it can't go (paused on a usage limit, or the one slot taken), sent as one (or dropped). */
export type HeldNote = { revision: string; text: string; at: number; count: number }

/**
 * Structured paused state when an external vendor agent rejects a turn for plan quota or rate limits.
 * Retained across restarts until the user explicitly resumes (`lead.resume`).
 */
export type LeadPaused = {
  kind: 'quota'
  agent: string
  agentTitle: string
  reason: string
  at: number
  type?: string
  /** Verified reset timestamp in ms since epoch, only when reported by the vendor. */
  resetsAt?: number
  source: { thread: string; title: string; role: 'lead' | 'lane' }
}

/**
 * The tool call a lane is in, as the board has it: its command left out (it can be long: a heredoc), what it's at
 * (`intentOf` its command) in its place.
 */
export type LaneActivity = Omit<ThreadActivity, 'command'> & { intent?: Intent }

/**
 * One lead's board: what each working lane is doing, stalled lanes, held notes, queued starts, each lane's changes,
 * its reports, the plan with what's known of its lanes, what the lead itself is doing, and what it asked.
 */
export type Board = {
  activity: Record<string, LaneActivity>
  /** Stalled lanes by key: since their last step, what they're in, their title (a lane there's as it's kept). */
  stalled: Record<string, { since: number; activity?: LaneActivity; title?: string }>
  /** Lanes whose last run failed, by key: since when (that run's start), their title and what it said. */
  failed?: Record<string, { since: number; title: string; msg?: string }>
  held: Record<string, HeldNote>
  unconfirmed?: Record<string, HeldNote>
  unavailable?: string[]
  queued: { id: string; title: string; at: number }[]
  changes: Record<string, WorktreeChanges>
  /** What went wrong reading a lane (its worktree), by lane: said on its row. */
  problems: Record<string, string>
  /** Lanes the user took over by writing to them directly, by key: offered "Give back to lead". */
  taken?: string[]
  reports: Report[]
  /** Its lanes on other machines that reported done (by key, `merged` once landed here): their Proof flags'. */
  remoteReports?: Report[]
  plan?: Plan
  /** What the daemon knows of the plan's lanes, by ref. */
  known: Record<string, Known>
  /** The lead's own tool call, while it's in one: the board's Now line says what it's at ("full check running"). */
  own?: LaneActivity
  /** What the lead asked with board_ask, open or answered, until cleared off. */
  asks: DrawnAsk[]
  /** The same, as a window from before they were called asks reads them: for a release, then gone. */
  decisions?: DrawnAsk[]
  /**
   * Its lanes on other machines by key, when each was last reported (its proof read then): `lead.lanes` has it from
   * then, so the board reads that again as this changes.
   */
  reported?: Record<string, number>
  /** Machines its lanes run on that can't be read now (by daemon id), since when: their lanes drawn muted. */
  unreachable?: Record<string, number>
  /** Its project's lanes run on a machine that's asleep, so one couldn't start: said with Wake, until it's awake. */
  asleep?: LanesAsleep
  /** What failed in the lead's last tick, while it fails: the board says it may be behind, and why. */
  failing?: string
  /** Paused on a verified vendor quota/rate-limit rejection until the user explicitly resumes. */
  paused?: LeadPaused
  /** The last plan cleared off it (board_clear, Clear board), as one line: drawn under Now while it's empty. */
  last?: Finished
  /** Lanes bound to a review (a pull request or Change), by key: its line on their rows, and whether it landed them. */
  reviews?: Record<string, LaneReview>
  /** Whether Lead may push its review branches without asking, and where (Project settings): said on the board. */
  push?: PushRule
}
export const EMPTY_BOARD: Board = { activity: {}, stalled: {}, held: {}, queued: [], changes: {}, problems: {}, reports: [], known: {}, asks: [] }

/**
 * `lead.lanes`: a lane's last answer in a line, whether its branch has work of its own (commits; null: no worktree, or
 * unknown), and whether that's merged (null: no branch, or unknown). A lane on another machine (`remote`) is by its
 * key (`remoteKey`).
 */
export type Lane = {
  id: string; answer: string | null; work: boolean | null; merged: boolean | null; remote?: RemoteLane
  /** A lane there's: its report whole (`answer` is its first line), and its proof, as read when it reported. */
  said?: string; proof?: Proof
}

/**
 * A lane on another machine, as `lead.lanes` reads it there: its machine (by its daemon id, and its name here) and thread, its title, the
 * tool call it's in (while it works), what its branch changed; `unread`, its machine couldn't be read (its lane as
 * last kept); `problem`, what went wrong reading it.
 */
export type RemoteLane = {
  machine: string; label: string; thread: string; title: string
  activity?: LaneActivity; changes?: WorktreeChanges
  unread?: true; problem?: string
  /** Not read as its machine is asleep. */
  asleep?: true
  /** Archived there with its work not landed here: drawn as its kept report ("archived, not merged"), not as a lane at work. */
  archived?: true
}

/**
 * What Land (`lead.land`, the board's or a lane's own) did: landed (main moved, or had it already; `tip`, the commit
 * main is at now: the lane's own, or its rebased onto main), or sent back to rebase (it conflicts); in words. `main`:
 * the branch it lands on. `problem`: landed, but what came after failed (its branch said merged, main mirrored there
 * again), in words, as `text` ends with it too.
 */
export type Landed = { landed: boolean; text: string; main?: string; tip?: string; problem?: string }

/** The method: how a lane's work stands for landing (`LaneLanding`, or null: nothing to land), for Land in its own thread. */
export const LANDING = 'lead.landing'
/**
 * A lane's branch as Land in its own thread offers it: `ahead`, its commits main hasn't; `merged`, landed (at `tip`, its
 * newest commit); `main`, the branch it lands on; `short`, where its proof falls short (proof.ts's `shortOf`), shown
 * above Land.
 */
export type LaneLanding = { branch: string; ahead: number; merged: boolean; main: string; tip?: string; short?: string[] }

/** A lane on another machine, by its machine's daemon id and its thread there: how the lead keys it (held notes, `State.remote`). */
export const remoteKey = (machine: string, thread: string) => `${machine}/${thread}`
/** A key of `held` (or the like) naming a remote lane rather than a thread here. */
export const isRemoteKey = (key: string) => key.includes('/')

/** Whether a worktree has work of its own to land: commits the main branch hasn't, or changed files since it left it. */
export const hasWork = (tree: Pick<WorktreeStatus, 'ahead' | 'changes'>) => tree.ahead > 0 || tree.changes.files.length > 0

/** A tool call as a line: `bash · sleep 3`. */
export const describe = (activity: LaneActivity) => activity.subject ? `${activity.tool} · ${activity.subject}` : activity.tool

/**
 * A plan done with, in a line (graph.ts's `finishedOf`): its title, how many of its lanes landed, and `pushed`, a gate
 * whose title says push passed (nothing tracks origin, so only a passed push gate says it's pushed). `at`: when.
 */
export type Finished = { title: string; landed: number; pushed?: true; at: number }
/** A finished plan's line after its title: "6 landed · pushed". Never "not pushed": that can't be told. */
export const finishedWords = (f: Finished) => [`${f.landed} landed`, ...(f.pushed ? ['pushed'] : [])].join(' · ')

/** A machine a lane couldn't start on, asleep: by its daemon's id, the lead's machine's link to it and its name; the lane's title, and when. */
export type LanesAsleep = { machine: string; link: string; label: string; title: string; at: number }

/** What's on a lead's board, counted: what both the daemon and the pane say is empty by (`isEmpty`). */
export type Occupancy = {
  plan: boolean; asks: number; reports: number; queued: number
  /** Its lanes not archived, here and on other machines, finished or not (a finished one may have work to land). */
  lanes: number
  /** Held notes, and those sent and not yet confirmed. */
  held: number
  /** Paused on a usage limit, or a lane waiting on a machine to be woken. */
  paused: boolean
  /** The lead's own thread waits on the user (its own question, drawn on the board). */
  asking: boolean
}
/**
 * Whether a lead's board has nothing on it: no plan, question of the board's (open or answered), report, queued start, lane, held note,
 * pause or question of the lead's own. The pane draws only its Now line then (and the last plan's line); the lead opens
 * the pane as it stops being empty, and closes the one it opened as it's empty again.
 */
export const isEmpty = (o: Occupancy) =>
  !o.plan && !o.asks && !o.reports && !o.queued && !o.lanes && !o.held && !o.paused && !o.asking

/** A notice in the lead's thread as the lead closes the board it opened: the plan it ends on (`Finished`), if any, and a link back. */
export const RECEIPT = 'lead.receipt'
export type Receipt = { last?: Finished }
