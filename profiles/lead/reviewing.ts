// Each lane's review, kept by the lead's tick (`State.reviews`, by the lane's key): bound to it once (review.ts's
// `ownIn`, `namedIn`), followed through its thread's facts (a lane's on another machine read there), and landed only
// by a confirmed merge into the base it's for: the forge's own detail read once as it merges (`github.pr`,
// `reforge.change`, on the machine whose facts have it) for the base it merged into and its head. Landed, the lane's
// worktree is told its head merged (`worktrees.merged`, as GitHub does as a thread is archived), so a squash merge
// counts and archiving deletes the branch; work the lane has beyond that head shows (`newer`). Kept for good: through
// archive (the lead's own link to the lane's pull request, which the poller keeps reading, has its news), replans and
// restarts. Never bound by its lead's newest link alone.
import type { DaemonApi, MachineEntry, ThreadInfo, Worktree, WorktreeStatus } from 'superego'
import { hasWork, type LaneReview, type Plan, type PlanLane } from './shared.ts'
import { laneReviewOf, namedIn, ownIn, reviewFactsOf, reviewNameOf, unfollowed, type ReviewFact } from './review.ts'
import { mainCheckout } from './remote.ts'

/** A lane as the tick saw it: its key, its thread (here, or there through `link`), and its worktree as it stands. */
export type SeenLane = { key: string; info: ThreadInfo; link?: MachineEntry; status?: WorktreeStatus }

export type ReviewingState = { reviews?: Record<string, LaneReview>; plan?: Plan }

