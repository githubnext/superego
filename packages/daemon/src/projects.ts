// Projects (packages/protocol/src/projects.ts): this machine's, kept in `<dataDir>/projects.json`. A project is made
// explicitly (`project.create`), or is a repository whose root holds a committed `.superego/project.json`: found where
// a thread works, or a path is added, and kept from then on. The user's own record (rename, icon, settings) wins over
// that file, which only seeds it. A thread belongs to the project with its root among its paths (see threads.ts).
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import {
  normalizeRemote, valueChecker, PROJECT_FILE, projectIconKind, RpcError, type Json, type JsonSchema, type Project, type ProjectFile, type ProjectSettingInfo,
} from '@superego/protocol'
import { git, projectRootOf as projectRoot } from './git.ts'
import { trusted } from './project-files.ts'
import { writeAtomic } from './write-atomic.ts'

/**
 * A project as this machine keeps it: what the user said of it (unset: the repo file's, else the folder's), its
 * settings (over the repo file's), and its paths here. An `icon` that's an image is a file in `<dataDir>/projects/<id>/`.
 */
type Stored = {
  id: string; name?: string; icon?: string; remote?: string; settings: Record<string, Json>
  createdAt: number; updatedAt: number; paths: string[]
}
/** `projects.json`: the projects, and the repositories whose project file the user said no to (a path removed). */
type StoreFile = { projects: Stored[]; declined?: string[] }

/** A repository's project file, read: what it says, a problem with it, or nothing there. */
type RepoFile = { file: ProjectFile } | { problem: string } | null

/** A project setting an extension declared, with its schema compiled. */
type Declared = ProjectSettingInfo & { parse(value: unknown): void }

export type ProjectPatch = { name?: string; icon?: string | null; settings?: Record<string, Json | null> }

/** Settings the core keeps a name for (the default profile, worktrees): no extension declares them. */
const CORE_SETTINGS = new Set(['profile', 'worktrees'])
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/
const newId = () => randomBytes(6).toString('hex')

/** A repository's `origin`, as projects keep it. */
const remoteOf = (root: string) => git(root, ['remote', 'get-url', 'origin']).then(normalizeRemote, () => undefined)

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The project file at a root, read; only one no one but the user could have put there (see project-files.ts). */
async function readRepoFile(root: string): Promise<RepoFile> {
  const path = join(root, PROJECT_FILE)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return null
    return { problem: `${path}: ${(error as Error).message}` }
  }
  if (!trusted(join(root, '.superego')) || !trusted(path)) return { problem: `${path} could have been written by someone else, so it's not read` }
  let data: unknown
  try { data = JSON.parse(text) } catch (error) { return { problem: `${path} isn't JSON: ${(error as Error).message}` } }
  if (!isObject(data)) return { problem: `${path} isn't an object` }
  if (typeof data.id !== 'string' || !ID.test(data.id)) return { problem: `${path}: its id must be letters, digits, - and _ (3 to 64)` }
  for (const key of ['name', 'icon'] as const) if (data[key] !== undefined && typeof data[key] !== 'string') return { problem: `${path}: its ${key} must be a string` }
  if (data.settings !== undefined && !isObject(data.settings)) return { problem: `${path}: its settings must be an object` }
  return {
    file: {
      id: data.id, ...(typeof data.name === 'string' && data.name.trim() ? { name: data.name.trim() } : {}),
      ...(typeof data.icon === 'string' && data.icon.trim() ? { icon: data.icon.trim() } : {}), ...(data.settings ? { settings: data.settings as Record<string, Json> } : {}),
    },
  }
}

/** Why a stored file won't do, if it won't. */
function storeProblem(data: unknown): string | undefined {
  if (!isObject(data) || !Array.isArray(data.projects)) return 'it has no projects list'
  for (const p of data.projects as unknown[]) {
    if (!isObject(p) || typeof p.id !== 'string' || !Array.isArray(p.paths) || !isObject(p.settings)) return `a project in it isn't one: ${JSON.stringify(p)}`
  }
  if (data.declined !== undefined && !Array.isArray(data.declined)) return 'its declined list isn\'t a list'
  return undefined
}

