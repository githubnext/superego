// Projects (packages/protocol/src/projects.ts): this machine's, kept in `<dataDir>/projects.json`. A project is made
// explicitly (`project.create`), or is a repository whose root holds a committed `.superego/project.json`: found where
// a thread works, or a path is added, and kept from then on. The user's own record (rename, icon, settings) wins over
// that file, which only seeds it. A thread belongs to the project with its root among its paths (see threads.ts).
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  CONVERSATION_PROFILE_SETTING, normalizeRemote, PROFILE_SETTING_SCHEMA, valueChecker, ICON_IMAGE_TYPES, PROJECT_FILE, PROJECT_PROFILE_SETTING, projectIconKind, RpcError, type Json, type JsonSchema, type Project, type MachineSettings, type ProjectFile, type ProjectFolder, type ProjectIconFile, type ProjectIconImage, type ProjectPin, type ProjectRecord, type ProjectSettingInfo, type ProjectSettingSpec,
} from '@superegotools/protocol'
import { git, projectRootOf as projectRoot } from './git.ts'
import { trusted } from './project-files.ts'
import { writeAtomic } from './write-atomic.ts'

/**
 * A project as this machine keeps it: what the user said of it (unset: the repo file's, else the folder's), its
 * settings (over the repo file's), and its paths here. An `icon` that's an image is a file in `<dataDir>/projects/<id>/`.
 * `joined`: it became another machine's project by its remote (`was`: the id it had here before, if it was a project
 * already), which `unjoin` undoes. `apart`: the projects it was kept apart from (unjoined, or made separate), never
 * joined by remote again. `machineSettings`: each machine's own settings and conversation, by machine id, this one's
 * among them. `pins`: the panes pinned to it, in their order.
 */
type Stored = {
  id: string; name?: string; icon?: string; remote?: string; settings: Record<string, Json>
  pins?: ProjectPin[]
  machineSettings?: Record<string, MachineSettings>
  createdAt: number; updatedAt: number; paths: string[]
  joined?: { by: 'remote'; was?: string }; apart?: string[]
}
/**
 * `projects.json`: the projects, and the folders the user said no to (a path removed, a project removed or unjoined):
 * not taken for a project again by their project file or a remote, until the user adds them.
 */
type StoreFile = { projects: Stored[]; declined?: string[] }

/** A repository's project file, read: what it says, a problem with it, or nothing there. */
type RepoFile = { file: ProjectFile } | { problem: string } | null

/** A project setting an extension declared, with its schema compiled. */
type Declared = ProjectSettingInfo & { parse(value: unknown): void }

/**
 * A change to a project: its name, icon, settings (shared by every machine), `here`, this machine's own settings, and
 * `conversation`, this machine's conversation (a thread's id; null: none).
 */
export type ProjectPatch = {
  name?: string; icon?: string | null; image?: ProjectIconFile; settings?: Record<string, Json | null>; here?: Record<string, Json | null>
  conversation?: string | null
}

/**
 * The machine setting that named a project's lead thread on each machine before the core kept its conversation
 * (`MachineSettings.conversation`): moved there as `projects.json` is read.
 */
const OLD_LEAD_THREAD = 'leadThread'

/**
 * Each machine's conversation of a stored project kept where the core keeps it (`MachineSettings.conversation`), from
 * the Lead profile's old `leadThread` machine setting, every machine's (each machine's record holds them all); the old
 * shared one, from before settings were each machine's, dropped. When they last changed is left as it was, so another
 * machine's newer word still wins. Whether anything moved.
 */
export function moveLeadThreads(record: { settings: Record<string, Json>; machineSettings?: Record<string, MachineSettings> }): boolean {
  let moved = false
  if (OLD_LEAD_THREAD in record.settings) {
    const { [OLD_LEAD_THREAD]: _, ...rest } = record.settings
    record.settings = rest
    moved = true
  }
  for (const [machine, own] of Object.entries(record.machineSettings ?? {})) {
    if (!(OLD_LEAD_THREAD in own.settings)) continue
    const { [OLD_LEAD_THREAD]: thread, ...settings } = own.settings
    const conversation = own.conversation ?? (typeof thread === 'string' && thread ? thread : undefined)
    record.machineSettings![machine] = { settings, ...(conversation ? { conversation } : {}), updatedAt: own.updatedAt }
    moved = true
  }
  return moved
}

/** Settings the core keeps a name for (the default profile, worktrees): no extension declares them. The conversation's profile is the core's too, declared by it (`Projects`) so Project settings shows it. */
const CORE_SETTINGS = new Set([PROJECT_PROFILE_SETTING, 'worktrees'])
/** The biggest icon image a project keeps (and sends to the other machines). */
const MAX_IMAGE = 1024 * 1024
/** An image's MIME type by its name's extension; refused when it isn't one an icon can be. */
function imageType(name: string): string {
  const type = ICON_IMAGE_TYPES[extname(name).slice(1).toLowerCase()]
  if (!type) throw new RpcError('invalid', `An icon image is ${Object.keys(ICON_IMAGE_TYPES).map((t) => `.${t}`).join(', ')}, not ${basename(name)}`)
  return type
}
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/
const newId = () => randomBytes(6).toString('hex')

