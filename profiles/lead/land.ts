// lane_land: a lane's branch landed on this machine's main, by fast-forward, as AGENTS.md's merge rule has it (the
// main checkout, the first `git worktree list` names, on its main branch, moves onto the lane's tip; never a merge
// commit). It's how a lead lands any lane: one here from its worktree's branch, rather than each lane merging itself,
// so landing is the lead's one step whichever machine the work was done on. A lane on another machine rebases onto this
// machine's main mirrored there (`refs/superego/mirrors/<its id>/main`), checks and commits there, and reports; its branch is fetched here,
// main fast-forwarded onto it, and the mirror pushed again, so the lane's worktree there counts as merged and archiving
// it deletes its branch. Refused, nothing moved: a lane with uncommitted work in its worktree (it commits first), a main
// checkout on another branch or with uncommitted changes to files the lane's branch changes.
//
// A branch main has moved past since it left is rebased here, onto main as it is now, in a scratch worktree of its own
// (never the main checkout, nor the lane's worktree, which may be at work; in Lead's folder in the daemon's data folder,
// `scratch`, not the OS temp folder, which may be short of room or cleared), its commits and their authors kept; clean,
// main is fast-forwarded onto the result. Its proof still holds: the lead's full check on main before a push catches
// what two lanes break together. The lane's branch itself stays as it was, said merged as it is (`worktrees.merged`,
// with its tip, here or on its machine), so archiving it deletes its branch and worktree as for any landed one. Only a
// rebase that conflicts sends it back, the files named, nothing moved.
//
// One land at a time for each lead: the tool, the board's Land and Land in a lane's own thread (`lead.land`;
// landing.tsx, offered while `landingOf` says there's work to land) share one `lander`.
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { bool, defineTool, obj, opt, str, type DaemonApi, type GitMirror, type MachineEntry, type ThreadInfo, type Worktree, type WorktreeStatus } from 'superego'
import { git, isAncestor, mainCheckout, onMain, someOf, uncommitted, type Remote } from './remote.ts'
import type { Landed, LaneLanding, Proof } from './shared.ts'
import { shortOfRead } from './proof.ts'

/** A lane as the tools read it now (lead.ts's `laneNow`): here, or on another machine through its link. */
export type LaneAt = {
  key: string
  lane: ThreadInfo
  /** How the lead is told of it: a link for a lane here, in words for one there. */
  name: string
  remote?: { remote: Remote; label: string; link: MachineEntry }
  send(leadThread: ThreadInfo, body: string): Promise<void>
}

/** This machine's main mirrored there, and the folder of the project here it was mirrored from (`here`: its main checkout). */
export type Mirrored = GitMirror & { here: string }

export type LandDeps = {
  superego: DaemonApi
  laneNow(leadId: string, thread: string, machine?: string): Promise<LaneAt>
  /**
   * This machine's main mirrored into the project's checkout on a machine (and remembered as mirrored): main as the
   * main checkout of `from`'s repository has it, refused unless that's on its main branch.
   */
  mirror(link: MachineEntry & { machine: { id: string } }, project: string, from: string): Promise<Mirrored>
  poke(): unknown
  /** Its proof now (proof.ts), read off its transcript: undefined when it can't be read. */
  proof(at: LaneAt): Promise<Proof | undefined>
}

/** `anyway`: land it though its proof falls short (the user's Land, or the lead knowing why). */
export type LandOptions = { anyway?: boolean }

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const short = (commit: string) => commit.slice(0, 8)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The worktrees extension's action: a thread's branch merged elsewhere, at a commit (its `MERGED`). */
const MERGED = 'worktrees.merged'

/** Where landing's scratch worktrees go: `scratch` in Lead's own folder (`superego.dir`, in the daemon's data folder). */
export const scratchIn = (dir: string) => join(dir, 'scratch')

/** A scratch worktree's folder name starts with the daemon's pid: one with another's was left by a daemon gone since. */
const OURS = `${process.pid}-`

