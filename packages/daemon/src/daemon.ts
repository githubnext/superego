// The Superego daemon: one per user per machine. It owns a pi-durable Harness on SQLite, the thread catalog, and every
// live subscription. Clients (the Electron app, the CLI, a remote app over ssh) speak the protocol in @superegotools/protocol.
//
// openDaemon puts it together from its parts, each a module of its own sharing one `Host` (host.ts): the extension host
// (extension-host.ts), the profile host (profile-host.ts), the threads (threads.ts), the core's actions (actions.ts),
// each connection's methods (handlers.ts), and Web access (web-access.ts).
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { homedir, hostname, platform } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { createRegistry, Harness, type Storage } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { AUTH_REJECTED, Lifetime, MACHINE_PROJECTS_DIR, ONBOARDED, createRouter, threadEnv, type AppConfig, type Json, type MachineInfo, type RpcPeer } from '@superegotools/protocol'
import { SettingsRegistry, type SettingsStore } from '@superegotools/settings'
import { FileSettingsStore } from '@superegotools/settings/file'
import { moveRenamed } from './renamed.ts'
import { quietSsh } from './agent-shell.ts'
import { registerCoreActions } from './actions.ts'
import { createAgentSettings, type LocalServer } from './agent-settings.ts'
import { createAuthFlows } from './auth-flows.ts'
import { openDatabase } from './database.ts'
import { readCommit } from './build.ts'
import { Clients, type Via } from './clients.ts'
import { createPaneActs } from './pane-acts.ts'
import { awayHere } from './away-here.ts'
import { createAway } from './away/index.ts'
import { Pages } from './pages.ts'
import { openParked } from './parked.ts'
import { coreExtensions } from './core-extensions.ts'
import { watchTailnets } from './tailscale.ts'
import { whereYouRun } from './where.ts'
import { createExtensionHost } from './extension-host.ts'
import type { DaemonExtension } from './extension.ts'
import { threadFiles } from './files.ts'
import { createWindowImages } from './window-images.ts'
import { serveClient } from './handlers.ts'
import { context, stateOf, type DaemonContext, type Host } from './host.ts'
import { createInstalledHost } from './installed.ts'
import { createProfileHost } from './profile-host.ts'
import { registerProjects } from './project-actions.ts'
import { forgetMachine, syncProjects } from './project-sync.ts'
import { Projects } from './projects.ts'
import { loginEnvReader, withLoginEnv, type LoginEnv } from './login-env.ts'
import { appEnv } from './paths.ts'
import { Allowances, provideSdk } from './profiles.ts'
import { ProfileSources } from './profile-sources.ts'
import { createRelay, type MachineReach } from './relay.ts'
import * as sdk from './sdk.ts'
import { keepsRunning, type Service } from './service.ts'
import { FileSecretStore } from './secrets.ts'
import { registerStorage, WORKTREES, worktreeOf } from './storage.ts'
import { createThreads } from './threads.ts'
import { Values } from './values.ts'
import { openWebAccess } from './web-access.ts'
import { WebUiAllowed } from './web-ui.ts'
import { writeOnce } from './write-atomic.ts'
import { isArchived } from './thread-archive.ts'

export { OUTSIDE_THREADS } from './actions.ts'
export type { DaemonContext }

