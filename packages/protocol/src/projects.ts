// Projects: a core noun. A project is something the user made one (New project, `superego project add`, the
// `project.create` action), or a repository whose root has a committed `.superego/project.json`. Each daemon keeps the
// projects with a path on its machine (`~/.superego/projects.json`); a thread belongs to the project whose path is its
// root (the main checkout, or the folder). Threads outside any project work as they always have.
import type { Json } from './settings.ts'
import type { JsonSchema } from '@earendil-works/pi-schema'

/**
 * A project as a daemon tells it (`project.list`, the `PROJECTS` value). `id`: random and stable, the same on every
 * machine (and, for one with a repo file, everyone) that has it. `name`: as the user named it, else the repo file's,
 * else its folder's. `icon`: an emoji, an icon's name (Phosphor's, kebab-case: `rocket-launch`), or an image, by its
 * absolute path on this machine (`projectIconKind` tells which). `remote`: its repository's `origin`, normalized
 * (`github.com/mikker/superego`). `settings`: what new threads in it start with, the core's and extensions' keys
 * (`ProjectSettingInfo`), the user's over the repo file's. `paths`: where it is on this machine: main checkouts or
 * plain folders. `repo`: the path whose `.superego/project.json` it comes from, when it does. `joined`: how this
 * machine's record came to be another machine's project: `remote`, its checkout's `origin` matched that one's (undone
 * with `project.unjoin`). Unset: made here, by its project file, or a path added to it on purpose. `machineSettings`:
 * each machine's own settings for it, by the machine's id (its daemon's, `MachineInfo.id`): a machine sets only its own
 * (`project.update`'s `here`), and every machine's travel with the project, so each knows the others'.
 * `conversations`: the project's conversation on each machine, its thread there by the machine's id: the thread a
 * project's row opens, titled with the project's name. Each machine names its own (see `MachineSettings.conversation`),
 * and every machine's travel with the project. `conversationProfile`: the profile a conversation here starts with, as
 * this machine works it out: the project's `conversationProfile` setting, else `lead` where that profile is, else the
 * project's default profile. Absent: none (plain Superego). `pins`: the panes pinned to it (`ProjectRecord.pins`).
 */
export type Project = {
  id: string
  name: string
  icon?: string
  remote?: string
  settings: Record<string, Json>
  machineSettings?: Record<string, Record<string, Json>>
  conversations?: Record<string, string>
  conversationProfile?: string
  pins?: ProjectPin[]
  createdAt: number
  updatedAt: number
  paths: string[]
  repo?: string
  joined?: 'remote'
}

/**
 * A pane pinned to a project (`project.pin`), on its Project page: opened beside its conversation as a pane of `kind`
 * with `params`, titled `title` (unset: as its kind names it). `id`: the pin's own, random. The same on every machine:
 * pins are what the user said of the project, kept in step with its name.
 */
export type ProjectPin = { id: string; kind: string; params?: Json; title?: string }

/**
 * A project as machines share it (`project.records`, `project.join`): what the user said of it, not where it is. `name`,
 * `icon`, `settings`: the user's own, over its project file's (unset: the file's). `image`: the icon's image, base64,
 * when `icon` is one (a file name in the project's own folder). `file`: its id is a repository's project file's.
 * `apart`: the projects it was kept apart from (unjoined, or made separate), never joined by remote again. The newer
 * `updatedAt` wins. `machineSettings`: each machine's own (see `Project.machineSettings`), with when it last changed:
 * the newer of each machine's is kept, whatever the record's `updatedAt`, so one machine's change never loses another's.
 * `pins`: the panes pinned to it, in their order (`ProjectPin`), the user's as its name is.
 */
export type ProjectRecord = {
  id: string
  name?: string
  icon?: string
  image?: string
  remote?: string
  settings: Record<string, Json>
  pins?: ProjectPin[]
  machineSettings?: Record<string, MachineSettings>
  apart?: string[]
  file?: true
  createdAt: number
  updatedAt: number
}

/**
 * A machine's own settings for a project, its conversation there (a thread's id: `Project.conversations`), and when
 * either last changed (`ProjectRecord.machineSettings`). The core names a machine's conversation: a top-level thread
 * there on the project's conversation profile, as it starts or runs while the machine names none that's live, or as
 * `project.update`'s `conversation` says.
 */
export type MachineSettings = { settings: Record<string, Json>; conversation?: string; updatedAt: number }

/**
 * The core project setting of the profile new threads in a project start with when they name none: a profile's name,
 * or `false` for none. Unset: the repository's own profile named `default`, else the user's.
 */
export const PROJECT_PROFILE_SETTING = 'profile'

/**
 * The core project setting of the profile a project's conversation starts with (`Project.conversationProfile`): a
 * profile's name. Unset: `lead` where that profile is, else the project's default profile.
 */
export const CONVERSATION_PROFILE_SETTING = 'conversationProfile'

/** The profile a project's conversation starts with where its setting names none and it's there. */
export const DEFAULT_CONVERSATION_PROFILE = 'lead'

