// What a thread sees of what extensions registered (see `seenIn`): who draws a tool call, an entry or a settings
// section, which handler claims a link, which pane kind opens a file, folder or web page. A thread's profile's own
// first, else the app's (`preferProfile`).
import { type Pane } from '@superegotools/protocol'
import type { LinkHandler, LinkWhere, PaneKind, ToolRow, WorkPart, WorkRun } from './extension-api.ts'
import { drawnIn, drawsFor, goesWith, lookUp, preferProfile, scopeIsOn, scopeOf, seenIn, versionMismatch, type On, type Owner, type Registry, type Where } from './registry.tsx'

/** The composer's completion providers for `where`, in the order registered; for no thread yet, the app's on its machine. */
export const completionsIn = (registry: Registry, where: On | undefined) => drawnIn(registry.completions, where)

/** The mention sources the composer has (`mentionSourcesIn`, the registry's: its `composer.mentionSources` answers with it). */
export { mentionSourcesIn } from './registry.tsx'

/**
 * What draws sent messages' blocks for `where`: those of the app's extensions (even one its thread goes without now,
 * since it went with the message then; an installed one's, its machine's copy), and its own profile's.
 */
export const sentWithIn = (registry: Registry, where: Where) => {
  const scope = scopeOf(where)
  return registry.sentWith.filter(({ owner }) => owner.profile ? owner.profile === scope : !owner.installed || scopeIsOn(owner.installed, where.machine))
}

type ToolRegistration = Registry['tools'][number]
type EntryRegistration = Registry['entries'][number]
type PaneRegistration = Registry['panes'][number]
type CodeBlockRegistration = Registry['codeBlocks'][number]

/**
 * Per-registry lookup caches, invalidated whenever `registry.version` advances (profiles installed/torn down, machine
 * extensions or data views updated). Keyed by the thread's visibility context (`whereKey`: machine + profile scope +
 * `without` list) so every `toolEntry` / `entryView` / `paneKind` / `codeBlockView` call in a transcript is an O(1)
 * Map lookup instead of linearly filtering `registry.*` and calling `drawsFor`/`owner.speaks` on every tool call.
 */
type LookupCache = {
  version: number
  /** Exact tool registrations by name, pre-indexed once per registry version. */
  toolsByName: Map<string, ToolRegistration[]>
  /** Prefix tool registrations (`mcp__*`), sorted longest-prefix first. */
  toolPrefixes: { prefix: string; entry: ToolRegistration }[]
  /** Resolved `toolEntry` per visibility context key and tool name. */
  toolResults: Map<string, Map<string, ToolRegistration | undefined>>
  /** Exact entry registrations by kind. */
  entriesByKind: Map<string, EntryRegistration[]>
  entryResults: Map<string, Map<string, EntryRegistration | undefined>>
  /** Exact pane registrations by kind. */
  panesByKind: Map<string, PaneRegistration[]>
  paneResults: Map<string, Map<string, PaneRegistration | undefined>>
  /** Code block registrations by lowercased language tag. */
  codeBlocksByLang: Map<string, CodeBlockRegistration[]>
  codeBlockResults: Map<string, Map<string, CodeBlockRegistration | undefined>>
}

const lookupCaches = new WeakMap<Registry, LookupCache>()

function cacheOf(registry: Registry): LookupCache {
  let cache = lookupCaches.get(registry)
  if (cache && cache.version === registry.version) return cache

  const toolsByName = new Map<string, ToolRegistration[]>()
  const toolPrefixes: { prefix: string; entry: ToolRegistration }[] = []
  for (const entry of registry.tools) {
    if (entry.name.endsWith('*')) toolPrefixes.push({ prefix: entry.name.slice(0, -1), entry })
    else {
      const bucket = toolsByName.get(entry.name)
      if (bucket) bucket.push(entry)
      else toolsByName.set(entry.name, [entry])
    }
  }
  toolPrefixes.sort((a, b) => b.prefix.length - a.prefix.length)

  const entriesByKind = new Map<string, EntryRegistration[]>()
  for (const entry of registry.entries) {
    const bucket = entriesByKind.get(entry.kind)
    if (bucket) bucket.push(entry)
    else entriesByKind.set(entry.kind, [entry])
  }

  const panesByKind = new Map<string, PaneRegistration[]>()
  for (const entry of registry.panes) {
    const bucket = panesByKind.get(entry.kind)
    if (bucket) bucket.push(entry)
    else panesByKind.set(entry.kind, [entry])
  }

  const codeBlocksByLang = new Map<string, CodeBlockRegistration[]>()
  for (const entry of registry.codeBlocks) {
    for (const lang of entry.languages) {
      const bucket = codeBlocksByLang.get(lang)
      if (bucket) bucket.push(entry)
      else codeBlocksByLang.set(lang, [entry])
    }
  }

  cache = {
    version: registry.version,
    toolsByName, toolPrefixes, toolResults: new Map(),
    entriesByKind, entryResults: new Map(),
    panesByKind, paneResults: new Map(),
    codeBlocksByLang, codeBlockResults: new Map(),
  }
  lookupCaches.set(registry, cache)
  return cache
}