export type DaemonOptions = {
  /** Local human confirmation (native dialog by default). */
  confirmDevelopment?: (dir: string, start: boolean) => Promise<boolean>
  app: AppConfig
  dataDir: string
  /** Defaults to `settings.json` in `dataDir`. */
  settingsStore?: SettingsStore
  /**
   * Where `secret` settings' values go (secrets.ts): `system`, the OS keychain where there is one, else an encrypted file
   * in `dataDir`; `file`, that file only (tests, and `<ID>_SECRETS=file`). `system` unless the environment says `file`.
   */
  secrets?: 'system' | 'file'
  /** Defaults to SQLite in `dataDir`. */
  storage?: Storage
  /** The app's extensions (their daemon halves), set up in order. */
  extensions?: DaemonExtension[]
  /** Where threads work when created without a cwd. */
  defaultCwd?: string
  /** The build of the code running, reported in `hello`. */
  build?: string
  /** The git commit of the code running, reported in `hello`; defaults to this checkout's (none outside git). */
  commit?: { commit: string; committedAt: number } | null
  /** What runs this daemon (its program and arguments), reported in `hello`. */
  command?: string[]
  /** Called once a restart was accepted and answered, with what to add to the successor's environment; the host closes the daemon and exits. */
  onRestart?: (env: Record<string, string>) => void
  /** The app's window build (index.html and assets), served to browsers when Web access is on. */
  webRoot?: string
  /** The folder agents share: skills in `skills/`, standing instructions in `AGENTS.md`. Defaults to `~/.agents`. */
  agentsDir?: string
  /**
   * The profiles that ship with the app, laid out as a profile source's (`<name>/profile.ts`): the `app` scope, after the
   * user's own (see profiles.ts). None by default.
   */
  appProfiles?: string
  /**
   * How long an extension's `setup` (and a profile's modules loading) may take, in ms, before it's given up on and torn
   * down, so one that hangs doesn't hold up every profile after it. 15s by default.
   */
  setupTimeout?: number
  /**
   * Every extension's agent parts loaded in every thread from its start, none on request (ExtensionAbout.load). Unset:
   * so where the model is scripted (`<ID>_MODEL=faux` or `replay:<file>`), whose turns call tools as they were written.
   */
  loadAll?: boolean
  /** How long an extension's `agentParts` may take at submit, in ms, before the turn goes on without its parts. 5s by default. */
  agentPartsLimit?: number
  /** How long an extension's mention resolver (`superego.mention`) may take, in ms, before its mention counts as naming nothing. 2s by default. */
  mentionLimit?: number
  /**
   * The other machines this daemon reaches (see relay.ts), given its own identity so it never links to itself. The host
   * builds it from @superegotools/client (the app's daemon: `machineHub`); without it, this daemon reaches only itself.
   */
  reach?: (self: MachineInfo) => MachineReach
  /**
   * Read the user's login shell's environment (login-env.ts): for keys the daemon's own lacks, and extensions'
   * `loginEnv()`. Read once, when first asked. Unset, there's none: the daemon's own environment only.
   */
  loginEnv?: () => Promise<LoginEnv>
  /**
   * Take what `loginEnv` reads in as the daemon's own environment, under it (`withLoginEnv`), before anything it starts
   * could inherit it: agents' commands, processes, MCP servers and extensions' programs then have the user's PATH and
   * variables however the daemon was started (a service, the Dock). Read as the daemon opens; one that fails is said
   * (the console, and the machine's `problems` in Settings), and the daemon goes on with its own until it restarts.
   * The served daemon's (serve.ts); tests leave the process's environment be.
   */
  takeLoginEnv?: boolean
  /** The local model servers first-run setup looks for (Ollama's and LM Studio's usual addresses unset). */
  localServers?: LocalServer[]
  /** The service that started it, if one did (see `takeService`). */
  service?: Service | null
}

export type Daemon = {
  machine: MachineInfo
  settings: SettingsRegistry
  /**
   * Register this daemon's methods on a connection's peer; returns a cleanup for when it disconnects. `via`: what the
   * transport knows of it. `hangUp` closes the transport, for a peer that stopped answering its heartbeat.
   */
  serve(peer: RpcPeer, transport?: { via?: Via; hangUp?: () => void }): () => void
  /**
   * Settles once the profiles of the threads in use, loaded in the background as it starts, are loaded (or failed to,
   * which is logged): from then on, what it offers (`hello`'s extensions) has theirs.
   */
  profilesLoaded: Promise<void>
  close(): Promise<void>
}

/** The setting naming this machine, as it calls itself to the others (Settings → Remote & Access → This machine → Name). */
export const MACHINE_NAME = 'machine.name'

/** The setting of where projects cloned onto this machine go (Settings → Remote & Access → This machine → Projects folder; see protocol's projects.ts). */
export { MACHINE_PROJECTS_DIR }

/**
 * This machine's identity, created once and kept in the data dir: two daemons starting at once agree on whichever
 * wrote it first (see writeOnce).
 */
async function machineId(dataDir: string) {
  const path = join(dataDir, 'machine-id')
  const existing = (await readFile(path, 'utf8').catch(() => '')).trim()
  if (existing) return existing
  await writeOnce(path, randomUUID())
  return (await readFile(path, 'utf8')).trim()
}

