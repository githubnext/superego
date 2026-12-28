import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import { appEnv, appImageExtracted, appSocketPath, defaultDataDir, fuseMissing, leaveAppImage } from '@superegotools/daemon/client'
import { answers } from '@superegotools/client'
import { installTypes } from '@superegotools/client/author-types'
import { createRouter, envName, type AppConfig } from '@superegotools/protocol'
import { SettingsRegistry } from '@superegotools/settings'
import { FileSettingsStore } from '@superegotools/settings/file'
import { APP, MENU_BAR, registerAppSettings } from '../shared/app-settings.ts'
import type { AgentSites, SiteApps, ThreadRef } from '../shared/bridge.ts'
import { appMethods, callApp, registerAppActions, type AppActionContext } from './app-endpoint.ts'
import { createWindows, setUpSession, type AppWindow } from './app-windows.ts'
import { askUnsaved, createUnsavedGuard } from './unsaved.ts'
import { readMainBuild } from './build.ts'
import { registerArtifactScheme } from './artifacts.ts'
import { commandLine } from './command-line.ts'
import { createDesktop } from './desktop.ts'
import { createLifecycle } from './lifecycle.ts'
import { createSubRouter, serveIpc } from './ipc.ts'
import { createForwards } from './forwards.ts'
import { serveWebViews, type AskingView, type OpeningView } from './web-views.ts'
import { createOutsideApps } from './outside-apps.ts'
import { createPages } from './pages.ts'
import { createSitePermissions, fileStore } from './site-permissions.ts'
import { LayoutFile } from './layout-file.ts'
import { createMachines } from './machines.ts'
import { createNotifier } from './notify.ts'
import { createService } from './service.ts'
import { createOwner } from './owner.ts'
import { serveAppSocket, type AppSocket } from './app-socket.ts'
import { createAppUpdates } from './app-updates.ts'
import { appMoveIO } from './app-move.ts'
import { isTranslocated, moveToApplications, offerMove, type MoveWording } from './translocation.ts'
import { themeFiles } from './theme-files.ts'
import { SIDEBAR_WIDTH } from '../shared/sidebar-width.ts'
import { appFor, followWindowsTheme, onWslgProblem, openInApp, startUnderWslg, wslg, wslgInfo, wslgNotifications } from './outside.ts'
import { WSLG } from '../shared/wslg.ts'

/**
 * Run an app's main process: its windows, the links to every machine (starting this computer's daemon, which outlives
 * the app), the app's own settings, the menu bar item and Dock, notifications, and restarting the daemon onto new code.
 * The app's `src/main.ts` calls this with its config; the build puts `daemon.js`, the preload and the renderer next to it.
 */
