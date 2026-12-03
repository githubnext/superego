// git between machines, for an extension (`superego.machines.git`): a project's checkout here and its checkout on a
// machine this daemon reaches, over that machine's own ssh (its link's login). Two things only, each scoped to what a
// lead's lanes there need: `mirror` copies this machine's main branch (committed, unpushed) into the far checkout as a
// remote-tracking ref (`refs/remotes/<this machine>/main`), so work there can start from it and rebase onto it; `fetch`
// brings a branch from there into `refs/superego/lanes/<that machine>/<branch>` here, to land. Neither moves a branch
// anyone has checked out, nor pushes anywhere but that one machine. The far folder is always one that machine says is
// the project's (`project.get` there), never a path an extension names on its own.
import { RpcError, type Caller, type Project } from '@superego/protocol'
import { git } from './git.ts'
import type { Relay } from './relay.ts'

/** How long one push or fetch may take: the first of a big repository's may move a lot. */
const TIMEOUT = 10 * 60_000

/** Where: the project, by id; its folder here and there, when it has several on a side (else its first). */
export type GitPlaces = { project: string; here?: string; there?: string }

/**
 * A mirror pushed (`machines.git.mirror`): the far checkout (`path`), this machine's main branch (`branch`) at `commit`,
 * written there as `ref` (`refs/remotes/<label>/main`), which git there calls `name` (`<label>/main`).
 */
export type GitMirror = { path: string; branch: string; commit: string; ref: string; name: string }

/** A branch fetched from there (`machines.git.fetch`): the far checkout, and the ref here it's now at (`commit`). */
export type GitFetched = { path: string; ref: string; commit: string }

/** A hostname as a ref's name: its first label, lowercased, what a ref can't hold made a dash (`Mikkels-MBP.local` → `mikkels-mbp`). */
export const refLabel = (hostname: string) =>
  hostname.split('.')[0]!.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'machine'

export function machineGit({ relay, projects, self }: {
  relay: () => Relay
  projects: { get(id: string): Project }
  /** This machine: its hostname names the mirror's ref there. */
  self: { hostname: string }
}) {
  /** A folder of `project`'s on one side: `wanted` if it's one of them, else its first. */
  const pick = (project: Project, wanted: string | undefined, where: string) => {
    if (wanted !== undefined && !project.paths.includes(wanted)) throw new RpcError('invalid', `${wanted} isn't a folder of project ${project.name} ${where}`)
    const path = wanted ?? project.paths[0]
    if (!path) throw new RpcError('not_found', `Project ${project.name} has no folder ${where}`)
    return path
  }

  /** The project's folder here and on `machine`, and how git reaches that machine. */
  async function places(machine: string, { project: id, here, there }: GitPlaces, caller: Caller) {
    const transport = relay().git(machine)
    const label = relay().entries().find((m) => m.id === machine)?.label ?? machine
    const local = projects.get(id)
    const remote = await relay().call(machine, 'project.get', { id }, caller).catch((error: unknown) => {
      if (error instanceof RpcError && error.kind !== 'not_found') throw error
      return null
    }) as Project | null
    if (!remote?.paths.length) {
      throw new RpcError('not_found', `${label} has no folder of project ${local.name}`, { hint: `Add its checkout there: superego project path add <dir> -m ${label}` })
    }
    return { transport, label, local: pick(local, here, 'here'), remote: pick(remote, there, `on ${label}`) }
  }

  return {
    /**
     * This machine's main branch of the project (the branch its checkout here is on), pushed into the far checkout as
     * `refs/remotes/<this machine's label>/main`, forced: it's a copy, moved wherever main is now.
     */
    async mirror(machine: string, at: GitPlaces, caller: Caller): Promise<GitMirror> {
      const { transport, local, remote } = await places(machine, at, caller)
      const branch = await git(local, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')
      if (!branch) throw new RpcError('invalid', `${local} isn't on a branch: there's no main to mirror`)
      const commit = await git(local, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])
      const name = `${refLabel(self.hostname)}/main`
      const ref = `refs/remotes/${name}`
      await git(local, ['push', '--quiet', '--no-verify', transport.url(remote), `+refs/heads/${branch}:${ref}`], { env: { GIT_TERMINAL_PROMPT: '0', ...transport.env }, timeout: TIMEOUT })
        .catch((error: Error) => { throw new RpcError('git_failed', `Mirroring ${branch} into ${remote} failed: ${error.message}`) })
      return { path: remote, branch, commit, ref, name }
    },
    /** `branch` of the far checkout, fetched (forced) into `refs/superego/lanes/<that machine's daemon id>/<branch>` here. */
    async fetch(machine: string, { branch, ...at }: GitPlaces & { branch: string }, caller: Caller): Promise<GitFetched> {
      const { transport, local, remote } = await places(machine, at, caller)
      if (branch.startsWith('-') || !await git(local, ['check-ref-format', '--branch', branch]).then(() => true, () => false)) throw new RpcError('invalid', `${branch} isn't a branch name`)
      const daemon = relay().entries().find((m) => m.id === machine)?.machine?.id ?? machine
      const ref = `refs/superego/lanes/${daemon}/${branch}`
      await git(local, ['fetch', '--quiet', '--no-tags', transport.url(remote), `+refs/heads/${branch}:${ref}`], { env: { GIT_TERMINAL_PROMPT: '0', ...transport.env }, timeout: TIMEOUT })
        .catch((error: Error) => { throw new RpcError('git_failed', `Fetching ${branch} from ${remote} failed: ${error.message}`) })
      return { path: remote, ref, commit: await git(local, ['rev-parse', '--verify', `${ref}^{commit}`]) }
    },
  }
}

export type MachineGit = ReturnType<typeof machineGit>
