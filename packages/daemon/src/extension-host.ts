// The extension host: every daemon half set up here (the core's, the bundled ones, profiles'), and the extensions
// windows declare, in one registry; what each registered about threads, and for which; and the API a daemon half's
// setup is given (`DaemonApi`), everything it registers going through its lifetime, undone together at teardown.
import { chmodSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { defineExtension, type Extension, hook, ToolTask } from '@earendil-works/pi-durable'
import { DEFAULT_IMAGE_LIMITS } from '@earendil-works/pi-durable/tools'
import {
  type ChannelAcceptor, Channels, compareVersion, Teardown, type TeardownReason, consentRefused, contractProblem, dataViewProblem, withoutGonePlaces, machineConsent, EXTENSION_API, FEATURES, Lifetime, manifestOf, mentionKindProblem, paramsParser,
  bool, lit, obj, parseVersion, RpcError, str, union, UNVERSIONED, DATA_VIEWS, KEY_ASKS, type KeyAsk, type KeyReader, type DataViewInfo, type ExtensionAbout, type ExtensionGroup, type ExtensionReport, type ExtensionsReport, type Json,
  type AgentCapability, type AgentKindMenu, type RpcPeer, type ThreadInfo, WAITING_FACT,
} from '@superegotools/protocol'
import type { SectionSpec, SettingSpec } from '@superegotools/settings'
import { pickPreset, registerExtensionSettings } from './extension-settings.ts'
import type { AgentChoice, AgentKind, AgentKindDescription, AgentKindOffer, AgentPartsThread, DaemonApi, DaemonExtension, LiveValue, MentionResolve, ScopedValue, SendTransform, StatusContribution, ThreadHooks, ToolCallRecord } from './extension.ts'
import { defineAction } from './extension.ts'
import { clone, stateOf, type Host, type ThreadMeta } from './host.ts'
import { machineGit } from './machine-git.ts'
import type { ProfileHost } from './profile-host.ts'
import { CORE_KEYS, listProfiles, type LoadedProfile, type ProfileRef } from './profiles.ts'
import type { RunRecord } from './recap.ts'
import type { Pages, PageSession } from './pages.ts'
import type { Relay } from './relay.ts'
import type { Threads } from './threads.ts'
import { openJsonFile } from './json-file.ts'
import { appEnv } from './paths.ts'
import { ProviderGrants } from './provider-grants.ts'
import { SIGN_IN_ROUTES } from './providers.ts'

/**
 * Names no extension can take: the core's own namespaces (its methods, actions and settings are `<namespace>.<…>`), so
 * an extension's method can't be shadowed by the core's, nor its settings mixed in with them. A test keeps it in step.
 */
export const RESERVED = new Set([
  'action', 'agent', 'app', 'artifact', 'auth', 'core', 'daemon', 'extension', 'extensions', 'file', 'hello', 'image', 'model', 'pane', 'profile', 'profiles', 'project', 'projects',
  'providers', 'secrets', 'settings', 'setup', 'thread', 'threads', 'unwatch', 'value', 'view', 'watch', 'web',
  // Its own settings sections besides.
  'outside', 'onboarding',
  // A connection's own (heartbeat, channels), who is connected, and the machines this one reaches.
  'ping', 'ch', 'clients', 'client', 'machine', 'machines', 'relay',
  // What its data folder holds, and cleaning it up (Settings → Remote & Access → Storage).
  'storage',
  // Not a namespace: an extension of this name would have the machine's preset (`extensions.preset`) as its switch.
  'preset',
])

/** An agent part as set up: as installed, how to take it away, and how to put another (of its name) in its place. */
export type Installed = { installed: Extension; undo(): void; replace(next: Extension): Extension }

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
type DaemonRecord = {
  kind: 'daemon'
  status: 'loading' | 'ready'
  about: ExtensionAbout
  source: Source['source']
  file?: string
  /** A profile's: the folders of the profiles that have it (changing as profiles share it). */
  profiles?: Set<string>
  /** What it registered, for the inspector. */
  registered: Map<string, string[]>
  /** The other providers whose keys it reads (`providerKeys`). */
  keys?: string[]
}
type WindowRecord = { kind: 'window'; about: ExtensionAbout }
type ExtensionRecord = DaemonRecord | WindowRecord

const isReady = (record: ExtensionRecord) => record.kind === 'window' || record.status === 'ready'
const isAppExtension = (record: ExtensionRecord) => isReady(record) && (record.kind === 'window' || record.source !== 'profile')
const isOptionalApp = (record: ExtensionRecord) => isAppExtension(record) && !record.about.required

/**
 * Something an extension registered about threads, in the order they were set up: whose, and (a profile's) for which
 * profiles' threads (their folders).
 */
type Owned<T> = { value: T; owner: string; profiles?: Set<string> }

/** The groups an extension can be listed under (`ExtensionAbout.group`). */
const GROUPS = new Set<string>(['beside', 'agent', 'thread', 'around'] satisfies ExtensionGroup[])

/** What an extension says of itself, and only that: the fields `ExtensionAbout` has, each of its type (a window's declaration is anyone's JSON). */
function aboutOf(about: ExtensionAbout): ExtensionAbout {
  const { name, title, description, required, group, core, experimental, load, version, api, panes, secrets } = about
  const kinds = panes && typeof panes === 'object' && !Array.isArray(panes) ? Object.entries(panes).filter(([, about]) => typeof about === 'string' && about) : []
  const files = Array.isArray(secrets) ? secrets.filter((file) => typeof file === 'string' && file && !/[\\/]/.test(file)) : []
  return {
    name, ...(typeof title === 'string' && title ? { title } : {}), ...(typeof description === 'string' && description ? { description } : {}), ...(required === true ? { required } : {}),
    ...(typeof group === 'string' && GROUPS.has(group) ? { group } : {}), ...(core === true ? { core } : {}), ...(experimental === true || experimental === 'off' ? { experimental } : {}),
    ...(load === 'always' ? { load } : {}),
    ...(typeof version === 'string' ? { version } : {}), ...(typeof api === 'string' ? { api } : {}), ...(kinds.length ? { panes: Object.fromEntries(kinds) } : {}),
    ...(files.length ? { secrets: files } : {}),
  }
}

// Bundled extensions that own resources need the live admission decision, not
// the last published ThreadInfo. Keep this daemon-only, off the profile SDK.
const archiveChecks = new WeakMap<DaemonApi, Threads['archiving']>()
export function archiveCheck(api: DaemonApi) {
  const check = archiveChecks.get(api)
  if (!check) throw new Error('No thread admission state for this extension')
  return check
}

/** The extension host: made before the profile host and the threads, which it reaches as they're needed (`later`). */
export function createExtensionHost(host: Host, later: { profiles(): ProfileHost; threads(): Threads; relay(): Relay; pages(): Pages }) {
  /** git between this machine's checkouts and another's (`machines.git`). */
  const machineGits = machineGit({ relay: later.relay, projects: host.projects, self: { id: host.machine.id } })
  const { options, settings, router, registry, values, changed } = host
  const partsLimit = options.agentPartsLimit ?? 5_000
  const mentionLimit = options.mentionLimit ?? 2_000
  /** An extension's own folder (`superego.dir`), by its name: made as it's first read. */
  const extensionDir = (name: string) => join(options.dataDir, 'extensions', name)
  /** How long an agent kind's group in the model menus may take to say what it is. */
  const MENU_LIMIT = 3_000

  /** Every extension known here, by name, in the order each came. */
  const records = new Map<string, ExtensionRecord>()
  /**
   * Whether a pane kind is described already: once among the app's extensions (`profiles` unset), and once among a
   * profile's. `but`: the extension asking, whose own description doesn't count.
   */
  const described = (kind: string, profiles: Set<string> | undefined, but?: string) =>
    [...records.values()].some((r) => (r.kind === 'daemon' ? r.profiles : undefined) === profiles && r.about.name !== but && r.about.panes?.[kind] !== undefined)
    || viewPanes.some((p) => p.value.kind === kind && p.profiles === profiles)
  /** Those that failed to set up, by their file (a profile's) or name, until one sets up in their place. */
  const failures = new Map<string, ExtensionReport>()
  /**
   * What went wrong in a set-up extension's own code since (a listener it gave the core that threw), by its name: the
   * last few, for the user (`superego extensions`, and in Settings its profile's row or its switch's).
   */
  const problems = new Map<string, string[]>()
  const reportProblem = (name: string, problem: string) => {
    console.error(`Extension ${name}: ${problem}`)
    problems.set(name, [...(problems.get(name) ?? []).filter((p) => p !== problem), problem].slice(-5))
    settings.invalidate()
  }
  /**
   * What each window connected says is wrong with the UI halves of the extensions here (an API that's gone called, a
   * view refused), by its connection: by extension name, and a profile's own UI's by the profile's folder.
   */
  const windowProblems = new Map<string, { extensions: Map<string, string[]>; profiles: Map<string, string[]> }>()
  /** What `client` says now (none: it's gone), each list of strings, a few at most: the rest of what it sent left out. */
  const uiProblems = (client: string, said: { extensions?: unknown; profiles?: unknown } | undefined) => {
    const lists = (value: unknown) => new Map(Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {})
      .map(([key, list]) => [key, Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string').slice(0, 10) : []] as const)
      .filter(([, list]) => list.length))
    if (said) windowProblems.set(client, { extensions: lists(said.extensions), profiles: lists(said.profiles) })
    else windowProblems.delete(client)
  }
  /** Every window's word on `key` (an extension's name, or a profile's folder), each said once. */
  const fromWindows = (of: 'extensions' | 'profiles', key: string) => [...new Set([...windowProblems.values()].flatMap((w) => w[of].get(key) ?? []))]
  /** What went wrong in the extensions of the profile in `dir`, each said with the extension's name. */
  const problemsOfProfile = (dir: string) => [...records.values()]
    .filter((r) => r.kind === 'daemon' && r.profiles?.has(dir)).flatMap((r) => (problems.get(r.about.name) ?? []).map((p) => `${r.about.name}: ${p}`))
  /** Whether an extension's switch on this machine isn't off (required ones are always on). */
  const isSwitchedOn = (about: Pick<ExtensionAbout, 'name' | 'required'>) => Boolean(about.required) || settings.get(`extensions.${about.name}`) !== false
  /** The extensions that can be gone without here, by name: the core's, the bundled ones and the windows', once set up. */
  const known = (name: string) => {
    const record = records.get(name)
    return record && isAppExtension(record) ? record.about : undefined
  }
  const switchable = () => [...records.values()].filter(isAppExtension).map((r) => r.about)

  /**
   * The agent parts every thread has unless it goes without the extension that gave them (see `withoutFor`): the core's
   * own and the bundled extensions', each with its extension (one may give several).
   */
  const builtins: { part: Extension; owner: string }[] = []
  /** The agent parts a thread has: every built-in but those of the extensions it goes without. */
  const partsFor = (without: Set<string>) => builtins.filter((b) => !without.has(b.owner)).map((b) => b.part)

  // Extensions loaded on request (ExtensionAbout.load): a bundled one that isn't core, nor says `load: 'always'`, gives
  // its tools deferred (offered once load_extension loads them, for the rest of the thread) and its prompt sections only
  // once one of its tools is offered. Its hooks, wraps and tasks apply from the start. Every one is loaded from the start
  // where the model is scripted (tests, replays: their turns call tools as they were written), or `loadAll` says so.
  const loadAll = options.loadAll ?? /^(faux$|replay:)/.test(appEnv(options.app)('MODEL') ?? '')
  /** Whether an extension's agent parts are loaded on request. */
  const onRequest = (owner: string) => {
    const record = records.get(owner)
    return !loadAll && record?.kind === 'daemon' && (record.source === 'bundled' || record.source === 'installed') && !record.about.core && !record.about.required && record.about.load !== 'always'
  }
  /** The tools an extension's built-in agent parts give, by name. */
  const toolsOf = (owner: string) => new Set(builtins.filter((b) => b.owner === owner).flatMap((b) => b.part.tools?.map((tool) => tool.name) ?? []))
  /** Whether an extension is loaded for an agent offered `offered`: one of its tools is (one with none always is). */
  const isLoaded = (owner: string, offered: readonly { name: string }[]) => {
    const tools = toolsOf(owner)
    return !tools.size || offered.some((tool) => tools.has(tool.name))
  }
  /** An agent part as installed for every thread: an on-request extension's tools deferred, its sections said once it's loaded. */
  function lazy(part: Extension, owner: string): Extension {
    if (!onRequest(owner)) return part
    return {
      ...part,
      ...(part.tools ? { tools: part.tools.map((tool) => ({ ...tool, deferred: true as const })) } : {}),
      ...(part.sections ? {
        sections: part.sections.map((section) => ({
          ...section, render: (input: Parameters<typeof section.render>[0], context: Parameters<typeof section.render>[1]) => isLoaded(owner, input.agent.tools) ? section.render(input, context) : undefined,
        })),
      } : {}),
    }
  }
  /**
   * The on-request extensions a thread has (not gone without), with tools: what its agent can load, each with its
   * tools, and whether it has loaded it (`offered`: its agent's tools offered now).
   */
  function loadable(id: string, offered: readonly { name: string }[]) {
    const meta = host.mounted.get(id)?.meta
    const without = withoutFor(id, meta)
    return [...new Set(builtins.map((b) => b.owner))].filter((owner) => onRequest(owner) && !without.has(owner) && toolsOf(owner).size).map((owner) => {
      const about = records.get(owner)?.about
      return { name: owner, ...(about?.title ? { title: about.title } : {}), ...(about?.description ? { description: about.description } : {}), tools: [...toolsOf(owner)], loaded: isLoaded(owner, offered) }
    })
  }

  const threadHooks: Owned<ThreadHooks>[] = []
  const factSources: Owned<(thread: { id: string; state: Json | undefined }) => Json | undefined>[] = []
  /** Extensions counting what waits on the user in threads (`waiting`): summed into `facts.waiting`. */
  const waitingSources: Owned<(thread: { id: string; state: Json | undefined }) => number | undefined>[] = []
  /** Extensions saying which threads are quiet (`quiet`). */
  const quietSources: Owned<(thread: { id: string; state: Json | undefined }) => boolean>[] = []
  const recaps: Owned<(run: RunRecord) => string | undefined>[] = []
  const toolWatchers: Owned<(record: ToolCallRecord) => void | Promise<void>>[] = []
  const choosers: Owned<(thread: { id?: string; state: Json | undefined; profile?: ProfileRef }) => AgentChoice | undefined>[] = []
  /**
   * An extension's `agentParts`: what it adds to each thread's agent at submit, from parts it gives with `always:
   * false` (see `partsAdded`).
   */
  const adders: Owned<(thread: AgentPartsThread) => Extension[] | undefined | void | Promise<Extension[] | undefined | void>>[] = []
  /**
   * Agent parts given to no thread but those an `agentFor` or `agentParts` of their extension gives them to: by
   * extension, by the name it gave them, to as installed now (replaced, it's the new one).
   */
  const chosenParts = new Map<string, Map<string, Extension>>()
  /** The kinds of agent extensions run threads' turns with (`agentKind`): the runner task's name, and whose it is. */
  const kinds = new Map<string, { runner: string; owner: string; title: string; menu?: AgentKind['menu']; profile?: AgentKind['profile']; describe?: AgentKind['describe']; compact?: AgentKind['compact'] }>()
  /**
   * The kinds of pane the agent can open from extensions' data views (a thread view that fits a pane and says what it
   * shows). The others are in what each extension is (`about.panes`).
   */
  const viewPanes: Owned<{ kind: string; about: string }>[] = []
  const contributors: Owned<(threadId: string) => StatusContribution | undefined>[] = []
  /** Extensions' send transforms, in the order registered. */
  const transforms: Owned<SendTransform>[] = []
  /** What mentions of each kind name (`mention`): one per kind among the app's, and among each profile's. */
  const mentionKinds: Owned<{ kind: string; resolve: MentionResolve; noun?: string }>[] = []
  /** Extensions' read methods, `<name>.<method>`: plain requests, looked up when called (a profile's come and go). */
  const methods = new Map<string, (params: unknown) => Promise<Json>>()
  /** Extensions' channels, by kind (`<name>.<kind>`): byte streams a client opens, accepted by their extension. */
  const channelKinds = new Map<string, ChannelAcceptor>()
  /** The connections open now: told what this daemon offers, and taking extensions' channels. */
  const connections = new Set<RpcPeer>()

  /** Whether what an extension registered is for a thread: one it doesn't go without, and of its profile if a profile's. */
  const appliesTo = (entry: Owned<unknown>, without: Set<string>, meta?: ThreadMeta) =>
    !without.has(entry.owner) && (!entry.profiles || Boolean(meta?.profile && entry.profiles.has(meta.profile.dir)))
  /** Cached set of optional extensions switched off in machine settings, invalidated on settings or record changes. */
  let machineOffCache: Set<string> | undefined
  const invalidateMachineOff = () => { machineOffCache = undefined }
  function machineSwitchedOff(): ReadonlySet<string> {
    if (machineOffCache) return machineOffCache
    const off = new Set<string>()
    for (const r of records.values()) {
      if (isOptionalApp(r) && !isSwitchedOn(r.about)) off.add(r.about.name)
    }
    return machineOffCache = off
  }
  /** Add any optional app extensions from `names` to `target` (unknown or required names are ignored). */
  function addOptionalWithout(target: Set<string>, names: readonly string[] | undefined) {
    if (!names?.length) return
    for (const name of names) {
      const record = records.get(name)
      if (record && isOptionalApp(record)) target.add(name)
    }
  }
  /** The optional extensions turned off on this machine, left out by a profile, or by the thread as it started (`meta.without`). */
  function switchedOff(profile?: LoadedProfile, meta?: Pick<ThreadMeta, 'without'>): Set<string> {
    const without = new Set(machineSwitchedOff())
    addOptionalWithout(without, profile?.spec.without)
    addOptionalWithout(without, meta?.without)
    return without
  }
  /** Choosers that threw once: logged then, not on every thread's info after. */
  const failedChoosers = new WeakSet<object>()
  /** A thread's agent as extensions choose it (`agentFor`): the first answer, if any, and whose it is (`by`). */
  function choiceOf(id: string | undefined, meta: ThreadMeta, off: Set<string>): (AgentChoice & { by: string }) | undefined {
    for (const chooser of choosers) {
      if (!appliesTo(chooser, off, meta)) continue
      try {
        const choice = chooser.value({ ...(id ? { id } : {}), state: stateOf(meta, chooser.owner), ...(meta.profile ? { profile: meta.profile } : {}) })
        if (choice) return { ...choice, by: chooser.owner }
      } catch (error) {
        if (!failedChoosers.has(chooser)) console.error(`Extension ${chooser.owner}: agentFor failed:`, error)
        failedChoosers.add(chooser)
      }
    }
    return undefined
  }
  /**
   * The optional extensions a thread goes without: turned off on this machine, left out by its profile or as it was
   * started, or left out by the extension that chose its agent (the Superego agent's). One answer for its agent's parts, the pane kinds it's told of, the
   * hooks and facts that are for it, and the UI the window draws for it. With the choice it was worked out from.
   */
  function choiceAndWithout(id?: string, meta?: ThreadMeta, profile?: LoadedProfile) {
    const without = switchedOff(profile, meta)
    const choice = meta && choiceOf(id, meta, without)
    addOptionalWithout(without, choice?.without)
    return { choice, without }
  }
  /**
   * Whose choice a thread's model is, as agentOf picks it: its own, an extension's (the Superego agent's), its profile's, else this
   * machine's settings. None while its profile isn't loaded.
   */
  function modelFromOf(id: string, meta: ThreadMeta): Pick<ThreadInfo, 'modelFrom'> {
    if (meta.model) return { modelFrom: 'thread' }
    const profile = later.profiles().loaded(meta)
    if (meta.profile && !profile) return {}
    return { modelFrom: choiceAndWithout(id, meta, profile).choice?.model ? 'extension' : profile?.spec.model ? 'profile' : 'machine' }
  }
  /** What a thread goes without, with the profile it has loaded now (none: the built-ins' answer for no thread). */
  const withoutFor = (id?: string, meta?: ThreadMeta) => choiceAndWithout(id, meta, meta && later.profiles().loaded(meta)).without

  /**
   * The pane kinds a thread's agent is told of: the core's and those of extensions it has, and its profile's. A kind
   * both describe is told as its profile's, as the window draws it.
   */
  function panesOf(id: string) {
    const meta = host.mounted.get(id)?.meta
    const profile = meta && later.profiles().loaded(meta)
    const without = withoutFor(id, meta)
    const described: Owned<{ kind: string; about: string }>[] = [
      ...[...records.values()].filter(isReady).flatMap((r) => Object.entries(r.about.panes ?? {})
        .map(([kind, about]) => ({ value: { kind, about }, owner: r.about.name, ...(r.kind === 'daemon' && r.profiles ? { profiles: r.profiles } : {}) }))),
      ...viewPanes,
    ].filter((p) => appliesTo(p, without, meta))
    const kinds = new Map<string, string>()
    for (const { value, profiles } of described) if (!profiles) kinds.set(value.kind, value.about)
    for (const { value, profiles } of described) if (profiles) kinds.set(value.kind, value.about)
    for (const [kind, about] of Object.entries(profile?.spec.panes ?? {})) kinds.set(kind, about)
    return [...kinds].map(([kind, about]) => ({ kind, about }))
  }

  /**
   * The thinking a thread's agent is told of: on another kind's model (Claude Agent's), its own else this machine's,
   * moved to the nearest level that model has (none: it has none); else its own choice, if it made one.
   */
  function thinkingOf(meta: ThreadMeta) {
    const kind = meta.agent && meta.model ? host.agent.kindThinking(meta.model, meta.thinking) : undefined
    return kind === undefined ? meta.thinking : kind ?? undefined
  }

  /** Omit capabilities whose optional extension the user deliberately switched off. */
  function filterCapabilities(capabilities: readonly AgentCapability[] | undefined, without: ReadonlySet<string>): AgentCapability[] | undefined {
    if (!capabilities?.length) return undefined
    const kept = capabilities.filter((cap) => !cap.extension || !without.has(cap.extension))
    return kept.length ? kept : undefined
  }

  /**
   * What a thread of another kind of agent runs on, as its kind says (`describe`): its model, provider and thinking, the
   * kind, its capabilities, and how full its context is. Nothing for Superego's own threads, or a kind that isn't here for it.
   */
  function kindInfoOf(id: string, meta: ThreadMeta, without: Set<string>): Pick<ThreadInfo, 'model' | 'provider' | 'thinking' | 'agent' | 'context'> {
    const found = meta.agent ? kinds.get(meta.agent) : undefined
    if (!meta.agent || !found || without.has(found.owner) || !isOffered(found.owner)) return {}
    const agent = { kind: meta.agent, title: found.title }
    const thinking = thinkingOf(meta)
    let said: AgentKindDescription | undefined
    try {
      said = found.describe?.({
        id, ...(meta.model ? { model: meta.model } : {}), ...(thinking ? { thinking } : {}),
        ...(later.profiles().loaded(meta) ? { profile: later.profiles().loaded(meta)!.spec as Record<string, unknown> } : {}),
        ...(stateOf(meta, found.owner) !== undefined ? { state: stateOf(meta, found.owner) as Json } : {}),
        ...(without.size ? { without: [...without].sort() } : {}),
      })
    } catch (error) {
      console.error(`Extension ${found.owner}: describing thread ${id} failed:`, error)
    }
    if (!said) return { agent }
    const capabilities = filterCapabilities(said.capabilities, without)
    return {
      agent: { ...agent, ...(said.about ? { about: said.about } : {}), ...(capabilities ? { capabilities } : {}) },
      model: said.model, ...(said.provider ? { provider: said.provider } : {}), ...(said.thinking ? { thinking: said.thinking } : {}),
      ...(said.context ? { context: said.context } : {}),
    }
  }

  /**
   * What extensions say about a thread (`facts`), by extension: those it doesn't go without, as for hooks. With the
   * core's `facts.waiting` (`WAITING_FACT`): what they count waiting on the user in it (`waiting`), over 0.
   */
  function factsOf(id: string, meta: ThreadMeta, without: Set<string>): Pick<ThreadInfo, 'facts'> {
    const facts: Record<string, Json> = {}
    for (const source of factSources) {
      if (!appliesTo(source, without, meta)) continue
      try {
        const fact = source.value({ id, state: stateOf(meta, source.owner) })
        if (fact !== undefined) facts[source.owner] = fact
      } catch (error) {
        console.error(`Extension ${source.owner}: facts of thread ${id} failed:`, error)
      }
    }
    let waiting = 0
    for (const source of waitingSources) {
      if (!appliesTo(source, without, meta)) continue
      try {
        const count = source.value({ id, state: stateOf(meta, source.owner) })
        if (count !== undefined && (!Number.isInteger(count) || count < 0)) throw new Error(`a count is a whole number, not ${String(count)}`)
        waiting += count ?? 0
      } catch (error) {
        console.error(`Extension ${source.owner}: what waits on the user in thread ${id} failed:`, error)
      }
    }
    if (waiting) facts[WAITING_FACT] = waiting
    return Object.keys(facts).length ? { facts } : {}
  }
  /** Whether an extension it doesn't go without says a thread is quiet (`quiet`). */
  function quietOf(id: string, meta: ThreadMeta, without: Set<string>): Pick<ThreadInfo, 'quiet'> {
    for (const source of quietSources) {
      if (!appliesTo(source, without, meta)) continue
      try {
        if (source.value({ id, state: stateOf(meta, source.owner) })) return { quiet: true }
      } catch (error) {
        console.error(`Extension ${source.owner}: whether thread ${id} is quiet failed:`, error)
      }
    }
    return {}
  }
  /** Status contributors that threw once: logged then, not on every thread's info after. */
  const failedContributors = new WeakSet<object>()
  /**
   * What a thread waits on, as the extensions it has say (`status`): the first to say it needs the user (`blocked`),
   * else the first to say what its run waits on (`working`).
   */
  function blockedOf(id: string, without: Set<string>, meta: ThreadMeta): { blocked?: Extract<StatusContribution, { kind: unknown }>; working?: string } {
    let working: string | undefined
    for (const contributor of contributors) {
      if (!appliesTo(contributor, without, meta)) continue
      try {
        const said = contributor.value(id)
        if (said && 'working' in said) working ??= said.working
        else if (said) return { blocked: said }
      } catch (error) {
        // A throw counts as nothing, as facts' and choosers' do.
        if (!failedContributors.has(contributor)) console.error(`Extension ${contributor.owner}: status of thread ${id} failed:`, error)
        failedContributors.add(contributor)
      }
    }
    return working ? { working } : {}
  }

  /** Resolve parts an extension named in `agentFor` or `agentParts` against those it gave with `always: false`. */
  function resolveChosenParts(owner: string, parts: readonly Extension[] | undefined, onMissing: (name: string) => void): Extension[] {
    if (!parts?.length) return []
    const owned = chosenParts.get(owner)
    const resolved: Extension[] = []
    for (const part of parts) {
      const installed = owned?.get(part.name)
      if (installed) resolved.push(installed)
      else onMissing(part.name)
    }
    return resolved
  }

  /** What an `agentParts` did wrong, said once (not on every turn of every thread). */
  const adderSaid = new WeakMap<object, Set<string>>()
  const once = (adder: object, what: string, say: () => void) => {
    const said = adderSaid.get(adder) ?? new Set<string>()
    adderSaid.set(adder, said)
    if (!said.has(what)) { said.add(what); say() }
  }
  /**
   * What extensions add to a thread's agent at submit (`agentParts`), each in the order they were set up: asked all at
   * once, each given `agentPartsLimit` to answer. One that throws or takes longer adds nothing to this turn (logged).
   * Only parts the extension gave with `always: false`, by the name it gave them.
   */
  async function partsAdded(id: string, meta: ThreadMeta, without: Set<string>, profile: LoadedProfile | undefined, choice: AgentChoice | undefined): Promise<Extension[]> {
    const applying = adders.filter((adder) => appliesTo(adder, without, meta))
    if (!applying.length) return []
    // Another kind's thread: its model's levels as its menu lists them, listed first if no one has yet (just started).
    if (meta.agent && !menusSeen.length) await offers()
    const thinking = thinkingOf(meta)
    const thread: AgentPartsThread = {
      id, hidden: Boolean(meta.hidden), ...(meta.owner ? { owner: meta.owner } : {}), setup: choice?.setup === true,
      ...(meta.model ? { model: meta.model } : {}), ...(thinking ? { thinking } : {}),
      ...(meta.profile && profile ? { profile: { ref: meta.profile, spec: clone(profile.spec) } } : {}),
    }
    const answers = await Promise.all(applying.map(async (adder) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const parts = await Promise.race([
          Promise.resolve().then(() => adder.value(clone(thread))),
          new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), partsLimit) }),
        ])
        if (parts === 'late') { console.warn(`Extension ${adder.owner}: agentParts took over ${partsLimit / 1000}s; this turn goes without its parts`); return [] }
        return resolveChosenParts(adder.owner, parts ?? undefined, (name) =>
          once(adder, `gave ${name}`, () => console.warn(`agentParts of ${adder.owner} gave ${name}, which it doesn't give with agent(part, { always: false })`)))
      } catch (error) {
        once(adder, 'failed', () => console.error(`Extension ${adder.owner}: agentParts failed:`, error))
        return []
      } finally {
        clearTimeout(timer)
      }
    }))
    return answers.flat()
  }

  /**
   * A thread's model and thinking as its next turn would pick them (see agentOf), with what chose them: its profile and
   * an extension's choice. Without asking anyone to add parts: quick.
   */
  async function modelChoiceOf(id: string | undefined, meta: ThreadMeta) {
    const profile = meta.profile ? await later.profiles().profileOf(meta.profile) : undefined
    const { choice, without } = choiceAndWithout(id, meta, profile)
    const { model, thinkingLevel } = host.agent.resolve({
      model: meta.model ?? choice?.model ?? profile?.spec.model, thinking: meta.thinking ?? choice?.thinking ?? profile?.spec.thinking,
    })
    return { profile, choice, without, model, thinkingLevel }
  }
  /**
   * The Superego pi-ai model a thread's next turn would run on, as agentOf picks it. Another kind's thread has none:
   * returning undefined prevents auxiliary calls (`superego.complete`) from silently falling back to another provider.
   */
  const modelOf = async (id: string, meta: ThreadMeta) => meta.agent ? undefined : (await modelChoiceOf(id, meta)).model

  /**
   * What a turn runs with: the thread's own choices, else what an extension chose for it (`agentFor`: the Superego agent's), else its
   * profile's, else this machine's settings. `id` is unset for a thread being made: then only its model and thinking
   * count (no `agentParts` are asked).
   */
  async function agentOf(id: string | undefined, meta: ThreadMeta) {
    const profiles = later.profiles()
    const { profile, choice, without, model, thinkingLevel } = await modelChoiceOf(id, meta)
    // Only parts its own extension gave with `always: false`.
    const chosen = choice
      ? resolveChosenParts(choice.by, choice.extensions, (name) =>
        console.warn(`agentFor of ${choice.by} chose ${name}, which it doesn't give with agent(part, { always: false })`))
      : []
    const added = id === undefined ? [] : await partsAdded(id, meta, without, profile, choice)
    // Each part once, in order: always-on built-ins, chooser's, adders', profile's, and tool-calls observer.
    const extensions = [...new Set([...partsFor(without), ...chosen, ...added, ...(profile ? profiles.partsOf(profile) : []), toolCallsPart])]
    // Always said, never left as it was: instructions a chooser gave go when it no longer answers.
    const instructions = choice?.instructions ?? (profile?.spec.prompt || null)
    return { model, thinkingLevel, extensions, instructions, without }
  }

  /**
   * Probe one agent kind's `menu()`, bounded by `MENU_LIMIT`. Returns `{ kind }` with no `menu` or `unavailable` when
   * the kind has no menu (extensions without menus are treated as available).
   */
  async function probeKind(kind: string, found: { owner: string; menu?: () => AgentKindOffer | Promise<AgentKindOffer>; profile?: { name: string; make(): Promise<void> } }): Promise<{ kind: string; menu?: AgentKindMenu; unavailable?: string }> {
    if (!found.menu) return { kind }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const offer = await Promise.race([
        Promise.resolve().then(() => found.menu!()),
        new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), MENU_LIMIT) }),
      ])
      if (offer === 'late') {
        console.warn(`Extension ${found.owner}: the model menu of ${kind} took over ${MENU_LIMIT / 1000}s; left out`)
        return { kind, unavailable: `${kindTitle(kind)} didn't say in ${MENU_LIMIT / 1000}s whether it can run here` }
      }
      if (!offer) return { kind, unavailable: `${kindTitle(kind)} isn't available here` }
      if (!('models' in offer)) return { kind, unavailable: offer.unavailable }
      const { capabilities: rawCapabilities, ...rest } = offer
      const capabilities = filterCapabilities(rawCapabilities, machineSwitchedOff())
      return {
        kind,
        menu: {
          ...rest, kind, profile: found.profile?.name ?? kind,
          models: offer.models.map((m) => ({ ...m, value: `${kind}/${m.value}` })),
          ...(capabilities ? { capabilities } : {}),
        },
      }
    } catch (error) {
      console.error(`Extension ${found.owner}: the model menu of ${kind} failed:`, error)
      return { kind, unavailable: `${kindTitle(kind)} failed to say whether it can run here: ${(error as Error).message}` }
    } finally {
      clearTimeout(timer)
    }
  }
  /**
   * Probe a single registered, enabled agent kind's menu (without probing other kinds). Undefined when the kind isn't
   * registered or its extension is off; `{ kind }` when it has no menu.
   */
  async function kindOffer(kind: string): Promise<{ kind: string; menu?: AgentKindMenu; unavailable?: string } | undefined> {
    const found = kinds.get(kind)
    if (!found || !isOffered(found.owner)) return undefined
    return probeKind(kind, found)
  }
  /**
   * The kinds of agent here (their extension on, with a menu and a profile), each as its menu says now: its group in
   * the model menus, or why it isn't offered (its own words, else that it said nothing, failed or took too long).
   */
  async function offers(): Promise<{ kind: string; menu?: AgentKindMenu; unavailable?: string }[]> {
    const listed = await Promise.all([...kinds].filter(([, found]) => isOffered(found.owner) && found.menu && found.profile).map(([kind, found]) => probeKind(kind, found)))
    const menus = listed.flatMap((offer) => offer.menu ?? [])
    // As last listed, for what needs them at once (the Model setting's choices): told again when they change.
    if (JSON.stringify(menus) !== JSON.stringify(menusSeen)) { menusSeen = menus; host.settings.invalidate() }
    return listed
  }
  /** The kinds of agent offered here, each with its group in the model menus. */
  const agentMenus = async () => (await offers()).flatMap((offer) => offer.menu ?? [])
  let menusSeen: AgentKindMenu[] = []
  /** Whether `model` is another kind of agent's (`<kind>/<model>`), of a kind offered here. */
  const kindModel = (model: string) => {
    const slash = model.indexOf('/')
    return slash > 0 && runnerOf(model.slice(0, slash), new Set()) !== undefined
  }
  /** The kind whose model `model` is (`<kind>/<model>`), if it's one an extension here offers. */
  async function kindOfModel(model: string) {
    const slash = model.indexOf('/')
    if (slash <= 0) return undefined
    const kind = model.slice(0, slash)
    const found = kinds.get(kind)
    if (!found || !found.menu || !found.profile || !isOffered(found.owner)) return undefined
    const offer = await probeKind(kind, found)
    return offer.menu?.models.some((m) => m.value === model) ? kind : undefined
  }
  /**
   * Why another kind (`<kind>`) or its model (`<kind>/<model>`) can't run a thread here now, if it can't: its extension
   * isn't on, its menu doesn't list the model, or its menu says it's unavailable (not installed, not signed in). Kinds
   * without a menu are respected as available. Probes only the named kind.
   */
  async function kindUnavailable(modelOrKind: string): Promise<string | undefined> {
    const slash = modelOrKind.indexOf('/')
    const kind = slash > 0 ? modelOrKind.slice(0, slash) : modelOrKind
    const offer = await kindOffer(kind)
    if (!offer) return `${kindTitle(kind)} isn't on here`
    if (!offer.menu) return offer.unavailable
    if (offer.menu.unavailable) return offer.menu.unavailable
    if (slash > 0 && !offer.menu.models.some((m) => m.value === modelOrKind)) {
      return `${offer.menu.title} has no model ${modelOrKind.slice(slash + 1)}`
    }
    return undefined
  }
  /** The profile a thread started on one of `kind`'s models runs with when it's given none of that kind: its name, and what makes it. */
  const kindProfile = (kind: string) => kinds.get(kind)?.profile
  /** How a kind of agent is asked to compact its conversation, if it can be (`AgentKind.compact`). */
  const kindCompact = (kind: string) => kinds.get(kind)?.compact
  /** What a kind of agent is called: its extension's title; Superego's own for none. */
  const kindTitle = (kind: string | undefined) => kind ? kinds.get(kind)?.title ?? kind : `${options.app.name}'s own agent`

  /**
   * The runner task of agent kind `kind` (`agentKind`), for a thread going `without` these extensions: undefined when no
   * extension here has it, its extension is off here, or the thread goes without it.
   */
  function runnerOf(kind: string, without: ReadonlySet<string>) {
    const found = kinds.get(kind)
    return found && !without.has(found.owner) && isOffered(found.owner) ? found.runner : undefined
  }

  /**
   * Every thread's agent has this: it tells extensions' `toolCalls` of each call that ended, without waiting for them
   * or letting them change the result. Not an extension of its own, so nothing goes without it.
   */
  const toolCallsPart = defineExtension({
    name: 'tool-calls',
    hooks: [hook(ToolTask, {
      afterTool(call, result, api) {
        const id = String(api.conversationId)
        if (!toolWatchers.length) return undefined
        // What the model is told: the output's text, then what went wrong (an error's message comes as a diagnostic).
        const text = [
          ...(result.output ?? []).flatMap((block) => block.type === 'text' ? [block.text] : []),
          ...(result.diagnostics ?? []).map((d) => d.message),
        ].join('\n')
        tellToolCall({
          thread: id,
          call: { id: call.id, name: call.name, args: call.arguments as Json },
          result: { isError: Boolean(result.isError), ...(text ? { text } : {}) },
        })
        return undefined
      },
    })],
  })
  registry.install(toolCallsPart)
  /**
   * Tell extensions' `toolCalls` of a call that ended, without waiting for them: those for its thread. From pi's tool
   * round (`toolCallsPart`), and from an agent kind's runner for its agent's own calls (`reportToolCall`).
   */
  function tellToolCall(record: ToolCallRecord) {
    const m = host.mounted.get(record.thread)
    if (!m || !toolWatchers.length) return
    const without = withoutFor(record.thread, m.meta)
    for (const watcher of toolWatchers) {
      if (!appliesTo(watcher, without, m.meta)) continue
      void Promise.resolve().then(() => watcher.value(record)).catch((error: unknown) => console.error(`Extension ${watcher.owner}: toolCalls failed:`, error))
    }
  }

  // The core's own: extensions' data views (`superego.view`), as the window draws them (DataViewInfo[]).
  const setViews = values.core(DATA_VIEWS, [])
  /** Each with the profiles it's for (a profile's: their folders, which change as profiles share it). */
  const dataViews: { info: DataViewInfo; profiles?: Set<string> }[] = []
  /** Tell watchers the views as they are now: a profile's only once a profile has it. */
  const publishViews = () => {
    setViews(dataViews.filter((v) => !v.profiles || v.profiles.size).map((v) => v.profiles ? { ...v.info, profiles: [...v.profiles] } : v.info))
  }

  /** Whether a daemon extension is set up and switched on here. */
  const isOffered = (name: string) => {
    const r = records.get(name)
    return Boolean(r && r.kind === 'daemon' && r.status === 'ready' && isSwitchedOn(r.about))
  }
  /** The extensions set up and on: those switched off on this machine aren't offered. */
  const offered = () => [...records.values()]
    .filter((r): r is DaemonRecord => r.kind === 'daemon' && r.status === 'ready' && isSwitchedOn(r.about))
    .map((r) => ({ ...manifestOf(r.about), ...(r.about.title ? { title: r.about.title } : {}) }))
  /**
   * What this daemon offers, as `hello` says and `features.changed` keeps current: the protocol's features, and every
   * extension set up now but those switched off on this machine, each at its version.
   */
  const offer = () => ({ features: [...FEATURES] as string[], extensions: offered() })
  let announcedOffer = ''
  let announcing = false
  /**
   * Tell every client what this daemon offers, once it changed (after whatever changed it settles). Not once it's
   * restarting or closing: its extensions going then are its end, and a client asking after them would be refused.
   */
  function announce() {
    const stopping = () => host.state.restarting || host.state.closing
    if (announcing || stopping()) return
    announcing = true
    queueMicrotask(() => {
      announcing = false
      if (stopping()) return
      const now = offer()
      if (JSON.stringify(now) === announcedOffer) return
      announcedOffer = JSON.stringify(now)
      for (const peer of connections) peer.notify('features.changed', now)
    })
  }

  /** Take channels of `kind` on a connection: looked up as they're opened, so one gone since is refused. */
  const acceptChannels = (peer: RpcPeer, kind: string) => Channels.of(peer).accept(kind, (channel, params) => {
    const accept = channelKinds.get(kind)
    if (!accept) throw new RpcError('unknown_channel', `No channel of kind ${kind} here`)
    return accept(channel, params)
  })

  const named = (extension: string, name: string) => {
    if (!name.startsWith(`${extension}.`)) throw new Error(`Extension ${extension} must name things "${extension}.<name>", not "${name}"`)
    return name
  }

  // ── Provider keys ──────────────────────────────────────────────────────────────────────────────────────────────────
  // Who may read another provider's key (`providerKey`, a provider in `providerKeys`): the user's say, kept, and what
  // the window asks them now (KEY_ASKS), each a first read of an extension waiting for the answer.

  const grants = new ProviderGrants(options.dataDir)
  const setKeyAsks = values.core(KEY_ASKS, [])
  /** The asks waiting, by extension and provider: what the window shows, and each read waiting on it. */
  const keyAsks = new Map<string, { ask: KeyAsk; waiting: Set<(granted: boolean | undefined) => void> }>()
  const publishKeyAsks = () => setKeyAsks([...keyAsks.values()].map((a): KeyAsk => a.ask) as Json)
  /** How long a first read waits for the user's answer before it fails (the ask stays until it's answered). */
  const KEY_ASK_WAIT = 5 * 60_000
  /**
   * Ask the user whether `ask.extension` may read `ask.provider`'s key, once however many reads wait on it: their answer
   * (true, allowed), or false once refused, or undefined when it's waited `KEY_ASK_WAIT` or the extension is torn down.
   */
  function askForKey(ask: Omit<KeyAsk, 'at'>, signal: AbortSignal): Promise<boolean | undefined> {
    const id = `${ask.extension}\0${ask.provider}`
    let entry = keyAsks.get(id)
    if (!entry) {
      keyAsks.set(id, entry = { ask: { ...ask, at: Date.now() }, waiting: new Set() })
      publishKeyAsks()
    }
    const waiting = entry.waiting
    return new Promise((resolve) => {
      const done = (granted: boolean | undefined) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', gone)
        waiting.delete(done)
        resolve(granted)
      }
      const timer = setTimeout(() => done(undefined), KEY_ASK_WAIT)
      timer.unref?.()
      // Torn down: its asks go with it.
      const gone = () => {
        done(undefined)
        if (keyAsks.get(id)?.waiting === waiting) { keyAsks.delete(id); publishKeyAsks() }
      }
      if (signal.aborted) return gone()
      signal.addEventListener('abort', gone, { once: true })
      waiting.add(done)
    })
  }
  /** The user's answer for an extension and a provider: kept, and told to the reads waiting on it. */
  async function grantKey(extension: string, provider: string, granted: boolean) {
    await grants.set(extension, provider, granted)
    const id = `${extension}\0${provider}`
    const entry = keyAsks.get(id)
    if (entry) {
      keyAsks.delete(id)
      publishKeyAsks()
      for (const done of [...entry.waiting]) done(granted)
    }
    settings.invalidate()
  }
  router.register(defineAction({
    id: 'extensions.grantKey', title: "Let an extension read a provider's key", expose: ['ui', 'cli'], consent: true,
    description: "Allow (`granted: true`) or refuse and revoke (`false`) an extension reading a provider's API key it declared in its providerKeys.",
    params: obj({ extension: str(), provider: str(), granted: bool() }),
    async run({ extension, provider, granted }) { await grantKey(extension, provider, granted); return null },
  }))
  /**
   * Who reads a provider's key, or asks to: the bundled extensions that declare it (they read without asking), and
   * every other that declares it now or was answered before, with the answer.
   */
  function readersOf(provider: string): KeyReader[] {
    const readers = new Map<string, KeyReader>()
    for (const record of records.values()) {
      if (record.kind !== 'daemon' || !record.keys?.includes(provider)) continue
      const always = !record.profiles && (record.source === 'core' || record.source === 'bundled')
      const granted = grants.get(record.about.name, provider)
      readers.set(record.about.name, { extension: record.about.name, title: record.about.title ?? record.about.name, ...(always ? { always: true as const } : granted !== undefined ? { granted } : {}) })
    }
    for (const [extension, given] of Object.entries(grants.all())) {
      if (readers.has(extension) || given[provider] === undefined) continue
      readers.set(extension, { extension, title: records.get(extension)?.about.title ?? extension, granted: given[provider] })
    }
    return [...readers.values()].sort((a, b) => a.title.localeCompare(b.title))
  }
  host.agent.useReaders(readersOf)
  /** The keys an extension listed in Settings → Extensions & MCP reads, each with its provider's name and the user's say. */
  const keysOf = (name: string) => {
    const record = records.get(name)
    if (record?.kind !== 'daemon' || !record.keys?.length) return []
    const always = record.source === 'core' || record.source === 'bundled'
    return record.keys.map((provider) => {
      const granted = grants.get(name, provider)
      return { provider, name: host.agent.providerName(provider) ?? provider, ...(always ? { always: true } : granted !== undefined ? { granted } : {}) }
    })
  }

  /**
   * The settings sections daemon halves declare (`settings`), by the half's name: registered while anything holds them
   * (the half set up, or the profile host for a profile the user can pick, not set up yet), as the last to declare them
   * says. One file's: another file's half of the same name declaring them is refused.
   */
  const declared = new Map<string, { file: string; said: string; holders: number; undo: () => void }>()
  /**
   * Hold `extension`'s declared sections (from `file`) registered, until the returned release; and its providers
   * (`providers`), listed in Settings → Models & Providers.
   */
  function declareSettings(extension: DaemonExtension, file: string): () => void {
    const { name } = extension
    if (!extension.settings?.length && !extension.providers?.length) return () => {}
    let entry = declared.get(name)
    if (entry && entry.file !== file) throw new Error(`Extension ${name}: its settings are declared by ${entry.file} already`)
    const said = JSON.stringify([extension.settings, extension.providers, extension.title])
    if (entry?.said !== said) {
      const owns = (key: string) => key === name || key.startsWith(`${name}.`)
      for (const section of extension.settings ?? []) {
        for (const key of [section.id, ...section.settings.map((s) => s.key)]) {
          if (!owns(key)) throw new Error(`Extension ${name} must name its settings "${name}.<key>", not "${key}"`)
        }
      }
      const specs = (extension.settings ?? []).map(({ settings: list, ...section }): SectionSpec => ({
        ...section,
        settings: list.map(({ hidden, type, default: initial, ...setting }) => ({
          ...setting, ...(hidden ? { hidden: () => true } : {}),
          ...(type.type === 'secret' ? { type } : { type, default: initial ?? null }),
        }) as SettingSpec),
      }))
      // Another version of them goes first; if this one is refused, none is left.
      entry?.undo()
      const undos: (() => void)[] = []
      const undo = () => { for (const step of undos.splice(0)) step() }
      try {
        for (const spec of specs) undos.push(settings.register(spec))
        if (extension.providers?.length) undos.push(host.agent.declareProviders({ name, title: extension.title ?? name }, extension.providers))
      } catch (error) {
        undo()
        declared.delete(name)
        throw error
      }
      if (entry) Object.assign(entry, { said, undo })
      else declared.set(name, entry = { file, said, holders: 0, undo })
    }
    const held = entry
    held.holders++
    let released = false
    return () => {
      if (released) return
      released = true
      if (--held.holders || declared.get(name) !== held) return
      declared.delete(name)
      held.undo()
    }
  }

  /**
   * Set up a daemon half: a bundled one (for the daemon's life), or a profile's (`agent` then adds to the
   * selection of the profiles that have it, `profiles`: their folders). Everything it registers is its own, and the
   * returned teardown undoes all of it: its agent parts, actions, values, status, settings, hooks and its name.
   * `agentExtension` installs an agent part, and gives it to every thread it's for when `always`: the installed part
   * (a profile's are renamed), how to undo it, and how to put another in its place.
   */
  async function setUp(extension: DaemonExtension, agentExtension: (extension: Extension, always: boolean) => Installed, profiles?: Set<string>, from: Source = { source: 'bundled' }): Promise<() => Promise<void>> {
    const report = (state: 'failed' | 'refused' | 'timed out', error: string) => {
      failures.set(from.file ?? extension.name, { ...manifestOf(extension), ...(extension.title ? { title: extension.title } : {}), source: from.source, ...(from.file ? { file: from.file } : {}), ...(profiles ? { profiles: [...profiles] } : {}), state, error, registered: {}, watches: [] })
    }
    const refuse = (why: string) => { report('refused', why); return new Error(why) }
    if (!/^[a-z][a-z0-9-]*$/.test(extension.name)) throw refuse(`Extension name "${extension.name}" must be lowercase letters, digits and dashes`)
    if (RESERVED.has(extension.name)) throw refuse(`The name ${extension.name} is the core's own`)
    if (records.has(extension.name)) throw refuse(`An extension named ${extension.name} is already set up`)
    // One whose versions don't read, or that needs an extension API this host isn't, is refused before it runs.
    const problem = contractProblem(extension)
    if (problem) throw refuse(problem)
    // What it registers, for the inspector: kept while it's set up.
    const taken = Object.keys(extension.panes ?? {}).find((kind) => described(kind, profiles))
    if (taken) throw refuse(`Pane kind ${taken} is already described`)
    const registered = new Map<string, string[]>()
    const note = (kind: string, what: string) => { registered.set(kind, [...registered.get(kind) ?? [], what]) }
    const keys = Array.isArray(extension.providerKeys) ? [...new Set(extension.providerKeys.filter((p): p is string => typeof p === 'string' && p !== ''))] : []
    const record: DaemonRecord = { kind: 'daemon', status: 'loading', about: aboutOf(extension), source: from.source, ...(from.file ? { file: from.file } : {}), ...(profiles ? { profiles } : {}), registered, ...(keys.length ? { keys } : {}) }
    for (const kind of Object.keys(record.about.panes ?? {})) note('pane kinds', kind)
    records.set(extension.name, record)
    // Everything it registers goes through its lifetime: undone together at teardown, and refused after.
    const life = new Lifetime(`Extension ${extension.name}`)
    const undo = (step: () => unknown, what: string) => life.add(step, what)
    /** Its project settings declared now, by key: how to withdraw each; all withdrawn at teardown. */
    const declaredProjectSettings = new Map<string, () => void>()
    /** Its watches of threads on other machines open now: each ended at teardown, or once its own end is called. */
    const threadWatches = new Set<() => void>()
    undo(() => { records.delete(extension.name); invalidateMachineOff(); announce() }, 'its name')
    // One step at teardown for each (not one per declaration or watch: a setting declared again and again as its choices
    // change, or watches started and ended as lanes come and go, would pile them up for the extension's life).
    undo(() => {
      for (const withdraw of declaredProjectSettings.values()) withdraw()
      declaredProjectSettings.clear()
    }, 'its project settings')
    undo(() => { for (const end of [...threadWatches]) end() }, 'its watches of threads on other machines')
    try {
      undo(declareSettings(extension, from.file ?? extension.name), 'its declared settings')
    } catch (error) {
      await life.dispose()
      throw refuse((error as Error).message)
    }
    for (const section of extension.settings ?? []) note('settings', section.id)
    for (const provider of extension.providers ?? []) note('providers', provider.id)
    for (const provider of keys) note('provider keys', provider)
    /** Whether a profile has this half: set up for it now, or listed by it (or what it extends) all the same. */
    const isMine = async (ref: ProfileRef) => Boolean(profiles?.has(ref.dir) || (from.file && await later.profiles().lists(ref, from.file)))
    const ownKey = (key: string) => {
      if (key !== extension.name && !key.startsWith(`${extension.name}.`)) throw new Error(`Extension ${extension.name} must name its settings "${extension.name}.<key>", not "${key}"`)
    }
    /** Keep something it registered about threads in `list`, as its own, until it's torn down. */
    function own<T>(list: Owned<T>[], value: T, what: string) {
      life.live(what)
      const entry: Owned<T> = { value, owner: extension.name, ...(profiles ? { profiles } : {}) }
      list.push(entry)
      undo(() => { list.splice(list.indexOf(entry), 1); changed() }, what)
    }
    /** A data view's pane kind, told to the agent as this extension's. */
    function describePane(kind: string, about: string) {
      if (described(kind, profiles)) throw new Error(`Pane kind ${kind} is already described`)
      own(viewPanes, { kind, about }, `the pane kind ${kind}`)
      note('pane kinds', kind)
    }
    const threads = later.threads()
    /** Its folder, once made (`dir`). */
    let made: string | undefined
    /** What records the user's consent (`what`, if anything) is never an extension's to give. */
    const refuseConsent = (what: string | undefined) => { if (what) throw consentRefused(what) }
    const ownSecret = (key: string) => {
      if (!key.startsWith(`${extension.name}.`)) throw new Error(`Extension ${extension.name} reads its own secrets, "${extension.name}.<key>", not "${key}"`)
      return key
    }
    /** The pages it holds (`pages.attach`): let go of at teardown. */
    const driven = new Set<PageSession>()
    /** Pages (driving one, ending the user's take-over of one) are a bundled extension's, never a profile's. */
    const refusePages = () => {
      if (profiles || from.source === 'profile') throw new Error(`Extension ${extension.name}: only a bundled extension drives pages, not a profile's`)
    }
    undo(() => Promise.all([...driven].map((session) => session.detach())), 'its pages')
    const api: DaemonApi = {
      app: options.app,
      machine: { ...host.machine, get name() { return host.machineName() } },
      dataDir: options.dataDir,
      get dir() {
        if (made) return made
        const dir = extensionDir(extension.name)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        // Already there with other permissions (made by hand, say): only the user's, as it says.
        chmodSync(dir, 0o700)
        return made = dir
      },
      jsonFile(name, fileOptions) {
        life.live(`the JSON file ${name}`)
        const file = openJsonFile(() => api.dir, name, extension.name, fileOptions)
        // After its cleanup (added later, so undone first), which may save once more.
        undo(() => file.close(), `the JSON file ${name}`)
        return { get path() { return file.path }, get bad() { return file.bad }, read: file.read, save: file.save, settled: file.settled }
      },
      secrets: {
        get: async (key) => settings.secret(ownSecret(key)),
        onChange(key, listener) {
          life.live('a secret listener')
          ownSecret(key)
          undo(settings.onSecretChange((changed) => { if (changed === key) listener() }), 'a secret listener')
        },
      },
      agentsDir: host.agentsDir,
      loginEnv: host.loginEnv,
      async providerKey(provider, { ask = true } = {}) {
        // A provider's key is the user's money: code that ships with the app reads any, an extension its own providers',
        // and another's only once the user says so.
        const bundled = !profiles && (from.source === 'core' || from.source === 'bundled')
        if (bundled || host.agent.ownerOf(provider) === extension.name) return host.agent.providerKey(provider)
        const title = extension.title ?? extension.name
        const name = host.agent.providerName(provider) ?? provider
        if (!keys.includes(provider)) throw new RpcError('not_allowed', `Extension ${extension.name} reads only the keys it declares: add '${provider}' to its providerKeys`)
        const where = profiles || from.source === 'profile' ? `Settings → Models & Providers, on ${name}'s row` : `Settings → Extensions & MCP, on ${title}'s row`
        const granted = grants.get(extension.name, provider)
        if (granted === true) return host.agent.providerKey(provider)
        if (granted === false) throw new RpcError('not_allowed', `${title} isn't allowed your ${name} API key: allow it in ${where}`)
        if (!ask) throw new RpcError('not_allowed', `${title} isn't allowed your ${name} API key yet: allow it in ${where}`)
        if (await askForKey({ extension: extension.name, title, provider, name }, life.signal)) return host.agent.providerKey(provider)
        throw new RpcError('not_allowed', `${title} isn't allowed your ${name} API key: allow it in ${where}`)
      },
      async providerSignIn(provider) {
        // The token is the user's account, not a key they gave: only code that ships with the app has requests made
        // with it, and only to the API it's for.
        const bundled = !profiles && (from.source === 'core' || from.source === 'bundled')
        if (!bundled) throw new RpcError('not_allowed', `Extension ${extension.name}: only a bundled extension makes requests with a sign-in, not ${profiles || from.source === 'profile' ? "a profile's" : 'an installed one'}`)
        if (!SIGN_IN_ROUTES[provider]) throw new RpcError('unsupported', `No requests are made with ${provider}'s sign-in`)
        if (!await host.agent.signedIn(provider)) return undefined
        return {
          async fetch(path, init) {
            const response = await host.agent.signInFetch(provider, path, init)
            if (!response) throw new RpcError('not_signed_in', `Signed out of ${host.agent.providerName(provider) ?? provider}: sign in again in Settings → Models & Providers`)
            return response
          },
        }
      },
      images: {
        async fit({ data, mimeType }, limits) {
          // A Uint8Array of its own: a Buffer's slice shares Node's pool, which a worker can't be handed.
          const bytes = Buffer.from(data, 'base64')
          const fitted = await host.agent.images.processor.prepare(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length).slice(), mimeType, { ...DEFAULT_IMAGE_LIMITS, ...limits })
          return fitted && { data: fitted.data, mimeType: fitted.mimeType, ...(fitted.resized ? { resized: fitted.resized } : {}) }
        },
      },
      signal: life.signal,
      problem(message) {
        // Said after its teardown too (work it started that failed on its way out): logged, and kept as any problem.
        reportProblem(extension.name, String(message).trim() || 'Something went wrong (no message given)')
      },
      agent(agentPart, { always = true } = {}) {
        life.live(`the agent part ${agentPart.name}`)
        const name = agentPart.name
        const given = chosenParts.get(extension.name) ?? new Map<string, Extension>()
        if (!always && given.has(name)) throw new Error(`Extension ${extension.name} already gives an agent part named ${name}`)
        note('agent parts', always ? name : `${name} (only where its agentFor or agentParts gives it)`)
        const part = agentExtension(agentPart, always)
        if (!always) chosenParts.set(extension.name, given.set(name, part.installed))
        let removed = false
        const remove = () => {
          if (removed) return
          removed = true
          part.undo()
          if (always) return
          given.delete(name)
          if (!given.size && chosenParts.get(extension.name) === given) chosenParts.delete(extension.name)
        }
        undo(remove, 'an agent part')
        return Object.assign(() => remove(), {
          replace(next: Extension) {
            life.live(`the agent part ${name}`)
            if (removed) throw new Error(`Extension ${extension.name}: the agent part ${name} was removed`)
            if (next.name !== name) throw new Error(`Extension ${extension.name}: the agent part ${name} can only be replaced by one of the same name, not ${next.name}`)
            const installed = part.replace(next)
            if (!always) given.set(name, installed)
          },
          remove,
        })
      },
      agentKind({ name, runner, menu, profile, describe, compact }) {
        life.live(`the agent kind ${name}`)
        if (name !== extension.name && !name.startsWith(`${extension.name}.`)) throw new Error(`Extension ${extension.name} must name its agent kinds "${extension.name}" or "${extension.name}.<kind>", not "${name}"`)
        if (kinds.has(name)) throw new Error(`Agent kind ${name} is already there`)
        // Installed as a part no thread is given: its task is in the registry, for the threads whose runner it is.
        const part = agentExtension(defineExtension({ name: `${name}:runner`, tasks: [runner] }), false)
        kinds.set(name, { runner: runner.definition.name, owner: extension.name, title: extension.title ?? extension.name, ...(menu ? { menu } : {}), ...(profile ? { profile } : {}), ...(describe ? { describe } : {}), ...(compact ? { compact } : {}) })
        undo(() => { kinds.delete(name); part.undo() }, 'an agent kind')
        note('agent kinds', name)
      },
      agentParts(add) { own(adders, add as (typeof adders)[number]['value'], 'an agentParts'); note('agentParts', 'an agentParts') },
      auth: {
        flow(to, run) {
          life.live('a sign-in flow')
          const flow = host.flows.start((event) => to.notify('auth.event', { flow, event }), run, life.signal)
          return { flow }
        },
      },
      settings: {
        register(section) {
          life.live(`the settings ${section.id}`)
          ownKey(section.id)
          for (const setting of section.settings) ownKey(setting.key)
          if (section.value !== undefined) ownKey(section.value)
          note('settings', section.id)
          undo(settings.register(section), 'settings')
        },
        get: (key) => settings.get(key),
        async retire(key) {
          life.live(`retiring the setting ${key}`)
          ownKey(key)
          if (settings.spec(key)) throw new Error(`Setting ${key} is declared: only one no section declares is retired`)
          let was: Json | undefined
          await settings.migrate((values) => {
            if (!(key in values)) return undefined
            const { [key]: value, ...rest } = values
            was = value
            return rest
          })
          return was
        },
        // A section drawn from a live value has it as its data here, as it is now.
        snapshot: async () => {
          const snapshot = await settings.snapshot()
          return { ...snapshot, sections: snapshot.sections.map((section) => section.value ? { ...section, data: values.current(section.value) } : section) }
        },
        onChange: (listener) => { life.live('a settings listener'); undo(settings.onChange(listener), 'a settings listener') },
      },
      action: (action) => { life.live(`the action ${action.id}`); undo(router.register({ ...action, id: named(extension.name, action.id) }), 'an action'); note('actions', action.keys ? `${action.id} (${action.keys})` : action.id) },
      // The user's consent (allowing code, letting devices in, a secret) is theirs alone: no extension gives it for them,
      // as no agent does (the router refuses it to `extension`).
      dispatch: (id, params) => router.dispatch(id, params ?? {}, { source: extension.name, by: extension.name, notify: () => {} }, { source: extension.name, extension: extension.name }),
      actions: (exposure) => router.list(exposure),
      async call(id, params) {
        const run = methods.get(id)
        if (!run) throw new Error(`No method ${id} on this machine`)
        return run(params ?? {})
      },
      method(name, run, options = {}) {
        const id = named(extension.name, name)
        life.live(`the method ${id}`)
        if (methods.has(id) || router.has(id)) throw new Error(`Method ${id} is already defined`)
        const parse = paramsParser(id, options.params)
        methods.set(id, async (params: unknown) => run(parse(params) as never))
        undo(() => { methods.delete(id) }, 'a method')
        note('methods', id)
      },
      channel(kind, accept) {
        const id = named(extension.name, kind)
        life.live(`the channel ${id}`)
        if (channelKinds.has(id)) throw new Error(`Channel ${id} is already accepted`)
        channelKinds.set(id, accept)
        for (const peer of connections) acceptChannels(peer, id)
        undo(() => { channelKinds.delete(id) }, 'a channel')
        note('channels', id)
      },
      view(id, declared) {
        const name = named(extension.name, id)
        life.live(`the view ${name}`)
        const problem = dataViewProblem(declared)
        if (problem) throw new Error(`View ${name} ${problem}`)
        // The places gone with the rail are dropped, said in the log: the rest are taken.
        const view = withoutGonePlaces(declared)
        if (view.fits.length < declared.fits.length) console.warn(`Extension ${extension.name}: view ${name} fits ${declared.fits.join(', ')}; ${declared.fits.filter((p) => !view.fits.includes(p)).join(', ')} went in 5.73, so it's in ${view.fits.join(', ')}`)
        const source = view.value ?? view.method!
        if (!source.startsWith(`${extension.name}.`)) throw new Error(`View ${name} must read a value or method of ${extension.name}'s, not ${source}`)
        if (dataViews.some((v) => v.info.id === name)) throw new Error(`View ${name} is already declared`)
        // A profile's show only in its threads; but a `window` view of the user's own profile's is the window's, as a
        // bundled extension's is (data, so no code of the profile's runs there).
        const windows = !profiles || (from.scope === 'user' && view.context === 'window')
        const fits = view.fits
        const entry = { info: { ...view, fits, id: name, extension: extension.name }, ...(windows ? {} : { profiles }) }
        dataViews.push(entry)
        publishViews()
        note('views', `${name} (${fits.join(', ')}; from ${source})`)
        undo(() => { dataViews.splice(dataViews.indexOf(entry), 1); publishViews() }, 'a view')
        // Told to the agent as a pane kind it can open, when it says what it shows.
        if (view.about && view.context === 'thread' && fits.includes('pane')) describePane(name, view.about)
      },
      value<T extends Json>(key: string, initial: T): LiveValue<T> {
        const name = named(extension.name, key)
        life.live(`the value ${name}`)
        const value = values.publish(name, initial, life)
        note('values', name)
        return value
      },
      scopedValue<T extends Json>(key: string, initial: T): ScopedValue<T> {
        const name = named(extension.name, key)
        life.live(`the value ${name}`)
        const value = values.publishScoped(name, initial, life)
        note('values', `${name} (scoped)`)
        return value
      },
      profileKey(key, spec) {
        life.live(`the profile key ${key}`)
        if (profiles) throw new Error(`Profile key ${key}: only a bundled extension takes profile keys, not a profile's`)
        if (!/^[a-z][A-Za-z0-9]*$/.test(key)) throw new Error(`Profile key ${key} must be a word in camelCase`)
        if (CORE_KEYS.has(key)) throw new Error(`Profile key ${key} is the core's own`)
        const taken = host.profileKeys.get(key)
        if (taken) throw new Error(`Profile key ${key} is ${taken.owner}'s already`)
        const entry = { ...spec, owner: extension.name }
        host.profileKeys.set(key, entry)
        note('profile keys', key)
        undo(() => { if (host.profileKeys.get(key) === entry) host.profileKeys.delete(key) }, 'a profile key')
      },
      projectSetting(setting) {
        life.live(`the project setting ${setting.key}`)
        if (!(registered.get('project settings') ?? []).includes(setting.key)) note('project settings', setting.key)
        // Declared again (its choices changed): it replaces the one before.
        const declared = host.projects.declareSetting(extension.name, setting)
        declaredProjectSettings.set(setting.key, declared)
        // Withdraws this declaration, while it's the one in place: one declared since has replaced it.
        return () => {
          if (declaredProjectSettings.get(setting.key) !== declared) return
          declared()
          declaredProjectSettings.delete(setting.key)
        }
      },
      projects: {
        list: () => host.projects.list(),
        get: (id) => host.projects.get(id),
        of: (dir) => host.projects.of(dir),
        update: (id, patch) => host.projects.update(id, patch),
        onCreated(listener) {
          life.live('a new project listener')
          // One that throws is the extension's problem, said where its others are: the project is made all the same.
          undo(host.projects.onCreated((made) => {
            const failed = (error: unknown) => reportProblem(extension.name, `projects.onCreated failed for project ${made.name}: ${error instanceof Error ? error.message : String(error)}`)
            try {
              const done = listener(made) as unknown
              if (done instanceof Promise) done.catch(failed)
            } catch (error) {
              failed(error)
            }
          }), 'a new project listener')
        },
      },
      status(contribute) { own(contributors, contribute, 'a status'); note('status', 'a status') },
      beforeSend(transform) { own(transforms, transform, 'a send transform'); note('beforeSend', 'a send transform') },
      mention(kind, resolve, options = {}) {
        life.live(`the mention kind ${kind}`)
        const problem = mentionKindProblem(kind)
        if (problem) throw new Error(`Extension ${extension.name}: ${problem}`)
        const noun = options.noun?.trim()
        if (options.noun !== undefined && (!noun || /[\n:,.]/.test(noun))) throw new Error(`Extension ${extension.name}: mention kind ${kind}'s noun ${JSON.stringify(options.noun)} must be a few words, with no colon, comma, full stop or line break`)
        const taken = mentionKinds.find((m) => m.value.kind === kind && m.profiles === profiles)
        if (taken) throw new Error(`Mention kind ${kind} is ${taken.owner}'s already`)
        own(mentionKinds, { kind, resolve, ...(noun ? { noun } : {}) }, `the mention kind ${kind}`)
        note('mention kinds', kind)
      },
      mentionResolver: (kind, thread) => mentionResolver(kind, thread),
      invalidate() { changed(); later.threads().heedStatus() },
      thread(hooks) { own(threadHooks, hooks as ThreadHooks, 'thread hooks'); note('thread hooks', Object.keys(hooks).join(', ')) },
      state<T extends Json>(options: { publish?: { key: string; empty: T } } = {}) {
        const name = extension.name
        const get = async (id: string) => stateOf(await threads.metaOf(id), name) as T | undefined
        // Published: each thread's, as a scope of a live value, read in when it's first watched.
        let published: { changed(scope: string, value: Json | undefined): void } | undefined
        if (options.publish !== undefined) {
          const value = named(extension.name, options.publish.key)
          life.live(`the value ${value}`)
          // No such thread: nothing there, as a thread without state; any other failure is logged, and left unread.
          const read = (id: string) => get(id).catch((error: unknown) => { if (error instanceof RpcError && error.kind === 'not_found') return undefined; throw error })
          published = values.publishBacked(value, read, options.publish.empty, life)
          note('values', `${value} (scoped, from its state)`)
        }
        const edit = async (id: string, change: (current: T | undefined) => T | undefined) => {
          let now: T | undefined
          await threads.editState(id, name, (current) => now = change(current as T | undefined))
          published?.changed(id, clone(now))
        }
        return {
          get,
          set: (id: string, next: T | undefined) => edit(id, () => next),
          update: (id: string, change: (current: T | undefined) => T | undefined) => edit(id, change),
        }
      },
      facts(describe) {
        if (extension.name === WAITING_FACT) throw new Error(`facts.${WAITING_FACT} is the core's: an extension named ${WAITING_FACT} can't say facts`)
        if (factSources.some((f) => f.owner === extension.name)) throw new Error(`Extension ${extension.name} already says its facts`)
        own(factSources, describe as (typeof factSources)[number]['value'], 'facts')
        note('facts', 'facts')
        changed()
      },
      waiting(count) {
        own(waitingSources, count as (typeof waitingSources)[number]['value'], 'waiting')
        note('waiting', 'waiting')
        changed()
      },
      quiet(describe) {
        own(quietSources, describe as (typeof quietSources)[number]['value'], 'quiet')
        note('quiet', 'quiet')
        changed()
      },
      recap(describe) { own(recaps, describe, 'a recap'); note('recap', 'a recap') },
      toolCalls(watch) { own(toolWatchers, watch, 'a toolCalls watcher'); note('toolCalls', 'a toolCalls watcher') },
      reportToolCall(record) {
        life.live('a tool call')
        const kind = host.mounted.get(record.thread)?.meta.agent
        if (!kind || kinds.get(kind)?.owner !== extension.name) throw new Error(`Extension ${extension.name}: thread ${record.thread} isn't run by an agent kind of its own, so it can't report its tool calls`)
        tellToolCall(record)
      },
      agentFor(choose) { own(choosers, choose as (typeof choosers)[number]['value'], 'an agentFor'); note('agentFor', 'an agentFor'); changed() },
      extensions: () => switchable().map((about) => ({
        name: about.name, ...(about.title ? { title: about.title } : {}), ...(about.description ? { description: about.description } : {}),
        ...(about.version !== undefined ? { version: about.version } : {}), optional: !about.required,
        on: isSwitchedOn(about), ...(about.secrets ? { secrets: [...about.secrets] } : {}),
      })),
      threads: {
        ...threads.apiFor(extension.name, extension.title),
        // Its own: the threads of the profiles that have it, set up for them yet or not.
        async list({ mine, ...rest } = {}) {
          if (mine && !profiles) throw new Error(`Extension ${extension.name}: only a profile's half has threads of its own (threads.list({ mine }))`)
          const all = await threads.list(rest)
          if (!mine) return all
          const its = await Promise.all(all.map((t) => t.profile ? isMine(t.profile) : false))
          return all.filter((_, i) => its[i])
        },
      },
      profiles: {
        async defaultFor(cwd) {
          const ref = await later.profiles().defaultRefFor(host.folderOf(cwd))
          return ref && profiles ? { ...ref, mine: await isMine(ref) } : ref
        },
        async find(cwd, name) {
          const ref = listProfiles(host.folderOf(cwd), host.profileSources.roots()).find((p) => p.name === name)
          return ref && profiles ? { ...ref, mine: await isMine(ref) } : ref
        },
      },
      machines: {
        list: () => later.relay().entries().slice(1),
        // For this extension: refused there what records the user's consent, as its `dispatch` is here.
        call: (machine, method, params) => later.relay().call(machine, method, params ?? {}, { extension: extension.name }),
        // One reached by running a command is the user's consent to give, as `dispatch` is refused it.
        add: async (machine) => { refuseConsent(machineConsent(machine)); return later.relay().list.add(machine) },
        update: async (id, patch) => { refuseConsent(machineConsent(patch)); return later.relay().list.update(id, patch) },
        remove: (id) => later.relay().list.remove(id),
        // As this extension: the far machine judges its `project.get` as it would the extension's own call.
        git: {
          mirror: (machine, at) => machineGits.mirror(machine, at, { extension: extension.name }),
          fetch: (machine, at) => machineGits.fetch(machine, at, { extension: extension.name }),
        },
        watchThreads(machine, listener) {
          life.live('a watch of threads on another machine')
          // One that throws is the extension's problem, said where its others are: the watch goes on.
          const told = life.guard(`threads of ${machine}`, (threads: ThreadInfo[] | null) => {
            try { listener(threads) } catch (error) { reportProblem(extension.name, `watchThreads' listener failed: ${error instanceof Error ? error.message : String(error)}`) }
          })
          // A watch that won't open while the machine is up is the extension's problem too, said as it's tried again.
          const label = () => later.relay().entries().find((m) => m.id === machine)?.label ?? machine
          let stop: (() => void) | undefined = later.relay().watchThreads(machine, told, {
            failed: (error) => reportProblem(extension.name, `Watching ${label()}'s threads failed, so changes there are heard late; it's tried again while ${label()} is connected: ${error instanceof Error ? error.message : String(error)}`),
          })
          const end = () => { stop?.(); stop = undefined; threadWatches.delete(end) }
          threadWatches.add(end)
          return end
        },
      },
      complete: (request) => later.threads().complete(request, { signal: life.signal }),
      pages: {
        async attach(pane) {
          life.live('a page')
          refusePages()
          const session = await later.pages().attach(pane)
          // Let go of as it's torn down, unless it ended already.
          driven.add(session)
          session.signal.addEventListener('abort', () => driven.delete(session), { once: true })
          return session
        },
        // A still is the app's to take under its rules for the thread, as the agent's use of a page is: anyone may ask.
        capture: (thread, { url, width = 1280, height = 800, ...rest }) => { life.live('a still of a page'); return later.pages().capture(thread, { url, width, height, ...rest }) },
        // Ending the user's take-over is as much the app's rule as driving: bundled extensions only.
        handBack: async (thread, pane) => { refusePages(); return later.pages().handBack(thread, pane) },
        // Which sites the agent may use is the user's to say: asked by a bundled extension, never a profile's.
        site: async (thread, url) => { refusePages(); return later.pages().site(thread, url) },
        allow: async (thread, site) => { refusePages(); return later.pages().allow(thread, site) },
        allowUpload: async (thread, site, files) => { refusePages(); return later.pages().allowUpload(thread, site, files) },
      },
    }
    archiveChecks.set(api, threads.archiving)
    /** Torn down: resolves once everything it undoes has finished (see `ended`). */
    /** Torn down, saying why (`signal.reason`): the daemon stopping, else its profile let go of, unless its setup failed. */
    const teardown = (why: TeardownReason = host.state.closing || host.state.restarting ? 'stopping' : 'reload') => ending(extension.name, life.dispose(new Teardown(why)))
    // Given up on when it takes too long: torn down (its signal aborted, what it registered undone, what it registers
    // after refused), so the profiles waiting behind it load. A cleanup it returns after that runs at once.
    const setup = Promise.resolve().then(() => extension.setup?.(api))
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), host.setupTimeout) })
    try {
      const cleanup = await Promise.race([setup, timedOut])
      if (cleanup === 'timeout') {
        void ending(extension.name, setup.then((late) => { if (typeof late === 'function') return late() }).catch((error: unknown) => console.error(`Extension ${extension.name}: its setup, given up on, failed after:`, error)))
        throw Object.assign(new Error(`its setup didn't finish in ${host.inTime}, so it's torn down. Keep setup quick, and don't await work that loads a profile (starting or reading a thread) in it`), { timedOut: true })
      }
      if (cleanup) undo(cleanup, 'a cleanup')
    } catch (error) {
      teardown('failed')
      report((error as { timedOut?: boolean }).timedOut ? 'timed out' : 'failed', error instanceof Error ? error.message : String(error))
      console.error(`Extension ${extension.name} failed to start:`, error)
      throw new Error(`Extension ${extension.name} failed to start: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    } finally {
      clearTimeout(timer)
    }
    // Offered once it's set up: a client that sees it in `hello.extensions` finds its methods there, and one that fails never shows.
    failures.delete(from.file ?? extension.name)
    record.status = 'ready'
    invalidateMachineOff()
    announce()
    return () => teardown()
  }

  /**
   * The resolver of mentions of `kind` that `thread` has (its profile's first, else the app's; none of an extension it
   * goes without): asked, it answers within `mentionLimit`, or undefined (logged).
   */
  function mentionResolver(kind: string, thread: ThreadInfo) {
    const without = new Set(thread.without ?? [])
    const seen = mentionKinds.filter((m) => m.value.kind === kind && !without.has(m.owner) && (!m.profiles || Boolean(thread.profile && m.profiles.has(thread.profile.dir))))
    const found = seen.find((m) => m.profiles) ?? seen[0]
    if (!found) return undefined
    const resolve = async ({ ref, id }: { ref: string; id: string }): Promise<string | undefined> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const said = await Promise.race([
          Promise.resolve().then(() => found.value.resolve({ ref, kind, id, thread: clone(thread) })),
          new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), mentionLimit) }),
        ])
        if (said === 'late') { console.warn(`Extension ${found.owner}: resolving ${ref} took over ${mentionLimit / 1000}s; it's sent as written`); return undefined }
        if (said !== undefined && typeof said !== 'string') { console.warn(`Extension ${found.owner}: resolving ${ref} answered ${typeof said}, not a line of text; it's sent as written`); return undefined }
        return said
      } catch (error) {
        console.error(`Extension ${found.owner}: resolving ${ref} failed:`, error)
        return undefined
      } finally {
        clearTimeout(timer)
      }
    }
    return found.value.noun ? Object.assign(resolve, { noun: found.value.noun }) : resolve
  }

  /** Extensions' teardowns still finishing (a write landing, a process exiting), each given `setupTimeout` at most. */
  const endings = new Set<Promise<void>>()
  function ending(name: string, done: Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.error(`Extension ${name}: its teardown didn't finish in ${host.inTime}; going on without it`)
        resolve()
      }, host.setupTimeout)
    })
    const ended: Promise<void> = Promise.race([done.then(() => {}, () => {}), late]).finally(() => {
      clearTimeout(timer)
      endings.delete(ended)
    })
    endings.add(ended)
    return ended
  }

  /**
   * Set up one of the core's or the bundled daemon halves, for the daemon's life, or one the user installed (`file`),
   * until it's loaded again: each giving every thread its agent parts unless the thread goes without it.
   */
  function setUpBuiltin(extension: DaemonExtension, source: 'core' | 'bundled' | 'installed', file?: string) {
    return setUp(extension, (given, always) => {
      // Given to every thread: as it's loaded, on request or from the start. A part an agentFor or agentParts gives is as it is.
      const part = always ? lazy(given, extension.name) : given
      registry.install(part)
      if (!always) return { installed: part, undo: () => registry.uninstall(part), replace: (next) => { registry.install(next); return next } }
      const entry = { part, owner: extension.name }
      builtins.push(entry)
      return {
        installed: part,
        undo: () => { registry.uninstall(entry.part); builtins.splice(builtins.indexOf(entry), 1) },
        replace: (next) => { const made = lazy(next, extension.name); registry.install(made); entry.part = made; return made },
      }
    }, undefined, { source, ...(file ? { file } : {}) })
  }
  /**
   * An installed extension that didn't get as far as being set up (its module didn't load, or exports no extension of
   * its name): told as a failure of it, by its file, until it sets up (`undefined`, it did).
   */
  function installFailed(file: string, name: string, error: string | undefined) {
    if (error === undefined) return void failures.delete(file)
    failures.set(file, { name, source: 'installed', file, state: 'failed', error, registered: {}, watches: [] })
  }

  /**
   * The core's and the bundled daemon halves that didn't set up (their setup threw or took too long, or they were
   * refused), by name: the daemon carries on without them. Each is said on its row in Settings → Extensions & MCP and in
   * `superego extensions`, its threads' agents are told it's left out, and it's tried again from its row
   * (`extensions.retry`) or as its switch is turned on; set up then, `keep` holds its teardown for the daemon's life.
   */
  const failedBuiltins = new Map<string, { extension: DaemonExtension; source: 'core' | 'bundled'; error: string; on: boolean; keep(teardown: () => Promise<void>): void; trying?: Promise<string | undefined> }>()
  const isOn = (name: string) => settings.get(`extensions.${name}`) !== false
  /**
   * Set up one of the core's or the bundled daemon halves for the daemon's life (`keep` takes its teardown): one that
   * fails is logged and kept as failed (`failedBuiltins`), the daemon going on without it. What went wrong, or
   * undefined once it's set up.
   */
  async function startBuiltin(extension: DaemonExtension, source: 'core' | 'bundled', keep: (teardown: () => Promise<void>) => void): Promise<string | undefined> {
    const name = extension.name
    try {
      keep(await setUpBuiltin(extension, source))
    } catch (error) {
      // What the user reads: its setup's own error (or why it was refused), not the log's wrapping.
      const said = failures.get(name)?.error ?? (error instanceof Error ? error.message : String(error))
      console.error(`Extension ${name} didn't set up, so the daemon carries on without it: ${said}`)
      const was = failedBuiltins.get(name)
      failedBuiltins.set(name, { extension, source, error: said, on: was?.on ?? isOn(name), keep })
      if (was?.error !== said) listChanged()
      return said
    }
    if (failedBuiltins.delete(name)) listChanged()
    return undefined
  }
  /** Try a failed half again, once at a time: what went wrong, or undefined once it's set up. */
  function retry(name: string) {
    const failed = failedBuiltins.get(name)
    if (!failed) return Promise.resolve(undefined)
    return failed.trying ??= startBuiltin(failed.extension, failed.source, failed.keep).finally(() => { failed.trying = undefined })
  }
  /** The failed halves not set up meanwhile, as Settings lists them: what each is, and what went wrong. */
  const failedAbouts = () => [...failedBuiltins.values()].filter(({ extension }) => !records.has(extension.name)).map(({ extension, error }) => ({ ...aboutOf(extension), failed: error }))
  /** The extensions Settings → Extensions & MCP lists: those set up, and those that failed to. */
  const listed = () => [...switchable(), ...failedAbouts()]
  /** The list changed (one failed, or set up after failing): its rows and switches registered again, clients told. */
  let switchesRegistered = false
  function listChanged() {
    if (switchesRegistered) registerSwitches()
    changed()
    announce()
  }
  router.register(defineAction({
    id: 'extensions.retry', title: "Try setting up an extension that didn't start again", expose: ['ui', 'cli'],
    description: "Set up again one of the app's extensions that failed to as the daemon started (its error on its row in Settings → Extensions & MCP), once what stopped it is fixed.",
    params: obj({ name: str() }),
    async run({ name }) {
      const existing = records.get(name)
      if (!failedBuiltins.has(name)) throw new RpcError('not_found', existing && isReady(existing) ? `Extension ${name} is set up already` : `No extension ${name} failed to set up here`)
      const error = await retry(name)
      if (error !== undefined) throw new RpcError('failed', `${failedBuiltins.get(name)?.extension.title ?? name} didn't start: ${error}`)
      return null
    },
  }))

  // Starting from a preset again: it, and none of the user's changes but to experimental extensions', which are apart.
  router.register(defineAction({
    id: 'extensions.preset', title: 'Start from a preset of extensions', expose: ['ui', 'cli'],
    description: 'Turn on the extensions `preset` has (core: the few a newcomer starts with; full: every one but the experimental), and undo every change to them made since. Experimental ones stay as they are.',
    params: obj({ preset: union([lit('core'), lit('full')]) }),
    async run({ preset }) { await pickPreset(settings, listed(), preset); return null },
  }))
  /** A switch in Settings for each optional extension: set again as windows declare more. */
  let unregisterSwitches = () => {}
  const registerSwitches = () => {
    unregisterSwitches()
    switchesRegistered = true
    unregisterSwitches = registerExtensionSettings(settings, listed(), (name) => problems.get(name) ?? [], keysOf)
  }
  // Turning one off changes what threads go without, and what this machine offers: clients are told both.
  let switches = ''
  const unlisten = settings.onChange(() => {
    invalidateMachineOff()
    // A failed one turned on again is tried again: what stopped it may be fixed. Failing again, it's said on its row.
    for (const [name, failed] of failedBuiltins) {
      const on = isOn(name)
      if (on && !failed.on) void retry(name)
      failed.on = on
    }
    const now = JSON.stringify(switchable().map(({ name }) => settings.get(`extensions.${name}`)))
    if (now === switches) return
    switches = now
    changed()
    announce()
  })

  /**
   * Extensions a window has whose work is all there (no daemon half): known here as the window declares them, so an
   * optional one has its switch in Settings and a profile can do without it, as with any other. Until a window
   * connects (after a restart), threads aren't told they go without one: a daemon that bundles one lists its `about`
   * instead, known from the start, and a window's word for it then changes nothing. Its name is claimed, so no profile's
   * extension takes it. When windows disagree on one, the newest version's word is taken (a new title, now required),
   * whatever order they say it in; never last-come.
   */
  function declare(abouts: ExtensionAbout[]) {
    let news = false
    for (const about of abouts) {
      const name = about?.name
      if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name) || RESERVED.has(name)) continue
      // A daemon half that failed to set up is still its: listed as failed, and its name kept for it to try again.
      if (failedBuiltins.has(name)) continue
      const record = records.get(name)
      if (record && record.kind !== 'window') continue
      const next = aboutOf(about)
      if (next.version !== undefined && !parseVersion(next.version)) continue
      // A pane kind another extension describes stays its: left out of this one, as a daemon half's would be refused.
      const taken = Object.keys(next.panes ?? {}).filter((kind) => described(kind, undefined, name))
      if (taken.length) {
        console.warn(`A window declared ${name} with pane kinds already described (${taken.join(', ')}): left out`)
        const panes = Object.entries(next.panes!).filter(([kind]) => !taken.includes(kind))
        if (panes.length) next.panes = Object.fromEntries(panes)
        else delete next.panes
      }
      const was = record?.about
      if (JSON.stringify(was) === JSON.stringify(next)) continue
      // The newest version's word; two words at one version (windows built apart), settled by their text, so the
      // same one stands whatever order the windows connect in.
      if (was && (compareVersion(next.version ?? UNVERSIONED, was.version ?? UNVERSIONED) || (JSON.stringify(next) > JSON.stringify(was) ? 1 : -1)) < 0) continue
      if (record) record.about = next
      else records.set(name, { kind: 'window', about: next })
      news = true
    }
    if (!news) return
    invalidateMachineOff()
    registerSwitches()
    changed()
  }

  /**
   * The extensions here a thread doesn't have, and why, in words for the user and its agent: switched off on this
   * machine, left out by its profile (by the one that says so, of those it extends), as it started, or by the extension
   * that chose its agent; or another profile's, not its own.
   */
  function leftOut(id: string, meta: ThreadMeta, profile: LoadedProfile | undefined): { extension: string; why: string }[] {
    const { choice } = choiceAndWithout(id, meta, profile)
    const named = (dir: string) => later.profiles().all().find((p) => p.dir === dir)
    const left: { extension: string; why: string }[] = []
    for (const { name, required } of switchable()) {
      if (required) continue
      if (settings.get(`extensions.${name}`) === false) left.push({ extension: name, why: 'switched off on this machine (Settings → Extensions & MCP)' })
      else if (profile?.spec.without?.includes(name)) left.push({ extension: name, why: `left out by the profile ${profile.withoutFrom ?? `${profile.scope}:${profile.name}`} (its without)` })
      else if (meta.without?.includes(name)) left.push({ extension: name, why: 'left out as this thread started' })
      else if (choice?.without?.includes(name)) left.push({ extension: name, why: `${choice.by} chose an agent without it` })
    }
    for (const { name, failed } of failedAbouts()) {
      if (isOn(name)) left.push({ extension: name, why: `it failed to start on this machine (${failed}); the user can try it again in Settings → Extensions & MCP, on its row` })
    }
    for (const [name, record] of records) {
      if (record.kind !== 'daemon' || !record.profiles || (meta.profile && record.profiles.has(meta.profile.dir))) continue
      const owners = [...record.profiles].map((dir) => { const p = named(dir); return p ? `${p.scope}:${p.name}` : dir })
      left.push({ extension: name, why: `comes with the profile ${owners.join(', ')}; this thread's is ${meta.profile ? `${meta.profile.scope}:${meta.profile.name}` : 'none'}` })
    }
    return left
  }
  /** What a mounted thread doesn't have, and why (`leftOut`), as its agent is told; nothing for one not mounted. */
  function leftOutOf(id: string) {
    const meta = host.mounted.get(id)?.meta
    return meta ? leftOut(id, meta, later.profiles().loaded(meta)) : []
  }

  /** What each extension here is and does, and (given a thread) which don't take part in it and why: `extension.inspect`. */
  async function inspect(threadId?: string): Promise<ExtensionsReport> {
    const profiles = later.profiles()
    const off = switchedOff()
    const dirName = new Map(profiles.all().map((p) => [p.dir, `${p.scope}:${p.name}`]))
    const reports: ExtensionReport[] = []
    // The daemon halves, then those the windows declared.
    const ordered = [...records.values()].sort((a, b) => Number(a.kind === 'window') - Number(b.kind === 'window'))
    for (const record of ordered) {
      const { about } = record
      const name = about.name
      const said = [...problems.get(name) ?? [], ...fromWindows('extensions', name)]
      if (record.kind === 'window') {
        reports.push({
          ...manifestOf(about), ...(about.title ? { title: about.title } : {}), source: 'window', state: off.has(name) ? 'off' : 'set up', registered: {}, watches: [],
          ...(said.length ? { problems: said } : {}),
        })
        continue
      }
      const { source, file, profiles: dirs, registered } = record
      reports.push({
        ...manifestOf(about), ...(about.title ? { title: about.title } : {}), ...(about.required ? { required: true } : {}),
        source, ...(file ? { file } : {}), ...(dirs ? { profiles: [...dirs].map((dir) => dirName.get(dir) ?? dir) } : {}),
        state: off.has(name) ? 'off' : 'set up', registered: Object.fromEntries(registered), watches: values.watchedUnder(name),
        ...(said.length ? { problems: said } : {}),
        ...(existsSync(extensionDir(name)) ? { dir: extensionDir(name) } : {}),
      })
    }
    reports.push(...failures.values())
    // Folders of extensions not set up here now: a profile's not loaded yet, or one gone. The user's to delete.
    let names: string[] = []
    try { names = readdirSync(join(options.dataDir, 'extensions'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const folders = names.filter((name) => { const r = records.get(name); return !r || !isReady(r) }).sort().map((name) => ({ name, dir: extensionDir(name) }))
    const leftover = settings.leftoverSecrets()
    const report: ExtensionsReport = {
      api: EXTENSION_API,
      extensions: reports,
      profiles: [
        ...profiles.all().map((p) => {
          const said = [...p.problems, ...fromWindows('profiles', p.dir)]
          return { name: p.name, scope: p.scope, dir: p.dir, state: 'loaded' as const, ...(said.length ? { problems: said } : {}) }
        }),
        ...profiles.errors().map(({ ref, error }) => ({ name: ref.name, scope: ref.scope, dir: ref.dir, state: 'failed' as const, error })),
      ],
      ...(folders.length ? { folders } : {}),
      ...(leftover.length ? { secrets: leftover } : {}),
    }
    if (threadId === undefined) return report
    const { meta } = await later.threads().get(threadId)
    const profile = meta.profile ? await profiles.profileOf(meta.profile).catch(() => undefined) : undefined
    const without = leftOut(threadId, meta, profile)
    if (meta.profile && !profile) {
      const why = profiles.error(meta.profile.dir) ?? "it isn't loaded"
      without.push({ extension: `profile ${meta.profile.name}`, why: `none of its extensions: ${why}` })
    }
    return { ...report, thread: { id: threadId, ...(meta.profile ? { profile: `${meta.profile.scope}:${meta.profile.name}` } : {}), without } }
  }

  return {
    setUp, setUpBuiltin, startBuiltin, installFailed, registerSwitches, declare, declareSettings, inspect, uiProblems, known, offer, problemsOfProfile, offered: isOffered,
    runnerOf,
    publishViews, agentOf, modelChoiceOf, modelOf, agentMenus, menusSeen: () => menusSeen, kindModel, kindOffer, kindUnavailable, kindCompact, kindInfoOf, kindOfModel, kindProfile, kindTitle, modelFromOf, partsFor, switchedOff, withoutFor, leftOutOf, loadable, loadsOnRequest: onRequest, panesOf, factsOf, quietOf, blockedOf,
    /** The daemon closing: switches turned meanwhile change nothing. */
    close: () => unlisten(),
    /** Every teardown so far finished (or given up on): those of extensions torn down earlier too, a profile's reloaded. */
    async ended() { while (endings.size) await Promise.all(endings) },
    /** The hooks that are for a thread, in order. */
    hooksFor: (without: Set<string>, meta: ThreadMeta) => threadHooks.filter((h) => appliesTo(h, without, meta)),
    /** Whether any extension has a `hook` at all. */
    hears: (hook: keyof ThreadHooks) => threadHooks.some((h) => h.value[hook]),
    recapsFor: (without: Set<string>, meta: ThreadMeta) => recaps.filter((r) => appliesTo(r, without, meta)).map((r) => ({ owner: r.owner, recap: r.value })),
    transformsFor: (without: Set<string>, meta: ThreadMeta) => transforms.filter((t) => appliesTo(t, without, meta)).map((t) => t.value),
    /** An extension's read method, by its id. */
    method: (id: string) => methods.get(id),
    methodIds: () => methods.keys(),
    /** A connection opening: told what this daemon offers from now on, and taking extensions' channels. Returns its end. */
    connect(peer: RpcPeer) {
      connections.add(peer)
      for (const kind of channelKinds.keys()) acceptChannels(peer, kind)
      return () => { connections.delete(peer) }
    },
  }
}

export type ExtensionHost = ReturnType<typeof createExtensionHost>
