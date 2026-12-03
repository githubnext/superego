// lane_land: a lane's branch landed on this machine's main, by fast-forward, as AGENTS.md's merge rule has it (the
// main checkout moves onto the lane's tip, never a merge commit). A lane on another machine rebases onto this
// machine's main mirrored there (`<label>/main`), checks and commits there, and reports; its branch is fetched here,
// main fast-forwarded onto it in the main checkout, and the mirror pushed again, so the lane's worktree there counts
// as merged and archiving it deletes its branch. A lane here lands the same way from its worktree's branch. A branch
// main has moved past since it left is sent back to rebase, and nothing moves. The board's Land (`lead.land`) takes
// the same path (`lander`).
import { defineTool, obj, opt, str, type DaemonApi, type GitMirror, type MachineEntry, type ThreadInfo, type Worktree, type WorktreeStatus } from 'superego'
import { git, isAncestor, type Remote } from './remote.ts'
import type { Landed } from './shared.ts'

/** A lane as the tools read it now (lead.ts's `laneNow`): here, or on another machine through its link. */
export type LaneAt = {
  key: string
  lane: ThreadInfo
  /** How the lead is told of it: a link for a lane here, in words for one there. */
  name: string
  remote?: { remote: Remote; label: string; link: MachineEntry }
  send(leadThread: ThreadInfo, body: string): Promise<void>
}

export type LandDeps = {
  superego: DaemonApi
  leadOf(conversationId: number): string
  laneNow(leadId: string, thread: string, machine?: string): Promise<LaneAt>
  /** This machine's main mirrored into the project's checkout on a machine (and remembered as mirrored). */
  mirror(link: MachineEntry & { machine: { id: string } }, project: string): Promise<GitMirror>
  poke(): unknown
}

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const short = (commit: string) => commit.slice(0, 8)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** Where a lane's work is to land: the main checkout here, the lane's branch tip as a ref here, and how to say main. */
type Landing = { checkout: string; ref: string; tip: string; branch: string; main: string; cleanup(): Promise<void> }

/** lane_land's path: the tool's, and the board's Land (`lead.land`). */
export function lander({ superego, laneNow, mirror, poke }: Omit<LandDeps, 'leadOf'>) {
  /** A lane there: main mirrored again (the lane rebases onto what's newest), its branch fetched here. */
  async function fromRemote(at: LaneAt & { remote: NonNullable<LaneAt['remote']> }, status: WorktreeStatus): Promise<Landing> {
    const { remote, link } = at.remote
    const project = remote.project
    const checkout = superego.projects.get(project).paths[0]
    if (!checkout) throw new Error(`Project ${project} has no folder on this machine to land in`)
    const mirrored = await mirror(link as MachineEntry & { machine: { id: string } }, project)
    const fetched = await superego.machines.git.fetch(link.id, { project, branch: status.branch })
    return {
      checkout, ref: fetched.ref, tip: fetched.commit, branch: status.branch, main: mirrored.name,
      // The fetched ref is only for landing: dropped once it's done, landed or not.
      cleanup: async () => { await git(checkout, 'update-ref', '-d', fetched.ref) },
    }
  }
  /** A lane here: its worktree's branch, in the checkout it belongs to. */
  async function fromHere(lane: ThreadInfo, status: WorktreeStatus): Promise<Landing> {
    const tree = lane.facts?.worktrees as Worktree | undefined
    if (!tree) throw new Error(`Thread ${lane.id} has no worktree`)
    const tip = await git(tree.root, 'rev-parse', '--verify', `refs/heads/${status.branch}^{commit}`)
    return { checkout: tree.root, ref: `refs/heads/${status.branch}`, tip, branch: status.branch, main: 'main', cleanup: async () => {} }
  }

  /** Land a lead's lane (by its id, and machine where its id could be another's). */
  return async function land(leadId: string, thread: string, machine?: string): Promise<Landed> {
    const leadThread = await superego.threads.get(leadId)
    const at = await laneNow(leadId, thread, machine)
    const { lane, name } = at
    if (lane.status.state === 'working') throw new Error(`${name} is working: land it once it reports`)
    const status = (at.remote
      ? await superego.machines.call(at.remote.link.id, 'worktrees.status', { thread: lane.id })
      : await superego.call('worktrees.status', { thread: lane.id })) as WorktreeStatus | null
    if (!status) throw new Error(`${name} has no worktree: there's no branch to land`)
    if (status.removed) throw new Error(`${name}'s worktree was removed (archived): unarchive it to land its branch`)

    const landing = at.remote ? await fromRemote(at as LaneAt & { remote: NonNullable<LaneAt['remote']> }, status) : await fromHere(lane, status)
    const { checkout, ref, tip, branch, main } = landing
    let landed!: { from: string; count: number }
    try {
      const head = await git(checkout, 'rev-parse', 'HEAD')
      if (await isAncestor(checkout, tip, head)) return { landed: true, text: `Nothing to land: ${name}'s ${branch} (${short(tip)}) is already in main.` }
      if (!await isAncestor(checkout, head, tip)) {
        await at.send(leadThread, `Main has moved on since your branch left it, so it can't land as it is. Rebase ${branch} onto \`${main}\`` +
          `${at.remote ? ' (just updated)' : ''}, run the checks again, commit, and report.`)
        poke()
        return {
          landed: false,
          text: `Not landed: main (${short(head)}) has moved past where ${name}'s ${branch} left it. Sent it back to rebase onto ${main}; ` +
            'land it again once it reports.',
        }
      }
      const count = Number(await git(checkout, 'rev-list', '--count', `${head}..${tip}`))
      await git(checkout, 'merge', '--ff-only', '--quiet', ref).catch((error: Error) => {
        throw new Error(`Couldn't fast-forward main in ${checkout} onto ${name}'s ${branch}, so nothing moved: ${error.message}`)
      })
      landed = { from: head, count }
    } finally {
      await landing.cleanup().catch((error: unknown) => console.error(`lead: dropping ${ref} in ${checkout} failed:`, error))
    }
    // Mirrored again: the lane's worktree there starts from it, so its branch now counts as merged there.
    const mirrored = at.remote ? await mirror(at.remote.link as MachineEntry & { machine: { id: string } }, at.remote.remote.project).then(
      () => '',
      (error: unknown) => ` Mirroring main into ${at.remote!.label} again failed, so its branch there doesn't show merged yet: ${error instanceof Error ? error.message : String(error)}`,
    ) : ''
    poke()
    return {
      landed: true,
      text: `Landed ${name}: main ${short(landed.from)} → ${short(tip)}, ${plural(landed.count, 'commit')} from ${branch}. ` +
        `lane_archive it when you're done with it.${mirrored}`,
    }
  }
}

export function landTool(deps: LandDeps) {
  const land = lander(deps)
  return defineTool({
    name: 'lane_land',
    description: "Land a lane's work: its branch fast-forwarded onto this machine's main, in the main checkout. For a lane on " +
      "another machine, which doesn't merge itself: its branch is fetched from there, and main mirrored there again. A " +
      'branch main has moved past since it left is sent back to the lane to rebase, and nothing lands. Once it has reported, ' +
      'not while it works.',
    executionMode: 'sequential',
    parameters: obj({ thread: str({ minLength: 1 }), machine: opt(str({ description: "The lane's machine, where its id could be another's." })) }),
    async execute({ thread, machine }, api) {
      return text((await land(deps.leadOf(api.conversationId), thread, machine)).text)
    },
  })
}