export function startApp(appConfig: AppConfig) {
  // Under WSLg, drawn at Windows' display scale, which WSLg doesn't pass on, with Windows' fonts and GTK's file dialog at
  // that scale too: for those the app starts again in place, so first, before anything takes the environment apart
  // (outside.ts).
  startUnderWslg(appConfig, defaultDataDir(appConfig))
  // Run as an AppImage: its environment is the app's own, not passed on to the daemon, its agents and terminals, nor
  // anything else the app starts (@superegotools/daemon's appimage.ts). The file is what the daemon and the command line run
  // from, and what an update replaces. Run extracted (`--appimage-extract-and-run`) where there's no FUSE to mount it,
  // they couldn't: it says so as it starts, and quits.
  const extracted = appImageExtracted()
  const appImage = leaveAppImage()
  const noFuse = extracted ? fuseMissing() : undefined
  /** Headless (tests): no window, Dock icon, notification or focus; nothing that reaches the screen. */
  const headless = Boolean(appEnv(appConfig)('HEADLESS'))
  // Before it finishes launching, so the Dock never shows it.
  if (headless) app.dock?.hide()
  const dataDir = defaultDataDir(appConfig)
  // Run by macOS from a temporary copy of a download (translocation.ts): offered the move to Applications at launch;
  // kept as it is, it neither updates nor installs its command line.
  const translocated = isTranslocated({ platform: process.platform, execPath: process.execPath, dir: import.meta.dirname })
  const moveIO = appMoveIO(appConfig)
  // Moved (from Settings → App & CLI → About, or offered from the menu), it quits (its windows come back) for the copy in Applications to start.
  const moveApp = async () => { if (await moveToApplications(moveIO)) app.quit() }
  const offerMoveApp = async (wording: MoveWording) => { if (await offerMove(moveIO, wording)) app.quit() }
  // Which build this is, for the windows to compare theirs with; none in a packaged app, whose build never changes.
  const build = readMainBuild(import.meta.dirname)
  // Under `pnpm dev` (scripts/dev.ts), restarting is quitting with this code: the dev script builds the main process
  // again and starts it. Not passed on to the daemon this starts, nor its agents.
  const packaged = /\.asar([/\\]|$)/.test(import.meta.dirname)
  const devRestart = Number(appEnv(appConfig)('DEV_RESTART')) || undefined
  delete process.env[envName(appConfig, 'DEV_RESTART')]

  // The app's own settings, kept in its data dir; the windows' extensions declare theirs beside them. Imported themes
  // are files beside them (<dataDir>/themes), listed with Appearance.
  const themes = themeFiles(dataDir, () => settings.invalidate())
  const settings = new SettingsRegistry(new FileSettingsStore(join(dataDir, 'app-settings.json')))
  registerAppSettings(settings, { desktop: { app: appConfig, platform: process.platform, wslg }, themes })
  // Under WSLg, what failed of fitting the app to Windows (fonts, notifications), for the windows to say.
  if (wslg) {
    settings.register({ id: WSLG, title: 'WSLg', settings: [], data: () => wslgInfo() })
    onWslgProblem(() => settings.invalidate())
  }
  // The layout as text: layout.json, read in as it's saved, and what's wrong with it told to the windows.
  const layoutFile = new LayoutFile(dataDir, settings, () => settings.invalidate())
  settings.register({
    id: 'layout', title: 'Layout', order: 1000, settings: [],
    data: async () => ({ file: layoutFile.path, ...(layoutFile.problem ? { problem: layoutFile.problem } : {}), ...(layoutFile.missing ? { missing: layoutFile.missing } : {}) }),
  })
  void layoutFile.start().catch((error) => console.error('layout.json:', error))
  // `<id>` on the PATH, from the app this build is in (out/main → the app, or its app.asar). Headless (tests), no login
  // shell is asked where it finds it.
  const cli = commandLine({
    app: appConfig, appPath: join(import.meta.dirname, '..', '..'), packaged: app.isPackaged, executable: process.execPath, appImage, translocated,
    ...(headless ? {} : { shell: process.env.SHELL || '/bin/zsh' }),
  })
  settings.register({
    id: 'command-line', title: 'Command line', order: 80, ui: 'command-line', settings: [],
    data: () => cli.info(),
  })
  // What sites in Browser panes may use, as the user said (site-permissions.ts), and Settings' list of them to forget.
  const siteStore = fileStore(join(dataDir, 'browser-sites.json'))
  const agentStore = fileStore<AgentSites>(join(dataDir, 'browser-agent-sites.json'))
  const sites = createSitePermissions<AskingView>({ store: siteStore, agentStore, asking: (view, ask) => view.asking(ask), changed: () => { settings.invalidate(); pages.sitesChanged() } })
  // The apps each site opens links in without asking (outside-apps.ts).
  const appStore = fileStore<SiteApps>(join(dataDir, 'browser-site-apps.json'))
  const apps = createOutsideApps<OpeningView>({
    store: appStore, open: openInApp, appFor, asking: (view, ask) => view.opening(ask), refused: (view, scheme, why) => view.refusedOpen(scheme, why),
    changed: () => settings.invalidate(),
  })
  settings.register({
    id: 'sites', title: 'Site permissions', order: 75, ui: 'sites', settings: [],
    data: () => {
      const problem = siteStore.problem ?? agentStore.problem ?? appStore.problem
      // Each machine's grants with its name, where it isn't this computer.
      const agent = Object.entries(sites.agentSites()).flatMap(([machine, list]) => list.map((site) => ({
        machine, site, ...(machine !== 'local' ? { label: machines.entries().find((m) => m.id === machine)?.label ?? machine } : {}),
      })))
      // Each with the app here that opens its links, by name, where the system says.
      const opens = Object.entries(apps.list()).flatMap(([origin, schemes]) => schemes.map((scheme) => {
        let app: string | undefined
        try { app = appFor(`${scheme}//`) } catch (error) { console.error(`The app for ${scheme} links:`, error) }
        return { origin, scheme, ...(app ? { app } : {}) }
      }))
      return { sites: sites.list(), agent, apps: opens, ...(problem ? { problem } : {}) }
    },
  })
  // Types for profile authors, from this build (out/types) to <dataDir>/types, where profiles link to them: an upgrade
  // brings its own without anyone asking. Not for tests.
  const types = join(import.meta.dirname, '..', 'types')
  if (!headless && existsSync(join(types, 'stamp.json'))) setImmediate(() => { installTypes(types, dataDir).catch((error) => console.error('author types:', error)) })

  // The parts below reach each other both ways (the machines tell the windows and the Dock of changes, the windows ask
  // the machines), so each is made from those before it, and its callbacks may name those after it: none calls one
  // while it's being made (each Options type says so), and nothing starts before every part is made (app.whenReady).
  /** The user's windows coming and going, the app quitting (lifecycle.ts). */
  const lifecycle = createLifecycle({ windowsOpen: () => windows.all().length, allClosed: () => void desktop.allClosed(), reopen: () => windows.reopen() })
  /** The pane pages the agent may drive (pages.ts): served to this computer's daemon, registered by the web views. */
  const pages = createPages({
    sites: { always: (machine, site) => sites.agentAllowed(machine, site) },
    // Another machine's localhost, loaded here through a forward and said back in its own terms.
    addresses: { here: (machine, url) => forwards.urlFor(machine, url), back: (machine, url) => forwards.back(machine, url), ports: (machine) => forwards.ports(machine) },
    changed() {
      desktop.refresh()
      // Said by a notification where nothing else would (no window open, the menu bar item off).
      notifier.unseen(pages.unseen(), windows.all().length > 0 || settings.get<boolean>(MENU_BAR) === true)
    },
  })
  const machines = createMachines({
    app: appConfig, dataDir, headless, appImage,
    servePages: (machine, peer) => pages.serve(machine, peer),
    broadcast: (event) => windows.broadcast(event),
    onEvent(machine, method, params) {
      // Another client asking the app to show something: one window does it, the one in front.
      if (method === 'client.perform') return void (windows.focused() ?? windows.recent())?.send({ machine, method, params })
      // Subscription notifications go only to the window that opened the subscription.
      if (subs.route(machine, method, params)) return
      windows.broadcast({ machine, method, params })
    },
    changed() {
      windows.broadcast({ machine: APP, method: '$machines', params: machines.entries() })
      desktop.refresh()
    },
    // Restart required, now it's connected again or has refused (another generation)?
    connection(machine) {
      // One that sleeps answers all the same, and says itself which watches end as it does.
      const link = machines.linkOf(machine)
      if (!link || !answers(link.entry())) subs.forgetMachine(machine)
      if (machine === 'local') setTimeout(() => { owner.check(); service.poll() })
    },
    threads(machine, threads) {
      desktop.refresh()
      notifier.track(machine, threads)
    },
    rejected: (machine, rejections) => notifier.rejected(machine, rejections),
  })
  // Whether this app owns this computer's daemon, service and command line, or another install does (owner.ts).
  const owner = createOwner({
    app: appConfig, dataDir, headless, translocated, machines, cli,
    changed: (state) => windows.broadcast({ machine: APP, method: 'owner.changed', params: state }),
  })
  const service = createService({
    app: appConfig, dataDir, headless, machines, foreignDaemon: () => owner.daemonForeign(),
    // Packaged (its build in an app.asar), the daemon runs from inside the app, which only an update replaces.
    restartsAfterUpdate: packaged,
    changed(state) {
      windows.broadcast({ machine: APP, method: 'service.changed', params: state })
      desktop.refresh()
    },
  })
  // The released app updating itself; Settings → App & CLI → About shows where that stands.
  const updates = createAppUpdates({
    app: appConfig, headless, translocated, appImage, offerMove: offerMoveApp, service,
    // quitAndInstall closes the windows before `before-quit`: quitting from here, so their closing isn't the user's.
    quitting() {
      lifecycle.quitting()
      pages.quitting()
      windows.quitting()
    },
    changed(state) {
      windows.broadcast({ machine: APP, method: 'update.changed', params: state })
      settings.invalidate()
    },
  })
  settings.register({
    id: 'about', title: 'About', order: 2000, ui: 'about', settings: [],
    data: () => updates.state,
  })
  const notifier = createNotifier({
    headless, settings, machines,
    windowFocused: () => Boolean(windows.focused()),
    lookedAt: () => windows.focused()?.shown,
    open: (open) => windows.show({ open }),
    // Under WSLg, shown by Windows: WSLg has no notification service.
    show: wslgNotifications(appConfig, join(import.meta.dirname, '../../resources/linux-icons/256x256.png')),
  })

  const router = createRouter<AppActionContext>()
  machines.registerActions(router)
  owner.registerActions(router)
  registerAppActions(router, { app: appConfig, dataDir, packaged: app.isPackaged, windows: () => windows, settings, cli, service, updates, ...(translocated ? { move: moveApp } : {}), layoutFile, sites, apps, themes, quit: () => app.quit(), restart: () => restartApp(devRestart), leave: () => unsaved.leave(windows.all()) })
  // What the windows hold edited and not yet saved, asked about before they go (unsaved.ts).
  const unsaved = createUnsavedGuard<AppWindow>((files, of) => askUnsaved(files, { parent: of.length === 1 ? of[0]!.browser : windows.focused()?.browser, headless }))
  const windows = createWindows({
    app: appConfig, dataDir, headless,
    methods: (window) => appMethods(window, { settings, router, service, owner, updates, notifier, machines, windows, desktop, build, runtime: devRestart ? 'dev' : packaged ? 'packaged' : 'checkout' }),
    changed: () => desktop.refresh(),
    lookedAtChanged: () => notifier.refreshBadge(),
    leave: (of) => unsaved.leave(of),
    sidebarWidth: () => settings.get(SIDEBAR_WIDTH),
    closed(window) {
      layoutFile.closed(window.id)
      lifecycle.closed()
    },
  })
  const desktop = createDesktop({ app: appConfig, headless, settings, machines, service, updates, windows, refreshBadge: notifier.refreshBadge, pages })
  const forwards = createForwards({ machines: machines.entries, linkOf: machines.linkOf })
  const subs = createSubRouter(machines.linkOf)
  serveIpc({
    machines: machines.entries, linkOf: machines.linkOf, windowOf: windows.of, callApp: (window, method, params) => callApp(router, window, method, params),
    forwardUrl: forwards.urlFor, subs,
  })

  /**
   * One app per data dir: its Electron state lives in the data dir, so the lock that keeps a second launch from opening
   * a second app is per data dir too. A second launch (`superego`, `superego open`) hands its arguments over and exits.
   */
  app.setName(appConfig.name)
  app.setPath('userData', join(dataDir, 'app'))
  const primary = app.requestSingleInstanceLock()
  if (!primary) app.quit()
  app.on('second-instance', (_event, argv) => {
    const open = openArgument(argv)
    windows.show(open ? { open } : {})
  })

  registerArtifactScheme()
  let appSocket: AppSocket | undefined
  app.whenReady().then(async () => {
    // Under WSLg, light or dark as Windows is (outside.ts).
    followWindowsTheme()
    if (!primary) return
    // Before anything starts: moved, the copy in Applications starts once this one has exited.
    if (translocated && !headless && await offerMove(moveIO, {
      message: `Move ${appConfig.name} to Applications?`,
      detail: `${appConfig.name} is running from a temporary folder, like Downloads. From there it can't update, and moving or deleting the download can freeze it.`,
    })) return app.exit(0)
    if (noFuse) {
      const message = `${appConfig.name}'s AppImage needs FUSE`
      const detail = `${noFuse}. Install FUSE (on Ubuntu: sudo apt install fuse3) and open it again, or use ${appConfig.name}'s tar.gz instead.`
      console.error(`${message}: ${detail}`)
      if (!headless) dialog.showMessageBoxSync({ type: 'error', message, detail })
      return app.exit(1)
    }
    serveAppSocket(appSocketPath(appConfig, dataDir), router).then((socket) => { appSocket = socket }, (error) => console.error('app socket:', error))
    serveWebViews({ windowOf: windows.of, linkOf: machines.linkOf, sites, apps, pages, back: (machine, url) => forwards.back(machine, url) })
    desktop.start()
    setUpSession()
    machines.start()
    updates.start()
    const window = windows.reopen()
    const open = openArgument(process.argv)
    if (open) window.pending = { open }
    app.on('activate', () => lifecycle.activate())
  })

  // Heard instead as the user's last window closes (lifecycle.ts); listened to so Electron doesn't quit by itself.
  app.on('window-all-closed', () => {})
  // Every window open as it quits comes back at the next launch.
  app.on('before-quit', (event) => {
    // With files edited in a window and not yet saved, it asks first; Cancel, or a save that fails, and it doesn't quit.
    if (unsaved.holds(windows.all())) {
      event.preventDefault()
      void unsaved.leave(windows.all()).then((go) => { if (go) app.quit() })
      return
    }
    lifecycle.quitting()
    pages.quitting()
    appSocket?.close(); windows.quitting(); layoutFile.stop(); forwards.close(); machines.stop(); void owner.stop()
  })
}

/**
 * Quit (the windows open now come back) and start again, onto the build on disk now. Under `pnpm dev`, by
 * quitting with `devRestart`: relaunched here, the app would run the main process it was built with and lose the dev
 * server, so the dev script builds it again and starts it.
 */
function restartApp(devRestart: number | undefined) {
  if (devRestart) app.once('will-quit', (event) => { event.preventDefault(); app.exit(devRestart) })
  else app.relaunch()
  app.quit()
}

/** `--superego-open=<machine>/<thread>`, as `superego` passes it. */
function openArgument(argv: string[]): ThreadRef | undefined {
  const value = argv.find((arg) => arg.startsWith('--superego-open='))?.slice('--superego-open='.length)
  const slash = value?.lastIndexOf('/') ?? -1
  return value && slash > 0 ? { machine: value.slice(0, slash), thread: value.slice(slash + 1) } : undefined
}