export type ReviewingDeps<S extends ReviewingState> = {
  superego: DaemonApi
  state: {
    get(leadId: string): Promise<S | undefined>
    update(leadId: string, edit: (s: S | undefined) => S | undefined): Promise<unknown>
  }
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const MERGED = 'worktrees.merged'

/** What a forge's detail says of a merged review: the base it merged into and its head commit then. */
type Merge = { base?: string; head?: string }

export function createReviewing<S extends ReviewingState>({ superego, state }: ReviewingDeps<S>) {
  /** A call on a lane's machine: here, or there through its link. */
  const callOn = <T,>(link: MachineEntry | undefined, method: string, params: unknown) =>
    (link ? superego.machines.call(link.id, method, params) : superego.call(method, params)) as Promise<T>

  /** A merged review's base and head, as its forge's detail has them (read where its facts are). */
  async function mergeOf(fact: ReviewFact, link: MachineEntry | undefined): Promise<Merge> {
    if (fact.provider === 'github') {
      const view = await callOn<{ pr: { base?: string; head?: string } }>(link, 'github.pr', { url: fact.url })
      return { ...(view.pr.base ? { base: view.pr.base } : {}), ...(view.pr.head ? { head: view.pr.head } : {}) }
    }
    const view = await callOn<{ change: { base?: string; headRevision?: string } }>(link, 'reforge.change', { repo: fact.repo, number: fact.number })
    return { ...(view.change.base ? { base: view.change.base } : {}), ...(view.change.headRevision ? { head: view.change.headRevision } : {}) }
  }

  /** The plan's lane for a lane's key: by ref, or by its thread's title (planned by title before it started). */
  const plannedFor = (plan: Plan | undefined, seen: SeenLane): PlanLane | undefined => {
    const lanes = (plan?.waves ?? []).flatMap((w) => w.lanes)
    return lanes.find((l) => l.ref === seen.key || l.ref === seen.info.id) ?? lanes.find((l) => same(l.ref, seen.info.title) || (l.title !== undefined && same(l.title, seen.info.title)))
  }

  /**
   * A lead's lanes' reviews now: each seen lane's bound (by the plan's `review`, else by its own branch's one review),
   * read from its facts (an archived one's from its lead's, which are still read), landed once its merge into its base
   * is confirmed. Kept in its state, those of lanes not seen this tick as they were. What can't be read is said on the
   * lane's row (`problems`).
   */
  return async function reviewsNow(leadThread: ThreadInfo, seen: SeenLane[], problems: Record<string, string>): Promise<Record<string, LaneReview>> {
    const before = await state.get(leadThread.id)
    const kept = before?.reviews ?? {}
    const leads = reviewFactsOf(leadThread.facts)
    let main: Promise<string | undefined> | undefined
    const mainBranch = () => main ??= mainCheckout(leadThread.project.root).then((m) => m.branch, (error: unknown) => {
      console.error(`lead: reading ${leadThread.id}'s main branch for its lanes' reviews failed:`, error)
      return undefined
    })
    const next: Record<string, LaneReview> = {}
    for (const lane of seen) {
      const prev = kept[lane.key]
      const planned = plannedFor(before?.plan, lane)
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
        const was = prev?.bound === 'branch' ? own.find((f) => f.provider === prev.provider && f.key === prev.key) : undefined
        const found = was ? { fact: was } : ownIn(own, branch)
        if (found && 'ambiguous' in found) {
          const said = `Its branch has ${found.ambiguous.length} reviews (${found.ambiguous.map((f) => f.url || f.key).join(', ')}): name the one it lands through in board_plan's \`review\`.`
          problems[lane.key] = problems[lane.key] ? `${problems[lane.key]} ${said}` : said
        }
        if (found && 'fact' in found) fact = found.fact
        else {
          if (prev?.bound === 'branch') next[lane.key] = prev
          continue
        }
      }
      // An archived lane's review isn't read any more: its lead's link to it is, where it has one.
      if (lane.info.archived) fact = leads.find((f) => f.provider === fact!.provider && f.key === fact!.key) ?? fact
      const now = laneReviewOf(fact, bound)
      const sameReview = prev && prev.provider === now.provider && prev.key === now.key
      if (sameReview && prev.landed) {
        next[lane.key] = { ...now, landed: prev.landed, ...(await newerOf(lane, prev.landed) ? { newer: true } : {}) }
        continue
      }
      if (fact.state !== 'merged') {
        next[lane.key] = now
        continue
      }
      if (sameReview && prev.elsewhere) {
        next[lane.key] = { ...now, elsewhere: prev.elsewhere }
        continue
      }
      // Merged: confirmed by its forge's detail, into the base it's for.
      let merge: Merge
      try {
        const link = own.some((f) => f.provider === fact!.provider && f.key === fact!.key) ? lane.link : undefined
        merge = await mergeOf(fact, link)
      } catch (error) {
        console.error(`lead: confirming ${fact.key}'s merge for lane ${lane.key} failed:`, error)
        next[lane.key] = { ...now, unavailable: message(error) }
        continue
      }
      const base = planned?.base ?? await mainBranch()
      if (!merge.base || !base) {
        next[lane.key] = { ...now, unavailable: !merge.base ? 'its forge doesn\'t say what it merged into' : 'its base (main) can\'t be read here' }
        continue
      }
      if (merge.base !== base) {
        next[lane.key] = { ...now, elsewhere: merge.base }
        continue
      }
      const landed = { base, ...(merge.head ? { head: merge.head } : {}), at: Date.now() }
      if (merge.head) await toldMerged(lane, merge.head, problems)
      next[lane.key] = { ...now, landed, ...(await newerOf(lane, landed) ? { newer: true } : {}) }
    }
    const unseen = Object.fromEntries(Object.entries(kept).filter(([key]) => !seen.some((l) => l.key === key)))
    const all = { ...unseen, ...next }
    if (JSON.stringify(all) !== JSON.stringify(kept)) await state.update(leadThread.id, (s) => ({ ...s, reviews: all }) as S)
    return all
  }

  /** A landed lane's worktree told its review's head merged, so a squash merge counts as one (archiving deletes it). */
  async function toldMerged(lane: SeenLane, head: string, problems: Record<string, string>) {
    if (!(lane.info.facts?.worktrees as Worktree | undefined)?.branch) return
    try {
      await (lane.link ? superego.machines.call(lane.link.id, MERGED, { thread: lane.info.id, commit: head }) : superego.dispatch(MERGED, { thread: lane.info.id, commit: head }))
      lane.status = undefined
    } catch (error) {
      console.error(`lead: telling lane ${lane.key}'s worktree its review merged at ${head} failed:`, error)
      problems[lane.key] = `Saying its branch merged failed, so archiving it keeps the branch: ${message(error)}`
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
