// The window's extension registry: everything the app's extensions (and the core, and each profile's UI) registered,
// each with its owner. Everything an extension registers is owned by it, and its teardown removes all of it at once (a
// `Lifetime`: its signal aborts, its setup's cleanup runs, and what it registers after is refused). What it draws is
// drawn apart (`Contained`): a component that throws takes only its own place. A profile's UI is owned by that profile
// on its machine too, and draws only in that profile's threads there (`seenIn`); its styles reach only what it draws
// (profile-style.ts). Where a profile lives says how far its UI reaches: a project's profile's mention sources are its
// project's (`Owner.project`), seen in that project's threads only. An extension the user installed on a machine (`Owner.installed`) is the app's, as a bundled one is.
import { createContext, useContext, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { compareVersion, contractProblem, EXTENSION_API, newerSatisfies, satisfies, Lifetime, mentionKindProblem, paneKindAbout, parseVersion, UNVERSIONED } from '@superegotools/protocol'
import type { AppConfig, DataViewInfo, DeclaredSection, ExtensionAbout, ExtensionManifest, ProfileRef, SettingsSnapshot, ThreadInfo } from '@superegotools/protocol'
import { createWindowRouter, type WindowAction, type WindowContext, type WindowRouter } from './actions.tsx'
import { watched } from './client.ts'
import { createStore } from './local-state.ts'
import { APP } from '../shared/app-settings.ts'
import { GONE_PLACES, PLACES, THREAD_PLACES, type Place } from '../shared/layout.ts'
import type { CompletionProvider, ComposerCommand, MentionSource, SentWith } from './composer.ts'
import { COMMAND_NAME, OWN_NAMES } from './slash-commands.ts'
import { dataIcon, DataViewBody } from './data-views.tsx'
import { addStyle } from './profile-style.ts'
import { GONE_IN, GONE_METHODS, GONE_VIEW_FIELDS, goneWord } from './gone.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { onMachine } from './machine-view.tsx'
import { checkTheme, type Theme } from '@superegotools/ui/themes'
import type {
  BehaviourSlot, Destination, CodeBlockProps, EntryProps, LinkHandler, NewThreadField, PaneKind, PaneProps, PaneSuggestion, SettingsComponentProps, SidebarFilter, SlotProps, ToolCallProps, ToolGroup, ToolRow, UiApi,
  UiExtension, View, ViewProps, WindowEvent, WindowEvents, WindowState, WorkPart, WorkRun,
} from './extension-api.ts'
import { atHand } from './machine-state.ts'
import type { Ask } from './extension-api.ts'

/**
 * Who registered something: an extension, whether it's optional (a thread can go without it), and for a profile's UI,
 * that profile on its machine (`profileScope`). `speaks` for an app's UI half: whether it draws for threads on
 * `machine`, by the version that machine runs its extension at (see `speaks`).
 */
export type Owner = {
  extension: string; optional: boolean; profile?: string; data?: true; speaks?(machine: string): boolean
  /** An app's UI half on this computer: whether `machine` is one its daemon half here owns (`MachineEntry.owner`), whose threads it draws for too. */
  owns?(machine: string): boolean
  /**
   * An installed extension's UI, by its scope (`profileScope`, of its folder on its machine): the app's, and optional
   * as a bundled one's, but taken down with it, and drawn for its machine's threads only (`drawsFor`). Installed on
   * several machines, it's set up once for each, each drawing for its own: one header chip, not one per machine. What
   * is the window's (window views, themes, actions, …) one copy holds for all (`windowWide` in `setUp`). Its styles
   * are each copy's, scoped to what that copy draws (`styleScope`), as the copies can be at different versions.
   */
  installed?: string
  /**
   * A project's profile's mention sources: its project's, seen in that project's threads only (`seenIn`), whichever
   * profile those run. `profile`: which of the project's profiles it is, by name. Its other registrations are its
   * threads' alone, as any profile's.
   */
  project?: InProject & { profile: string }
}

/** A project on a machine, by its root: a repository's main checkout, or a folder (`ThreadInfo.project.root`). */
export type InProject = { machine: string; root: string }
export const sameProject = (a: InProject | undefined, b: InProject | undefined) => Boolean(a && b && a.machine === b.machine && a.root === b.root)

/**
 * The project a project's profile is of, on `machine`: the folder whose `.superego/profiles` holds it. None for the
 * user's own profiles.
 */
export function projectOfProfile(machine: string, profile: Pick<ProfileRef, 'scope' | 'dir' | 'name'>): (InProject & { profile: string }) | undefined {
  if (profile.scope !== 'project') return undefined
  const root = /^(.*?)[\\/]\.superego[\\/]profiles[\\/][^\\/]+[\\/]?$/.exec(profile.dir)?.[1]
  return root ? { machine, root, profile: profile.name } : undefined
}

/**
 * Whether a UI half at `version` works with a machine whose manifest of its extension is `there`: at the same major
 * (below 1.0, the same minor: semver's 0.x minors break). One the machine doesn't announce it does: its daemon half is
 * off there (the thread goes without it), or it has none.
 */
export const speaks = (version: string | undefined, there: ExtensionManifest | undefined) =>
  !there || major(version ?? UNVERSIONED) === major(there.version ?? UNVERSIONED)
const major = (version: string) => {
  const [major = 0, minor = 0] = parseVersion(version) ?? []
  return major > 0 ? `${major}` : `0.${minor}`
}
/**
 * The app's extension `name` where `machine` runs it at a major its UI half doesn't speak (`speaks`): each side's version,
 * and the older side, the one to update. None where they speak.
 */
export function versionMismatch({ extensions, machineExtensions }: Pick<Registry, 'extensions' | 'machineExtensions'>, name: string, machine: string) {
  const here = extensions.find((e) => e.name === name)
  const there = machineExtensions[machine]?.find((e) => e.name === name)
  if (!here || !there || speaks(here.version, there)) return undefined
  const versions = { window: here.version ?? UNVERSIONED, machine: there.version ?? UNVERSIONED }
  return { name, title: here.title ?? name, versions, update: compareVersion(versions.window, versions.machine) < 0 ? 'window' as const : 'machine' as const }
}
export type Owned<T> = T & { owner: Owner }

/** A thread as lookups see it: on a machine, maybe with a profile. */
export type Where = { machine: string; thread: ThreadInfo }
/** Where something is drawn: in a thread, or on a machine with no thread yet (a draft, its welcome). */
export type On = Where | { machine: string; thread?: undefined }

/** A profile's UI, as the registry tells profiles apart: by machine and folder (the same path on two machines is two). */
export const profileScope = (machine: string, profile: Pick<ProfileRef, 'dir'>) => `${machine}\u0000${profile.dir}`
/** Whether a profile's scope (`profileScope`) is on `machine`. */
export const scopeIsOn = (scope: string, machine: string) => scope.startsWith(`${machine}\u0000`)
/**
 * What's wrong with `machine`'s extensions' UI in this window, for the machine to say too (`extension.uiProblems`, and
 * so `superego extensions`): those of the extensions it runs (`names`) by name, and its profiles' own UI by folder.
 */
export function uiProblemsOf(registry: Pick<Registry, 'problems' | 'profileProblems'>, machine: string, names: readonly string[]) {
  const extensions = Object.fromEntries(names.flatMap((name) => registry.problems[name]?.length ? [[name, registry.problems[name]]] : []))
  const profiles = Object.fromEntries(Object.entries(registry.profileProblems).filter(([scope]) => scopeIsOn(scope, machine))
    .map(([scope, problems]) => [scope.slice(machine.length + 1), problems]))
  return { extensions, profiles }
}
/** The profile's scope `where` draws in, if its thread has a profile. */
export const scopeOf = (where: On | undefined) => where?.thread?.profile ? profileScope(where.machine, where.thread.profile) : undefined

/** The params that tell a pane kind's panes apart (`PaneKindAbout.key`), as the app's extensions describe theirs. */
const paneKeyOf = (extensions: readonly ExtensionAbout[], kind: string): string[] | undefined => {
  const about = extensions.map((e) => e.panes?.[kind]).find((found) => found !== undefined)
  return about === undefined ? undefined : paneKindAbout(about).key
}

type SetupFailure = {
  extension: string; message: string; stack?: string; update: boolean
  /** Clear the notice in Settings on the next setup. */
  clear(): void
}

/** Everything the app's extensions registered, in the order they were listed, each with its owner. */
export type Registry = {
  app: AppConfig
  /** What the app's extensions are, as each declares itself: told to every machine, so UI-only ones are known there. */
  extensions: ExtensionAbout[]
  /**
   * Each slot's components, in order. `children`: a profile's, drawn in the threads its threads started too (`Slot`,
   * `childrenOf`).
   */
  slots: { [S in BehaviourSlot]: Owned<{ component: ComponentType<SlotProps[S]>; order: number; children?: true }>[] }
  /**
   * The views declared, by id (`<extension>.<name>`): where each goes is the layout's. A machine's data view
   * (`dataViews`) is one too, drawn by the core, with the machines that have it (`machines`).
   */
  views: Owned<View & { id: string; machines?: string[] }>[]
  /** The data views each machine declares (its daemon halves' `superego.view`), by machine. */
  dataViews: Record<string, DataViewInfo[]>
  /** Take the data views `machine` declares now (none: it's gone, or switched them off). */
  setDataViews(machine: string, views: DataViewInfo[]): void
  /** The extensions each machine runs, as it announces them (`hello.extensions`): what the UI halves draw for its threads. */
  machineExtensions: Record<string, ExtensionManifest[]>
  /** Take what `machine` announces now (none: it's gone). */
  setMachineExtensions(machine: string, extensions: ExtensionManifest[]): void
  /** Each machine an extension on this computer owns, and which. */
  machineOwners: Record<string, string>
  setMachineOwners(owners: Record<string, string>): void
  /** Drawn by a `component`, or described by a `row`. `fold: false`: its calls show outside the fold of their run of work. */
  tools: Owned<{ name: string; component?: ComponentType<ToolCallProps>; row?: ToolRow; fold: boolean; group?: ToolGroup }>[]
  entries: Owned<{ kind: string; component: ComponentType<EntryProps> }>[]
  links: Owned<LinkHandler>[]
  /** Fenced code blocks drawn by an extension (`superego.codeBlock`), by their languages (lowercased). */
  codeBlocks: Owned<{ languages: string[]; component: ComponentType<CodeBlockProps> }>[]
  panes: Owned<PaneKind & { kind: string }>[]
  /**
   * What went wrong with each extension's UI in this window, by its name (the app's, or one installed on a machine): a
   * view refused (it fits only places there aren't), an API that's gone called, its setup thrown. Said on its row in
   * Settings → Extensions & MCP.
   */
  problems: Record<string, string[]>
  /** The same of a profile's own UI, by the profile's scope (`profileScope`): said on its row in Settings → Agents & Profiles. */
  profileProblems: Record<string, string[]>
  /** Setup failures in this window only, including installed UI, by machine and profile. */
  setupFailures: Map<string, { machine: string; profile: ProfileRef; errors: SetupFailure[] }>
  work: Owned<{ divide: (run: WorkRun) => WorkPart[] | undefined }>[]
  settings: Owned<{ ui: string; component: ComponentType<SettingsComponentProps> }>[]
  /** The New thread dialog's fields, by the extension each is of (its `options` key). */
  newThreadFields: Owned<NewThreadField & { name: string }>[]
  router: WindowRouter
  appSettings: Owned<DeclaredSection>[]
  /** Themes for code and the terminal (`superego.theme`), checked: the Appearance pickers list them by their owner. */
  themes: Owned<Theme>[]
  completions: Owned<CompletionProvider<any>>[]
  sentWith: Owned<SentWith>[]
  /** What `@` offers of things extensions name (`composer.mention`), by kind: a project's profile's are its project's. */
  mentions: Owned<MentionSource>[]
  /** Commands extensions add to the composer (`composer.command`): `/schedule …`. */
  commands: Owned<ComposerCommand>[]
  /** Narrowings of the sidebar's list (`superego.sidebarFilter`): each a hook, drawn by the shell's state. */
  sidebarFilters: Owned<{ use: () => SidebarFilter | undefined }>[]
  destinations: Owned<Destination>[]
  /** What extensions wait on the user for in a thread (`superego.asks`): each a hook, drawn per thread watched (asks.tsx). */
  asks: Owned<{ use: (props: { machine: MachineEntry; thread: ThreadInfo }) => readonly Ask[] | undefined }>[]
  /** Panes suggested for a thread with none open (`superego.paneSuggestion`): each a hook, drawn by the mat; by `order`. */
  paneSuggestions: Owned<{ use: (props: { machine: MachineEntry; thread: ThreadInfo }) => PaneSuggestion | undefined; order: number }>[]
  listeners: Owned<{ event: WindowEvent; listener: (event: never) => void }>[]
  /** The window as it is now: the shell keeps it, through `emit`. */
  window: WindowState
  /**
   * Tell listeners what happened, after updating `window` to match. `thread.status` reaches only listeners whose
   * extension the thread has (and a profile's, only its own threads); a listener that throws is logged and skipped.
   */
  emit<E extends WindowEvent>(event: E, payload: WindowEvents[E]): void
  /**
   * Set up a profile's UI halves on `machine`, after tearing down what that profile set up before. One that fails
   * to start is logged, said on its row in Settings (`problems`, `profileProblems`) until the profile's set up again, and
   * left out, the rest set up; the failures are returned. `installed`: an installed extension's
   * (`ProfileRef.extension`), set up as the app's: in any place, for every thread that has it. Otherwise its threads'
   * own, but for a project's profile (`scope: 'project'`), whose mention sources are its project's (`Owner.project`).
   */
  installProfile(machine: string, profile: ProfileRef, extensions: UiExtension[], options?: { installed?: boolean }): { extension: string; error: unknown }[]
  /** Tear down every extension set up, the core's last: as the window closing would (a test's end). */
  teardown(): void
  /** Changes whenever extensions are added or removed at runtime; `subscribe` to hear it. */
  version: number
  subscribe(listener: () => void): () => void
}

export function createRegistry(app: AppConfig, extensions: UiExtension[], core: (superego: UiApi) => void): Registry {
  const listeners = new Set<() => void>()
  /** The teardown of each extension set up, by owner (`<profile scope>/<name>`). */
  const teardowns = new Map<string, () => void>()
  const ownerKey = (owner: Owner) => `${owner.profile ?? owner.installed ?? ''}/${owner.extension}`
  /**
   * Say a problem on a row in Settings: an extension's (`name`), or a profile's (`scope`). Undone by what it returns.
   * Not a change to redraw for by itself: it's said as the extension is set up, which is one.
   */
  const say = (row: { name: string } | { scope: string }, problem: string) => {
    const [map, key] = 'name' in row ? ['problems', row.name] as const : ['profileProblems', row.scope] as const
    registry[map] = { ...registry[map], [key]: [...registry[map][key] ?? [], problem] }
    return () => {
      const left = (registry[map][key] ?? []).filter((p) => p !== problem)
      const { [key]: _, ...rest } = registry[map]
      registry[map] = left.length ? { ...rest, [key]: left } : rest
    }
  }
  const registry: Registry = {
    app, extensions: extensions.map(({ name, title, description, required, version, api, panes }) => ({
      name, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(required ? { required } : {}),
      ...(version ? { version } : {}), ...(api ? { api } : {}), ...(panes ? { panes } : {}),
    })),
    slots: { 'header.chips': [], 'thread.badge': [], 'thread.menu': [], 'sidebar.heading': [], 'composer.above': [], 'composer.footer': [], 'draft.below': [], 'thread.lead': [], 'details.section': [], 'editor.side': [], 'editor.bar': [], 'overlay': [], 'home.section': [], 'project.settings': [], 'project.badge': [], 'board.section': [], 'onboarding': [], 'welcome': [] },
    views: [], dataViews: {}, machineExtensions: {}, machineOwners: {}, tools: [], entries: [], links: [], codeBlocks: [], panes: [], setupFailures: new Map(), problems: {}, profileProblems: {}, work: [], settings: [], newThreadFields: [], router: createWindowRouter({ paneKey: (kind) => paneKeyOf(registry.extensions, kind) }), appSettings: [], themes: [], completions: [], sentWith: [], mentions: [], commands: [], sidebarFilters: [], destinations: [], asks: [], paneSuggestions: [], listeners: [],
    window: {
      focused: typeof document === 'undefined' || document.hasFocus(),
      visible: typeof document === 'undefined' || document.visibilityState !== 'hidden',
      selection: undefined, thread: undefined, machines: [], threads: {}, projects: {},
    },
    emit(event, payload) {
      if (event === 'focus') registry.window.focused = (payload as WindowEvents['focus']).focused
      if (event === 'visibility') registry.window.visible = (payload as WindowEvents['visibility']).visible
      if (event === 'select') registry.window.selection = (payload as WindowEvents['select']).selection
      const where = event === 'thread.status' ? payload as WindowEvents['thread.status'] : undefined
      const hearing = registry.listeners.filter((l) => l.event === event)
      for (const { listener } of where ? seenIn(hearing, where) : hearing) {
        try { (listener as (payload: unknown) => void)(payload) } catch (error) { console.error(`A ${event} listener failed`, error) }
      }
    },
    version: 0,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setDataViews(machine, views) {
      if (JSON.stringify(registry.dataViews[machine] ?? []) === JSON.stringify(views)) return
      registry.dataViews = { ...registry.dataViews, [machine]: views }
      placeDataViews()
      registry.version++
      for (const listener of listeners) listener()
    },
    setMachineExtensions(machine, extensions) {
      if (JSON.stringify(registry.machineExtensions[machine] ?? []) === JSON.stringify(extensions)) return
      registry.machineExtensions = { ...registry.machineExtensions, [machine]: extensions }
      for (const { name } of extensions) {
        const found = versionMismatch(registry, name, machine)
        if (found) console.warn(`${machine} runs ${found.title} ${found.versions.machine}, this window ${found.versions.window}: its UI isn’t drawn there. Update ${found.update === 'window' ? 'this window' : 'the machine'}.`)
      }
      registry.version++
      for (const listener of listeners) listener()
    },
    setMachineOwners(owners) {
      if (JSON.stringify(registry.machineOwners) === JSON.stringify(owners)) return
      registry.machineOwners = owners
      registry.version++
      for (const listener of listeners) listener()
    },
    teardown() {
      for (const [key, teardown] of [...teardowns].reverse()) if (key !== '/core') teardown()
      teardowns.get('/core')?.()
      registry.version++
      for (const listener of listeners) listener()
    },
    installProfile(machine, profile, list, options = {}) {
      const scope = profileScope(machine, profile)
      for (const [key, teardown] of [...teardowns]) if (key.startsWith(`${scope}/`)) teardown()
      for (const failure of registry.setupFailures.get(scope)?.errors ?? []) failure.clear()
      registry.setupFailures.delete(scope)
      const errors: SetupFailure[] = []
      const failed: { extension: string; error: unknown }[] = []
      for (const extension of list) {
        try { setUp(extension, scope, options.installed ? 'installed' : projectOfProfile(machine, profile)) } catch (error) {
          console.error(`Profile extension ${extension.name} failed to start`, error)
          failed.push({ extension: extension.name, error })
          const why = error instanceof Error ? error.message : String(error)
          const update = typeof extension.api === 'string' && !satisfies(EXTENSION_API, extension.api) && newerSatisfies(EXTENSION_API, extension.api)
          const message = update
            ? `${extension.title ?? extension.name} needs extension API ${extension.api}. This window has ${EXTENSION_API}.`
            : `${extension.name} didn’t start: ${why}`
          const clear = options.installed ? say({ name: extension.name }, `Its UI didn’t start: ${why}`) : say({ scope }, message)
          errors.push({ extension: extension.name, message, update, clear, ...(error instanceof Error && error.stack ? { stack: error.stack } : {}) })
        }
      }
      if (errors.length) registry.setupFailures.set(scope, { machine, profile, errors })
      registry.version++
      for (const listener of listeners) listener()
      return failed
    },
  }

  /**
   * Window actions defined more than once over, by id: one action in the router per id, run as the definition `pick`
   * finds for what's shown, offered while there is one. A profile's: however many profiles (or one profile on several
   * machines) define it, the shown thread's profile's. An installed extension's on several machines: the shown thread's
   * machine's copy, or with none shown, the first.
   */
  type Shared = { entries: { action: WindowAction; key: string }[]; off: () => void }
  const profileActions = new Map<string, Shared>()
  const installedActions = new Map<string, Shared>()
  function registerShared(
    shared: Map<string, Shared>, action: WindowAction, key: string,
    pick: (entries: Shared['entries'], c: WindowContext) => Shared['entries'][number] | undefined, none: string,
  ): () => void {
    let held = shared.get(action.id)
    if (!held) {
      const entries: Shared['entries'] = []
      const { when: _when, run: _run, ...info } = action
      const off = registry.router.register({
        ...info,
        when: (c) => { const e = pick(entries, c); return Boolean(e) && (e!.action.when?.(c) ?? true) },
        run: (params, c) => {
          const e = pick(entries, c)
          if (!e) throw new Error(`${action.id} ${none}`)
          return e.action.run(params, c)
        },
      })
      shared.set(action.id, held = { entries, off })
    }
    if (held.entries.some((e) => e.key === key)) throw new Error(`Action ${action.id} is already defined`)
    const entry = { action, key }
    held.entries.push(entry)
    const it = held
    return () => {
      it.entries.splice(it.entries.indexOf(entry), 1)
      if (!it.entries.length) { it.off(); if (shared.get(action.id) === it) shared.delete(action.id) }
    }
  }
  const registerProfileAction = (action: WindowAction, scope: string) => registerShared(profileActions, action, scope, (entries, c) => {
    const thread = c.selection && c.threadOf(c.selection)
    const shown = thread?.profile ? profileScope(c.selection!.machine, thread.profile) : undefined
    return entries.find((e) => e.key === shown)
  }, "is a profile's: show one of its threads to run it")
  const registerInstalledAction = (action: WindowAction, machine: string) => registerShared(installedActions, action, machine,
    (entries, c) => c.selection ? entries.find((e) => e.key === c.selection!.machine) : entries[0],
    'is installed on other machines: show one of their threads to run it')

  /**
   * The copies of each installed extension, one per machine it's installed on, by name, the first holding what's the
   * window's (`held`); the rest keep theirs (`parts`) to take over in turn, as the one holding them goes.
   */
  type WindowCopy = { held: boolean; parts: { register: () => (() => void) | void; undo?: (() => void) | void }[] }
  const windowCopies = new Map<string, WindowCopy[]>()
  function holdWindow(name: string, copy: WindowCopy) {
    copy.held = true
    for (const part of copy.parts) {
      try { part.undo = part.register() } catch (error) { console.error(`Extension ${name}: taking over its window's part failed`, error) }
    }
  }

  /** Set up one extension: everything it adds is owned by it, and its teardown takes all of it away again. */
  function setUp(extension: UiExtension, scope?: string, reach?: 'installed' | Owner['project']) {
    // An installed extension's is the app's in all but its teardown (by its scope): `profile` is a thread-bound
    // profile's (a project's too, but for its mention sources: `project`).
    const installed = reach === 'installed'
    const project = typeof reach === 'object' ? reach : undefined
    const profile = installed ? undefined : scope
    // An installed one's machine: what it registers is for that machine's threads, beside the same from another's.
    const home = installed && scope ? scope.slice(0, scope.indexOf('\u0000')) : undefined
    /**
     * Whether `other` holds what this one would register: in the same scope, and for an installed one's, for the same
     * machine's threads (`perMachine`; the window's own, as its views and themes, are one for every machine).
     */
    const rivals = (other: Owner, perMachine = true) =>
      other.profile === profile && !(perMachine && home && other.installed && !scopeIsOn(other.installed, home))
    if (!/^[a-z][a-z0-9-]*$/.test(extension.name)) throw new Error(`Extension name "${extension.name}" must be lowercase letters, digits and dashes`)
    // One whose versions don't read, or that needs an extension API this window isn't, is refused before it runs.
    const problem = contractProblem(extension)
    if (problem) throw new Error(problem)
    // The core's and a profile's own aren't the machine's to turn off; a bundled extension is, unless it's required.
    const owner: Owner = {
      extension: extension.name, optional: (!scope || installed) && extension.name !== 'core' && !extension.required,
      ...(profile ? { profile } : {}), ...(installed && scope ? { installed: scope } : {}),
    }
    if (!profile && (!home || home === 'local')) owner.owns = (machine) => registry.machineOwners[machine] === extension.name
    // An app's UI half draws for a machine's threads only where it speaks with that machine's half (a profile's comes
    // from the machine itself; the core is the app).
    // Asked for every tool call a transcript draws, so worked out once for each list a machine announces.
    if (!scope && extension.name !== 'core') {
      const spoken = new WeakMap<ExtensionManifest[], boolean>()
      owner.speaks = (machine) => {
        const there = registry.machineExtensions[machine]
        if (!there) return true
        let answer = spoken.get(there)
        if (answer === undefined) spoken.set(there, answer = speaks(extension.version, there.find((e) => e.name === extension.name)))
        return answer
      }
    }
    // A name is the extension's prefix: one of each among the app's, and a profile's can't take one of theirs.
    if (teardowns.has(ownerKey(owner)) || (scope && teardowns.has(`/${extension.name}`))) throw new Error(`An extension named ${extension.name} is already set up`)
    // Everything it registers goes through its lifetime: undone together at teardown, and refused after.
    const life = new Lifetime(`${scope ? 'Profile extension' : 'Extension'} ${extension.name}`)
    // An installed one's copy for its machine: the window's part held by the first, the rest's waiting (`windowWide`).
    // Added first, so run last: the copy going hands its part over once everything of its own is gone.
    const copy: WindowCopy | undefined = installed ? { held: false, parts: [] } : undefined
    if (copy) {
      const copies = windowCopies.get(extension.name) ?? []
      windowCopies.set(extension.name, copies)
      copy.held = !copies.length
      copies.push(copy)
      life.add(() => {
        copies.splice(copies.indexOf(copy), 1)
        if (!copies.length) windowCopies.delete(extension.name)
        else if (copy.held) holdWindow(extension.name, copies[0]!)
      })
    }
    /**
     * Register what's the window's, not a machine's threads': an installed one's once however many machines it's on,
     * by the copy holding the window's part (the rest's when it's their turn). Undone by what it returns.
     */
    const windowWide = (register: () => (() => void) | void): (() => void) => {
      if (!copy) { const undo = register(); return () => undo?.() }
      const part: WindowCopy['parts'][number] = { register }
      copy.parts.push(part)
      if (copy.held) part.undo = register()
      return () => {
        const at = copy.parts.indexOf(part)
        if (at >= 0) copy.parts.splice(at, 1)
        part.undo?.()
        part.undo = undefined
      }
    }
    const add = <T,>(list: Owned<T>[], item: T, by: Owner = owner) => {
      life.live('anything')
      const entry = { ...item, owner: by } as Owned<T>
      list.push(entry)
      life.add(() => { const at = list.indexOf(entry); if (at >= 0) list.splice(at, 1) })
      return entry
    }
    /**
     * A name of its own: `<extension>.<more>`, or for views, entry kinds and settings sections (`bare`) the extension's
     * own name too (the core's are any).
     */
    const own = (name: string, what: string, bare = false) => {
      if (extension.name === 'core' || name.startsWith(`${extension.name}.`) || (bare && name === extension.name)) return
      throw new Error(`Extension ${extension.name} must name its ${what} "${extension.name}.<name>", not "${name}"`)
    }
    /** One of a kind per scope: a second registration of the same name is refused (the first stays), with a warning. */
    const unique = <T extends Record<K, string>, K extends keyof T>(list: Owned<T>[], key: K, item: T, what: string, by: Owner = owner, perMachine = true) => {
      life.live(`the ${what} ${item[key]}`)
      const taken = list.find((e) => e[key] === item[key] && rivals(e.owner, perMachine))
      if (taken) return console.warn(`Extension ${extension.name}: ${what} ${item[key]} is already drawn by ${taken.owner.extension}; keeping that one`)
      add(list, item, by)
    }
    /**
     * A view, checked: in the places there are (one that fits only those gone with the rail, `sidebar`, `rail` and
     * `drawer`, is refused, said on its extension's row in Settings); a profile's in only those that show one of its threads.
     */
    const declare = (id: string, view: View) => {
      const given = view.fits as readonly string[]
      const there = given.filter((place): place is Place => PLACES.includes(place as Place))
      if (!there.length && given.some((place) => GONE_PLACES.includes(place))) {
        const problem = `Its view ${id} fits only ${given.join(', ')}, gone in ${GONE_IN}: make it a pane`
        console.warn(`Extension ${extension.name}: ${problem}`)
        return refuse(problem)
      }
      // What else went with the rail: the view's taken without it, and the field said to be gone.
      const fields = GONE_VIEW_FIELDS.filter((field) => field in view)
      if (fields.length) {
        const problem = `Its view ${id}'s ${fields.join(', ')} ${fields.length > 1 ? 'are' : 'is'} gone in ${GONE_IN}: make it a pane`
        console.warn(`Extension ${extension.name}: ${problem}`)
        refuse(problem)
      }
      if (there.length < given.length) console.warn(`Extension ${extension.name}: view ${id} fits a place there isn't (${given.join(', ')})`)
      const fits = profile ? there.filter((place) => THREAD_PLACES.includes(place)) : there
      if (!fits.length) return console.warn(`${profile ? 'Profile extension' : 'Extension'} ${extension.name}: view ${id} fits no place ${profile ? "a profile's UI draws in" : 'there is'}`)
      // An installed extension's window view is told the machine it's installed on.
      const windowed = view.context === 'window'
      const component = windowed && home ? onMachine(home, view.component as ComponentType<ViewProps>) : view.component
      const register = () => unique(registry.views, 'id', { ...view, fits, id, component }, 'view', owner, !windowed)
      if (windowed) windowWide(register)
      else register()
    }
    /**
     * Say what was refused on its row in Settings, for as long as it's set up: the extension's, or for a profile's own
     * UI, the profile's (its name first).
     */
    const refuse = (problem: string) => {
      life.add(profile ? say({ scope: profile }, `${extension.name}: ${problem}`) : say({ name: extension.name }, problem))
    }
    const api: UiApi = {
      app,
      signal: life.signal,
      view(id, view) {
        own(id, 'views', true)
        declare(id, view as View)
        // A thread view that fits a pane is a pane kind too, of its id: opened from the pane menu while it's placed there.
        if (view.context === 'thread' && view.fits.includes('pane')) {
          const Component = view.component as ComponentType<ViewProps<'thread'>>
          unique(registry.panes, 'kind', {
            kind: id, title: view.title, component: ({ machine, thread }: PaneProps) => <Component place="pane" machine={machine} thread={thread} />,
            ...(view.icon ? { icon: view.icon } : {}),
          }, 'pane kind')
        }
      },
      slot(slot: BehaviourSlot, component: ComponentType<any>, options?: { order?: number; children?: boolean }) {
        // A profile's UI draws in its threads' slots; the overlay, the sidebar's heading, a project's settings and badge and setup's are the app's, with no thread.
        if (profile && (slot === 'overlay' || slot === 'sidebar.heading' || slot === 'project.settings' || slot === 'project.badge' || slot === 'onboarding' || slot === 'welcome')) return console.warn(`Profile extension ${extension.name} can't fill the ${slot}`)
        // Only a profile's reaches further: the app's draw in every thread already.
        if (options?.children && !profile) console.warn(`Extension ${extension.name}: \`children\` is for a profile's slots; the app's draw in every thread already`)
        const list = registry.slots[slot as BehaviourSlot] as Owned<{ component: ComponentType<never>; order: number; children?: true }>[]
        const register = () => {
          add(list, { component: component as never, order: options?.order ?? 100, ...(options?.children && profile ? { children: true as const } : {}) })
          list.sort((a, b) => a.order - b.order)
        }
        // The window's own slots, drawn for no machine: once for an installed one's copies.
        if (WINDOW_SLOTS.includes(slot)) windowWide(register)
        else register()
      },
      sidebarFilter(use) {
        if (profile) return console.warn(`Profile extension ${extension.name}: narrowing the sidebar from a profile's UI isn't supported`)
        windowWide(() => { add(registry.sidebarFilters, { use }) })
      },
      destination(page) {
        if (profile) return console.warn(`Profile extension ${extension.name}: destinations are window-wide`)
        windowWide(() => {
          if (!page.id.trim()) return console.warn(`Extension ${extension.name}: a destination needs an id`)
          unique(registry.destinations, 'id', page, 'destination', owner, false)
        })
      },
      asks(use) {
        add(registry.asks, { use })
      },
      paneSuggestion(use, options) {
        add(registry.paneSuggestions, { use, order: options?.order ?? 100 })
        registry.paneSuggestions.sort((a, b) => a.order - b.order)
      },
      on(event, listener) {
        const register = () => {
          const entry = add(registry.listeners, { event, listener: listener as (event: never) => void })
          return () => { const at = registry.listeners.indexOf(entry); if (at >= 0) registry.listeners.splice(at, 1) }
        }
        // A thread's status is heard by its machine's copy (`emit`); the window's events once.
        return event === 'thread.status' ? register() : windowWide(register)
      },
      get window() { return registry.window },
      appSetting: (key) => watched<SettingsSnapshot>(APP, 'settings.watch', {})?.values[key] as never,
      tool: (name, view, options) => {
        if (name.indexOf('*') !== -1 && name.indexOf('*') !== name.length - 1) return console.warn(`Extension ${extension.name}: tool ${name}: a * may only end a name (a prefix)`)
        unique(registry.tools, 'name', { name, ...(isComponent(view) ? { component: view } : { row: view }), fold: options?.fold !== false, ...(options?.group ? { group: options.group } : {}) }, 'tool')
      },
      entry(kind, component) {
        own(kind, 'entry kinds', true)
        unique(registry.entries, 'kind', { kind, component }, 'entry kind')
      },
      link: (handler) => { add(registry.links, handler) },
      codeBlock(languages, component) {
        const list = (typeof languages === 'string' ? [languages] : [...languages]).map((l) => l.trim().toLowerCase())
        if (!list.length || list.some((l) => !l || /\s/.test(l))) return console.warn(`Extension ${extension.name}: codeBlock needs language tags, not ${JSON.stringify(languages)}`)
        // One drawer per language in each scope, as with tools: the first keeps it.
        life.live('a code block')
        const taken = registry.codeBlocks.find((c) => rivals(c.owner) && c.languages.some((l) => list.includes(l)))
        if (taken) return console.warn(`Extension ${extension.name}: ${list.join(', ')} code blocks are already drawn by ${taken.owner.extension}; keeping that one`)
        add(registry.codeBlocks, { languages: list, component })
      },
      work(divide) {
        if (profile) return console.warn(`Profile extension ${extension.name}: dividing work from a profile's UI isn't supported yet`)
        add(registry.work, { divide })
      },
      settings(ui, component) {
        own(ui, 'settings sections', true)
        unique(registry.settings, 'ui', { ui, component }, 'settings section')
      },
      pane(kind, pane) {
        const width = pane.defaultWidth
        if (width !== undefined && typeof width !== 'function' && !(typeof width === 'number' && Number.isFinite(width) && width > 0)) {
          throw new Error(`Extension ${extension.name}: pane kind ${kind}'s defaultWidth is a width in px or a function of the room, not ${JSON.stringify(width)}`)
        }
        unique(registry.panes, 'kind', { ...pane, kind }, 'pane kind')
        // Offered in the pane menu: a view of the pane menu, of the kind's name, placed there by default.
        if (pane.menu) {
          const title = typeof pane.title === 'function' ? pane.title({ id: '', kind }) ?? kind : pane.title
          declare(kind, { title, ...(pane.icon ? { icon: pane.icon } : {}), context: 'thread', fits: ['pane'], default: 'pane', component: () => null })
        }
      },
      newThreadField(field) {
        // The dialog has no thread yet: a profile's UI has nowhere to draw.
        if (profile) return console.warn(`Profile extension ${extension.name}: New thread fields from a profile's UI aren't supported yet`)
        windowWide(() => unique(registry.newThreadFields, 'name', { ...field, name: extension.name }, 'New thread field', owner, false))
      },
      style(css) {
        life.live('a style')
        // A profile's, or an installed one's copy's, is scoped to what it draws (profile-style.ts): each copy its own,
        // as two machines can run it at different versions. A bundled one's is the window's.
        const remove = addStyle(css, { extension: extension.name, scope: styleScope(owner) })
        life.add(remove, 'a style')
        return remove
      },
      theme(theme) {
        const checked = checkTheme(theme, `${profile ? 'Profile extension' : 'Extension'} ${extension.name}'s theme`)
        own(checked.id, 'themes')
        windowWide(() => unique(registry.themes, 'id', { ...checked }, 'theme', owner, false))
      },
      dispatch: (id, params, options) => registry.router.dispatch(id, params, { source: extension.name, ...options }),
      action(action) {
        own(action.id, 'actions')
        // A profile's: offered (keys, the palette) only while one of its threads is shown, and run as that one's.
        if (profile) {
          life.live(`the action ${action.id}`)
          life.add(registerProfileAction(action, profile))
          return
        }
        // Not offered while a thread is shown that goes without this extension, or whose machine it doesn't speak with.
        const { when } = action
        const has = (c: WindowContext) => !c.selection || drawsFor(owner, { machine: c.selection.machine, thread: c.threadOf(c.selection) })
        life.live(`the action ${action.id}`)
        const offered = owner.speaks || home ? { ...action, when: (c: WindowContext) => has(c) && (when?.(c) ?? true) } : action
        // An installed one's on several machines: one in the window, run by the shown thread's machine's copy.
        life.add(home ? registerInstalledAction(offered, home) : registry.router.register(offered))
      },
      appSettings(section) {
        if (profile) return console.warn(`Profile extension ${extension.name}: app settings from a profile's UI aren't supported yet`)
        for (const setting of section.settings) own(setting.key, 'settings')
        windowWide(() => { add(registry.appSettings, section) })
      },
      store(key, initial, options) {
        // Its own: `<extension>.<key>`, whether given so or as the bare key.
        const name = key.startsWith(`${extension.name}.`) ? key : `${extension.name}.${key}`
        life.live(`the store ${name}`)
        // A profile's is kept apart for each profile on each machine: the same profile folder elsewhere is another.
        return createStore(scope ? `profile.${encodeURIComponent(scope)}.${name}` : name, initial, options)
      },
      composer: {
        complete: (provider) => { add(registry.completions, provider as CompletionProvider<any>) },
        sentWith: (sent) => { add(registry.sentWith, sent as SentWith) },
        mention(source) {
          const problem = mentionKindProblem(source.kind)
          if (problem) throw new Error(`Extension ${extension.name}: ${problem}`)
          if (Boolean(source.list) === Boolean(source.search)) throw new Error(`Extension ${extension.name}: mention source ${source.kind} needs a list or a search (one of them)`)
          // A project's profile's are its project's.
          unique(registry.mentions, 'kind', { ...source }, 'mention kind', project ? { ...owner, project } : owner)
        },
        mentionSources: (where) => mentionSourcesIn(registry, { machine: where.machine.id, ...(where.thread ? { thread: where.thread } : {}) }),
        command(command) {
          for (const name of [command.name, ...command.aliases ?? []]) {
            if (!COMMAND_NAME.test(name)) throw new Error(`Extension ${extension.name}: a command's name is lowercase letters, digits and -, not "${name}"`)
            if (OWN_NAMES.has(name)) throw new Error(`Extension ${extension.name}: /${name} is the composer's own command`)
          }
          unique(registry.commands, 'name', { ...command }, 'command')
        },
      },
    }
    // What went (5.73's spaces, 5.83's asks): called, it refuses with a word on what to do instead, said on its row too (gone.ts).
    for (const [name, went] of Object.entries(GONE_METHODS)) {
      Object.defineProperty(api, name, {
        value: () => {
          const word = goneWord(`superego.${name}`, went)
          if (!life.disposed) refuse(word)
          throw new Error(word)
        },
      })
    }
    const teardown = () => {
      life.dispose()
      teardowns.delete(ownerKey(owner))
    }
    teardowns.set(ownerKey(owner), teardown)
    try {
      const cleanup = extension.setup(api)
      if (typeof cleanup === 'function') life.add(cleanup, 'a cleanup')
    } catch (error) { teardown(); throw error }
  }

  /**
   * The machines' data views, as views: one per id however many machines have it (a profile's, one per profile on
   * each machine), after the extensions' own; one an extension's UI declares already is theirs. Made again as a
   * machine's change.
   */
  function placeDataViews() {
    const drop = <T,>(list: Owned<T>[]) => { for (let i = list.length - 1; i >= 0; i--) if (list[i]!.owner.data) list.splice(i, 1) }
    drop(registry.views)
    drop(registry.panes)
    for (const [machine, infos] of Object.entries(registry.dataViews)) {
      for (const info of infos) {
        for (const profile of info.profiles?.map((dir) => profileScope(machine, { dir })) ?? [undefined]) {
          const same = registry.views.find((v) => v.id === info.id && v.owner.profile === profile)
          if (same) {
            if (same.owner.data && !same.machines!.includes(machine)) same.machines!.push(machine)
            else if (!same.owner.data) console.warn(`Data view ${info.id} on ${machine}: ${same.owner.extension}'s UI declares it already; keeping that one`)
            continue
          }
          const owner: Owner = { extension: info.extension, optional: !profile, ...(profile ? { profile } : {}), data: true }
          const icon = dataIcon(info.icon)
          const component = (props: ViewProps) => <DataViewBody id={info.id} {...props} />
          registry.views.push({
            id: info.id, title: info.title, ...(icon ? { icon } : {}), context: info.context, fits: info.fits,
            ...(info.default !== undefined ? { default: info.default } : {}), ...(info.narrow !== undefined ? { narrow: info.narrow } : {}),
            ...(info.order !== undefined ? { order: info.order } : {}), component, machines: [machine], owner,
          })
          // A pane kind of its id, unless one (a UI half's, with no view of the id) is drawn already.
          if (info.context === 'thread' && info.fits.includes('pane') && !registry.panes.some((p) => p.kind === info.id && p.owner.profile === profile)) {
            registry.panes.push({ kind: info.id, title: info.title, ...(icon ? { icon } : {}), component: ({ machine, thread }: PaneProps) => <DataViewBody id={info.id} place="pane" machine={machine} thread={thread} />, owner })
          }
        }
      }
    }
  }

  setUp({ name: 'core', required: true, setup: core })
  for (const extension of extensions) setUp(extension)
  return registry
}

/** The slots drawn for the window, for no machine: an installed extension's copies fill them once (`windowWide`). */
const WINDOW_SLOTS: readonly BehaviourSlot[] = ['overlay', 'sidebar.heading', 'home.section']

/** A component (a function, or `memo`/`forwardRef`'s object) rather than a `ToolRow`. */
const isComponent = (view: ComponentType<ToolCallProps> | ToolRow): view is ComponentType<ToolCallProps> =>
  typeof view === 'function' || '$$typeof' in view

const RegistryContext = createContext<Registry | undefined>(undefined)
export const RegistryProvider = ({ registry, children }: { registry: Registry; children: ReactNode }) =>
  <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>

export function useRegistry(): Registry {
  const registry = useContext(RegistryContext)
  if (!registry) throw new Error('superego hooks need mountApp')
  return registry
}

/** The extension a registration is of, by name: what "<extension> failed to draw" says. */
export const whose = (entry: object | undefined, otherwise = 'An extension') => (entry as { owner?: Owner } | undefined)?.owner?.extension ?? otherwise

/**
 * The scope an owner's styles reach (profile-style.ts): a profile's (`Owner.profile`), or an installed extension's on
 * its machine (`Owner.installed`). What it draws is marked with it (`Contained`). None for a bundled extension's.
 */
export const styleScope = (owner: Owner | undefined) => owner?.profile ?? owner?.installed

/** The scope a registration's styles reach, if a profile's or an installed extension's (`styleScope`). */
export const scopeOfEntry = (entry: object | undefined) => styleScope((entry as { owner?: Owner } | undefined)?.owner)

/** The registry, where there is one (Markdown drawn outside the app has none). */
export const useOptionalRegistry = () => useContext(RegistryContext)

const noSubscribe = () => () => {}

/**
 * `registry`'s version, drawn again whenever extensions come or go. The same snapshot serves a server render
 * (`renderToString`), which has no store to follow: what's registered now is what it draws.
 */
export function useRegistryVersion(registry: Registry | undefined): number {
  const version = () => registry?.version ?? 0
  return useSyncExternalStore(registry?.subscribe ?? noSubscribe, version, version)
}

/** The app this UI belongs to. */
export const useApp = () => useRegistry().app

/** The project `where`'s thread is in, on its machine. */
export const projectOf = (where: On | undefined): InProject | undefined =>
  where?.thread?.project ? { machine: where.machine, root: where.thread.project.root } : undefined

/**
/**
 * The scope (`profileScope`) of the profile of the thread that started `thread`, a child: on its machine (`parent`), or
 * on another the window reaches (`parentAt`, by that machine's daemon id). None for a thread no thread started, or one
 * whose parent isn't listed here (or runs no profile).
 */
export function parentScopeOf(where: Where, machines: readonly MachineEntry[], threads: Readonly<Record<string, readonly ThreadInfo[] | undefined>>) {
  const { thread } = where
  const machine = thread.parent ? where.machine : thread.parentAt ? machines.find((m) => m.machine?.id === thread.parentAt!.machine)?.id : undefined
  const id = thread.parent ?? thread.parentAt?.thread
  const parent = machine ? threads[machine]?.find((t) => t.id === id) : undefined
  return parent?.profile ? profileScope(machine!, parent.profile) : undefined
}

/**
 * What `where` sees of `list`: the app's, but not those of optional extensions its thread goes without; its own
 * profile's (only that profile's, on that machine); and its project's (`Owner.project`: a project's mention sources),
 * whatever profile it runs. `project`: the project it's in; default, its thread's. On a machine with no thread, the
 * app's that draw there; for none, all the app's.
 */
export const seenIn = <T,>(list: Owned<T>[], where: On | undefined, project: InProject | undefined = projectOf(where)) => {
  const scope = scopeOf(where)
  return list.filter(({ owner }) => owner.project ? sameProject(owner.project, project)
    : owner.profile ? owner.profile === scope : !where || drawsFor(owner, where))
}

/**
 * What's drawn for `where` of what does something on its machine (slots, views, asks, commands, completions): all it
 * sees (`seenIn`), but with its thread shown from a copy, or not a thread of a machine's (a start, one kept here alone:
 * `atHand`), the window's own alone. An extension's would call a machine that isn't there to answer.
 */
export const drawnIn = <T,>(list: Owned<T>[], where: On | undefined) =>
  seenIn(list, where).filter(({ owner }) => !where?.thread || atHand(where.thread) || owner.extension === 'core')

/**
 * Whether an app's extension draws for a thread on `machine` (unknown here: as far as the machine says): not when the
 * thread goes without it, nor when the machine runs it at a major its UI half doesn't speak, nor an installed one's
 * for another machine's threads (that machine's own draws there). One whose daemon half here owns the machine draws there,
 * though the machine hasn't got it.
 */
export const drawsFor = (owner: Owner, where: { machine: string; thread?: ThreadInfo | undefined }) =>
  Boolean(owner.owns?.(where.machine)) || goesWith(owner, where) && owner.speaks?.(where.machine) !== false

/** Whether a thread on `machine` has an app's extension, at whatever version: it doesn't go without it, nor is it another machine's. */
export const goesWith = (owner: Owner, { machine, thread }: { machine: string; thread?: ThreadInfo | undefined }) =>
  !(owner.installed && !scopeIsOn(owner.installed, machine)) && !(owner.optional && thread?.without?.includes(owner.extension))

/**
 * The mention sources the composer has on `machine`, in `thread` (none: a thread yet to start): its profile's and its
 * project's, and the app's (not those of extensions it goes without), one of each kind (its profile's first); for no
 * thread yet, the app's where they speak with the machine.
 */
export function mentionSourcesIn(registry: Registry, { machine, thread }: { machine: string; thread?: ThreadInfo }): Owned<MentionSource>[] {
  const seen = thread
    ? seenIn(registry.mentions, { machine, thread })
    : seenIn(registry.mentions, { machine })
  // One per kind: a profile's (or its project's) before the app's.
  const kinds = [...new Set(seen.map((s) => s.kind))]
  return kinds.map((kind) => preferProfile(seen.filter((s) => s.kind === kind))!)
}

/**
 * The extensions' composer commands a thread on `machine` takes: those it sees (not of an extension it goes without), as
 * each one's `takes` says (an archived thread's none, unless it says). None for no thread yet.
 */
export function extensionCommands(registry: Pick<Registry, 'commands'>, machine: string, thread: ThreadInfo | undefined): Owned<ComposerCommand>[] {
  if (!thread) return []
  const seen = drawnIn(registry.commands, { machine, thread }).filter((c) => {
    try { return c.takes ? c.takes(thread) : !thread.archived } catch (error) {
      console.error(`Extension ${c.owner.extension}: whether /${c.name} takes thread ${thread.id} failed:`, error)
      return false
    }
  })
  // One per name: a profile's (or its project's) before the app's.
  const names = [...new Set(seen.map((c) => c.name))]
  return names.map((name) => preferProfile(seen.filter((c) => c.name === name))!)
}

/** The first of `list` that's a profile's own, else the first: a profile's UI goes before the app's. */
export const preferProfile = <T extends { owner: Owner }>(list: T[]): T | undefined => list.find((entry) => entry.owner.profile) ?? list[0]

/** The one of `list` that `where` sees by `match`: its profile's own first, else the app's. */
export const lookUp = <T,>(list: Owned<T>[], where: Where | undefined, match: (entry: T) => boolean): Owned<T> | undefined => {
  const scope = scopeOf(where)
  const project = projectOf(where)
  let fallback: Owned<T> | undefined
  for (const entry of list) {
    if (!match(entry)) continue
    const { owner } = entry
    if (owner.project) {
      if (sameProject(owner.project, project) && !fallback) fallback = entry
    } else if (owner.profile) {
      if (owner.profile === scope) return entry
    } else if (!where || drawsFor(owner, where)) {
      if (!fallback) fallback = entry
    }
  }
  return fallback
}
