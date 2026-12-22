// Each lane's review, kept by the lead's tick (`State.reviews`, by the lane's key): bound to it once (review.ts's
// `ownIn`, `namedIn`; one review to one lane, never two), followed through its thread's facts (a lane's on another
// machine read there), and landed only by a confirmed merge of the lane's own work into the base it's for: the forge's
// own detail read as it merges (`github.pr`, `reforge.change`, on the machine whose facts have it) for the base it
// merged into, its head and when it was opened. Landed, the lane's worktree is told its head merged
// (`worktrees.merged`, as GitHub does as a thread is archived; tried again until it's told), so a squash merge counts
// and archiving deletes the branch; work the lane has beyond that head shows (`newer`). An archived lane's review is
// read from its forge on a slow cadence (`ARCHIVED_MS`), its thread's facts no longer kept current. Kept through
// archive, replans and restarts; unbound by the plan's `review: 'none'`. Never bound by its lead's newest link alone.
import type { DaemonApi, MachineEntry, ThreadInfo, Worktree, WorktreeStatus } from 'superego'
import { hasWork, type LaneReview, type Plan, type PlanLane } from './shared.ts'
import { laneReviewOf, namedIn, ownIn, reviewFactsOf, reviewName, reviewNameOf, UNBOUND, unfollowed, type ReviewFact } from './review.ts'
import { git, isRemoteKey, mainCheckout } from './remote.ts'

/** A lane as the tick saw it: its key, its thread (here, or there through `link`), and its worktree as it stands. */
export type SeenLane = { key: string; info: ThreadInfo; link?: MachineEntry; status?: WorktreeStatus }

export type ReviewingState = { reviews?: Record<string, LaneReview>; plan?: Plan }

