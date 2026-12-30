// The extensions known here, as the extension host keeps them (`ExtensionRecord`): a daemon half's, or a window's
// declaration; and what each says of itself (`aboutOf`).
import { PANE_READ, type ExtensionAbout, type ExtensionGroup, type ExtensionReads, type JsonSchema, type PaneActAbout, type PaneKindAbout } from '@superegotools/protocol'

/** The groups an extension can be listed under (`ExtensionAbout.group`). */
const GROUPS = new Set<string>(['beside', 'agent', 'thread', 'around'] satisfies ExtensionGroup[])

/** A pane kind's description as given (anyone's JSON): words, or a `PaneKindAbout` with only its own fields, each of its type. */
function paneAboutOf(about: unknown): string | PaneKindAbout | undefined {
  if (typeof about === 'string') return about || undefined
  if (!about || typeof about !== 'object' || Array.isArray(about)) return undefined
  const { about: words, shares, private: own, key, read, acts, instead, resume, quiet } = about as Record<string, unknown>
  if (typeof words !== 'string' || !words) return undefined
  const names = (list: unknown) => Array.isArray(list) ? list.filter((key): key is string => typeof key === 'string' && /^[A-Za-z][\w-]*$/.test(key)) : []
  const keys = names(shares)
  const named = names(key)
  // Its acts: each by a plain name, with words and (an object) a schema for its args; never `read`, which is reading.
  const offered = acts && typeof acts === 'object' && !Array.isArray(acts)
    ? Object.entries(acts as Record<string, unknown>).flatMap(([name, act]): [string, PaneActAbout][] => {
      if (name === PANE_READ || !/^[A-Za-z][\w-]*$/.test(name) || !act || typeof act !== 'object' || Array.isArray(act)) return []
      const { about: does, params } = act as Record<string, unknown>
      if (typeof does !== 'string' || !does) return []
      return [[name, { about: does, ...(params && typeof params === 'object' && !Array.isArray(params) ? { params: params as JsonSchema } : {}) }]]
    })
    : []
  // Where an open one comes back to: words, and the params a checkpoint replaces.
  const { about: back, replaces } = resume && typeof resume === 'object' && !Array.isArray(resume) ? resume as Record<string, unknown> : {}
  const resumed = typeof back === 'string' && back ? { about: back, ...(names(replaces).length ? { replaces: names(replaces) } : {}) } : undefined
  return {
    about: words, ...(keys.length ? { shares: keys } : {}), ...(own === true ? { private: true } : {}),
    ...(Array.isArray(key) ? { key: named } : {}), ...(typeof read === 'string' && read ? { read } : {}), ...(offered.length ? { acts: Object.fromEntries(offered) } : {}),
    ...(typeof instead === 'string' && instead ? { instead } : {}),
    ...(resumed ? { resume: resumed } : {}), ...(quiet === true ? { quiet: true } : {}),
  }
}

/** What an extension says of itself, and only that: the fields `ExtensionAbout` has, each of its type (a window's declaration is anyone's JSON). */
export function aboutOf(about: ExtensionAbout): ExtensionAbout {
  const { name, title, description, required, group, core, experimental, load, version, api, panes, secrets } = about
  const kinds = panes && typeof panes === 'object' && !Array.isArray(panes)
    ? Object.entries(panes).flatMap(([kind, about]) => { const said = paneAboutOf(about); return said ? [[kind, said] as const] : [] })
    : []
  const files = Array.isArray(secrets) ? secrets.filter((file) => typeof file === 'string' && file && !/[\\/]/.test(file)) : []
  return {
    name, ...(typeof title === 'string' && title ? { title } : {}), ...(typeof description === 'string' && description ? { description } : {}), ...(required === true ? { required } : {}),
    ...(typeof group === 'string' && GROUPS.has(group) ? { group } : {}), ...(core === true ? { core } : {}), ...(experimental === true || experimental === 'off' ? { experimental } : {}),
    ...(load === 'always' ? { load } : {}),
    ...(typeof version === 'string' ? { version } : {}), ...(typeof api === 'string' ? { api } : {}), ...(kinds.length ? { panes: Object.fromEntries(kinds) } : {}),
    ...(files.length ? { secrets: files } : {}),
  }
}

/**
 * Where a daemon half is from: the core's own, the app's bundled ones, one the user installed (installed.ts, by its
 * file: set up as a bundled one is), or a profile's (by its file). A profile's is the
 * user's (`scope: 'user'`) when it's one of their own profiles' or the app's (see ProfileHost's `share`): its `window` data views
 * may then be sidebars.
 */
export type Source = { source: 'core' | 'bundled' | 'installed' | 'profile'; file?: string; scope?: 'user' | 'project' }

/**
 * An extension known here: a daemon half being set up (`loading`) or set up (`ready`) for the daemon's life or a
 * profile's, or one a window declared (no daemon half, always ready). Its name is claimed while it's here: everything
 * it registers is `<name>.<…>`, so a second of that name is refused rather than mixed in.
 */
export type DaemonRecord = {
  kind: 'daemon'
  status: 'loading' | 'ready'
  about: ExtensionAbout
  source: Source['source']
  file?: string
  /** A profile's: the folders of the profiles that have it (changing as profiles share it). */
  profiles?: Set<string>
  /** What it registered, for the inspector. */
  registered: Map<string, string[]>
  /** What of it the command line may read (`expose: ['cli']`). */
  reads: ExtensionReads
  /** The other providers whose keys it reads (`providerKeys`). */
  keys?: string[]
}
export type WindowRecord = { kind: 'window'; about: ExtensionAbout }
export type ExtensionRecord = DaemonRecord | WindowRecord

export const isReady = (record: ExtensionRecord) => record.kind === 'window' || record.status === 'ready'
export const isAppExtension = (record: ExtensionRecord) => isReady(record) && (record.kind === 'window' || record.source !== 'profile')
export const isOptionalApp = (record: ExtensionRecord) => isAppExtension(record) && !record.about.required
