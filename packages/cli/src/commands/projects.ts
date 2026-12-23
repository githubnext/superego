// `superego project …`: managing a machine's projects (list, add, rename, icon, path, unjoin, rm).
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { PROJECT_FILE, projectIconKind, RpcError, type Project, type ProjectRecord } from '@superegotools/protocol'
import { table, type CliRuntime, type Machine } from '../runtime.ts'

/** What a project is, in a line: its icon and name, its id, its paths here. */
const sayProject = (p: Project) => `${p.icon && projectIconKind(p.icon) !== 'image' ? `${p.icon} ` : ''}${p.name} (${p.id})`

/** The project `ref` names (id, name, or a folder in it), else the one you're in; on `where`. */
async function resolveProject(rt: CliRuntime, ref: string | undefined, where: Machine): Promise<Project> {
  const here = !where.remote
  if (!ref) {
    if (!here) throw new RpcError('usage', `Name the project (its id or name) on ${where.label}: ${rt.app.id} project list -m ${where.label}`)
    const found = await rt.runAction<Project | null>(where, 'project.get', { path: process.cwd() })
    if (!found) throw new RpcError('not_found', `${process.cwd()} isn't in a project`, { hint: `Make one: ${rt.app.id} project add` })
    return found
  }
  const list = await rt.runAction<Project[]>(where, 'project.list')
  const byId = list.find((p) => p.id === ref)
  if (byId) return byId
  const named = list.filter((p) => p.name.toLowerCase() === ref.toLowerCase())
  if (named.length === 1) return named[0]!
  if (named.length > 1) throw new RpcError('invalid', `${named.length} projects are called ${ref}: name one by its id (${named.map((p) => p.id).join(', ')})`)
  if (here && existsSync(ref)) {
    const at = await rt.runAction<Project | null>(where, 'project.get', { path: resolve(ref) })
    if (at) return at
  }
  throw new RpcError('not_found', `No project ${ref}`, { hint: `See ${rt.app.id} project list` })
}

/** One argument, or two: the project (optional) and what's said of it. */
function projectPair(rt: CliRuntime, sub: string, rest: string[], what: string): [string | undefined, string] {
  if (!rest.length || rest.length > 2) throw new RpcError('usage', `${rt.app.id} project ${sub} [project] <${what}>`)
  return rest.length === 2 ? [rest[0], rest[1]!] : [undefined, rest[0]!]
}

async function projectPathCommand(rt: CliRuntime, machine: Machine, rest: string[]) {
  const here = !machine.remote
  const folder = (dir: string) => here ? resolve(dir) : dir
  const [verb, ...args] = rest
  if (!verb || verb === 'list') {
    const p = await resolveProject(rt, args[0], machine)
    return rt.print(p.paths, () => { for (const path of p.paths) console.log(`${path}${path === p.repo ? `  (${PROJECT_FILE})` : ''}`) })
  }
  if (verb !== 'add' && verb !== 'rm') throw new RpcError('usage', `${rt.app.id} project path [add|rm] [project] <dir>`)
  if (!args.length || args.length > 2) throw new RpcError('usage', `${rt.app.id} project path ${verb} [project] <dir>`)
  const [ref, dir] = args.length === 2 ? [args[0], args[1]!] : [undefined, args[0]!]
  const path = folder(dir)
  // On another machine that hasn't the project yet: this computer's joins it there, at that path.
  if (verb === 'add' && !here) {
    const there = ref
      ? await resolveProject(rt, ref, machine).catch((error: unknown) => {
        if (error instanceof RpcError && error.kind === 'not_found') return undefined
        throw error
      })
      : undefined
    if (!there) {
      const local = await rt.resolveMachine(undefined)
      const mine = await resolveProject(rt, ref, local)
      const records = await rt.runAction<ProjectRecord[]>(local, 'project.records')
      const record = records.find((r) => r.id === mine.id)
      if (!record) throw new RpcError('not_found', `No project ${mine.id} here`)
      const now = await rt.runAction<Project>(machine, 'project.join', { project: record, path })
      return rt.print(now, () => console.log(`${now.name}'s paths on ${machine.label}: ${now.paths.join(', ')}`))
    }
  }
  const p = await resolveProject(rt, ref, machine)
  const now = await rt.runAction<Project>(machine, verb === 'add' ? 'project.addPath' : 'project.removePath', { id: p.id, path })
  return rt.print(now, () => console.log(`${now.name}'s paths${here ? '' : ` on ${machine.label}`}: ${now.paths.join(', ')}`))
}