/**
 * The file system as plain Node has it: in Electron `fs` takes an `.asar` file for a folder, and reads into it rather
 * than deleting it (a folder with Electron in its node_modules). `original-fs` is `fs` without that.
 */
const plainFs = ((process.getBuiltinModule('original-fs') ?? process.getBuiltinModule('node:fs')) as typeof import('node:fs')).promises

/** Whether `ancestor` is `target` or an ancestor folder of it (both resolved). */
function isSameOrAncestor(ancestor: string, target: string): boolean {
  const a = resolve(ancestor)
  const t = resolve(target)
  return a === t || t.startsWith(a === sep ? sep : a + sep)
}

/** Resolve symlinks when the path exists; fall back to `resolve(path)` when it doesn't. */
const real = (path: string) => realpath(path).catch(() => resolve(path))

/**
 * Each machine's own settings, `from`'s taken where they're newer than `into`'s, or as new and naming a conversation
 * `into`'s doesn't (an older daemon wrote it without, keeping when it last changed): a new object when any were, else
 * `into` itself.
 */
function mergeMachineSettings(into: Record<string, MachineSettings> | undefined, from: Record<string, MachineSettings> | undefined): Record<string, MachineSettings> | undefined {
  let merged = into
  for (const [machine, theirs] of Object.entries(from ?? {})) {
    const mine = into?.[machine]
    const newer = theirs.updatedAt > (mine?.updatedAt ?? -1)
    const named = theirs.updatedAt === mine?.updatedAt && Boolean(theirs.conversation) && !mine.conversation
    if (!newer && !named) continue
    merged = { ...merged, [machine]: { settings: { ...theirs.settings }, ...(theirs.conversation ? { conversation: theirs.conversation } : {}), updatedAt: theirs.updatedAt } }
  }
  return merged
}

/** Whether `a` has any machine's own settings newer than `b` has them (another machine's to take in). */
export function newerMachineSettings(a: ProjectRecord, b: ProjectRecord): boolean {
  return Object.entries(a.machineSettings ?? {}).some(([machine, own]) => own.updatedAt > (b.machineSettings?.[machine]?.updatedAt ?? -1))
}

/** A repository's `origin` as git has it, if it has one. */
const originOf = (root: string) => git(root, ['remote', 'get-url', 'origin']).then((url) => url || undefined, () => undefined)

