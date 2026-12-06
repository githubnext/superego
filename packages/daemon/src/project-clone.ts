// A project cloned onto this machine (`project.clone`, `project.cloneTarget`): another machine's project, its
// repository cloned into this machine's projects folder (the `machine.projectsDir` setting, else the folder most of its
// projects are in, else home) and joined to it, so the folder is that project here from the start. A checkout of it
// that's there already is taken as it is, not cloned again.
import { execFile } from 'node:child_process'
import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { RpcError, type ProjectClone, type ProjectCloneTarget, type ProjectRecord } from '@superego/protocol'
import { shortPath } from './host.ts'
import { checkFolder } from './project-folder.ts'
import { recordProblem, type Projects } from './projects.ts'

/** How long a clone may take before it's stopped. */
const CLONE_TIMEOUT = 10 * 60_000

/**
 * The folder most of these projects' paths are in (the first of those as many), if any: where the user keeps
 * projects on this machine. Home itself (or `/`) as a project says nothing of where the others go.
 */
export function inferProjectsDir(paths: string[], home = homedir()): string | undefined {
  const counts = new Map<string, number>()
  for (const path of paths) {
    if (path === home || path === '/') continue
    const parent = dirname(path)
    counts.set(parent, (counts.get(parent) ?? 0) + 1)
  }
  let best: string | undefined
  let most = 0
  for (const [dir, count] of counts) if (count > most) { best = dir; most = count }
  return best
}

/**
 * The folder a clone of `url` is made as: its last part without `.git`, as `git clone` names it
 * (`git@github.com:acme/widgets.git` → `widgets`); else the project's `name`, slugified.
 */
export function cloneFolderName(url: string | undefined, name: string): string {
  const last = url?.trim().replace(/[/\\]+$/, '').split(/[/:\\]/).pop()?.replace(/\.git$/i, '')
  if (last && last !== '.' && last !== '..') return last
  return name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'project'
}

/** A path as the user gives it: `~` is home, and one that isn't full is from home. */
const expand = (path: string) => {
  const home = homedir()
  const given = path.trim().replace(/^~(?=\/|$)/, home)
  return isAbsolute(given) ? resolve(given) : resolve(home, given)
}

/** Where this machine's projects go: the `machine.projectsDir` setting (`setting`), else where most are, else home. */
export function projectsDir(setting: string, paths: string[]): { dir: string; configured: boolean } {
  if (setting.trim()) return { dir: expand(setting), configured: true }
  return { dir: inferProjectsDir(paths) ?? homedir(), configured: false }
}

/** Which repository a clone is of: its normalized `remote`, its clone `url`; and the project's `id`, if it has one. */
type Of = { id?: string; remote?: string; url?: string }

/**
 * What's at `path` for a clone of `of` there: nothing (or an empty folder), which it clones into; a checkout of it
 * already, its root (in no other project); or something else, said why.
 */
async function found(projects: Projects, path: string, of: Of): Promise<{ is: 'free' } | { is: 'same-repo' } | { is: 'conflict'; why: string }> {
  const what = await stat(path).then((s) => s.isDirectory() ? 'folder' : 'file', (e: NodeJS.ErrnoException) => e.code === 'ENOENT' ? 'none' : 'unreadable')
  if (what === 'none') return { is: 'free' }
  if (what === 'file') return { is: 'conflict', why: `${shortPath(path)} is a file` }
  if (what === 'unreadable') return { is: 'conflict', why: `${shortPath(path)} can't be read` }
  if (!(await readdir(path)).length) return { is: 'free' }
  const folder = await projects.folder(path)
  const root = await realpath(path)
  const same = folder.root === root && ((of.remote && folder.remote === of.remote) || (of.url && folder.originUrl === of.url.trim()))
  if (!same) return { is: 'conflict', why: `${shortPath(path)} is there already, and isn't a checkout of it` }
  if (folder.project && of.id && folder.project !== of.id) return { is: 'conflict', why: `${shortPath(path)} is another project's already` }
  return { is: 'same-repo' }
}