/**
 * A project's committed file, `.superego/project.json` at a repository's root: it makes the repository a project
 * (its `id` the project's, on every machine), and seeds its name, icon (an image as a path from `.superego/`) and
 * settings. The user's own record wins over it.
 */
export type ProjectFile = { id: string; name?: string; icon?: string; settings?: Record<string, Json> }

/**
 * A project setting an extension declared (`superego.projectSetting`): its key, what it's called, and the JSON schema of
 * its value. `machine`: each machine has its own (`Project.machineSettings`, set with `project.update`'s `here`).
 * (API ^5.81) `profile`: a profile, by name (its schema a string), picked from those there are for the project's folder
 * on the machine, unset shown as `nullLabel` ("Not set" unless said).
 */
export type ProjectSettingInfo = { key: string; title: string; description?: string; schema: Json; extension: string; machine?: true; profile?: { nullLabel?: string } }

/**
 * A project setting as an extension declares it (`superego.projectSetting`): the JSON schema its value takes, or a
 * profile (`profile`), picked from the project's.
 */
export type ProjectSettingSpec = { key: string; title: string; description?: string; machine?: boolean } & ({ schema: JsonSchema; profile?: never } | { profile: { nullLabel?: string }; schema?: never })

/** A profile setting's schema (`ProjectSettingInfo.profile`): a profile's name. */
export const PROFILE_SETTING_SCHEMA = { type: 'string', minLength: 1 } as const

/**
 * What a folder on a machine would be as a project (`project.folder`): its root (its repository's main checkout, else
 * itself), its repository's `origin` (normalized, as `Project.remote`), and the project it's in already there, if any.
 * New project offers to add it to another machine's project with that remote rather than make a second. `originUrl`:
 * that `origin` as git has it (`git@github.com:acme/acme.git`), to clone it from elsewhere (`project.clone`'s `url`).
 */
export type ProjectFolder = { root: string; remote?: string; originUrl?: string; project?: string }

/**
 * The machine setting of the folder projects cloned there land in (`project.clone` without a `path`): a full path, or
 * one from `~`. Empty: the folder most of its projects are in, else its home folder.
 */
export const MACHINE_PROJECTS_DIR = 'machine.projectsDir'

/**
 * Where a project would be cloned on a machine (`project.cloneTarget`): `path`, the folder it would be (full, `~`
 * expanded), in `dir`. `configured`: `dir` is the machine's `machine.projectsDir`, not worked out from its projects or
 * home. `existing`: something is there already: `same-repo`, a checkout of it (`project.clone` takes it as it is),
 * else `conflict` (it refuses). Unset: nothing there, or an empty folder, which it clones into.
 */
export type ProjectCloneTarget = { path: string; dir: string; configured: boolean; existing?: 'same-repo' | 'conflict' }

/**
 * What `project.clone` did: the project here after, the folder it's at, and whether that was a checkout of it already
 * (`attached`), taken as it was, rather than cloned.
 */
export type ProjectClone = { project: Project; path: string; attached: boolean }

/** The core's live value of a machine's projects (`Project[]`), as they change. */
export const PROJECTS = 'projects'

/** The core's live value of the project settings extensions declared on a machine (`ProjectSettingInfo[]`). */
export const PROJECT_SETTINGS = 'project.settings'

/** The file a repository's root holds to be a project, from that root. */
export const PROJECT_FILE = '.superego/project.json'

const IMAGE = /\.(png|svg|jpe?g|gif|webp|ico)$/i

/** The images an icon can be, by extension, with their MIME types. */
export const ICON_IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
}

/** An image to make a project's icon of, sent whole (`project.create`, `project.update`): its file's `name` (for its kind), its bytes in base64. */
export type ProjectIconFile = { name: string; data: string }

/** A project's icon image as `project.icon` gives it: its MIME `type`, its bytes in base64. */
export type ProjectIconImage = { type: string; data: string }

/** What a project's icon is: an image (a path), an icon's name, or an emoji (anything else). */
export function projectIconKind(icon: string): 'image' | 'name' | 'emoji' {
  if (icon.includes('/') || IMAGE.test(icon)) return 'image'
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(icon)) return 'name'
  return 'emoji'
}

/**
 * A git remote's URL as projects keep it: host and path, no user, port, scheme or `.git`
 * (`git@github.com:mikker/superego.git` → `github.com/mikker/superego`). None for one on this disk.
 */
export function normalizeRemote(url: string): string | undefined {
  let rest = url.trim()
  if (!rest || rest.startsWith('/') || rest.startsWith('.') || /^file:/i.test(rest)) return undefined
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest)
  let host: string
  let path: string
  if (scheme) {
    rest = rest.slice(scheme[0].length)
    const slash = rest.indexOf('/')
    if (slash < 0) return undefined
    host = rest.slice(0, slash)
    path = rest.slice(slash + 1)
  } else {
    // scp-like: [user@]host:path
    const colon = rest.indexOf(':')
    if (colon < 0) return undefined
    host = rest.slice(0, colon)
    path = rest.slice(colon + 1)
  }
  host = host.replace(/^.*@/, '').replace(/:\d+$/, '').toLowerCase()
  path = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return host && path ? `${host}/${path}` : undefined
}