/**
 * `project …`: this machine's projects. One is named by id, name or (on this computer) a folder in it; unnamed, the
 * one you're in.
 */
export async function projectCommand(
  rt: CliRuntime,
  sub: string | undefined,
  rest: string[],
  values: { machine?: string; name?: string; icon?: string; reset?: boolean },
) {
  const machine = await rt.resolveMachine(values.machine)
  const here = !machine.remote
  const folder = (dir: string) => here ? resolve(dir) : dir
  const done = (p: Project, said: string) => rt.print(p, () => console.log(said))

  if (!sub || sub === 'list') {
    const list = await rt.runAction<Project[]>(machine, 'project.list')
    return rt.print(list, () => {
      if (!list.length) return console.log(`No projects${here ? '' : ` on ${machine.label}`}. Make one: ${rt.app.id} project add [dir]`)
      table(list.map((p) => [p.icon && projectIconKind(p.icon) !== 'image' ? p.icon : '', p.name, p.id, p.paths.join(', '), p.remote ?? '']))
    })
  }
  if (sub === 'add') {
    if (rest.length > 1) throw new RpcError('usage', `${rt.app.id} project add [dir] [--name <name>] [--icon <icon>]`)
    const path = rest[0] ? folder(rest[0]) : here ? process.cwd() : undefined
    if (!path) throw new RpcError('usage', `Name the folder on ${machine.label}: ${rt.app.id} project add <dir> -m ${machine.label}`)
    const icon = values.icon && here && existsSync(values.icon) ? resolve(values.icon) : values.icon
    const made = await rt.runAction<Project>(machine, 'project.create', { path, ...(values.name ? { name: values.name } : {}), ...(icon ? { icon } : {}) })
    return done(made, `Made ${sayProject(made)}: ${made.paths.join(', ')}${made.repo ? ` (from its ${PROJECT_FILE})` : ''}`)
  }
  if (sub === 'rename') {
    const [ref, name] = projectPair(rt, sub, rest, 'name')
    const p = await resolveProject(rt, ref, machine)
    return done(await rt.runAction<Project>(machine, 'project.update', { id: p.id, name }), `Renamed ${p.name} to ${name}`)
  }
  if (sub === 'icon') {
    if (values.reset) {
      if (rest.length > 1) throw new RpcError('usage', `${rt.app.id} project icon [project] --reset`)
      const p = await resolveProject(rt, rest[0], machine)
      const now = await rt.runAction<Project>(machine, 'project.update', { id: p.id, icon: null })
      return done(now, now.icon ? `${now.name}'s icon is its ${PROJECT_FILE}'s again: ${now.icon}` : `${now.name} has no icon now`)
    }
    const [ref, given] = projectPair(rt, sub, rest, 'emoji | icon name | image')
    const p = await resolveProject(rt, ref, machine)
    const icon = here && projectIconKind(given) === 'image' ? resolve(given) : given
    const now = await rt.runAction<Project>(machine, 'project.update', { id: p.id, icon })
    return done(now, `${now.name}'s icon: ${now.icon}`)
  }
  if (sub === 'path') return projectPathCommand(rt, machine, rest)
  if (sub === 'unjoin') {
    if (rest.length > 1) throw new RpcError('usage', `${rt.app.id} project unjoin [project]`)
    const p = await resolveProject(rt, rest[0], machine)
    const now = await rt.runAction<Project | null>(machine, 'project.unjoin', { id: p.id })
    return rt.print(now ?? { unjoined: p.id }, () => console.log(now
      ? `${sayProject(now)} is its own again${here ? '' : ` on ${machine.label}`}, not ${p.name}`
      : `${p.paths.join(', ')}${here ? '' : ` on ${machine.label}`} left ${sayProject(p)}: in no project now, and not joined by its remote again`))
  }
  if (sub === 'rm' || sub === 'remove') {
    if (rest.length > 1) throw new RpcError('usage', `${rt.app.id} project rm [project]`)
    const p = await resolveProject(rt, rest[0], machine)
    await rt.runAction(machine, 'project.remove', { id: p.id })
    return rt.print({ removed: p.id }, () => console.log(`Removed ${sayProject(p)}${machine.remote ? ` from ${machine.label}` : ''}. Its threads stay, outside any project`))
  }
  throw new RpcError('usage', `Unknown: ${rt.app.id} project ${sub}`)
}