/**
 * The scratch worktrees an earlier daemon left (stopped mid-land) removed from `root`, as the daemon half starts. Only
 * another process's: this one's may be at work (the profile reloaded mid-land). What git still has registered of them
 * goes as the next land prunes its repository (`rebased`).
 */
export async function clearStaleScratch(root: string): Promise<void> {
  const left = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    // None yet: nothing was ever left.
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })
  await Promise.all(left.filter((name) => !name.startsWith(OURS)).map((name) => rm(join(root, name), { recursive: true, force: true })))
}

/**
 * `tip`'s commits that `onto` hasn't, rebased onto it in a scratch worktree of `repo`'s in `root` (`scratchIn`),
 * detached (no branch moves, no hook runs), their authors kept: the new tip (`onto` itself when each was in it
 * already), or the files the first commit that conflicts conflicts in, the rebase aborted and nothing left behind.
 * Worktrees of `repo`'s whose folders are gone (an earlier daemon's scratch, cleared) are pruned first.
 */
export async function rebased(repo: string, onto: string, tip: string, root: string): Promise<{ commit: string } | { conflicts: string[] }> {
  await git(repo, 'worktree', 'prune').catch((error: unknown) => console.error(`lead: pruning worktrees in ${repo} failed:`, error))
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(root, OURS))
  const scratch = join(dir, 'rebase')
  // No hooks (the user's post-checkout, pre-rebase), and no other branch moved along (`rebase.updateRefs`).
  const quiet = ['-c', 'core.hooksPath=/dev/null', '-c', 'rebase.updateRefs=false', '-c', 'rebase.autoSquash=false', '-c', 'rebase.autoStash=false']
  try {
    await git(repo, ...quiet, 'worktree', 'add', '--detach', '-q', scratch, tip)
    try {
      await git(scratch, ...quiet, 'rebase', '-q', onto)
    } catch (error) {
      const conflicts = (await git(scratch, 'diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean)
      await git(scratch, 'rebase', '--abort').catch((abort: unknown) => console.error(`lead: aborting the rebase in ${scratch} failed:`, abort))
      if (conflicts.length) return { conflicts }
      throw new Error(`Rebasing onto ${short(onto)} failed, so nothing moved: ${error instanceof Error ? error.message : String(error)}`)
    }
    return { commit: await git(scratch, 'rev-parse', '--verify', 'HEAD^{commit}') }
  } finally {
    await git(repo, 'worktree', 'remove', '--force', scratch).catch(async (error: unknown) => {
      console.error(`lead: removing the scratch worktree ${scratch} failed:`, error)
      await rm(dir, { recursive: true, force: true })
      await git(repo, 'worktree', 'prune').catch((prune: unknown) => console.error(`lead: pruning worktrees in ${repo} failed:`, prune))
    })
    await rm(dir, { recursive: true, force: true })
  }
}

/** Where a lane's work is to land: the main checkout here and its branch, the lane's tip as a ref here, and how to say main. */
type Landing = { checkout: string; branch: string; ref: string; tip: string; lane: string; main: string; cleanup(): Promise<void> }

/** lane_land's path: the tool's, and the board's Land (`lead.land`). One land at a time for each lead. */
export function lander({ superego, laneNow, mirror, poke, proof }: LandDeps) {
  const shortfallOf = async (at: LaneAt) => shortOfRead(await proof(at))
  /** A lane there: main mirrored again (the lane rebases onto what's newest), its branch fetched here. */
  async function fromRemote(leadThread: ThreadInfo, at: LaneAt & { remote: NonNullable<LaneAt['remote']> }, status: WorktreeStatus): Promise<Landing> {
    const { remote, link } = at.remote
    const project = remote.project
    const mirrored = await mirror(link as MachineEntry & { machine: { id: string } }, project, leadThread.project.root)
    const fetched = await superego.machines.git.fetch(link.id, { project, here: mirrored.here, branch: status.branch })
    return {
      checkout: mirrored.here, branch: mirrored.branch, ref: fetched.ref, tip: fetched.commit, lane: status.branch, main: mirrored.ref,
      // The fetched ref is only for landing: dropped once it's done, landed or not.
      cleanup: async () => { await git(mirrored.here, 'update-ref', '-d', fetched.ref) },
    }
  }
  /** A lane here: its worktree's branch, onto the main checkout of the repository it belongs to. */
  async function fromHere(lane: ThreadInfo, status: WorktreeStatus): Promise<Landing> {
    const tree = lane.facts?.worktrees as Worktree | undefined
    if (!tree) throw new Error(`Thread ${lane.id} has no worktree`)
    const main = await onMain(tree.root)
    const tip = await git(main.path, 'rev-parse', '--verify', `refs/heads/${status.branch}^{commit}`)
    return { checkout: main.path, branch: main.branch, ref: `refs/heads/${status.branch}`, tip, lane: status.branch, main: main.branch, cleanup: async () => {} }
  }

  async function landNow(leadId: string, thread: string, machine?: string, { anyway = false }: LandOptions = {}): Promise<Landed> {
    const leadThread = await superego.threads.get(leadId)
    const at = await laneNow(leadId, thread, machine)
    const { lane, name } = at
    if (lane.status.state === 'working') throw new Error(`${name} is working: land it once it reports`)
    const status = (at.remote
      ? await superego.machines.call(at.remote.link.id, 'worktrees.status', { thread: lane.id })
      : await superego.call('worktrees.status', { thread: lane.id })) as WorktreeStatus | null
    if (!status) throw new Error(`${name} has no worktree: there's no branch to land`)
    const there = at.remote ? ` on ${at.remote.label}` : ''
    if (status.removed) throw new Error(`${name} is archived${there}, its worktree removed: unarchive it${there} to land its branch ${status.branch}`)
    // What it left uncommitted isn't on its branch: it commits it first. There, as its worktree said when its last run
    // ended (it isn't working now); here, as it is.
    if (at.remote) {
      const dirty = (lane.facts?.worktrees as Worktree | undefined)?.dirty ?? 0
      if (dirty) throw new Error(`${name} has ${plural(dirty, 'uncommitted file')} in its worktree${there}, which landing would leave behind: ask it to commit, then land it`)
    } else {
      const dirty = await uncommitted(status.path)
      if (dirty.length) throw new Error(`${name} has uncommitted changes in its worktree (${someOf(dirty)}), which landing would leave behind: ask it to commit, then land it`)
    }

    // Its proof falls short (a check failed, ran before its last edit, or named and never run; edits and no checks; or
    // it can't be read): sent back, unless the lead (or the user, from the board) lands it anyway.
    const shortfall = anyway ? [] : await shortfallOf(at)
    if (shortfall.length) {
      return {
        landed: false,
        text: `Not landed: ${name}'s proof falls short: ${shortfall.join('; ')}. Ask it to run them again (lane_send), or land it anyway ` +
          '(anyway: true) if you know why they needn\'t.',
      }
    }

    const landing = at.remote ? await fromRemote(leadThread, at as LaneAt & { remote: NonNullable<LaneAt['remote']> }, status) : await fromHere(lane, status)
    const { checkout, branch, ref, tip, main } = landing
    let landed!: { from: string; to: string; count: number; rebased?: boolean }
    try {
      const head = await git(checkout, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`)
      if (await isAncestor(checkout, tip, head)) return { landed: true, text: `Nothing to land: ${name}'s ${landing.lane} (${short(tip)}) is already in ${branch}.`, main: branch, tip }
      let to = tip
      if (!await isAncestor(checkout, head, tip)) {
        const rebase = await rebased(checkout, head, tip, scratchIn(superego.dir))
        if ('conflicts' in rebase) {
          await at.send(leadThread, `${branch} has moved on since your branch left it, and rebasing ${landing.lane} onto it conflicts in ${someOf(rebase.conflicts)}. ` +
            `Rebase it onto \`${main}\`${at.remote ? ' (just updated)' : ''} yourself, resolve them, run the checks for what you resolved, commit, and report.`)
          poke()
          return {
            landed: false, main: branch,
            text: `Not landed: ${name}'s ${landing.lane} conflicts with ${branch} (${short(head)}) in ${someOf(rebase.conflicts)}, so it can't be rebased here. ` +
              `Sent it back to rebase onto ${main}; land it again once it reports.`,
          }
        }
        // Every commit of its is in main already (the same changes, landed another way): nothing to land, its branch merged.
        if (rebase.commit === head) {
          const problem = await saidMerged(at, tip)
          return {
            landed: true, main: branch, tip: head, ...(problem ? { problem } : {}),
            text: `Nothing to land: ${name}'s ${landing.lane} (${short(tip)}) is in ${branch} already, as other commits.${problem ? ` ${problem}` : ''}`,
          }
        }
        to = rebase.commit
      }
      // Uncommitted changes in the main checkout to what the branch changes: the fast-forward would refuse, or carry
      // them along. Said, nothing moved.
      const touched = new Set((await git(checkout, 'diff', '--name-only', head, to)).split('\n').filter(Boolean))
      const inTheWay = (await uncommitted(checkout)).filter((path) => touched.has(path))
      if (inTheWay.length) {
        throw new Error(`Not landed: the main checkout ${checkout} has uncommitted changes to ${someOf(inTheWay)}, which ${name}'s ${landing.lane} changes too. ` +
          'Commit them or put them aside, then land it again')
      }
      const count = Number(await git(checkout, 'rev-list', '--count', `${head}..${to}`))
      await git(checkout, 'merge', '--ff-only', '--quiet', to === tip ? ref : to).catch((error: Error) => {
        throw new Error(`Couldn't fast-forward ${branch} in ${checkout} onto ${name}'s ${landing.lane}, so nothing moved: ${error.message}`)
      })
      landed = { from: head, to, count, ...(to !== tip ? { rebased: true } : {}) }
    } finally {
      await landing.cleanup().catch((error: unknown) => console.error(`lead: dropping ${ref} in ${checkout} failed:`, error))
    }
    // Rebased: its branch as it was is all in main now, as other commits, which its worktree is told so archiving
    // deletes it.
    const said = landed.rebased ? await saidMerged(at, tip) : undefined
    // Mirrored again: the lane's worktree there starts from it, so its branch now counts as merged there.
    const mirrored = at.remote ? await mirror(at.remote.link as MachineEntry & { machine: { id: string } }, at.remote.remote.project, leadThread.project.root).then(
      () => undefined,
      (error: unknown) => `Mirroring ${branch} into ${at.remote!.label} again failed, so its branch there doesn't show merged yet: ${error instanceof Error ? error.message : String(error)}`,
    ) : undefined
    poke()
    const how = landed.rebased
      ? `rebased ${plural(landed.count, 'commit')} of ${landing.lane} onto ${branch} ${short(landed.from)} → ${short(landed.to)}`
      : `${branch} ${short(landed.from)} → ${short(landed.to)}, ${plural(landed.count, 'commit')} from ${landing.lane}`
    // Landed all the same: what went wrong after is said to the lead, and on the board's row (`problem`).
    const problem = [said, mirrored].filter(Boolean).join(' ')
    return {
      landed: true, main: branch, tip: landed.to, ...(problem ? { problem } : {}),
      text: `Landed ${name}: ${how}. lane_archive it when you're done with it.${problem ? ` ${problem}` : ''}`,
    }
  }

  /**
   * A lane's branch at `tip` said merged where its worktree is (`worktrees.merged`, here or on its machine): landed as
   * other commits (rebased), so archiving deletes it. Nothing once said, else why it couldn't be, for the lead to read
   * and the board's row to show.
   */
  async function saidMerged(at: LaneAt, tip: string): Promise<string | undefined> {
    const params = { thread: at.lane.id, commit: tip }
    try {
      if (at.remote) await superego.machines.call(at.remote.link.id, MERGED, params)
      else await superego.dispatch(MERGED, params)
      return undefined
    } catch (error) {
      console.error(`lead: saying ${at.lane.id}'s branch merged at ${tip} failed:`, error)
      return `Saying its branch merged failed, so archiving it keeps the branch: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  // One at a time for each lead: two lands of one lane would fetch into one ref (and drop it under each other), and two
  // lanes' would race on one checkout.
  const locks = new Map<string, Promise<unknown>>()
  return function land(leadId: string, thread: string, machine?: string, options?: LandOptions): Promise<Landed> {
    const run = (locks.get(leadId) ?? Promise.resolve()).then(() => landNow(leadId, thread, machine, options))
    // Only for the order: the next land waits on this one whatever it did, which its own caller hears.
    const settled = run.then(() => {}, () => {})
    locks.set(leadId, settled)
    void settled.then(() => { if (locks.get(leadId) === settled) locks.delete(leadId) })
    return run
  }
}

/**
 * How a lane's work stands for landing, for Land in its own thread (`lead.landing`): its branch with commits main hasn't
 * (`ahead`), or landed (`merged`, at `tip`), the main branch it lands on, and where its proof falls short (`short`), for
 * the user to see before Land, which lands it regardless. None while it works or asks, or with no worktree, or one
 * archiving removed.
 */
export function landingOf({ superego, laneNow, proof }: Pick<LandDeps, 'superego' | 'laneNow' | 'proof'>) {
  const shortfallOf = async (at: LaneAt) => shortOfRead(await proof(at))
  return async function landing(leadId: string, thread: string, machine?: string): Promise<LaneLanding | null> {
    const leadThread = await superego.threads.get(leadId)
    const at = await laneNow(leadId, thread, machine)
    const { lane } = at
    if (lane.archived || lane.status.state === 'working' || lane.status.state === 'blocked') return null
    const status = (at.remote
      ? await superego.machines.call(at.remote.link.id, 'worktrees.status', { thread: lane.id })
      : await superego.call('worktrees.status', { thread: lane.id })) as WorktreeStatus | null
    if (!status || status.removed || (!status.merged && status.ahead === 0)) return null
    // Main as landing names it: the main checkout of the lane's repository here, or for a lane there, the lead's.
    const tree = lane.facts?.worktrees as Worktree | undefined
    const main = (await mainCheckout(at.remote || !tree ? leadThread.project.root : tree.root)).branch
    const falls = status.merged ? [] : await shortfallOf(at)
    return { branch: status.branch, ahead: status.ahead, merged: status.merged, main, ...(status.tip ? { tip: status.tip } : {}), ...(falls.length ? { short: falls } : {}) }
  }
}

export function landTool({ leadOf, land }: { leadOf(conversationId: number): string; land: ReturnType<typeof lander> }) {
  return defineTool({
    name: 'lane_land',
    description: "Land a lane's work, here or on another machine: its branch fast-forwarded onto main in this machine's main " +
      "checkout. A lane on another machine's branch is fetched from there, and main mirrored there again. A branch main " +
      'has moved past since it left is rebased onto main here and landed so, its branch then counting as merged for ' +
      'lane_archive; only one whose rebase conflicts is sent back to the lane, the files named, and nothing lands. Nothing lands while the ' +
      'lane has uncommitted work, or the main checkout is off main or has uncommitted changes to files the branch changes. ' +
      "Nor while its proof falls short, read off its transcript: a check that failed last, ran before its last edit, or that " +
      'its report names and it never ran; `anyway: true` lands it regardless, when you know why. Once it has reported, not while it works.',
    executionMode: 'sequential',
    parameters: obj({
      thread: str({ minLength: 1 }), machine: opt(str({ description: "The lane's machine, where its id could be another's." })),
      anyway: opt(bool({ description: 'Land it though its proof falls short.' })),
    }),
    async execute({ thread, machine, anyway }, api) {
      return text((await land(leadOf(api.conversationId), thread, machine, { anyway: anyway ?? false })).text)
    },
  })
}