export class Projects {
  readonly path: string
  readonly #dataDir: string
  #records: Stored[] = []
  #declined = new Set<string>()
  /** What each root's project file said, as last read, by root: every path of a project's, and every root a thread worked in. */
  #repoFiles = new Map<string, RepoFile>()
  /** What's wrong with `projects.json`, while it is: nothing is saved over it, and every change is refused. */
  #trouble: string | undefined
  #changed = new Set<() => void>()
  #created = new Set<(project: Project) => void>()
  #settings = new Map<string, Declared>()
  #settingsChanged = new Set<() => void>()
  /** One change at a time, each saved before the next. */
  #queue: Promise<unknown> = Promise.resolve()

  private constructor(dataDir: string) {
    this.#dataDir = dataDir
    this.path = join(dataDir, 'projects.json')
  }

  /** This machine's projects, read from `<dataDir>/projects.json`, and the project files at their paths. */
  static async open(dataDir: string): Promise<Projects> {
    const projects = new Projects(dataDir)
    await projects.#load()
    await Promise.all([...new Set(projects.#records.flatMap((r) => r.paths))].map(async (root) => projects.#repoFiles.set(root, await readRepoFile(root))))
    return projects
  }

  async #load() {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.#trouble = `${this.path} can't be read: ${(error as Error).message}`
      console.error(`Projects: ${this.#trouble}`)
      return
    }
    let data: unknown
    try { data = JSON.parse(text) } catch (error) { data = error }
    const problem = data instanceof Error ? `isn't JSON: ${data.message}` : storeProblem(data)
    if (problem) {
      this.#trouble = `${this.path} ${problem.startsWith('isn') ? problem : `isn't right: ${problem}`}`
      console.error(`Projects: ${this.#trouble}`)
      return
    }
    const file = data as StoreFile
    this.#records = file.projects
    this.#declined = new Set(file.declined ?? [])
  }

  /** Refused while `projects.json` is wrong, saying so: nothing from it can be told, and nothing saved over it. */
  ok() {
    if (this.#trouble) throw new RpcError('invalid', this.#trouble, { hint: 'Fix the file (or move it away), then restart the daemon.' })
  }

  #save() {
    const file: StoreFile = { projects: this.#records, ...(this.#declined.size ? { declined: [...this.#declined].sort() } : {}) }
    return writeAtomic(this.path, JSON.stringify(file, null, 2) + '\n')
  }

  /** Run a change after those before it; tell listeners if it says something changed. */
  #change<T>(work: () => Promise<{ value: T; changed: boolean }>): Promise<T> {
    const run = this.#queue.then(async () => {
      this.ok()
      const { value, changed } = await work()
      if (changed) {
        await this.#save()
        for (const listener of this.#changed) listener()
      }
      return value
    })
    // A failed change doesn't stop the next one.
    this.#queue = run.catch(() => undefined)
    return run
  }

  /** The project file a record's project comes from: the first of its paths whose file has its id. */
  #repoOf(record: Stored): { root: string; file: ProjectFile } | undefined {
    for (const root of record.paths) {
      const read = this.#repoFiles.get(root)
      if (read && 'file' in read && read.file.id === record.id && !this.#declined.has(root)) return { root, file: read.file }
    }
    return undefined
  }

  /** A record as clients see it: the user's over the repo file's, an image icon by its full path. */
  #project(record: Stored): Project {
    const repo = this.#repoOf(record)
    const icon = record.icon !== undefined
      ? projectIconKind(record.icon) === 'image' ? join(this.#dataDir, 'projects', record.id, record.icon) : record.icon
      : repo?.file.icon !== undefined
        ? projectIconKind(repo.file.icon) === 'image' ? resolve(repo.root, '.superego', repo.file.icon) : repo.file.icon
        : undefined
    return {
      id: record.id, name: record.name ?? repo?.file.name ?? basename(record.paths[0] ?? record.id),
      ...(icon ? { icon } : {}), ...(record.remote ? { remote: record.remote } : {}),
      settings: { ...repo?.file.settings, ...record.settings },
      createdAt: record.createdAt, updatedAt: record.updatedAt, paths: [...record.paths],
      ...(repo ? { repo: repo.root } : {}),
    }
  }

