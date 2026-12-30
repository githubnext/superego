// The profile host: the profiles loaded here, by folder, each as its files are now. A profile's daemon halves are set up
// through the extension host, once however many profiles have them; its agent parts are installed once by name. A
// profile that changes is loaded again (not under a thread running it); one that's gone or broken lets go of all of it.
// Also the `profile.*` actions, the window's reads of a profile's UI, and Settings → Agents & Profiles.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Extension } from '@earendil-works/pi-durable'
import { bool, CONVERSATION_PROFILE_SETTING, DEFAULT_CONVERSATION_PROFILE, DEFAULT_PROFILE_SETTING, Lifetime, PROFILE_CHANGED, PROFILE_DEVELOPMENT, PROFILES_ALLOWED, PROJECT_PROFILE_SETTING, obj, opt, RpcError, str, type Json, type ProfileDefault } from '@superegotools/protocol'
import { confirmDevelopment } from './profile-confirm.ts'
import { describeProfile } from './extension-settings.ts'
import type { ExtensionHost } from './extension-host.ts'
import { defineAction } from './extension.ts'
import type { Host, ThreadMeta } from './host.ts'
import {
  allUserProfiles, broughtBy, currentRef, DEFAULT_PROFILE, defaultProfile, findDefault, findProfile, hashProfile, isProfileDir, listedFiles, listProfiles, loadProfile, pinnedAgent, profileModule, reviewProfile, uiFiles,
  shadowing, userProfiles, type LoadedProfile, type ProfileDaemonExtension, type ProfileRef,
} from './profiles.ts'
import { projectRootOf } from './git.ts'
import type { InstalledHost } from './installed.ts'
import type { Threads } from './threads.ts'
import { createProfileApprovals } from './profile-approvals.ts'

/**
 * A profile's daemon half, set up once however many profiles have it (by its file at one version, `key`: see
 * ProfileDaemonExtension), and torn down when the last of them lets it go. `profiles`: their folders, whose threads
 * its pane kinds are for; `parts`: the agent parts it gave, which each of them selects.
 */
type Shared = { key: string; file: string; profiles: Set<string>; parts: Extension[]; teardown: () => Promise<void> }

/** Just a profile's ref, of anything carrying one (a loaded profile, a method's params). */
const refOf = ({ scope, name, dir, source }: ProfileRef): ProfileRef => ({ scope, name, dir, ...(source ? { source } : {}) })

/** A project's `profile` setting as `defaultProfile` takes it: a name, null for none, or undefined when unset. */
const projectProfilePick = (own: Record<string, Json> | undefined): string | null | undefined => {
  const setting = own?.[PROJECT_PROFILE_SETTING]
  return setting === false ? null : typeof setting === 'string' && setting ? setting : undefined
}