/** Where a clone of a project would go here (`project.cloneTarget`), and what's there already. */
export async function cloneTarget(projects: Projects, setting: string, { name, path, ...of }: Of & { name: string; path?: string }): Promise<ProjectCloneTarget> {
  projects.ok()
  const { dir, configured } = projectsDir(setting, projects.list().flatMap((p) => p.paths))
  const dest = path?.trim() ? expand(path) : join(dir, cloneFolderName(of.url, name))
  const there = await found(projects, dest, of)
  return { path: dest, dir: path?.trim() ? dirname(dest) : dir, configured, ...(there.is === 'free' ? {} : { existing: there.is }) }
}

/** What git said when a clone failed, without its progress: its `fatal:` and `error:` lines, else all it said. */
function gitSaid(stderr: string, error: Error & { killed?: boolean }): string {
  if (error.killed) return `it took more than ${CLONE_TIMEOUT / 60_000} minutes`
  const lines = stderr.split('\n').map((l) => l.trim()).filter((l) => l && !/^Cloning into /.test(l))
  const told = lines.filter((l) => /^(fatal|error):/.test(l)).map((l) => l.replace(/^(fatal|error):\s*/, ''))
  return (told.length ? told : lines).join('; ') || error.message
}

/** `git clone` of `url` into `dest`, never asking for credentials (there's no one to type them): git's own word when it fails. */
function gitClone(url: string, dest: string): Promise<void> {
  return new Promise((done, fail) => execFile('git', ['clone', '--', url, dest], {
    timeout: CLONE_TIMEOUT, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }, (error, _out, err) => error ? fail(new Error(gitSaid(String(err), error))) : done()))
}

/**
 * Clone another machine's project here (`project.clone`): `url` into `path` (else this machine's projects folder, as
 * `cloneTarget` says), joined to `project` (its id, name, icon and settings). A checkout of it there already is
 * joined as it is (`attached`); anything else there is refused.
 */
export async function cloneProject(projects: Projects, setting: string, { project, url, path }: { project: ProjectRecord; url: string; path?: string }): Promise<ProjectClone> {
  const problem = recordProblem(project)
  if (problem) throw new RpcError('invalid', `That project isn't one: ${problem}`)
  if (!url.trim()) throw new RpcError('invalid', 'A clone needs the URL to clone it from')
  const name = project.name ?? project.id
  const target = await cloneTarget(projects, setting, { id: project.id, name, url, ...(project.remote ? { remote: project.remote } : {}), ...(path ? { path } : {}) })
  const dest = target.path
  const join = async (attached: boolean): Promise<ProjectClone> => {
    const joined = await projects.join(project, dest)
    if (!joined) throw new RpcError('failed', `${shortPath(dest)} wasn't added to ${name}`)
    return { project: joined, path: dest, attached }
  }
  if (target.existing === 'same-repo') return join(true)
  if (target.existing === 'conflict') {
    throw new RpcError('invalid', `Folder ${shortPath(dest)} already exists and isn't a checkout of ${name}`, { hint: 'Pick another folder, or move that one away.' })
  }
  const made = await stat(dest).then(() => false, () => true)
  if (made) {
    try {
      await checkFolder(dest, dest)
    } catch (e) {
      if ((e as RpcError).kind !== 'not_found') throw e
    }
    await mkdir(dirname(dest), { recursive: true })
  }
  try {
    await gitClone(url.trim(), dest)
  } catch (e) {
    // What git left of a folder it made goes (one that was there, empty, stays).
    if (made) await rm(dest, { recursive: true, force: true }).catch((error: Error) => console.error(`Projects: removing ${dest} after a failed clone: ${error.message}`))
    throw new RpcError('failed', `Couldn't clone ${url.trim()} into ${shortPath(dest)}: ${(e as Error).message}`)
  }
  return join(false)
}