export async function openDaemon(options: DaemonOptions): Promise<Daemon> {
  // Started from an agent's shell (a command line there started it), it isn't that agent's: nothing it runs (a terminal
  // pane, an MCP server) carries that thread's mark, and its threads' shells get their own.
  delete process.env[threadEnv(options.app)]
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 })
  const secrets = new FileSecretStore({ app: options.app, dataDir: options.dataDir, where: options.secrets ?? (appEnv(options.app)('SECRETS') === 'file' ? 'file' : 'system') })
  const settingsStore = options.settingsStore ?? new FileSettingsStore(join(options.dataDir, 'settings.json'))
  // What a renamed extension kept under its old name, under its new, before anything reads it.
  await moveRenamed(options.dataDir, settingsStore, secrets)
  const settings = new SettingsRegistry(settingsStore, secrets)
  const flows = createAuthFlows()
  const loginEnv = loginEnvReader(options.loginEnv ?? (async () => ({ env: {} })))
  // Read from now, while the rest opens; taken in before anything is started (below).
  const ownEnv = { ...process.env }
  const takingLoginEnv = options.takeLoginEnv ? loginEnv() : undefined
  const agent = await createAgentSettings(settings, options.dataDir, options.app, flows, {
    loginEnv, ownEnv, ...(options.localServers ? { localServers: options.localServers } : {}),
  })
  // Profiles and their extensions import from 'superego'; this is what they get.
  provideSdk({ ...sdk })
  const defaultCwd = options.defaultCwd ?? process.cwd()
  const setupTimeout = options.setupTimeout ?? 15_000
  const listeners = new Set<() => void>()
  let queued = false
  const self = { id: await machineId(options.dataDir), hostname: hostname() }
  // What this machine calls itself to others (a lead's lanes elsewhere name it): its hostname, which may mean nothing (a
  // managed Mac's serial), unless it's named.
  const shortHost = self.hostname.split('.')[0]!
  settings.register({
    id: 'machine', title: 'This machine', order: 84,
    settings: [{
      key: MACHINE_NAME, title: 'Name', default: '', type: { type: 'string', placeholder: shortHost },
      description: "What this machine calls itself to the others: what a lead here tells its lanes on another machine, say. Empty: its hostname.",
    }, {
      key: MACHINE_PROJECTS_DIR, title: 'Projects folder', default: '', type: { type: 'string', placeholder: '~/dev' },
      description: "Where projects cloned onto this machine go. Empty: the folder most of its projects are in, else your home folder.",
    }],
  })
  const host: Host = {
    options, machine: self, settings, agent, flows,
    machineName: () => settings.get<string>(MACHINE_NAME).trim() || shortHost,
    router: createRouter<DaemonContext>(),
    registry: createRegistry(),
    values: new Values(),
    mounted: new Map(),
    changed() {
      if (queued) return
      queued = true
      queueMicrotask(() => { queued = false; for (const listener of listeners) listener() })
    },
    onChanged(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    state: { restarting: false, closing: false },
    defaultCwd,
    folderOf: (cwd) => cwd?.trim() ? resolvePath(cwd.trim().replace(/^~(?=\/|$)/, homedir())) : defaultCwd,
    // The folder agents share: standing instructions in AGENTS.md (see agents-md.ts), and the skills extension's skills.
    agentsDir: options.agentsDir ?? join(homedir(), '.agents'),
    loginEnv,
    profileSources: new ProfileSources(options.dataDir, options.appProfiles),
    allowances: new Allowances(options.dataDir),
    profileKeys: new Map(),
    projects: await Projects.open(options.dataDir, self.id),
    setupTimeout,
    inTime: setupTimeout < 1000 ? `${setupTimeout}ms` : `${Math.round(setupTimeout / 1000)}s`,
  }
  const { mounted } = host

  // The parts, each reaching those made after it as it needs them.
  const extensions = createExtensionHost(host, { profiles: () => profiles, threads: () => threads, relay: () => relay, pages: () => pages, away: () => away, parked: () => parked })
  const profiles = createProfileHost(host, extensions, { threads: () => threads, installed: () => installed })
  // The user's installed extensions: set up once the bundled ones are, and again as their files change.
  const installed = createInstalledHost(host, extensions)
  // The threads' database, kept at hand to compact it (Settings → Remote & Access → Storage); unless storage was given (a test's memory).
  const databaseFile = join(options.dataDir, `${options.app.id}.sqlite`)
  const database = options.storage ? undefined : await openDatabase(databaseFile)
  const storage = options.storage ?? await SqliteStorage.open(database!.db)
  const harness = await Harness.open(storage, {
    models: agent.models,
    registry: host.registry,
    // Attribution names the app to providers that show it; without a url there is nothing to show.
    identity: { attribution: options.app.url ? { name: options.app.name, url: options.app.url } : null },
    // An agent's commands run marked with its thread (<ID>_THREAD): the command line, run there, says so (see threadEnv).
    // ssh and git in them fail rather than prompt (quietSsh).
    env: ({ cwd, conversationId }) => new NodeExecutionEnv({ cwd: cwd ?? defaultCwd, shellEnv: { ...quietSsh(), [threadEnv(options.app)]: threads.threadOf(conversationId) ?? `conversation-${conversationId}` } }),
    // A thread without a profile selects the built-ins only: profiles' extensions are installed too, but are theirs.
    // Short retention for unattached documents and idle contexts: mounted threads pin their documents via live watches,
    // so only archived/unmounted threads become idle and evict promptly instead of lingering for pi-durable's 10m default.
    settings: () => ({
      extensions: extensions.partsFor(extensions.withoutFor()),
      documentRetentionMs: 5_000,
      contextRetentionMs: 30_000,
    }),
  }, context)
  const parked = await openParked(harness)
  const threads = createThreads(host, { harness, extensions, profiles, installed })
  const files = threadFiles({ cwdOf: async (id) => (await threads.get(id)).meta.cwd })
  const images = createWindowImages({ dataDir: options.dataDir, processor: agent.images.processor, file: files.resolve, block: threads.imageBlock })

  // The login shell's environment, under the daemon's own, before any extension starts (and with it an MCP server or a
  // process) or a thread's shell runs. Not read: said (loginEnvReader said it on the console), and Settings says it too.
  const problems: string[] = []
  const takenIn = await takingLoginEnv
  if (takenIn && 'error' in takenIn) problems.push(`${takenIn.error}. Agents' commands have the daemon's own environment (its PATH, no variables from your shell's startup files) until it restarts.`)
  else if (takenIn) Object.assign(process.env, withLoginEnv(process.env, takenIn.env, options.app))
  const machine: MachineInfo = {
    ...self, platform: platform(), pid: process.pid, dataDir: options.dataDir,
    ...(problems.length ? { problems } : {}),
    build: options.build ?? 'dev',
    ...(options.command ? { command: options.command } : {}),
    ...(options.commit === undefined ? readCommit(import.meta.dirname) : options.commit ?? {}),
  }
  // Whether this daemon outlives a logout, for hello: asked now, then again in the background at most once a minute,
  // so hello never waits on loginctl.
  let keeps = { at: Date.now(), value: await keepsRunning(options.app, options.service ?? null), asking: false }
  const kept = () => {
    if (Date.now() - keeps.at > 60_000 && !keeps.asking) {
      keeps.asking = true
      void keepsRunning(options.app, options.service ?? null).then((value) => { keeps = { at: Date.now(), value, asking: false } }, () => { keeps = { ...keeps, at: Date.now(), asking: false } })
    }
    return keeps.value
  }
  /** Who is connected, for `clients.watch` and the action log (see clients.ts). */
  const clients = new Clients({ hostname: machine.hostname, windowKinds: [`${options.app.id}-app`, 'web'], passesOn: `${options.app.id}-daemon` })
  /** The pages the apps here host, for extensions to drive (see pages.ts). */
  const pages = new Pages(clients, {
    folderOf: async (thread) => (await threads.get(thread)).meta.cwd,
    paneOf: async (thread, pane) => (await threads.get(thread)).meta.panes?.find((p) => p.id === pane),
  })
  /** The daemon's own: what it set up for its life (the bundled extensions), undone as it closes. */
  const daemonLife = new Lifetime('The daemon')
  daemonLife.add(async () => threads.stopSnoozes())
  /** Threads not at hand, and the machines extensions own: those are taken before the relay links to anything. */
  const away = createAway({ dataDir: options.dataDir, reach: options.reach?.(machine), here: awayHere(host, { threads, extensions }), clients })
  // The other machines, reached through links this daemon keeps (see relay.ts); this one first, as 'local'.
  const relay = createRelay(away.reach, () => ({
    id: 'local', label: host.machineName(), state: 'connected', machine: { id: machine.id, hostname: machine.hostname }, ...extensions.offer(),
    keepsRunning: kept(), ...(problems.length ? { problems } : {}),
  }), host.router)
  daemonLife.add(async () => { relay.end(); await away.close(); await relay.close() })
  daemonLife.add(away.register(host.router))
  away.use.gone = (daemon) => { forgetMachine(host.projects, daemon).catch((error: unknown) => console.error(`Projects: letting go of machine ${daemon}'s own settings:`, error)) }
  away.machines.begin()
  // Renamed: windows hear this machine's new name as they hear the others' changes.
  let named = host.machineName()
  daemonLife.add(settings.onChange(() => {
    if (host.machineName() === named) return
    named = host.machineName()
    relay.changedHere()
  }))
  /** Reading and acting in a thread's panes, in the windows that draw them (see pane-acts.ts). */
  const paneActs = createPaneActs({
    windows: () => clients.windowPeers(),
    panesIn: async (thread) => (await threads.get(thread)).meta.panes ?? [],
    kindsOf: (thread) => extensions.panesOf(thread),
  })
  const { outsideMayStart } = registerCoreActions(host, { machine, threads, files, relay, paneActs, startAt: away.local.starts.start })
  daemonLife.add(registerProjects(host))
  registerStorage(host.router, settings, {
    dataDir: options.dataDir,
    ...(database ? { database: { file: databaseFile, compact: database.compact } } : {}),
    async activeThreads() {
      return (await Promise.all([false, true].map(hidden => threads.list({ hidden })))).flat()
    },
    async threads() {
      const all = (await Promise.all([false, true].flatMap((archived) => [false, true].map((hidden) => threads.list({ archived, hidden }))))).flat()
      return Promise.all(all.map(async (t) => {
        const worktree = worktreeOf(stateOf(await threads.metaOf(t.id), WORKTREES))
        return { id: t.id, archived: Boolean(t.archived), ...(t.archivedAt ? { archivedAt: t.archivedAt } : {}), ...(worktree ? { worktree } : {}) }
      }))
    },
    // As archiving would have left it: removed, at its tip, for unarchiving to make again (see extensions/worktrees).
    forgetWorktree: (thread, commit) => threads.editState(thread, WORKTREES, (tree) => {
      if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return tree
      const { dirty: _dirty, ...rest } = tree as Record<string, Json>
      return { ...rest, removed: true, ...(commit ? { commit } : {}) }
    }).then(() => {}),
  })
  // This machine's projects kept in step with those of every machine it reaches (project-sync.ts).
  if (options.reach) daemonLife.add(syncProjects(host.projects, relay, (problem) => console.error(`Projects: ${problem}`), (machine) => Boolean(away.machines.get(machine)?.reserved)))

  // The core's own, then the bundled ones: for the daemon's life, each giving every thread its agent parts unless the
  // thread goes without it.
  // This machine's tailnet names, for an agent whose user is on another computer: read now, and kept fresh.
  const tailnets = watchTailnets()
  const remote = () => { const { elsewhere, browser } = clients.windows(); return elsewhere.length > 0 || browser }
  daemonLife.add(clients.watch(() => { if (remote()) tailnets() }))
  const core = coreExtensions({ writers: host, agentsDir: host.agentsDir, where: () => whereYouRun(clients.windows(), remote() ? tailnets() : []), panesOf: extensions.panesOf, panesIn: (thread) => { const meta = mounted.get(thread)?.meta; return meta && { cwd: meta.cwd, panes: meta.panes ?? [], ...(meta.pane ? { front: meta.pane } : {}) } }, leftOut: extensions.leftOutOf, loadable: extensions.loadable, openPane: threads.placePane, act: paneActs.act, images: agent.images.processor, note: threads.note, lean: (thread) => Boolean(mounted.get(thread)?.meta.lean) })
  // One that fails to set up is the daemon's to go on without, not to stop for: said in Settings and tried again from there.
  const keep = (teardown: () => Promise<void>) => { daemonLife.add(teardown) }
  for (const extension of [...core, profiles.approvals.extension]) await extensions.startBuiltin(extension, 'core', keep)
  for (const extension of options.extensions ?? []) await extensions.startBuiltin(extension, 'bundled', keep)
  // Before any profile loads: an installed extension's profile key is there for it to use.
  await installed.sync({ force: true })
  daemonLife.add(() => installed.close())
  extensions.registerSwitches()
  // The default model may be another kind of agent's (Claude Agent's): its models listed once now, for the Model setting.
  agent.useKinds({ menus: extensions.menusSeen, known: extensions.kindModel, unavailable: extensions.kindUnavailable })
  void extensions.agentMenus()

  // Mount everything once so statuses (and anything a previous process left running) are live from the start; and
  // learn which thread each subagent's conversation is of, before any resumed run asks.
  await threads.learnConversations()
  await threads.list()
  await threads.list({ hidden: true })
  // A run cut off by the last stop resumes where it was, maybe inside a profile's tool: its profile is loaded first, so
  // the tool is there to carry on with (a profile that no longer loads leaves the run to end as interrupted).
  // One whose profile moved meanwhile runs it from where it is now.
  for (const [id, m] of mounted) {
    if (!m.live?.run || !m.meta.profile) continue
    const ref = await threads.rebound(id).catch((error: Error) => { console.error(`Thread ${id}: ${error.message}`); return m.meta.profile! })
    if (ref) await profiles.profileOf(ref).catch((error: Error) => console.error(`Profile ${ref.name}: ${error.message}`))
  }
  harness.resume()
  // What waited on the user as the last process stopped still does: said once more, as it is when asked.
  threads.heedStatus()
  away.resume()
  // Waiting on threads gone since (deleted, say) no longer; a provider whose credentials changed while the daemon was
  // down is retried. Then the value says which are rejected (ProviderRejection[]), as it keeps saying.
  for (const rejection of agent.rejections.all()) for (const id of Object.keys(rejection.threads)) if (!mounted.has(id)) agent.rejections.release(id)
  for (const provider of agent.changedSinceRejected()) void threads.retrySignIn(provider)
  const setRejected = host.values.core(AUTH_REJECTED, null)
  let rejectedJson = ''
  const publishRejected = () => {
    const now = threads.rejectedNow()
    const json = JSON.stringify(now)
    if (json === rejectedJson) return
    rejectedJson = json
    setRejected(now)
  }
  publishRejected()
  daemonLife.add(host.onChanged(publishRejected))
  daemonLife.add(agent.rejections.onChange(host.changed))
  daemonLife.add(agent.onCredentials((provider) => void threads.retrySignIn(provider)))
  // The profiles of the threads in use, loaded in the background: their facts and what they go without show without
  // waiting for a turn. An archived thread's load when it's brought back.
  const loadingProfiles = (async () => {
    // Those whose profile moved while the daemon was down are bound to where it is now first (see rebound).
    for (const [id, m] of mounted) {
      if (!isArchived(m.meta) && m.meta.profile) await threads.rebound(id).catch((error: Error) => console.error(`Thread ${id}: ${error.message}`))
    }
    const refs = new Map([...mounted.values()].filter((m) => !isArchived(m.meta) && m.meta.profile).map((m) => [m.meta.profile!.dir, m.meta.profile!]))
    for (const ref of refs.values()) await profiles.profileOf(ref).catch((error: Error) => console.error(`Profile ${ref.name}: ${error.message}`))
    // And the settings sections of every profile the user can pick, nothing of it set up.
    await profiles.declareSettings()
  })()

  /** What each browser's window lets run of other machines' UI (web-ui.ts): its devices' lists go as they do. */
  const webUi = new WebUiAllowed(options.dataDir)
  const daemon: Daemon = {
    machine,
    settings,
    profilesLoaded: loadingProfiles,
    serve: (peer, transport = {}) => serveClient(peer, transport, {
      host, machine, keepsRunning: kept, clients, pages, relay, extensions, profiles, threads, files, images, outsideMayStart, webUi, away: away.synthetic, carry: away.carry,
    }),
    async close() {
      host.state.closing = true
      await loadingProfiles
      // Deaf to settings first: a change from here on starts nothing.
      extensions.close()
      await webAccess.close()
      // Profiles' extensions first, then the bundled ones: each step tried whatever the others did.
      profiles.unloadAll()
      const disposed = daemonLife.dispose()
      flows.close()
      for (const m of mounted.values()) await m.stop()
      // Runs stopped before extensions' work is waited for: a tool call cut off as its extension ends was interrupted.
      await harness.close(context)
      // Their work still finishing (a write, a process stopping): those torn down before (a profile reloaded) too.
      await disposed
      await extensions.ended()
      // Then what's saved last: nothing writes in the data folder once this resolves.
      await agent.close()
      await settings.close()
      await agent.rejections.saved()
    },
  }

  settings.register({ id: 'clients', title: 'Connected', order: 85, ui: 'clients', settings: [], description: 'Who is using this machine right now.' })
  // Whether first-run setup was done (or skipped) here.
  settings.register({
    id: 'onboarding', title: 'Onboarding',
    settings: [{ key: ONBOARDED, title: 'Setup done', default: false, type: { type: 'boolean' }, hidden: () => true }],
  })
  const webAccess = await openWebAccess({
    options, settings, router: host.router, clients, relay, serve: daemon.serve, webUi, cwdOf: async (id) => (await threads.get(id)).meta.cwd,
  })
  return daemon
}