/** A repository's `origin`, as projects keep it. */
const remoteOf = async (root: string) => { const url = await originOf(root); return url ? normalizeRemote(url) : undefined }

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
  /** This machine's id (its daemon's, `MachineInfo.id`): whose own settings `here` sets. */
  readonly machine: string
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
  /** Each root's remote, as last read (none: undefined). */
  #remotes = new Map<string, string | undefined>()

  /**
   * The profile a project's conversation starts with here when its setting names none (`Project.conversationProfile`):
   * given by whoever knows the profiles (profile-host.ts). Unset: the setting's, else none.
   */
  #conversationProfile: ((project: { paths: string[]; settings: Record<string, Json> }) => string | undefined) | undefined
  /** Each project's conversation profile as last worked out, by id: until anything changes (it reads the profiles on disk). */
  #resolved = new Map<string, string | undefined>()

  private constructor(dataDir: string, machine: string) {
    this.#dataDir = dataDir
    this.machine = machine
    this.path = join(dataDir, 'projects.json')
    this.declareSetting('core', {
      key: CONVERSATION_PROFILE_SETTING, title: 'Conversation profile', schema: { type: 'string', minLength: 1 },
      description: "The profile the project's conversation starts with, by name. Not set: lead, else the project's default profile.",
    })
  }

  /**
   * Say how a project's conversation profile is worked out where its setting names none (`Project.conversationProfile`):
   * the projects as clients see them are told again, as they are whenever what it reads changes (`touch`).
   */
  conversationProfileBy(resolve: (project: { paths: string[]; settings: Record<string, Json> }) => string | undefined) {
    this.#conversationProfile = resolve
    this.touch()
  }

  /**
   * Work each project's conversation profile out again, as what it reads may have changed (the profiles on disk, their
   * sources, the user's settings): listeners told only if one did. Whether one did.
   */
  recheck(): boolean {
    const resolve = this.#conversationProfile
    if (!resolve) return false
    const stale = this.#records.some((record) => {
      if (!this.#resolved.has(record.id)) return false
      const repo = this.#repoOf(record)
      return resolve({ paths: record.paths, settings: { ...repo?.file.settings, ...record.settings } }) !== this.#resolved.get(record.id)
    })
    if (stale) this.touch()
    return stale
  }

  /** Tell listeners the projects changed as clients see them, though nothing kept here did (what a conversation profile is worked out from). */
  touch() {
    this.#resolved.clear()
    for (const listener of this.#changed) listener()
  }

  /** This machine's (`machine`, its id) projects, read from `<dataDir>/projects.json`, and the project files at their paths. */
  static async open(dataDir: string, machine: string): Promise<Projects> {
    const projects = new Projects(dataDir, machine)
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
    const moved = this.#records.filter((r) => moveLeadThreads(r))
    if (moved.length) {
      console.log(`Projects: ${moved.length === 1 ? `${moved[0]!.id}'s lead threads are` : `${moved.length} projects' lead threads are`} their conversations now`)
      await this.#save()
    }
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
      this.#resolved.clear()
      const { value, changed } = await work()
      if (changed) {
        this.#resolved.clear()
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
    const settings = { ...repo?.file.settings, ...record.settings }
    const conversations = Object.fromEntries(Object.entries(record.machineSettings ?? {}).flatMap(([machine, own]) => own.conversation ? [[machine, own.conversation]] : []))
    if (!this.#resolved.has(record.id)) {
      const named = settings[CONVERSATION_PROFILE_SETTING]
      this.#resolved.set(record.id, this.#conversationProfile ? this.#conversationProfile({ paths: record.paths, settings }) : typeof named === 'string' && named ? named : undefined)
    }
    const conversationProfile = this.#resolved.get(record.id)
    return {
      id: record.id, name: record.name ?? repo?.file.name ?? basename(record.paths[0] ?? record.id),
      ...(icon ? { icon } : {}), ...(record.remote ? { remote: record.remote } : {}),
      settings,
      ...(record.machineSettings ? { machineSettings: Object.fromEntries(Object.entries(record.machineSettings).map(([machine, own]) => [machine, { ...own.settings }])) } : {}),
      ...(Object.keys(conversations).length ? { conversations } : {}), ...(conversationProfile ? { conversationProfile } : {}),
      ...(record.pins?.length ? { pins: structuredClone(record.pins) } : {}),
      createdAt: record.createdAt, updatedAt: record.updatedAt, paths: [...record.paths],
      ...(repo ? { repo: repo.root } : {}), ...(record.joined ? { joined: record.joined.by } : {}),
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
      // Its remote read again when it's next asked for: it may have changed.
      this.#remotes.delete(root)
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
      if (!changed && this.#records.some((r) => r.paths.includes(root)) && JSON.stringify(read) !== JSON.stringify(before)) this.touch()
      return { value: undefined, changed }
    })
  }

  /** Every project file again: those at the projects' paths, and at every root seen. */
  async refresh() {
    if (this.#trouble) return
    await Promise.all([...new Set([...this.#records.flatMap((r) => r.paths), ...this.#repoFiles.keys()])].map((root) => this.discover(root)))
  }

  /**
   * What keeps a thread working in `root` from its project, said for the user (a note in the thread as it starts):
   * `projects.json` can't be read (no project at all here, nor its default profile), or the root's own project file is
   * wrong (it's in no project). Nothing while all's well.
   */
  problemAt(root: string): string | undefined {
    if (this.#trouble) return `Projects can't be read here: ${this.#trouble}. This thread started outside any project, without its project's default profile. Fix the file (or move it away), then restart the daemon.`
    const read = this.#repoFiles.get(root)
    if (read && 'problem' in read && !this.#records.some((r) => r.paths.includes(root))) return `${read.problem}. This thread started outside any project, without its project's default profile.`
    return undefined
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
   * already gets the path added to it instead. `apart`: projects (another machine's, of the same remote) it's made
   * separate from, never joined to by its remote.
   */
  create({ path, name, icon, image, apart }: { path: string; name?: string; icon?: string; image?: ProjectIconFile; apart?: string[] }): Promise<Project> {
    if (icon?.trim() && image) throw new RpcError('invalid', 'An icon, or an image: not both')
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
      const had = read ? this.#records.find((r) => r.id === read.file.id) : undefined
      const remote = had ? undefined : await remoteOf(root)
      const id = had?.id ?? read?.file.id ?? newId()
      // What it's called and its icon, checked (and an image kept) before the record changes: a refusal leaves it as it was.
      const named = name?.trim() ? checkName(name.trim()) : undefined
      const kept = image ? await this.#keepImage(id, image.name, Buffer.from(image.data, 'base64')) : icon?.trim() ? await this.#icon(id, icon.trim()) : undefined
      let record = had
      if (record) record.paths.push(root)
      else {
        record = { id, ...(remote ? { remote } : {}), settings: {}, createdAt: now, updatedAt: now, paths: [root] }
        this.#records.push(record)
        isNew = true
      }
      const others = (apart ?? []).filter((other) => other !== record.id)
      if (others.length) record.apart = [...new Set([...record.apart ?? [], ...others])].sort()
      if (named) record.name = named
      else if (!read && !record.name) record.name = basename(root)
      if (kept) record.icon = kept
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
   * `here`: this machine's own settings (a key set to null: unset), which change nothing of the rest: another machine's
   * change to its name or settings meanwhile isn't overruled by this one's.
   */
  update(id: string, patch: ProjectPatch): Promise<Project> {
    if (patch.icon !== undefined && patch.image) return Promise.reject(new RpcError('invalid', 'An icon, or an image: not both'))
    return this.#change(async () => {
      const record = this.#record(id)
      if (patch.here || patch.conversation !== undefined) {
        const was = record.machineSettings?.[this.machine]
        const own = { ...was?.settings }
        for (const [key, value] of Object.entries(patch.here ?? {})) {
          if (value === null) delete own[key]
          else own[key] = this.#setting(key, value, 'here')
        }
        if (patch.conversation !== undefined && patch.conversation !== null && !patch.conversation.trim()) throw new RpcError('invalid', "A project's conversation is a thread's id, or null for none")
        const conversation = patch.conversation === undefined ? was?.conversation : patch.conversation?.trim() || undefined
        record.machineSettings = { ...record.machineSettings, [this.machine]: { settings: own, ...(conversation ? { conversation } : {}), updatedAt: Date.now() } }
      }
      const shared = patch.name !== undefined || patch.image !== undefined || patch.icon !== undefined || patch.settings !== undefined
      if (!shared) return { value: this.#project(record), changed: Boolean(patch.here || patch.conversation !== undefined) }
      if (patch.name !== undefined) record.name = checkName(patch.name.trim())
      if (patch.image) record.icon = await this.#keepImage(id, patch.image.name, Buffer.from(patch.image.data, 'base64'))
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
          else settings[key] = this.#setting(key, value, 'shared')
        }
        record.settings = settings
      }
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /**
   * Name `thread` this machine's conversation of project `id`, unless it names one already that's still live here
   * (`live`: not archived, nor gone). Whether it did. Nothing for a project this machine doesn't have.
   */
  claimConversation(id: string, thread: string, live: (thread: string) => Promise<boolean>): Promise<boolean> {
    return this.#change(async () => {
      const record = this.#records.find((r) => r.id === id)
      const was = record?.machineSettings?.[this.machine]
      if (!record || was?.conversation === thread || (was?.conversation && await live(was.conversation))) return { value: false, changed: false }
      record.machineSettings = { ...record.machineSettings, [this.machine]: { settings: { ...was?.settings }, conversation: thread, updatedAt: Date.now() } }
      return { value: true, changed: true }
    })
  }

  /**
   * Pin a pane to a project (`project.pin`): last of its pins, the same on every machine. One of the same kind and
   * params pinned already stays where it is, retitled if `title` says so. The project after.
   */
  pin(id: string, pane: { kind: string; params?: Json; title?: string }): Promise<Project> {
    const title = pane.title?.trim()
    const problem = pinProblem({ id: 'new', ...pane, ...(title ? { title } : {}) })
    if (problem) return Promise.reject(new RpcError('invalid', problem))
    return this.#change(async () => {
      const record = this.#record(id)
      const pins = [...record.pins ?? []]
      const at = pins.findIndex((p) => samePane(p, pane))
      if (at >= 0) {
        if (!title || pins[at]!.title === title) return { value: this.#project(record), changed: false }
        pins[at] = { ...pins[at]!, title }
      } else {
        if (pins.length >= MAX_PINS) throw new RpcError('invalid', `A project has up to ${MAX_PINS} pins`)
        pins.push({ id: newId(), kind: pane.kind, ...(pane.params !== undefined ? { params: structuredClone(pane.params) } : {}), ...(title ? { title } : {}) })
      }
      record.pins = pins
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /** Take a pin off a project (`project.unpin`), by its id. The project after; `not_found` for a pin it hasn't. */
  unpin(id: string, pin: string): Promise<Project> {
    return this.#change(async () => {
      const record = this.#record(id)
      if (!record.pins?.some((p) => p.id === pin)) throw new RpcError('not_found', `Project ${id} has no pin ${pin}`)
      const pins = record.pins.filter((p) => p.id !== pin)
      if (pins.length) record.pins = pins; else delete record.pins
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /** Move a pin to `to` among a project's pins (`project.movePin`; past the end: last). The project after. */
  movePin(id: string, pin: string, to: number): Promise<Project> {
    return this.#change(async () => {
      const record = this.#record(id)
      const pins = [...record.pins ?? []]
      const from = pins.findIndex((p) => p.id === pin)
      if (from < 0) throw new RpcError('not_found', `Project ${id} has no pin ${pin}`)
      const at = Math.max(0, Math.min(Math.trunc(to), pins.length - 1))
      if (at === from) return { value: this.#project(record), changed: false }
      pins.splice(at, 0, ...pins.splice(from, 1))
      record.pins = pins
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
  }

  /**
   * A setting's value, checked against its schema when an extension declared it; any JSON for one nobody did (yet).
   * One declared each machine's own is set `here` only; one shared (the core's, or declared so) is set shared only.
   */
  #setting(key: string, value: Json, where: 'shared' | 'here'): Json {
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) throw new RpcError('invalid', `A project setting's key is a word in camelCase, not ${key}`)
    if (key === PROJECT_PROFILE_SETTING && value !== false && (typeof value !== 'string' || !value.trim())) {
      throw new RpcError('invalid', "A project's profile setting is a profile's name, or false for none")
    }
    const declared = this.#settings.get(key)
    if (where === 'here' && (CORE_SETTINGS.has(key) || (declared && !declared.machine))) throw new RpcError('invalid', `Project setting ${key} is the same on every machine: set it in settings, not here`)
    if (where === 'shared' && declared?.machine) throw new RpcError('invalid', `Project setting ${key} is each machine's own: set it here, not in settings`)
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
      // An image it had goes with it.
      await rm(join(this.#dataDir, 'projects', id), { recursive: true, force: true })
      return icon
    }
    if (!isAbsolute(icon)) throw new RpcError('invalid', `An icon image by its full path, not ${icon}`)
    imageType(icon)
    const size = await stat(icon).then((s) => s.isFile() ? s.size : undefined, () => undefined)
    if (size === undefined) throw new RpcError('invalid', `No image ${icon}`)
    if (size > MAX_IMAGE) throw new RpcError('invalid', `An icon image is up to 1 MB; ${icon} is ${Math.ceil(size / 1024)} KB`)
    return this.#keepImage(id, icon, await readFile(icon))
  }

  /** An image's bytes kept as a project's icon (`<dataDir>/projects/<id>/icon.<ext>`, `name`'s extension), the one before replaced. */
  async #keepImage(id: string, name: string, bytes: Buffer): Promise<string> {
    imageType(name)
    if (!bytes.length) throw new RpcError('invalid', `${basename(name)} is empty`)
    if (bytes.length > MAX_IMAGE) throw new RpcError('invalid', `An icon image is up to 1 MB; ${basename(name)} is ${Math.ceil(bytes.length / 1024)} KB`)
    const dir = join(this.#dataDir, 'projects', id)
    const kept = `icon${extname(name).toLowerCase().replace('.jpeg', '.jpg')}`
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // The one before, of another kind (icon.svg after icon.png), goes.
    for (const old of await readdir(dir)) if (old.startsWith('icon.') && old !== kept) await rm(join(dir, old), { force: true })
    await writeFile(join(dir, kept), bytes)
    return kept
  }

  /**
   * A project's icon image, for a window to draw (it can't read this machine's files): the user's, kept in the
   * project's own folder, else its project file's, which must be in the repository's `.superego/`. Up to 1 MB.
   */
  async iconImage(id: string): Promise<ProjectIconImage> {
    this.ok()
    const record = this.#record(id)
    let path: string
    if (record.icon !== undefined) {
      if (projectIconKind(record.icon) !== 'image') throw new RpcError('not_found', `Project ${id}'s icon isn't an image`)
      path = join(this.#dataDir, 'projects', record.id, record.icon)
    } else {
      const repo = this.#repoOf(record)
      if (!repo?.file.icon || projectIconKind(repo.file.icon) !== 'image') throw new RpcError('not_found', `Project ${id}'s icon isn't an image`)
      const own = join(repo.root, '.superego')
      path = resolve(own, repo.file.icon)
      if (!path.startsWith(own + sep)) throw new RpcError('invalid', `${join(repo.root, PROJECT_FILE)}: its icon is outside .superego/ (${repo.file.icon})`)
    }
    const type = imageType(path)
    const size = await stat(path).then((s) => s.isFile() ? s.size : undefined, () => undefined)
    if (size === undefined) throw new RpcError('not_found', `No image ${path}`)
    if (size > MAX_IMAGE) throw new RpcError('invalid', `An icon image is up to 1 MB; ${path} is ${Math.ceil(size / 1024)} KB`)
    return { type, data: (await readFile(path)).toString('base64') }
  }

  /** What a folder here would be as a project (`project.folder`): its root, its remote, and the project it's in already. */
  async folder(path: string): Promise<ProjectFolder> {
    this.ok()
    const root = await this.#rootOf(path)
    const originUrl = await originOf(root)
    const remote = originUrl ? normalizeRemote(originUrl) : undefined
    const owner = this.#records.find((r) => r.paths.includes(root))
    return { root, ...(remote ? { remote } : {}), ...(originUrl ? { originUrl } : {}), ...(owner ? { project: owner.id } : {}) }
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

  /**
   * Remove a project from this machine: its record, its icon; its threads stay, outside any project. With
   * `deleteFolders`, permanently delete its folder(s) on disk first (after checking none is `/`, home, an ancestor of
   * home or `dataDir`, owned by another project, or has a working thread); a failure leaves the project in place.
   */
  remove(id: string, options?: { deleteFolders?: boolean; workingRoots?: () => Iterable<string> }): Promise<void> {
    return this.#change(async () => {
      const record = this.#record(id)
      if (options?.deleteFolders) {
        const home = await real(homedir())
        const data = await real(this.#dataDir)
        const working = new Set<string>()
        for (const root of options.workingRoots?.() ?? []) working.add(await real(root))
        const targets: string[] = []
        for (const root of record.paths) {
          const resolved = await real(root)
          if (resolved === sep) throw new RpcError('invalid', `Refusing to delete ${root}`)
          if (isSameOrAncestor(resolved, home)) throw new RpcError('invalid', `Refusing to delete ${root} (it's your home folder or above it)`)
          if (isSameOrAncestor(resolved, data)) throw new RpcError('invalid', `Refusing to delete ${root} (it contains Superego's data folder)`)
          const other = this.#records.find((r) => r !== record && r.paths.includes(root))
          if (other) throw new RpcError('invalid', `Refusing to delete ${root}: project ${this.#project(other).name} also uses it`)
          if ([...working].some((w) => isSameOrAncestor(resolved, w))) throw new RpcError('busy', `Can't delete ${root}: a thread is working in it`, { hint: 'Stop the thread first, then try again.' })
          targets.push(root)
        }
        for (const root of targets) {
          try {
            await plainFs.rm(root, { recursive: true, force: true })
          } catch (error) {
            throw new RpcError('invalid', `Couldn't delete ${root}: ${(error as Error).message}`)
          }
        }
      }
      for (const root of record.paths) this.#decline(root)
      this.#records = this.#records.filter((r) => r !== record)
      await rm(join(this.#dataDir, 'projects', id), { recursive: true, force: true })
      return { value: undefined, changed: true }
    })
  }

  /** A folder the user took off a project: not made one again by its project file or a remote, until they add it. */
  #decline(root: string) { this.#declined.add(root) }

  /** A root's remote, read once. */
  async #remoteFor(root: string) {
    if (!this.#remotes.has(root)) this.#remotes.set(root, await remoteOf(root))
    return this.#remotes.get(root)
  }

  /** A project as machines share it (see `ProjectRecord`): an image icon's bytes with it. */
  async #shared(record: Stored): Promise<ProjectRecord> {
    const image = record.icon && projectIconKind(record.icon) === 'image'
      ? await readFile(join(this.#dataDir, 'projects', record.id, record.icon)).then((b) => b.toString('base64'), (error: Error) => {
        console.error(`Projects: reading ${record.id}'s icon: ${error.message}`)
        return undefined
      })
      : undefined
    return {
      id: record.id, ...(record.name !== undefined ? { name: record.name } : {}), ...(record.icon ? { icon: record.icon } : {}), ...(image ? { image } : {}),
      ...(record.remote ? { remote: record.remote } : {}), settings: { ...record.settings }, ...(record.apart?.length ? { apart: [...record.apart] } : {}),
      ...(record.pins?.length ? { pins: structuredClone(record.pins) } : {}),
      ...(record.machineSettings ? { machineSettings: structuredClone(record.machineSettings) } : {}),
      ...(this.#repoOf(record) ? { file: true as const } : {}), createdAt: record.createdAt, updatedAt: record.updatedAt,
    }
  }

  /** Every project here as machines share them (`project.records`). */
  async records(): Promise<ProjectRecord[]> {
    this.ok()
    return Promise.all(this.#records.map((r) => this.#shared(r)))
  }

  /**
   * Take what another machine says of a project this one has (same id), however it's taken in: the projects it was
   * kept apart from, each machine's own settings where they're newer (only that machine changes its own), and its
   * remote if this one has none. Then what the user said of it (`#adoptNewer`), if that's newer. Whether anything changed.
   */
  async #adopt(record: Stored, from: ProjectRecord): Promise<boolean> {
    // What a machine not upgraded yet still says of lead threads: moved to their conversations first, as on load, so
    // its word is weighed as the conversation it is.
    const theirs = structuredClone(from)
    moveLeadThreads(theirs)
    const merged = this.#merge(record, theirs)
    const adopted = await this.#adoptNewer(record, theirs)
    return moveLeadThreads(record) || adopted || merged
  }

  /** What's taken from another machine's record whichever is newer (see `#adopt`). Whether anything changed. */
  #merge(record: Stored, from: ProjectRecord): boolean {
    const apart = [...new Set([...record.apart ?? [], ...from.apart ?? []])].sort()
    let changed = apart.length !== (record.apart?.length ?? 0)
    if (apart.length) record.apart = apart
    const machineSettings = mergeMachineSettings(record.machineSettings, from.machineSettings)
    if (machineSettings !== record.machineSettings) { record.machineSettings = machineSettings; changed = true }
    if (!record.remote && from.remote) { record.remote = from.remote; changed = true }
    return changed
  }

  /**
   * What the user said of a project on another machine (its name, icon with the image written into the project's own
   * folder, and shared settings), if it's newer than what's here. Whether it was.
   */
  async #adoptNewer(record: Stored, from: ProjectRecord): Promise<boolean> {
    if (from.updatedAt <= record.updatedAt) return false
    if (from.name !== undefined) record.name = from.name; else delete record.name
    const dir = join(this.#dataDir, 'projects', record.id)
    if (from.icon && projectIconKind(from.icon) === 'image') {
      // An image that didn't come (unreadable there) leaves this one's as it is.
      if (from.image) {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        for (const old of await readdir(dir)) if (old.startsWith('icon.') && old !== from.icon) await rm(join(dir, old), { force: true })
        await writeFile(join(dir, from.icon), Buffer.from(from.image, 'base64'))
        record.icon = from.icon
      }
    } else {
      // The image goes before the record says so: what reads the record meanwhile never sees the new icon beside the old file.
      await rm(dir, { recursive: true, force: true })
      if (from.icon) record.icon = from.icon; else delete record.icon
    }
    record.settings = { ...from.settings }
    if (from.pins?.length) record.pins = structuredClone(from.pins); else delete record.pins
    record.updatedAt = from.updatedAt
    return true
  }

  /** Give a project here another id (another machine's for it): its icon's folder moves with it. */
  async #rekey(record: Stored, id: string) {
    const from = join(this.#dataDir, 'projects', record.id)
    const to = join(this.#dataDir, 'projects', id)
    await rm(to, { recursive: true, force: true })
    await rename(from, to).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
    record.id = id
  }

  /**
   * Take another machine's project in (`project.join`), as `record` says it. One this machine has (same id): the newer
   * of the two kept. With `path`: that folder added to it here (the project made here, if this machine has none), as
   * the user asked. Else by its remote, exactly (a fork, another owner's, is another remote): a project here with that
   * remote takes its id, unless its own project file gave it one, or it was made first (a project file's id beats
   * either), or the two were unjoined; else the folders threads worked in here with that remote, in no project and
   * not taken off one, become its paths here. The project here after, if there is one.
   */
  join(from: ProjectRecord, path?: string): Promise<Project | undefined> {
    const problem = recordProblem(from)
    if (problem) return Promise.reject(new RpcError('invalid', `That project isn't one: ${problem}`))
    return this.#change(async (): Promise<{ value: Project | undefined; changed: boolean }> => {
      let mine = this.#records.find((r) => r.id === from.id)
      if (path) {
        const root = await this.#rootOf(path)
        const owner = this.#records.find((r) => r.paths.includes(root))
        if (owner && owner !== mine) throw new RpcError('exists', `${root} is project ${this.#project(owner).name}'s already`)
        const read = await readRepoFile(root)
        this.#repoFiles.set(root, read)
        if (read && 'file' in read && read.file.id !== from.id) throw new RpcError('invalid', `${join(root, PROJECT_FILE)} says it's project ${read.file.id}, not ${from.id}`)
        this.#declined.delete(root)
        if (!mine) {
          mine = { id: from.id, settings: {}, createdAt: from.createdAt, updatedAt: 0, paths: [] }
          this.#records.push(mine)
        }
        if (!owner) mine.paths.push(root)
        await this.#adopt(mine, from)
        return { value: this.#project(mine), changed: true }
      }
      if (mine) {
        const changed = await this.#adopt(mine, from)
        return { value: this.#project(mine), changed }
      }
      if (!from.remote) return { value: undefined, changed: false }
      const apart = (r: Stored) => Boolean(r.apart?.includes(from.id) || from.apart?.includes(r.id))
      const first = (a: { createdAt: number; id: string }, b: { createdAt: number; id: string }) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id)
      const other = this.#records.find((r) => r.remote === from.remote && !this.#repoOf(r) && !apart(r) && (from.file || first(from, r)))
      if (other) {
        const was = other.id
        await this.#rekey(other, from.id)
        other.joined = { by: 'remote', was }
        // Each machine's own settings and what it's apart from, whichever is newer; what the user said of it there and here: the newer.
        await this.#adopt(other, from)
        other.createdAt = Math.min(other.createdAt, from.createdAt)
        return { value: this.#project(other), changed: true }
      }
      const roots: string[] = []
      for (const [root, read] of this.#repoFiles) {
        if (this.#declined.has(root) || this.#records.some((r) => r.paths.includes(root))) continue
        if (read && 'file' in read && read.file.id !== from.id) continue
        if (await this.#remoteFor(root) === from.remote) roots.push(root)
      }
      if (!roots.length) return { value: undefined, changed: false }
      const made: Stored = { id: from.id, remote: from.remote, settings: {}, createdAt: from.createdAt, updatedAt: 0, paths: roots, joined: { by: 'remote' } }
      await this.#adopt(made, from)
      this.#records.push(made)
      return { value: this.#project(made), changed: true }
    })
  }

  /**
   * Undo a join by remote (`project.unjoin`): a project here before goes back to its own id, apart from the one it
   * joined from then on; folders that joined it go back to being in no project, not joined by their remote again
   * (until the user adds them).
   */
  unjoin(id: string): Promise<Project | undefined> {
    return this.#change(async () => {
      const record = this.#record(id)
      if (!record.joined) throw new RpcError('invalid', `Project ${this.#project(record).name} wasn't joined by its remote here`, { hint: 'Take its path off instead: superego project path rm' })
      if (!record.joined.was) {
        for (const root of record.paths) this.#decline(root)
        this.#records = this.#records.filter((r) => r !== record)
        await rm(join(this.#dataDir, 'projects', id), { recursive: true, force: true })
        return { value: undefined, changed: true }
      }
      await this.#rekey(record, record.joined.was)
      delete record.joined
      // The other machines' own settings were for the project it leaves.
      const own = record.machineSettings?.[this.machine]
      if (own) record.machineSettings = { [this.machine]: own }
      else delete record.machineSettings
      record.apart = [...new Set([...record.apart ?? [], id])].sort()
      record.updatedAt = Date.now()
      return { value: this.#project(record), changed: true }
    })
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
  declareSetting(extension: string, setting: ProjectSettingSpec): () => void {
    const { key, title, description, machine } = setting
    const profile = 'profile' in setting ? setting.profile : undefined
    const schema: JsonSchema = profile ? PROFILE_SETTING_SCHEMA : (setting as { schema: JsonSchema }).schema
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) throw new Error(`Project setting ${key} must be a word in camelCase`)
    // Declared again by its own extension: replaced (its choices as they change).
    const taken = this.#settings.get(key)
    if (CORE_SETTINGS.has(key) || (taken?.extension === 'core' && extension !== 'core')) throw new Error(`Project setting ${key} is the core's own`)
    if (taken && taken.extension !== extension) throw new Error(`Project setting ${key} is ${taken.extension}'s already`)
    const parse = valueChecker(`Project setting ${key}`, schema)
    const entry: Declared = {
      key, title, ...(description ? { description } : {}), schema: schema as Json, extension, ...(machine ? { machine: true as const } : {}),
      ...(profile ? { profile: profile.nullLabel ? { nullLabel: profile.nullLabel } : {} } : {}), parse,
    }
    this.#settings.set(key, entry)
    for (const listener of this.#settingsChanged) listener()
    return () => {
      if (this.#settings.get(key) !== entry) return
      this.#settings.delete(key)
      for (const listener of this.#settingsChanged) listener()
    }
  }
}

/** Why another machine's word for a project won't do, if it won't. */
export function recordProblem(r: ProjectRecord): string | undefined {
  if (!isObject(r) || typeof r.id !== 'string' || !ID.test(r.id)) return 'its id must be letters, digits, - and _ (3 to 64)'
  if (!isObject(r.settings)) return 'its settings must be an object'
  if (typeof r.createdAt !== 'number' || typeof r.updatedAt !== 'number') return 'it needs createdAt and updatedAt'
  if (r.name !== undefined && (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 100)) return 'its name must be a line of up to 100 characters'
  if (r.icon !== undefined) {
    if (typeof r.icon !== 'string') return 'its icon must be a string'
    if (projectIconKind(r.icon) === 'image' ? !/^icon\.[a-z]+$/.test(r.icon) : r.icon.length > 64 || /\s/.test(r.icon)) return `its icon ${JSON.stringify(r.icon)} isn't one`
  }
  if (r.image !== undefined && (typeof r.image !== 'string' || r.image.length > MAX_IMAGE * 4 / 3 + 4)) return 'its image must be base64, up to 1 MB'
  if (r.apart !== undefined && (!Array.isArray(r.apart) || r.apart.some((a) => typeof a !== 'string'))) return 'its apart must be a list of ids'
  if (r.pins !== undefined) {
    if (!Array.isArray(r.pins) || r.pins.length > MAX_PINS) return `its pins must be a list of up to ${MAX_PINS}`
    for (const pin of r.pins as unknown[]) { const problem = pinProblem(pin); if (problem) return problem }
  }
  if (r.machineSettings !== undefined) {
    if (!isObject(r.machineSettings)) return 'its machineSettings must be an object'
    for (const own of Object.values(r.machineSettings)) {
      if (!isObject(own) || !isObject(own.settings) || typeof own.updatedAt !== 'number') return "each of its machineSettings needs settings and updatedAt"
      if (own.conversation !== undefined && (typeof own.conversation !== 'string' || !own.conversation)) return "a machine's conversation must be a thread's id"
    }
  }
  return undefined
}

/** How many panes a project may have pinned. */
const MAX_PINS = 50

/** Why a pin isn't one, if it isn't: an id, a pane's kind, a title of a line, params of JSON. */
function pinProblem(pin: unknown): string | undefined {
  if (!isObject(pin) || typeof pin.id !== 'string' || !pin.id || typeof pin.kind !== 'string' || !pin.kind) return `a pin in it isn't one: ${JSON.stringify(pin)}`
  if (pin.title !== undefined && (typeof pin.title !== 'string' || pin.title.length > 200 || /[\n\r]/.test(pin.title))) return "a pin's title must be a line of up to 200 characters"
  return undefined
}

/** Whether two pins show the same thing: the same kind, with the same params. */
const samePane = (a: { kind: string; params?: Json }, b: { kind: string; params?: Json }) => a.kind === b.kind && JSON.stringify(a.params ?? null) === JSON.stringify(b.params ?? null)

function checkName(name: string) {
  if (!name) throw new RpcError('invalid', 'A project needs a name')
  if (name.length > 100 || /[\n\r]/.test(name)) throw new RpcError('invalid', 'A project\'s name is a line of up to 100 characters')
  return name
}