export function createProfileHost(host: Host, extensions: ExtensionHost, later: { threads(): Threads; installed(): InstalledHost }) {
  const { registry, mounted, changed, profileSources, allowances, profileKeys, settings, router, folderOf } = host
  /** The profiles loaded, by folder. */
  const profiles = new Map<string, LoadedProfile>()
  const deferred = new Set<string>()
  /** Profiles that failed to load, and why: until they load. */
  const profileErrors = new Map<string, { ref: ProfileRef; error: string }>()
  const shared = new Map<string, Shared>()
  /** What each loaded profile set up or shares, and how to let go of all of it. */
  const holds = new Map<string, { uses: Shared[]; release: () => void }>()
  /** Profiles' agent parts, installed once by name however many profiles have them, and uninstalled after the last. */
  const installs = new Map<string, number>()
  const install = (part: Extension) => {
    installs.set(part.name, (installs.get(part.name) ?? 0) + 1)
    registry.install(part)
    return () => {
      const left = installs.get(part.name)! - 1
      if (left) return void installs.set(part.name, left)
      installs.delete(part.name)
      registry.uninstall(part)
    }
  }
  /**
   * Profile `ref`'s use of a daemon half: the one set up already for another profile, else set up now. It's the user's
   * own (its `window` views may be sidebars) when it's in one of their profiles' folders or the app's (a project's
   * profile extending one of them shares it as theirs), or set up for a profile of theirs or the app's; never a project
   * profile's own file.
   */
  async function share(item: ProfileDaemonExtension, ref: ProfileRef) {
    const dir = ref.dir
    let entry = shared.get(item.key)
    if (!entry) {
      const made: Shared = { key: item.key, file: item.file, profiles: new Set(), parts: [], teardown: async () => {} }
      made.teardown = await extensions.setUp(item.extension, (part, always) => {
        let named = { ...part, name: `${item.prefix}/${part.name}` }
        const uninstall = install(named)
        if (always) made.parts.push(named)
        return {
          installed: named,
          undo: () => { if (always) made.parts.splice(made.parts.indexOf(named), 1); uninstall() },
          replace(next) {
            const renamed = { ...next, name: named.name }
            registry.install(renamed)
            if (always) made.parts[made.parts.indexOf(named)] = renamed
            return named = renamed
          },
        }
      }, made.profiles, { source: 'profile', file: item.file, scope: ref.scope !== 'project' || /^(user|app):/.test(item.prefix) ? 'user' : 'project' })
      shared.set(item.key, entry = made)
    }
    const used = entry
    used.profiles.add(dir)
    extensions.publishViews()
    return {
      entry: used,
      release() {
        used.profiles.delete(dir)
        extensions.publishViews()
        if (used.profiles.size) return
        shared.delete(used.key)
        return used.teardown()
      },
    }
  }
  /** A profile's agent parts: its own, and those its daemon halves give. */
  const partsOf = (profile: LoadedProfile) => [...profile.extensions, ...(holds.get(profile.dir)?.uses.flatMap((use) => use.parts) ?? [])]
  /** Whether a profile is still as it was loaded: its files, and those of the one it extends, unchanged. */
  const current = async (profile: LoadedProfile) =>
    (await Promise.all(Object.entries(profile.versions).map(([dir, hash]) => hashProfile(dir).then((now) => now === hash, () => false)))).every(Boolean) && await allowances.allowed(profile, profile.hash)
  /** Whether a thread of one of these profiles is mid-run: its profile isn't loaded again under it. */
  const running = (dirs: Set<string>) => [...mounted.values()].some((m) => m.live?.run && m.meta.profile && dirs.has(m.meta.profile.dir))
  /** Let go of everything a profile set up: what it shares stays for the other profiles that have it. */
  function unload(dir: string) {
    holds.get(dir)?.release()
    holds.delete(dir)
    deferred.delete(dir)
    if (profiles.delete(dir)) changed()
  }
  // The project profiles allowed here, for the window (PROFILES_ALLOWED): it loads one's UI as it's allowed.
  const setAllowed = host.values.core(PROFILES_ALLOWED, [] as Json)
  const publishAllowed = () => allowances.list().then((list) => setAllowed(list as unknown as Json), (error: Error) => {
    console.error(`Reading the allowed profiles: ${error.message}`)
  })
  void publishAllowed()
  const setDevelopment = host.values.core(PROFILE_DEVELOPMENT, null as Json)
  const setChange = host.values.core(PROFILE_CHANGED, null as Json)
  // A window retries on PROFILE_CHANGED. A running profile stays loaded when
  // busy or denied, so profileErrors alone can't tell us what we already sent.
  const signalledErrors = new Map<string, string>()
  let revision = 0
  function signal(dir?: string, error?: unknown) {
    const message = (error as Error | undefined)?.message
    if (dir) {
      if (message) signalledErrors.set(dir, message)
      else signalledErrors.delete(dir)
    }
    setChange({ revision: ++revision, ...(dir ? { dir } : {}), ...(message ? { error: message } : {}) })
    settings.invalidate('profiles')
  }
  function refresh(dir: string) {
    const cached = profiles.get(dir)
    if (!cached) return
    if (running(new Set([dir]))) { deferred.add(dir); return }
    deferred.delete(dir)
    void profileOf(cached).catch((error) => console.error(`Profile ${cached.name}:`, error))
  }
  allowances.onDevelopmentChange = (dir) => {
    const active = allowances.development
    setDevelopment(active)
    void publishAllowed()
    signal(dir)
    refresh(dir)
  }
  function requireReady(dir: string) {
    const blocked = allowances.blocked(dir)
    if (blocked) throw new RpcError('busy', blocked.message)
  }
  /** Profile loads, one at a time: two never set up the same extension at once, nor an older version last. */
  let loads: Promise<unknown> = Promise.resolve()
  /**
   * A profile as its files are now: loaded again (its extensions torn down and set up again) when they changed, and
   * nothing of it left set up when it's gone, no longer allowed, or broken. Not under a run, though: a thread mid-run
   * keeps the profile it started with, and the change is loaded for its next turn.
   */
  async function profileOf(ref: ProfileRef): Promise<LoadedProfile> {
    const cached = profiles.get(ref.dir)
    if (cached && await current(cached)) {
      if (signalledErrors.has(ref.dir)) signal(ref.dir)
      return cached
    }
    const next = loads.then(async () => {
      const before = profiles.get(ref.dir)
      const failed = profileErrors.has(ref.dir)
      for (;;) {
        const revision = allowances.revision(ref.dir)
        const superseded = () => revision !== allowances.revision(ref.dir)
        try {
          requireReady(ref.dir)
          const loaded = await reload(ref, superseded)
          if (superseded()) continue
          if (signalledErrors.has(ref.dir) || (loaded !== before && (before || failed))) signal(ref.dir)
          return loaded
        } catch (error) {
          if (superseded()) continue
          if (revision && !(error instanceof RpcError && error.kind === 'busy')) allowances.stopDevelopment()
          if (signalledErrors.get(ref.dir) !== (error as Error).message && (before || profileErrors.has(ref.dir))) signal(ref.dir, error)
          throw error
        }
      }
    })
    loads = next.catch(() => {})
    return next
  }
  async function reload(ref: ProfileRef, superseded: () => boolean): Promise<LoadedProfile> {
    const cached = profiles.get(ref.dir)
    if (cached && await current(cached)) return cached
    if (cached && running(new Set([ref.dir]))) {
      if (ref.scope !== 'project') return cached
      if (!await allowances.allowed(ref, await hashProfile(ref.dir))) throw new RpcError('profile_not_allowed', `Allow the changed profile ${ref.name} first`)
      throw new RpcError('busy', `Profile ${ref.name} changed while a thread was running. Try again once it finishes.`)
    }
    let loaded: LoadedProfile
    try {
      if (!existsSync(join(ref.dir, 'profile.ts'))) throw new RpcError('not_found', `No profile ${ref.name} at ${ref.dir}`)
      // Its modules may hang as they load (a top-level await): given up on in time, so the profiles behind it load.
      let timer: ReturnType<typeof setTimeout> | undefined
      loaded = await Promise.race([
        loadProfile(ref, profileSources.roots(), allowances, profileKeys),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RpcError('invalid', `Profile ${ref.name} didn't load in ${host.inTime}: one of its modules hangs as it loads`)), host.setupTimeout) }),
      ]).finally(() => clearTimeout(timer))
    } catch (error) {
      if (superseded()) throw error
      unload(ref.dir)
      profileErrors.set(ref.dir, { ref, error: (error as Error).message })
      throw error
    }
    if (superseded()) return loaded // Discard before setup; the queue retries.
    // Another version of a file it has, set up for other profiles too: they let go of it, and load this one next time.
    const others = new Set([...shared.values()]
      .filter((use) => loaded.daemon.some((d) => d.file === use.file && d.key !== use.key))
      .flatMap((use) => [...use.profiles]).filter((dir) => dir !== ref.dir))
    if (running(others)) {
      throw new RpcError('busy', `Profile ${ref.name} has an extension a running thread has another version of`, { hint: 'Try again once it finishes.' })
    }
    unload(ref.dir)
    for (const dir of others) unload(dir)
    // Everything it sets up is undone together, each step tried whatever the others do: when a later step fails too, so
    // a fixed profile can load again.
    const uses: Shared[] = []
    const life = new Lifetime(`Profile ${ref.name}`)
    const release = () => { life.dispose() }
    try {
      for (const item of loaded.daemon) {
        const { entry, release } = await share(item, ref)
        uses.push(entry)
        life.add(release)
      }
      for (const extension of loaded.extensions) life.add(install(extension))
      if (ref.scope === 'project' && !await current(loaded)) throw new RpcError('profile_not_allowed', `Profile ${ref.name} changed while loading`)
    } catch (error) {
      release()
      if (superseded()) throw error
      profileErrors.set(ref.dir, { ref, error: (error as Error).message })
      if (error instanceof RpcError) throw error
      throw new RpcError('invalid', `Profile ${ref.name}: ${(error as Error).message}`)
    }
    if (superseded()) { release(); return loaded }
    holds.set(ref.dir, { uses, release })
    profiles.set(ref.dir, loaded)
    profileErrors.delete(ref.dir)
    // What its threads go without may have changed with it.
    changed()
    for (const name of loaded.spec.without ?? []) {
      const known = extensions.known(name)
      if (!known) loaded.problems.push(`without: ${name} isn't an extension here`)
      else if (known.required) loaded.problems.push(`without: ${name} is required, and can't be done without`)
    }
    for (const name of loaded.spec.load ?? []) {
      if (!extensions.known(name)) loaded.problems.push(`load: ${name} isn't an extension here`)
      else if (!extensions.loadsOnRequest(name)) loaded.problems.push(`load: ${name} is in every thread from the start already`)
    }
    for (const problem of loaded.problems) console.error(`Profile ${ref.name}: ${problem}`)
    return loaded
  }

  /**
   * The settings the daemon halves of the profiles the user can pick declare (`settings`), registered with nothing of
   * them set up: Settings shows a profile's section before any thread has loaded it. Those of a profile gone since the
   * last look go. By its daemon half's file, how to let go of what it declared.
   */
  let declaredBy = new Map<string, () => void>()
  /** One look at a time, the last after the rest. */
  let declaring: Promise<void> = Promise.resolve()
  function declareSettings() {
    return declaring = declaring.then(async () => {
      const roots = profileSources.roots()
      const next = new Map<string, () => void>()
      for (const ref of userProfiles(roots)) {
        let loaded: LoadedProfile
        // One that doesn't load says why in Settings → Agents & Profiles, and as a thread starts with it.
        try { loaded = await loadProfile(ref, roots, allowances, profileKeys) } catch (error) {
          console.error(`Profile ${ref.name}: ${(error as Error).message}`)
          continue
        }
        for (const { extension, file } of loaded.daemon) {
          if (next.has(file)) continue
          try {
            next.set(file, extensions.declareSettings(extension, file))
          } catch (error) {
            // A clash of names: the profile's own load refuses its half, and says so where its threads show.
            console.error(`Profile ${ref.name}: ${(error as Error).message}`)
          }
        }
      }
      for (const release of declaredBy.values()) release()
      declaredBy = next
    }).catch((error: unknown) => console.error("Declaring the profiles' settings failed:", error))
  }

  // The default profile: the project's (its `profile` setting), over the repository's own named `default`, over the
  // user's (a setting, in Settings → Agents & Profiles; else theirs named `default`). See defaultProfile.
  /** What a new thread in `dir` starts with where it names no profile, and whose choice that is. */
  async function defaultFor(dir: string): Promise<ProfileDefault> {
    const root = await projectRootOf(dir)
    const roots = profileSources.roots()
    const user = settings.get<string | null>(DEFAULT_PROFILE_SETTING)
    const kind = Boolean(host.agent.kindModel())
    // A project file that's wrong leaves the folder as it would be without one: said where it's read (projects.ts).
    const project = await host.projects.of(dir).catch((error: Error) => { console.error(`Projects: ${error.message}`); return undefined })
    const picked = projectProfilePick(project?.settings)
    const said = ({ name, from }: ReturnType<typeof defaultProfile>) => ({ ...(name ? { profile: name } : {}), from })
    const fallback = said(defaultProfile(dir, roots, { user, kind }))
    const yours = user ?? (!kind && userProfiles(roots).some((p) => p.name === DEFAULT_PROFILE) ? DEFAULT_PROFILE : undefined)
    return {
      root, ...(project ? { project: project.id } : {}), ...(picked === undefined ? fallback : said(defaultProfile(dir, roots, { project: picked, user, kind }))), ...(picked !== undefined ? { picked } : {}), fallback,
      ...(yours ? { yours } : {}),
    }
  }
  /**
   * A project's conversation profile (`Project.conversationProfile`): its setting, else `lead` where a thread in its
   * first folder could start with it, else the project's default profile (none: plain Superego). Told again as the
   * user's default changes it.
   */
  function conversationProfile({ paths, settings: own }: { paths: string[]; settings: Record<string, Json> }): string | undefined {
    const named = own[CONVERSATION_PROFILE_SETTING]
    if (typeof named === 'string' && named) return named
    const dir = paths[0]
    if (!dir) return undefined
    try {
      const roots = profileSources.roots()
      if (listProfiles(dir, roots).some((p) => p.name === DEFAULT_CONVERSATION_PROFILE)) return DEFAULT_CONVERSATION_PROFILE
      const picked = projectProfilePick(own)
      const user = settings.get<string | null>(DEFAULT_PROFILE_SETTING)
      return defaultProfile(dir, roots, { ...(picked !== undefined ? { project: picked } : {}), user, kind: Boolean(host.agent.kindModel()) }).name
    } catch (error) {
      console.error(`Projects: working out the conversation profile in ${dir} failed:`, error)
      return undefined
    }
  }
  host.projects.conversationProfileBy(conversationProfile)
  // Worked out again as what it reads changes: the user's settings, the profile sources (sourcesChanged), the profiles a
  // folder has as they're listed (profile.list: a `lead` made on disk), and as a thread starts (threads.ts).
  const offConversationProfiles = settings.onChange(() => { host.projects.recheck() })

  /** The profile a new thread in `dir` starts with where it names none: refused, saying so, when that one's gone. */
  async function defaultRefFor(dir: string): Promise<ProfileRef | undefined> {
    const found = await defaultFor(dir)
    return findDefault(dir, profileSources.roots(), { ...(found.profile ? { name: found.profile } : {}), from: found.from })
  }
  router.register(defineAction({
    id: 'profile.default', title: 'Default profile', expose: ['ui', 'cli', 'outside'],
    description: "What a thread in `cwd` starts with when it names no profile, and whose choice that is: the project's (its profile setting, else the repository's own profile named default), the user's (the profile.default setting, else theirs named default), or none.",
    params: obj({ cwd: opt(str()) }),
    run: ({ cwd }) => defaultFor(folderOf(cwd)),
  }))
  router.register(defineAction({
    id: 'profile.setDefault', title: "Set a project's default profile", expose: ['ui', 'cli'],
    description: "Pick the profile new threads in a project (`id`) start with: its profile setting, kept in step on every machine that has it. `profile` by name, as profile.list gives them in its first path; `noProfile`, none; neither, what it'd be without (the repository's own profile named default, else the user's). Answers what a thread in its first path starts with now. The user's own default is the profile.default setting.",
    params: obj({ id: str(), profile: opt(str()), noProfile: opt(bool()) }),
    async run({ id, profile, noProfile }) {
      const name = profile?.trim() || undefined
      if (name && noProfile) throw new RpcError('invalid', 'A profile, or noProfile: not both')
      host.projects.ok()
      const dir = host.projects.get(id).paths[0]!
      if (name) findProfile(dir, profileSources.roots(), name)
      await host.projects.update(id, { settings: { [PROJECT_PROFILE_SETTING]: name ?? (noProfile ? false : null) } })
      return defaultFor(dir)
    },
  }))
  router.register(defineAction({
    id: 'profile.list', title: 'List profiles', expose: ['ui', 'cli', 'outside'],
    description: 'The profiles a thread in `cwd` could start with (thread.start\'s `profile`), and whether each may run. `user`: the user\'s own only, whatever the folder: those a project\'s replaces too, and those shadowed by another of theirs (their `problems` say so), the one used first.',
    params: obj({ cwd: opt(str()), user: opt(bool()) }),
    async run({ cwd, user }) {
      const dir = folderOf(cwd)
      const roots = profileSources.roots()
      const shadows = shadowing(roots)
      host.projects.recheck()
      return Promise.all((user ? allUserProfiles(roots) : listProfiles(dir, roots)).map(async (ref) => {
        const loaded = profiles.get(ref.dir)
        const description = loaded?.spec.description
        // One whose imports can't be told can't be allowed as it is: loading it says why.
        const disk = await hashProfile(ref.dir).catch(() => undefined)
        const runnable = disk ? await allowances.allowed(ref, disk) : false
        // List only the last approved revision during a save or repair. The window can
        // retain its registrations; profile.ui and profile.module refuse fresh loads.
        const retained = allowances.blocked(ref.dir)
        const hash = retained?.hash ?? disk
        const allowed = !!retained || runnable
        const brought = loaded ? broughtBy(loaded, profileKeys) : {}
        // Only of one loaded as its files are now: listing runs no profile's code. thread.resolve loads one, and says.
        const agents = loaded && (retained || await current(loaded)) ? loaded.agents : undefined
        const agent = agents && pinnedAgent(agents)
        const problems = [...shadows.get(ref.dir) ?? [], ...brought.problems ?? [], ...extensions.problemsOfProfile(ref.dir)]
        return { ...ref, ...(ref.scope === 'project' && hash ? { hash } : {}), ...(description ? { description } : {}), allowed, ...brought, ...(agent ? { agent } : {}), ...(agents ? { agents } : {}), ...(problems.length ? { problems } : {}) }
      }))
    },
  }))
  /** The profile `name` for a thread in `cwd`, or the one it starts with. */
  async function refToAllow(cwd: string | undefined, name: string | undefined): Promise<ProfileRef> {
    const dir = folderOf(cwd)
    const ref = name?.trim() ? findProfile(dir, profileSources.roots(), name.trim()) : await defaultRefFor(dir)
    if (!ref) throw new RpcError('not_found', `Threads in ${dir} start with no profile`, { hint: 'Name one to allow.' })
    return ref
  }
  const approvals = createProfileApprovals()
  /** Allow a profile, as its files are now; `expected`: only that folder's, at that version. */
  async function allow(ref: ProfileRef, cwd: string | undefined, expected?: { dir: string; hash: string }) {
    const hash = await allowances.allow(ref, expected && { ...expected, discover: () => findProfile(folderOf(cwd), profileSources.roots(), ref.name) })
    await publishAllowed()
    // Settings → Agents & Profiles says whether each may run.
    settings.invalidate('profiles')
    approvals.allowed(ref.dir, hash)
    return { ...ref, hash }
  }
  router.register(defineAction({
    id: 'profile.allow', title: 'Allow a project profile to run', expose: ['ui', 'cli'], consent: true,
    params: obj({ cwd: opt(str()), name: opt(str()), expectedDir: opt(str()), expectedHash: opt(str()) }),
    async run({ cwd, name, expectedDir, expectedHash }) {
      const ref = await refToAllow(cwd, name)
      if ((expectedDir === undefined) !== (expectedHash === undefined)) throw new RpcError('invalid', 'Provide both expectedDir and expectedHash')
      return allow(ref, cwd, expectedDir === undefined ? undefined : { dir: expectedDir, hash: expectedHash! })
    },
  }))
  router.register(defineAction({
    id: 'profile.develop', title: 'Start or stop profile development', expose: ['ui'], consent: true,
    params: obj({ dir: str(), hash: str(), start: bool() }),
    async run({ dir, hash, start }, { localDesktop, exposure, from, by }) {
      if (!localDesktop || from || by || (exposure && exposure !== 'ui')) throw new RpcError('consent', 'Use the desktop app on this computer')
      const active = allowances.development
      const ref = start ? listProfiles(join(dir, '../../..'), profileSources.roots()).find((item) => item.scope === 'project' && item.dir === dir) : undefined
      if (start && (!ref || active || !(await allowances.allowed(ref, hash)) || await hashProfile(dir) !== hash)) throw new RpcError('profile_not_allowed', 'Choose an approved project profile and stop any other session first')
      if (!start && (!active || active.dir !== dir || active.hash !== hash)) throw new RpcError('invalid', 'This session has changed')
      const confirm = host.options.confirmDevelopment ?? confirmDevelopment
      if (!await confirm(dir, start)) throw new RpcError('consent', 'Profile development request declined')
      if (ref) return allowances.startDevelopment(ref, hash)
      if (active?.expiresAt !== allowances.development?.expiresAt) throw new RpcError('invalid', 'This session has changed')
      allowances.stopDevelopment()
      return null
    },
  }))
  router.register(defineAction({
    id: 'profile.reload', title: 'Load a profile again', expose: ['ui', 'cli'],
    params: obj({ cwd: opt(str()), name: opt(str()) }),
    // What changed in its files loads now, as its next turn would load it (not under a thread that's running it); its
    // extensions torn down and set up again. Fails with why it doesn't load.
    async run({ cwd, name }) {
      let target: string | undefined
      try {
        const dir = folderOf(cwd)
        const ref = name?.trim() ? findProfile(dir, profileSources.roots(), name.trim()) : await defaultRefFor(dir)
        if (!ref) throw new RpcError('not_found', `Threads in ${dir} start with no profile`, { hint: 'Name one to load.' })
        target = ref.dir
        // The installed extensions as their files are now too (asked for: under a run too): a profile's threads have them.
        await later.installed().sync({ force: true })
        // What loads without it (a UI file that can't, a key nothing reads), said with it.
        const loaded = await profileOf(ref)
        if (!await current(loaded)) throw new RpcError('busy', `Profile ${ref.name} changed. Try again once its threads finish.`)
        const { problems } = loaded
        signal(target)
        return { ...ref, ...(problems.length ? { problems } : {}) }
      } catch (error) {
        console.error('Reloading profile:', error)
        signal(target, error)
        throw error
      }
    },
  }))
  /** Sources changed: what profiles there are may have, and the window's list of them. */
  const sourcesChanged = () => {
    settings.invalidate()
    changed()
    host.projects.recheck()
    void declareSettings()
    // Their extensions come and go with them.
    void later.installed().sync()
  }
  router.register(defineAction({
    id: 'profile.sources', title: 'List profile sources', expose: ['ui', 'cli'],
    description: 'Where your own profiles come from beyond ~/.superego/profiles: each source (a git repo or a folder), its state, and its profiles.',
    params: obj({}),
    async run() {
      const problem = profileSources.problem()
      if (problem) throw new RpcError('invalid', `Profile sources: ${problem}`, { hint: 'Fix the file (or remove it), then try again.' })
      return profileSources.describe()
    },
  }))
  router.register(defineAction({
    id: 'profile.install', title: 'Install a profile source', expose: ['ui', 'cli'], consent: true,
    description: 'Add a source of your own profiles, and clone it if it\'s a git repo: `git:<host>/<owner>/<repo>[@ref]`, or a folder (`~/…` or absolute). Its profiles run as yours: installing it is trusting its code. Again, nothing changes.',
    params: obj({ source: str() }),
    async run({ source }) {
      const installed = await profileSources.install(source)
      if (installed.changed) sourcesChanged()
      return installed
    },
  }))
  router.register(defineAction({
    id: 'profile.remove', title: 'Remove a profile source', expose: ['ui', 'cli'],
    description: 'Drop a profile source; a git one\'s clone is deleted.',
    params: obj({ source: str() }),
    async run({ source }) {
      const removed = await profileSources.remove(source)
      sourcesChanged()
      return removed
    },
  }))
  router.register(defineAction({
    id: 'profile.update', title: 'Update profile sources', expose: ['ui', 'cli'],
    description: 'Pull the git profile sources (`git pull --ff-only`), or the one named; clone one that isn\'t yet. Pinned ones (`@ref`) and folders stay as they are. Their profiles load again as their next turn would.',
    params: obj({ source: opt(str()) }),
    async run({ source }) {
      const results = await profileSources.update(source?.trim() || undefined)
      if (results.some((r) => r.result === 'updated' || r.result === 'cloned')) sourcesChanged()
      return results
    },
  }))
  // What a `profile` setting offers: the profiles of yours, your sources' and the app's, each by its name.
  settings.profiles(() => userProfiles(profileSources.roots()).map((p) => ({
    value: p.name, label: p.name, ...(p.scope === 'app' ? { description: `${host.options.app.name}'s` } : p.source ? { description: p.source } : {}),
  })))
  // The profiles threads here can start with: the user's, and those of the projects that have threads.
  settings.register({
    id: 'profiles', title: 'Profiles', order: 75, ui: 'profiles',
    description: 'Your own, and those of the projects you have threads in.',
    settings: [{
      key: DEFAULT_PROFILE_SETTING, title: 'Default profile', default: null,
      description: 'New threads start with it, unless their project has its own.',
      // Yours; unpicked, yours named default, if you have one (and no other kind of agent is the default model).
      type: () => {
        const mine = userProfiles(profileSources.roots())
        return {
          type: 'choice', nullable: true, nullLabel: mine.some((p) => p.name === DEFAULT_PROFILE) && !host.agent.kindModel() ? DEFAULT_PROFILE : 'None',
          options: mine.filter((p) => p.name !== DEFAULT_PROFILE).map((p) => ({
            value: p.name, label: p.name, ...(p.scope === 'app' ? { description: `${host.options.app.name}'s` } : p.source ? { description: p.source } : {}),
          })),
        }
      },
    }],
    data: async () => {
      const found = new Map<string, ProfileRef>()
      const roots = profileSources.roots()
      for (const folder of new Set([host.defaultCwd, ...(await later.threads().list()).map((t) => t.project.root)])) {
        for (const ref of listProfiles(folder, roots)) found.set(ref.dir, ref)
      }
      const shadows = shadowing(roots)
      return Promise.all([...found.values()].map((ref) => describeProfile(ref, roots, allowances, profileKeys, [...shadows.get(ref.dir) ?? [], ...extensions.problemsOfProfile(ref.dir)])))
    },
    // Read and hashed, every profile: not again as an unrelated setting changes. It reads no setting's value (what it
    // depends on says so itself: sources, allowances, extensions' problems).
    dataReads: [],
  })

  /**
   * Whether profile `ref`'s threads have the daemon half in `file` (it, or one it extends, lists it), by its profile.ts
   * alone: loaded or not, so an orchestrator knows its threads from the start.
   */
  async function lists(ref: ProfileRef, file: string) {
    try {
      return (await listedFiles(ref, profileSources.roots(), allowances)).has(file)
    } catch {
      // A profile.ts that doesn't load says so as its threads load, and in Settings → Agents & Profiles: here it lists nothing.
      return false
    }
  }

  return {
    approvals,
    /** What `profile.allow` would allow, asked of the user in `thread` for its agent; one that may run already isn't asked about. */
    async requestAllow(thread: string, { cwd, name }: { cwd?: string; name?: string }, signal: AbortSignal) {
      const ref = await refToAllow(cwd, name)
      const { hash, files } = await reviewProfile(ref.dir)
      if (!await allowances.allowed(ref, hash)) {
        await approvals.ask({ thread, ref, hash, files, allow: () => allow(ref, cwd, { dir: ref.dir, hash }) }, signal)
      }
      return { ...ref, hash }
    },
    profileOf, partsOf, declareSettings, defaultFor, defaultRefFor, lists,
    afterRun(dir: string) { if (deferred.has(dir)) refresh(dir) },
    /** A thread's profile, if it's loaded yet. */
    loaded: (meta: ThreadMeta) => meta.profile && profiles.get(meta.profile.dir),
    all: () => [...profiles.values()],
    errors: () => [...profileErrors.values()],
    /** Why the profile in `dir` failed to load, while it hasn't loaded since. */
    error: (dir: string) => profileErrors.get(dir)?.error,
    /** A profile whose folder is gone and no thread is bound to: what it set up let go of, its failure forgotten. */
    forget(dir: string) {
      signalledErrors.delete(dir)
      unload(dir)
      if (profileErrors.delete(dir)) changed()
    },
    /** Let go of every profile, as the daemon closes: what they share goes with the last. */
    unloadAll() {
      delete allowances.onDevelopmentChange
      allowances.stopDevelopment()
      offConversationProfiles()
      for (const dir of [...holds.keys()]) unload(dir)
    },
    /** A profile's UI, as the window loads it: its code too, so served only for a real profile folder, once it's allowed. */
    async ui(asked: ProfileRef) {
      // An installed extension's: its ui.tsx, as its files are now.
      const extension = later.installed().at(asked.dir)
      if (extension) {
        if (!extension.ref.ui) throw new RpcError('not_found', `The extension ${extension.ref.name} has no UI`)
        return { hash: await hashProfile(extension.ref.dir), entries: [{ dir: extension.ref.dir, path: relative(extension.ref.dir, extension.ref.ui) }] }
      }
      // The app's own where it is now, though a thread still names the folder of the build before.
      const ref = currentRef(asked, profileSources.roots())
      // One that was loaded and is gone now is let go of (profileOf), and the window's UI of it with it.
      const known = profiles.get(ref.dir)
      if (!isProfileDir(ref, profileSources.roots()) && !known) throw new RpcError('not_found', `No profile at ${ref.dir}`)
      const loaded = await profileOf(known ? refOf(known) : refOf(ref))
      // Of every folder along its `extends`: a change to the UI it carries from another is a change to its UI.
      const hash = createHash('sha256').update(JSON.stringify(Object.entries(loaded.versions).sort(([a], [b]) => a.localeCompare(b)))).digest('hex').slice(0, 16)
      return { hash, entries: loaded.ui, ...(loaded.failedUi.length ? { failed: loaded.failedUi } : {}) }
    },
    /**
     * One module of a profile's UI (see profileModule), from its folder (unset: as a window without `profile-ui-extends`
     * asks) or that of a profile it extends that has UI (`from`).
     */
    async module(asked: ProfileRef, given: string | undefined, path: string) {
      const extension = later.installed().at(asked.dir)
      if (extension) return profileModule(extension.ref.dir, path)
      const ref = currentRef(asked, profileSources.roots())
      if (!isProfileDir(ref, profileSources.roots())) throw new RpcError('not_found', `No profile at ${ref.dir}`)
      const loaded = await profileOf(refOf(ref))
      const from = given === undefined || given === asked.dir ? loaded.dir : given
      if (from !== loaded.dir && !loaded.ui.some((entry) => entry.dir === from)) throw new RpcError('invalid', `${from} isn't the ${ref.name} profile's, nor one it extends`)
      // A file outside the folder only as its UI imports it (none listed is: loadProfile leaves those out).
      const guard = from === loaded.dir ? allowances.guard(loaded) : undefined
      const module = await profileModule(from, path, () => uiFiles(loaded.ui))
      requireReady(ref.dir)
      guard?.(join(from, module.path))
      if (loaded.scope === 'project' && !await current(loaded)) {
        requireReady(ref.dir)
        throw new RpcError('profile_not_allowed', `Profile ${ref.name} changed while loading its UI`)
      }
      return module
    },
  }
}

export type ProfileHost = ReturnType<typeof createProfileHost>
