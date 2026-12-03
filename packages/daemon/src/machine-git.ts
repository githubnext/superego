// git between machines, for an extension (`superego.machines.git`): a project's checkout here and its checkout on a
// machine this daemon reaches, over that machine's own ssh (its link's login). Two things only, each scoped to what a
// lead's lanes there need: `mirror` copies this machine's main branch (committed, unpushed) into the far checkout as a
// remote-tracking ref (`refs/remotes/<this machine>/main`), so work there can start from it and rebase onto it; `fetch`
// brings a branch from there into `refs/superego/lanes/<that machine>/<branch>` here, to land. Neither moves a branch
// anyone has checked out, nor pushes anywhere but that one machine. The far folder is always one that machine says is
// the project's (`project.get` there), never a path an extension names on its own.
//
// The mirror is named for this machine (its name, Settings → This machine, else its hostname: `refLabel`). Renamed, the
// next mirror into a checkout moves it: the ref under the name it last had there is deleted as the new one is written
// (`<dataDir>/mirrors.json` keeps which that was, for each machine and project; with none kept, the hostname's, which
// mirrors were named before machines had names).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { RpcError, type Caller, type Project } from '@superego/protocol'
import { git } from './git.ts'
import type { Relay } from './relay.ts'
import { writeAtomic } from './write-atomic.ts'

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

/**
 * A machine's name as a ref's: lowercased, what a ref can't hold made a dash (`Mikkel's Mac` → `mikkel-s-mac`); a
 * hostname by its first label (`Mikkels-MBP.local` → `mikkels-mbp`).
 */
export const refLabel = (name: string) =>
  name.trim().split('.')[0]!.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'machine'

/** Which name a project's mirror on a machine was last written under, by `<machine's daemon id>:<project>`. */
type Mirrored = Record<string, string>

export function machineGit({ relay, projects, self, dataDir }: {
  relay: () => Relay
  projects: { get(id: string): Project }
  /** This machine: its name (`name()`, read as each mirror goes) names the mirror's ref there; its hostname named it before. */
  self: { hostname: string; name(): string }
  /** Where `mirrors.json` is kept. */
  dataDir: string
}) {
  const file = join(dataDir, 'mirrors.json')
  let kept: Promise<Mirrored> | undefined
  const mirrors = () => kept ??= readFile(file, 'utf8').then((text) => {
    const data = JSON.parse(text) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('it holds no names by machine and project')
    return data as Mirrored
  }).catch((error: NodeJS.ErrnoException) => {
    // None yet; or one that won't read, written over as the next mirror goes: mirrors named as if none were kept.
    if (error.code !== 'ENOENT') console.error(`${file} can't be read, so mirrors renamed since aren't moved:`, error)
    return {} as Mirrored
  })
  /** One write at a time, in the order they came. */
  let writing = Promise.resolve()
  const remember = (key: string, name: string) => {
    writing = writing.then(async () => {
      const all = await mirrors()
      if (all[key] === name) return
      all[key] = name
      await writeAtomic(file, `${JSON.stringify(all, null, 2)}\n`)
    }).catch((error: unknown) => {
      // Not kept: the next mirror deletes a ref that may be gone already (harmless), or leaves a renamed one behind.
      console.error(`Keeping which name ${key}'s mirror has in ${file} failed:`, error)
    })
    return writing
  }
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
      const label = refLabel(self.name())
      const name = `${label}/main`
      const ref = `refs/remotes/${name}`
      const daemon = relay().entries().find((m) => m.id === machine)?.machine?.id ?? machine
      const key = `${daemon}:${at.project}`
      // Under another name before (renamed since, or the hostname's): that ref goes as this one is written.
      const before = (await mirrors())[key] ?? refLabel(self.hostname)
      const moved = before !== label ? [`:refs/remotes/${before}/main`] : []
      await git(local, ['push', '--quiet', '--no-verify', transport.url(remote), `+refs/heads/${branch}:${ref}`, ...moved], { env: { GIT_TERMINAL_PROMPT: '0', ...transport.env }, timeout: TIMEOUT })
        .catch((error: Error) => { throw new RpcError('git_failed', `Mirroring ${branch} into ${remote} failed: ${error.message}`) })
      await remember(key, label)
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