/**
 * Visibility key for `where`: everything `seenIn` / `drawsFor` inspects for tools, entries, panes and code blocks
 * (none of those use `Owner.project`).
 */
function whereKey(where: Where | undefined): string {
  if (!where) return ''
  const profile = where.thread.profile?.dir ?? ''
  const without = where.thread.without
  return `${where.machine}\u0001${profile}\u0001${without?.length ? without.join('\u0002') : ''}`
}

/** Pick the first visible entry from a pre-indexed bucket, preferring a profile's own over the app's. */
function pickFromBucket<T extends { owner: Owner }>(bucket: readonly T[] | undefined, where: Where | undefined): T | undefined {
  if (!bucket || bucket.length === 0) return undefined
  const scope = scopeOf(where)
  let fallback: T | undefined
  for (const entry of bucket) {
    const { owner } = entry
    if (owner.profile) {
      if (owner.profile === scope) return entry
    } else if (!where || drawsFor(owner, where)) {
      if (!fallback) fallback = entry
    }
  }
  return fallback
}

/**
 * Who says how calls to the tool `name` look for `where`: a registration of its own name, else the longest prefix
 * (`mcp__*`) it starts with; a profile's before the app's at each.
 */
function toolEntry(registry: Registry, name: string, where: Where): ToolRegistration | undefined {
  const cache = cacheOf(registry)
  const key = whereKey(where)
  let byName = cache.toolResults.get(key)
  if (byName) {
    if (byName.has(name)) return byName.get(name)
  } else {
    byName = new Map()
    cache.toolResults.set(key, byName)
  }

  let found = pickFromBucket(cache.toolsByName.get(name), where)
  if (!found && cache.toolPrefixes.length > 0) {
    const scope = scopeOf(where)
    let matchedLen = -1
    let fallback: ToolRegistration | undefined
    for (const { prefix, entry } of cache.toolPrefixes) {
      if (matchedLen >= 0 && prefix.length < matchedLen) break
      if (!name.startsWith(prefix)) continue
      const { owner } = entry
      const visible = owner.profile ? owner.profile === scope : drawsFor(owner, where)
      if (!visible) continue
      matchedLen = prefix.length
      if (owner.profile) { found = entry; break }
      if (!fallback) fallback = entry
    }
    if (!found) found = fallback
  }

  byName.set(name, found)
  return found
}

function entryOf(registry: Registry, kind: string, where: Where): EntryRegistration | undefined {
  const cache = cacheOf(registry)
  const key = whereKey(where)
  let byKind = cache.entryResults.get(key)
  if (byKind) {
    if (byKind.has(kind)) return byKind.get(kind)
  } else {
    byKind = new Map()
    cache.entryResults.set(key, byKind)
  }
  const found = pickFromBucket(cache.entriesByKind.get(kind), where)
  byKind.set(kind, found)
  return found
}

function codeBlockEntry(registry: Registry, language: string, where: Where | undefined): CodeBlockRegistration | undefined {
  const cache = cacheOf(registry)
  const key = whereKey(where)
  let byLang = cache.codeBlockResults.get(key)
  if (byLang) {
    if (byLang.has(language)) return byLang.get(language)
  } else {
    byLang = new Map()
    cache.codeBlockResults.set(key, byLang)
  }
  const found = pickFromBucket(cache.codeBlocksByLang.get(language), where)
  byLang.set(language, found)
  return found
}

/** How calls to the tool `name` are drawn for `where`, if an extension draws them whole. */
export const toolView = (registry: Registry, name: string, where: Where) => toolEntry(registry, name, where)?.component

/** Whose word it is how calls to the tool `name` look for `where`, if an extension's. */
export const toolOwner = (registry: Registry, name: string, where: Where) => toolEntry(registry, name, where)?.owner