  #record(id: string) {
    const record = this.#records.find((r) => r.id === id)
    if (!record) throw new RpcError('not_found', `No project ${id}`, { hint: 'See superego project list.' })
    return record
  }

  /** What's wrong with `projects.json`, while it is. */
  get trouble() { return this.#trouble }

  /** This machine's projects. */
  list(): Project[] { return this.#records.map((r) => this.#project(r)) }

  /** One, by id (`not_found` if there's none). */
  get(id: string): Project { return this.#project(this.#record(id)) }

  /** The project with `root` among its paths here, if one has: a thread's, by its root. */
  at(root: string): Project | undefined {
    const record = this.#records.find((r) => r.paths.includes(root))
    return record && this.#project(record)
  }

  /** The project a folder is in (by its root), its project file read again; refused when that file is wrong. */
  async of(dir: string): Promise<Project | undefined> {
    const root = await projectRoot(dir)
    await this.discover(root)
    const read = this.#repoFiles.get(root)
    if (read && 'problem' in read && !this.#records.some((r) => r.paths.includes(root))) throw new RpcError('invalid', read.problem)
    return this.at(root)
  }

  /**
   * Read a root's project file (again): a repository whose root holds one is a project here from now on, its path
   * added to the project of that id (made, if this machine has none), unless the user removed it (declined), or
   * another project has that path already. Each root a thread works in is looked at as it's first seen.
   */
  discover(root: string): Promise<void> {
    if (this.#trouble) return Promise.resolve()
    return this.#change(async () => {
      const read = await readRepoFile(root)
      const before = this.#repoFiles.get(root)
      this.#repoFiles.set(root, read)
      if (read && 'problem' in read && JSON.stringify(read) !== JSON.stringify(before)) console.error(`Projects: ${read.problem}`)
      let changed = false
      if (read && 'file' in read && !this.#declined.has(root)) {
        const owner = this.#records.find((r) => r.paths.includes(root))
        if (owner && owner.id !== read.file.id) {
          if (JSON.stringify(read) !== JSON.stringify(before)) console.error(`Projects: ${join(root, PROJECT_FILE)} says project ${read.file.id}, but ${root} is project ${owner.id}'s here: that one's kept`)
        } else if (!owner) {
          const record = this.#records.find((r) => r.id === read.file.id)
          if (record) record.paths.push(root)
          else {
            const now = Date.now()
            const remote = await remoteOf(root)
            this.#records.push({ id: read.file.id, ...(remote ? { remote } : {}), settings: {}, createdAt: now, updatedAt: now, paths: [root] })
          }
          changed = true
        }
      }
      // What clients see changed, though nothing kept here did (its file renamed it): told without a save.
      if (!changed && this.#records.some((r) => r.paths.includes(root)) && JSON.stringify(read) !== JSON.stringify(before)) for (const listener of this.#changed) listener()
      return { value: undefined, changed }
    })
  }

  /** Every project file again: those at the projects' paths, and at every root seen. */
  async refresh() {
    if (this.#trouble) return
    await Promise.all([...new Set([...this.#records.flatMap((r) => r.paths), ...this.#repoFiles.keys()])].map((root) => this.discover(root)))
  }

  /** Whether a root has been looked at for a project file yet. */
  seen(root: string) { return this.#repoFiles.has(root) }

  /** A folder's root, refused unless it's a folder there. */
  async #rootOf(path: string) {
    if (!isAbsolute(path)) throw new RpcError('invalid', `A project's path is a full path, not ${path}`)
    if (!(await stat(path).then((s) => s.isDirectory(), () => false))) throw new RpcError('invalid', `No folder ${path}`)
    return projectRoot(path)
  }

  /**
   * Make a project of a folder (its repository's main checkout, for one in a repository): named `name` (else its project
   * file's, else the folder's), with `icon`. A repository whose project file names a project this machine has
   * already gets the path added to it instead.
   */
  create({ path, name, icon }: { path: string; name?: string; icon?: string }): Promise<Project> {
    let made: Project | undefined
    return this.#change(async () => {
      let isNew = false
      const root = await this.#rootOf(path)
      const owner = this.#records.find((r) => r.paths.includes(root))
      if (owner) throw new RpcError('exists', `${root} is project ${this.#project(owner).name}'s already`, { hint: `Its id: ${owner.id}` })
      const read = await readRepoFile(root)
      this.#repoFiles.set(root, read)
      if (read && 'problem' in read) throw new RpcError('invalid', read.problem, { hint: `Fix ${PROJECT_FILE} there (or remove it), then try again.` })
      this.#declined.delete(root)
      const now = Date.now()
      let record = read ? this.#records.find((r) => r.id === read.file.id) : undefined
      if (record) record.paths.push(root)
      else {
        const remote = await remoteOf(root)
        record = { id: read?.file.id ?? newId(), ...(remote ? { remote } : {}), settings: {}, createdAt: now, updatedAt: now, paths: [root] }
        this.#records.push(record)
        isNew = true
      }
      const named = name?.trim()
      if (named) record.name = checkName(named)
      else if (!read && !record.name) record.name = basename(root)
      if (icon?.trim()) record.icon = await this.#icon(record.id, icon.trim())
      record.updatedAt = now
      const project = this.#project(record)
      if (isNew) made = project
      return { value: project, changed: true }
    }).then((project) => {
      if (made) for (const listener of this.#created) {
        try { listener(made) } catch (error) { console.error('Projects: a listener to a new project failed:', error) }
      }
      return project
    })
  }

  /**
   * Change a project as the user says: its `name`, `icon` (null or empty: back to its project file's, or none) and
   * `settings` (a key set to null: back to its project file's, or unset). Over its project file's, which stays as it is.
   */
  update(id: string, patch: ProjectPatch): Promise<Project> {
    return this.#change(async () => {
      const record = this.#record(id)
      if (patch.name !== undefined) record.name = checkName(patch.name.trim())
      if (patch.icon !== undefined) {
        if (patch.icon === null || !patch.icon.trim()) {
          delete record.icon
          await rm(join(this.#dataDir, 'projects', id), { recursive: true, force: true })
        } else record.icon = await this.#icon(id, patch.icon.trim())
      }
      if (patch.settings) {
        const settings = { ...record.settings }
        for (const [key, value] of Object.entries(patch.settings)) {
          if (value === null) delete settings[key]
          else settings[key] = this.#setting(key, value)
        }
        record.settings = settings
      }
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /** A setting's value, checked against its schema when an extension declared it; any JSON for one nobody did (yet). */
  #setting(key: string, value: Json): Json {
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) throw new RpcError('invalid', `A project setting's key is a word in camelCase, not ${key}`)
    const declared = this.#settings.get(key)
    declared?.parse(value)
    return value
  }

  /**
   * An icon as kept: an emoji or an icon's name as it is; an image, by its full path on this machine, copied into the
   * project's own folder (`<dataDir>/projects/<id>/icon.<ext>`), the one there before replaced.
   */
  async #icon(id: string, icon: string): Promise<string> {
    if (projectIconKind(icon) !== 'image') {
      if (icon.length > 64 || /\s/.test(icon)) throw new RpcError('invalid', `An icon is an emoji, an icon's name, or an image's path, not ${JSON.stringify(icon)}`)
      return icon
    }
    if (!isAbsolute(icon)) throw new RpcError('invalid', `An icon image by its full path, not ${icon}`)
    if (!(await stat(icon).then((s) => s.isFile(), () => false))) throw new RpcError('invalid', `No image ${icon}`)
    const dir = join(this.#dataDir, 'projects', id)
    const name = `icon${extname(icon).toLowerCase()}`
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // The one before, of another kind (icon.svg after icon.png), goes.
    for (const old of await readdir(dir)) if (old.startsWith('icon.') && old !== name) await rm(join(dir, old), { force: true })
    await copyFile(icon, join(dir, name))
    return name
  }

  /** Add a path on this machine to a project (a folder: its repository's main checkout, for one in a repository). */
  addPath(id: string, path: string): Promise<Project> {
    return this.#change(async () => {
      const record = this.#record(id)
      const root = await this.#rootOf(path)
      const owner = this.#records.find((r) => r.paths.includes(root))
      if (owner === record) return { value: this.#project(record), changed: false }
      if (owner) throw new RpcError('exists', `${root} is project ${this.#project(owner).name}'s already`)
      const read = await readRepoFile(root)
      this.#repoFiles.set(root, read)
      if (read && 'file' in read && read.file.id !== id) throw new RpcError('invalid', `${join(root, PROJECT_FILE)} says it's project ${read.file.id}, not ${id}`)
      this.#declined.delete(root)
      record.paths.push(root)
      if (!record.remote) {
        const remote = await remoteOf(root)
        if (remote) record.remote = remote
      }
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /**
   * Take a path off a project here (its last: refused, remove the project instead). A repository's whose project file
   * made it one is declined: not taken for a project again until the user adds it.
   */
  removePath(id: string, path: string): Promise<Project> {
    return this.#change(async () => {
      const record = this.#record(id)
      const root = record.paths.includes(path) ? path : await projectRoot(path)
      if (!record.paths.includes(root)) throw new RpcError('not_found', `${path} isn't one of project ${this.#project(record).name}'s paths`)
      if (record.paths.length === 1) throw new RpcError('invalid', `${root} is project ${this.#project(record).name}'s only path here`, { hint: `Remove the project: superego project rm ${id}` })
      this.#decline(root)
      record.paths = record.paths.filter((p) => p !== root)
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /** Remove a project from this machine: its record, its icon; its threads stay, outside any project. */
  remove(id: string): Promise<void> {
    return this.#change(async () => {
      const record = this.#record(id)
      for (const root of record.paths) this.#decline(root)
      this.#records = this.#records.filter((r) => r !== record)
      await rm(join(this.#dataDir, 'projects', id), { recursive: true, force: true })
      return { value: undefined, changed: true }
    })
  }

  #decline(root: string) {
    const read = this.#repoFiles.get(root)
    if (read && 'file' in read) this.#declined.add(root)
  }

  /** Hear every change to what clients see of the projects. */
  onChange(listener: () => void) { this.#changed.add(listener); return () => { this.#changed.delete(listener) } }

  /** Hear each project made on this machine (`create`; not one found by its project file). */
  onCreated(listener: (project: Project) => void) { this.#created.add(listener); return () => { this.#created.delete(listener) } }

  /** The project settings extensions declared. */
  settings(): ProjectSettingInfo[] { return [...this.#settings.values()].map(({ parse: _, ...info }) => info) }

  /** Hear the declared settings change. */
  onSettingsChange(listener: () => void) { this.#settingsChanged.add(listener); return () => { this.#settingsChanged.delete(listener) } }

  /** Declare a project setting, `extension`'s: refused when the key is the core's or another's. Undone by what it returns. */
  declareSetting(extension: string, { key, title, description, schema }: { key: string; title: string; description?: string; schema: JsonSchema }): () => void {
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) throw new Error(`Project setting ${key} must be a word in camelCase`)
    if (CORE_SETTINGS.has(key)) throw new Error(`Project setting ${key} is the core's own`)
    const taken = this.#settings.get(key)
    if (taken) throw new Error(`Project setting ${key} is ${taken.extension}'s already`)
    const parse = valueChecker(`Project setting ${key}`, schema)
    const entry: Declared = { key, title, ...(description ? { description } : {}), schema: schema as Json, extension, parse }
    this.#settings.set(key, entry)
    for (const listener of this.#settingsChanged) listener()
    return () => {
      if (this.#settings.get(key) !== entry) return
      this.#settings.delete(key)
      for (const listener of this.#settingsChanged) listener()
    }
  }
}

function checkName(name: string) {
  if (!name) throw new RpcError('invalid', 'A project needs a name')
  if (name.length > 100 || /[\n\r]/.test(name)) throw new RpcError('invalid', 'A project\'s name is a line of up to 100 characters')
  return name
}