export type ReviewingDeps<S extends ReviewingState> = {
  superego: DaemonApi
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
  /** How often an archived lane's review is read from its forge: an open one's, and a closed one's (it may be reopened). */
  archivedMs?: { open: number; closed: number }
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const MERGED = 'worktrees.merged'
const MINUTE = 60_000
/** How often an archived lane's review is read from its forge, unless said: open, every 5 minutes; closed, hourly. */
export const ARCHIVED_MS = { open: 5 * MINUTE, closed: 60 * MINUTE }
/** How long before its lane started a review its branch has may have been opened: clocks disagree a little. */
const SKEW = 10 * MINUTE

/** What a forge's detail says of a review: how it stands, the base it's into, its head commit, and when it was opened. */
type Detail = { state?: LaneReview['state']; base?: string; head?: string; createdAt?: number }
const STATES = new Set(['draft', 'open', 'merged', 'closed'])
/** The same review, by forge and key. */
const sameAs = (a: Pick<LaneReview, 'provider' | 'key'>, b: Pick<LaneReview, 'provider' | 'key'>) => a.provider === b.provider && same(a.key, b.key)
/** A plan lane's ref that is a lane's thread (here by its id, there by its key), not a title. */
const isThread = (ref: string) => /^\d+$/.test(ref) || isRemoteKey(ref)

export function createReviewing<S extends ReviewingState>({ superego, state, archivedMs = ARCHIVED_MS }: ReviewingDeps<S>) {
  /** A call on a lane's machine: here, or there through its link. */
  const callOn = <T,>(link: MachineEntry | undefined, method: string, params: unknown) =>
    (link ? superego.machines.call(link.id, method, params) : superego.call(method, params)) as Promise<T>

  /** A review as its forge's detail has it now (read where its facts are). */
  async function detailOf(fact: Pick<ReviewFact, 'provider' | 'url' | 'repo' | 'number'>, link: MachineEntry | undefined, fresh: boolean): Promise<Detail> {
    if (fact.provider === 'github') {
      const { pr } = await callOn<{ pr: { state?: string; base?: string; head?: string; createdAt?: number } }>(link, 'github.pr', { url: fact.url, ...(fresh ? { fresh } : {}) })
      return {
        ...(pr.state && STATES.has(pr.state) ? { state: pr.state as Detail['state'] } : {}), ...(pr.base ? { base: pr.base } : {}),
        ...(pr.head ? { head: pr.head } : {}), ...(typeof pr.createdAt === 'number' ? { createdAt: pr.createdAt } : {}),
      }
    }
    const { change } = await callOn<{ change: { state?: string; base?: string; headRevision?: string; createdAt?: string } }>(link, 'reforge.change', { repo: fact.repo, number: fact.number, ...(fresh ? { fresh } : {}) })
    const opened = change.createdAt ? Date.parse(change.createdAt) : NaN
    return {
      ...(change.state && STATES.has(change.state) ? { state: change.state as Detail['state'] } : {}), ...(change.base ? { base: change.base } : {}),
      ...(change.headRevision ? { head: change.headRevision } : {}), ...(Number.isFinite(opened) ? { createdAt: opened } : {}),
    }
  }

  /**
   * The plan's lane for a lane's key: by its ref (its thread's id, or its key there); else, planned by a title before
   * it started, by that title, when it's the one lane seen of that title (two of a name match neither).
   */
  const plannedFor = (plan: Plan | undefined, lane: SeenLane, seen: SeenLane[]): PlanLane | undefined => {
    const lanes = (plan?.waves ?? []).flatMap((w) => w.lanes)
    const byId = lanes.find((l) => l.ref === lane.key || l.ref === lane.info.id)
    if (byId) return byId
    const titled = lanes.filter((l) => !isThread(l.ref) && (same(l.ref, lane.info.title) || (l.title !== undefined && same(l.title, lane.info.title))))
    if (titled.length !== 1 || seen.filter((s) => same(s.info.title, lane.info.title)).length !== 1) return undefined
    return titled[0]
  }

  /** The repository's default branch: `origin/HEAD`'s, else its main checkout's (main or master). */
  async function defaultBase(root: string): Promise<string> {
    const head = await git(root, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD').catch(() => '')
    if (head.startsWith('origin/')) return head.slice('origin/'.length)
    return (await mainCheckout(root)).branch
  }

  /**
   * Whether a merged head is the lane's own work (`undefined`: it is, or it can't be told), else why not: the review was
   * opened before the lane started (an earlier branch's of that name; only for one bound by its branch), or, for a lane
   * here, its head isn't on the lane's branch, nor the branch on it.
   */
  async function unrelatedOf(lane: SeenLane, review: LaneReview, detail: Detail): Promise<string | undefined> {
    if (review.bound === 'branch' && detail.createdAt !== undefined && detail.createdAt < lane.info.createdAt - SKEW) {
      return `${reviewName(review)} was opened before this lane started: an earlier branch's of the same name`
    }
    const tree = lane.info.facts?.worktrees as Worktree | undefined
    if (lane.link || !detail.head || !tree?.branch) return undefined
    const dir = tree.root
    const tip = await git(dir, 'rev-parse', '-q', '--verify', `refs/heads/${tree.branch}^{commit}`).catch(() => '')
    // Its branch gone, or the head not here (pushed from elsewhere): it can't be told.
    if (!tip || tip === detail.head || !await git(dir, 'cat-file', '-e', `${detail.head}^{commit}`).then(() => true, () => false)) return undefined
    const ancestor = (a: string, b: string) => git(dir, 'merge-base', '--is-ancestor', a, b).then(() => true, () => false)
    if (await ancestor(detail.head, tip) || await ancestor(tip, detail.head)) return undefined
    return `its merged head ${detail.head.slice(0, 9)} isn't on this lane's branch ${tree.branch}`
  }

  /**
   * A lead's lanes' reviews now: each seen lane's bound (by the plan's `review`, else by its own branch's one review,
   * none with `review: 'none'`), read from its facts (an archived one's from its forge, now and then), landed once a
   * merge of its own work into its base is confirmed. Kept in its state, those of lanes not seen this tick as they
   * were. What can't be read is said on the lane's row (`problems`).
   */
  return async function reviewsNow(leadThread: ThreadInfo, seen: SeenLane[], problems: Record<string, string>): Promise<Record<string, LaneReview>> {
    const before = await state.get(leadThread.id)
    const kept = before?.reviews ?? {}
    const leads = reviewFactsOf(leadThread.facts)
    const at = Date.now()
    let base: Promise<string | undefined> | undefined
    const baseOf = () => base ??= defaultBase(leadThread.project.root || leadThread.cwd).catch((error: unknown) => {
      console.error(`lead: reading ${leadThread.id}'s default branch for its lanes' reviews failed:`, error)
      return undefined
    })
    const say = (key: string, words: string) => { problems[key] = problems[key] ? `${problems[key]} ${words}` : words }
    const next: Record<string, LaneReview> = {}
    const seenKeys = new Set(seen.map((l) => l.key))
    const unseen = Object.fromEntries(Object.entries(kept).filter(([key]) => !seenKeys.has(key)))
    /** The lane a review is bound to already, other than `key`: this tick's, or one kept of a lane not seen. */
    const boundTo = (review: Pick<LaneReview, 'provider' | 'key'>, key: string) =>
      Object.entries({ ...unseen, ...next }).find(([other, r]) => other !== key && sameAs(r, review))?.[0]
    // Lanes bound already go first: a review stays with the lane it was bound to.
    const ordered = [...seen].sort((a, b) => Number(!kept[a.key]) - Number(!kept[b.key]))
    for (const lane of ordered) {
      const prev = kept[lane.key]
      const planned = plannedFor(before?.plan, lane, seen)
      // Unbound on the plan: none, and none found by its branch either; it lands with lane_land.
      if (planned?.review && same(planned.review, UNBOUND)) continue
      const named = planned?.review ? reviewNameOf(planned.review) : undefined
      const own = reviewFactsOf(lane.info.facts)
      let fact: ReviewFact | undefined
      let bound: LaneReview['bound'] = 'branch'
      if (named) {
        bound = 'lead'
        // Named: the lane's own, else one its lead follows (it opened it itself). By name, never by being newest.
        const found = namedIn(own, named) ?? namedIn(leads, named)
        if (found && 'fact' in found) fact = found.fact
        else {
          const why = found ? `${planned!.review} names ${found.ambiguous.length} reviews here: give its URL` : 'no thread here follows it: attach it to this thread (pr_attach, reforge_change_attach)'
          next[lane.key] = prev?.landed && prev.bound === 'lead' ? prev : unfollowed(named, planned!.review!, why)
          continue
        }
      } else {
        const branch = (lane.info.facts?.worktrees as Worktree | undefined)?.branch
        // Bound once by its branch, kept while its thread has it; else its one own review on its branch.
        const was = prev?.bound === 'branch' ? own.find((f) => sameAs(f, prev)) : undefined
        const found = was ? { fact: was } : ownIn(own, branch)
        if (found && 'ambiguous' in found) {
          say(lane.key, `Its branch has ${found.ambiguous.length} reviews (${found.ambiguous.map((f) => f.url || f.key).join(', ')}): name the one it lands through in board_plan's \`review\`.`)
        }
        if (found && 'fact' in found) fact = found.fact
        else {
          if (prev?.bound === 'branch') next[lane.key] = prev
          continue
        }
      }
      // One review, one lane: another's already isn't this one's too.
      const other = boundTo(fact, lane.key)
      if (other) {
        say(lane.key, `${reviewName(fact)} lands lane ${other} already, so it isn't this one's: name this lane's own in board_plan's \`review\`, or \`review: 'none'\`.`)
        continue
      }
      const sameReview = prev !== undefined && sameAs(prev, fact)
      // Archived: its facts aren't kept current, so it's read from its forge now and then, and kept as last read between.
      let detail: Detail | undefined
      if (lane.info.archived && !prev?.landed) {
        const every = prev?.state === 'closed' ? archivedMs.closed : archivedMs.open
        if (sameReview && prev.read !== undefined && at - prev.read < every) {
          next[lane.key] = prev
          continue
        }
        try {
          detail = await detailOf(fact, lane.link, true)
          // Read just now: what its stale facts said was wrong with it is gone.
          const { error: _, ...read } = fact
          fact = { ...read, ...(detail.state ? { state: detail.state } : {}) }
        } catch (error) {
          console.error(`lead: reading archived lane ${lane.key}'s ${fact.key} failed:`, error)
          next[lane.key] = { ...(sameReview ? prev : laneReviewOf(fact, bound)), unavailable: message(error), read: at }
          continue
        }
      }
      const now: LaneReview = { ...laneReviewOf(fact, bound), ...(lane.info.archived ? { read: at } : {}) }
      if (sameReview && prev.landed) {
        // Landed for good. Its worktree told so, if that failed before.
        const untold = prev.untold && prev.landed.head ? !await toldMerged(lane, prev.landed.head, problems) : false
        next[lane.key] = { ...now, landed: prev.landed, ...(untold ? { untold } : {}), ...(await newerOf(lane, prev.landed) ? { newer: true } : {}) }
        continue
      }
      if (fact.state !== 'merged') {
        next[lane.key] = now
        continue
      }
      const want = planned?.base ?? await baseOf()
      // Merged elsewhere, or not this lane's work: so until the base it's for changes (replanned with another).
      if (sameReview && (prev.elsewhere || prev.unrelated) && prev.against === want) {
        next[lane.key] = { ...now, ...(prev.elsewhere ? { elsewhere: prev.elsewhere } : {}), ...(prev.unrelated ? { unrelated: prev.unrelated } : {}), ...(want ? { against: want } : {}) }
        continue
      }
      // Merged: confirmed by its forge's detail, into the base it's for, and of the lane's own work.
      try {
        const link = own.some((f) => sameAs(f, fact!)) ? lane.link : undefined
        detail ??= await detailOf(fact, link, false)
      } catch (error) {
        console.error(`lead: confirming ${fact.key}'s merge for lane ${lane.key} failed:`, error)
        next[lane.key] = { ...now, unavailable: message(error) }
        continue
      }
      if (!detail.base || !want) {
        next[lane.key] = { ...now, unavailable: !detail.base ? 'its forge doesn\'t say what it merged into' : 'its base (the default branch) can\'t be read here' }
        continue
      }
      if (detail.base !== want) {
        next[lane.key] = { ...now, elsewhere: detail.base, against: want }
        continue
      }
      const unrelated = await unrelatedOf(lane, now, detail)
      if (unrelated) {
        next[lane.key] = { ...now, unrelated, against: want }
        continue
      }
      const landed = { base: want, ...(detail.head ? { head: detail.head } : {}), at }
      const untold = detail.head ? !await toldMerged(lane, detail.head, problems) : false
      next[lane.key] = { ...now, landed, ...(untold ? { untold } : {}), ...(await newerOf(lane, landed) ? { newer: true } : {}) }
    }
    const all = { ...unseen, ...next }
    if (JSON.stringify(all) !== JSON.stringify(kept)) await state.update(leadThread.id, (s) => ({ ...s, reviews: all }) as S)
    return all
  }

  /**
   * A landed lane's worktree told its review's head merged, so a squash merge counts as one (archiving deletes it).
   * False when that failed: logged, said on its row, and tried again on the next tick (`untold`).
   */
  async function toldMerged(lane: SeenLane, head: string, problems: Record<string, string>): Promise<boolean> {
    if (!(lane.info.facts?.worktrees as Worktree | undefined)?.branch) return true
    try {
      await (lane.link ? superego.machines.call(lane.link.id, MERGED, { thread: lane.info.id, commit: head }) : superego.dispatch(MERGED, { thread: lane.info.id, commit: head }))
      lane.status = undefined
      return true
    } catch (error) {
      console.error(`lead: telling lane ${lane.key}'s worktree its review merged at ${head} failed:`, error)
      problems[lane.key] = `Saying its branch merged failed, so archiving it would keep the branch (tried again): ${message(error)}`
      return false
    }
  }

  /**
   * Whether a live lane has work its merged review hasn't: its branch isn't merged (its review's head told so), and it
   * has commits or changes of its own. Read now when the tick didn't (just told, or there).
   */
  async function newerOf(lane: SeenLane, landed: NonNullable<LaneReview['landed']>): Promise<boolean> {
    if (lane.info.archived || !landed.head || !(lane.info.facts?.worktrees as Worktree | undefined)?.branch) return false
    const status = lane.status ?? await callOn<WorktreeStatus | null>(lane.link, 'worktrees.status', { thread: lane.info.id }).catch((error: unknown) => {
      console.error(`lead: reading lane ${lane.key}'s worktree for work since its review failed:`, error)
      return null
    })
    return Boolean(status && !status.removed && !status.merged && hasWork(status))
  }
}