/** How calls to the tool `name` are described for `where`: what an extension (or the core) said, else nothing (the defaults). */
export const toolRow = (registry: Registry, name: string, where: Where): ToolRow => toolEntry(registry, name, where)?.row ?? {}

/** How calls to the tool `name` are drawn together for `where`, past a count (an extension's `group`). */
export const toolGroup = (registry: Registry, name: string, where: Where) => toolEntry(registry, name, where)?.group

/** Whether calls to the tool `name` show outside the fold of their run, for `where` (an extension said `fold: false`). */
export const unfoldedTool = (registry: Registry, name: string, where: Where) => toolEntry(registry, name, where)?.fold === false

/**
 * The handler that claims `href` (a link's, or inline code's text) for `where`: its profile's first, then the app's
 * extensions' in order, then the core's.
 */
export function linkHandler(registry: Registry, href: string, kind: 'link' | 'code', where: LinkWhere): LinkHandler | undefined {
  const seen = linksSeen(registry, where)
  const claims = ({ match }: LinkHandler) => typeof match === 'string' ? kind === 'link' && href.toLowerCase().startsWith(match.toLowerCase())
    // From the start each time: a /g or /y pattern remembers where it last matched.
    : match instanceof RegExp ? kind === 'link' && ((match.lastIndex = 0), match.test(href))
    : match(href, kind, where)
  const rank = (owner: Owner) => owner.profile ? 0 : owner.extension === 'core' ? 2 : 1
  return [...seen].sort((a, b) => rank(a.owner) - rank(b.owner)).find(claims)
}

/** The link handlers `where` has: its thread's profile's, and the app's but those of extensions the thread goes without. */
function linksSeen(registry: Registry, { machine, thread }: LinkWhere) {
  return seenIn(registry.links, machine && thread ? { machine, thread } : undefined)
}

/** The schemes `where`'s handlers claim by name (`ticket:` → `ticket`), for its HTML's links to keep. */
export const linkSchemes = (registry: Registry, where: LinkWhere) => [...new Set(linksSeen(registry, where).flatMap(({ match, scheme }) => [
  ...scheme ? [scheme.toLowerCase()] : [],
  ...typeof match === 'string' && /^[a-z][\w+.-]*:$/i.test(match) ? [match.slice(0, -1).toLowerCase()] : [],
]))]

/** How entries of `kind` are drawn for `where`, if an extension draws them. */
export const entryView = (registry: Registry, kind: string, where: Where) => entryOf(registry, kind, where)?.component

/** What draws an extension's notices of `kind` for `where` (`threads.notice`), and whose it is: only `by`'s own. */
export const noticeView = (registry: Registry, by: string, kind: string, where: Where) =>
  preferProfile(seenIn(registry.entries, where).filter((e) => e.kind === kind && e.owner.extension === by))

/**
 * An extension's name as the window says it: its title, as `machine` offers it (a daemon half's) or the app's extensions
 * declare it (a UI half's), else the name.
 */
export const extensionTitle = (registry: Registry, name: string, machine: string) =>
  registry.machineExtensions[machine]?.find((e) => e.name === name)?.title ?? registry.extensions.find((e) => e.name === name)?.title ?? name

/** Who draws entries of `kind` for `where`, if an extension does. */
export const entryOwner = (registry: Registry, kind: string, where: Where) => entryOf(registry, kind, where)?.owner

/**
 * How fenced code blocks in `language` (lowercased) are drawn for `where`, if an extension draws them: its thread's
 * profile's first, else the app's (not one its thread goes without). Outside a thread (`where` undefined), the app's.
 */
export const codeBlockView = (registry: Registry, language: string, where: Where | undefined) => codeBlockEntry(registry, language, where)?.component

/** Who draws fenced code blocks in `language` for `where`, if an extension does. */
export const codeBlockOwner = (registry: Registry, language: string, where: Where | undefined) => codeBlockEntry(registry, language, where)?.owner

/**
 * The component under the settings section that names `ui`, on `target` (a machine, or `APP`): a profile's there first,
 * as lookups take it; an app's UI half only where it speaks with the machine's half.
 */
export const settingsView = (registry: Registry, ui: string, target: string) => settingsEntry(registry, ui, target)?.component

/** The settings section's registration that `settingsView` draws, with its owner. */
export function settingsEntry(registry: Registry, ui: string, target: string) {
  const here = (s: Registry['settings'][number]) => s.owner.profile ? scopeIsOn(s.owner.profile, target)
    : s.owner.installed ? scopeIsOn(s.owner.installed, target) : s.owner.speaks?.(target) !== false
  return preferProfile(registry.settings.filter((s) => s.ui === ui && here(s)))
}

/** A run of work in parts, as the first extension (that `where` has) that divides it says; else whole. */
export function divideWork(registry: Registry, where: Where, run: WorkRun): WorkPart[] {
  for (const { divide } of seenIn(registry.work, where)) {
    try {
      const parts = divide(run)
      if (parts) return parts
    } catch (error) { console.error('Dividing work failed', error) }
  }
  return [{ blocks: run.blocks }]
}

/** The pane kind `kind` as `where` sees it: its profile's own first, else the app's. */
export function paneKind(registry: Registry, kind: string, where: Where): PaneRegistration | undefined {
  const cache = cacheOf(registry)
  const key = whereKey(where)
  let byKind = cache.paneResults.get(key)
  if (byKind) {
    if (byKind.has(kind)) return byKind.get(kind)
  } else {
    byKind = new Map()
    cache.paneResults.set(key, byKind)
  }
  const found = pickFromBucket(cache.panesByKind.get(kind), where)
  byKind.set(kind, found)
  return found
}

/** The pane kinds opened beside `where`'s thread as its project's row opens it (`PaneKind.conversation`): its profile's first. */
export const conversationPanes = (registry: Registry, where: Where): string[] =>
  [...drawnIn(registry.panes, where).filter((p) => p.conversation)].sort((a, b) => Number(Boolean(b.owner.profile)) - Number(Boolean(a.owner.profile))).map((p) => p.kind)

/**
 * Why nothing draws panes of `kind` for `where` though its thread has the extension that would: its machine runs that at
 * a major this window doesn't speak.
 */
export function paneMismatch(registry: Registry, kind: string, where: Where) {
  if (paneKind(registry, kind, where)) return undefined
  const owner = registry.panes.find((p) => p.kind === kind && !p.owner.profile && goesWith(p.owner, where))?.owner
  return owner && versionMismatch(registry, owner.extension, where.machine)
}

/** A pane's title: its own, else its kind's; its extension's where that can't draw it (`paneMismatch`). */
export function paneTitle(registry: Registry, pane: Pane, where: Where): string {
  const named = paneKind(registry, pane.kind, where)?.title
  return pane.title ?? (typeof named === 'function' ? named(pane) : named) ?? paneMismatch(registry, pane.kind, where)?.title ?? pane.kind
}

/**
 * The pane kind a file opens in, for a thread: its profile's kind that takes the file, else any other that does, else
 * one that takes any file (`fallback`, its profile's first); none, if nothing here shows files.
 */
export function fileKind(registry: Registry, where: Where, path: string): string | undefined {
  return firstPaneKind(registry, where, (p) => !p.fallback && Boolean(p.opens?.(path))) ?? firstPaneKind(registry, where, (p) => Boolean(p.fallback))
}

/** The pane kind that shows any file (`fallback`: the core's editor): a file's source, where another kind takes it. */
export const sourceKind = (registry: Registry, where: Where) => firstPaneKind(registry, where, (p) => Boolean(p.fallback))

/** The pane kind a folder opens in, for a thread: its profile's that shows folders, else any other; none, if none does. */
export const folderKind = (registry: Registry, where: Where) => firstPaneKind(registry, where, (p) => Boolean(p.folders))

/** The pane kind a web page opens in, for a thread: its profile's that shows web pages, else any other; none, if none does. */
export const urlKind = (registry: Registry, where: Where) => firstPaneKind(registry, where, (p) => Boolean(p.urls))

/** The first pane kind `where` sees that `takes` says so of: its profile's first, else the app's. */
const firstPaneKind = (registry: Registry, where: Where, takes: (kind: PaneKind) => boolean): string | undefined =>
  lookUp(registry.panes, where, takes)?.kind

/**
 * The panes a thread shows: all it has open but those of a kind only an extension it goes without draws. They're kept
 * with the thread, and show again once it has it. One its machine runs at another major keeps its place, to say so.
 */
export function shownPanes(registry: Registry, where: Where): Pane[] {
  const gone = (kind: string) => !paneKind(registry, kind, where) && !paneMismatch(registry, kind, where) && registry.panes.some((p) => p.kind === kind && !p.owner.profile)
  return (where.thread.panes ?? []).filter((pane) => !gone(pane.kind))
}

