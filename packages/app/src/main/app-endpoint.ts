// The app's own endpoint, answered for each window as the machine `APP`: its settings (and those the windows'
// extensions declare), the desktop's methods (shared/bridge.ts's AppHandlers), and the app's actions, served under
// their ids like a daemon's.
import { stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, resolve } from 'node:path'
import { dialog, Menu, shell } from 'electron'
import { arr, bool, defineAction, grantableSite, lit, nullable, num, obj, opt, RpcError, str, union, unknown, type AppConfig, type Json, type Router } from '@superegotools/protocol'
import { declaredSpec, serveSettings, type SettingsRegistry } from '@superegotools/settings'
import type { DesktopRuntime } from '../shared/updates.ts'
import type { AppHandlers } from '../shared/bridge.ts'
import type { LayoutView } from '../shared/layout.ts'
import type { ServiceAction } from '../shared/service.ts'
import type { AppUpdates } from './app-updates.ts'
import { overlayStyle, windowButtons, windowState, type AppWindow, type Windows } from './app-windows.ts'
import { buildsDiffer } from './build.ts'
import type { commandLine } from './command-line.ts'
import type { Desktop } from './desktop.ts'
import type { LayoutFile } from './layout-file.ts'
import type { Machines } from './machines.ts'
import type { Notifier } from './notify.ts'
import { profileRenderers } from './profile-renderer.ts'
import type { Service } from './service.ts'
import type { Owner } from './owner.ts'
import type { SitePermissionsHandle } from './site-permissions.ts'
import type { OutsideAppsHandle } from './outside-apps.ts'
import { themeActions, type ThemeStore } from '../shared/themes.ts'

/** What the app's actions run for: a window (its own, from its endpoint), or none (the CLI's). */
export type AppActionContext = { window?: AppWindow }

export type EndpointOptions = {
  settings: SettingsRegistry
  router: Router<AppActionContext>
  service: Pick<Service, 'state'>
  owner: Pick<Owner, 'state'>
  updates: Pick<AppUpdates, 'state'>
  notifier: Pick<Notifier, 'refreshBadge'>
  machines: Pick<Machines, 'update' | 'uiAllowed'>
  windows: Pick<Windows, 'create' | 'ids'>
  desktop: Pick<Desktop, 'state'>
  /** The main process's build; unknown in a packaged app, whose windows never run another. */
  build: string | undefined
  runtime?: DesktopRuntime
}

/** A window's methods on the app's endpoint. */
export function appMethods(window: AppWindow, { settings, router, service, owner, updates, notifier, machines, windows, desktop, build, runtime }: EndpointOptions): AppHandlers {
  return {
    'settings.watch': serveSettings(settings, (params) => window.sendApp('settings.changed', params), window.subs)['settings.watch'],
    async unwatch({ sub }) { window.subs.get(sub)?.(); window.subs.delete(sub); return null },
    async 'settings.register'({ section }) {
      if (!section?.id || !Array.isArray(section.settings)) throw new RpcError('invalid', 'A section needs an id and settings')
      settings.upsert(declaredSpec(section))
      return null
    },
    'action.list': async () => router.list(),
    'action.log': async () => router.log(),
    async 'service.get'() { return service.state },
    async 'owner.get'() { return owner.state },
    async 'update.get'() { return { ...updates.state, runtime } },
    async 'app.build'({ build: window }) { return { differs: buildsDiffer(window, build) } },
    async 'app.ready'() {
      window.ready = true
      const what = window.pending
      window.pending = undefined
      return { ...what, fullScreen: window.browser.isFullScreen() }
    },
    'profileUi.allowed': async () => machines.uiAllowed.list(),
    'profileUi.declined': async () => machines.uiAllowed.declinedList(),
    async 'app.pickFolder'({ defaultPath }) {
      // Opened where the field is: `~` as the home folder it stands for.
      const from = defaultPath?.replace(/^~(?=\/|$)/, homedir())
      const options = { properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[], ...(from ? { defaultPath: from } : {}) }
      const { canceled, filePaths } = window.browser.isDestroyed() ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window.browser, options)
      return canceled ? null : filePaths[0] ?? null
    },
    'app.saveFile': (params) => saveFile(window, params),
    async 'app.newWindow'({ state }) {
      const seed = windowState(state)
      windows.create({ near: window, ...(seed ? { seed } : {}) })
      return null
    },
    async 'app.windows'() { return windows.ids() },
    // Taken first while a page in a pane has the keyboard (see app-windows.ts).
    async 'app.boundKeys'({ keys }) { window.boundKeys = new Set(keys); return null },
    // Asked about as it closes or the app quits (unsaved.ts).
    async 'app.unsaved'({ files }) { window.setUnsaved(Array.isArray(files) ? files.filter((f) => typeof f === 'string') : []); return null },
    async 'app.shown'({ selection }) {
      window.shown = selection ?? undefined
      notifier.refreshBadge()
      return null
    },
    'app.updateMachine': ({ machine }) => machines.update(machine, window.browser),
    async 'app.desktop'() { return desktop.state() },
    async 'app.titleBar'({ symbolColor, height }) {
      if (window.browser.isDestroyed()) return null
      if (!/^#[0-9a-f]{6}$/i.test(symbolColor)) throw new RpcError('invalid', `Not a colour: ${symbolColor}`)
      if (!(height > 0 && height < 1000)) throw new RpcError('invalid', `Not a title bar's height: ${height}`)
      const points = Math.round(height * window.contents.getZoomFactor())
      if (window.chrome === 'overlay') window.browser.setTitleBarOverlay?.(overlayStyle(symbolColor, points))
      // macOS's own buttons on the bar's middle, wherever zoom or the narrow layout's taller bar puts it.
      else if (process.platform === 'darwin') window.browser.setWindowButtonPosition(windowButtons(undefined, points).position)
      return null
    },
    async 'app.menu'({ x, y }) {
      const menu = Menu.getApplicationMenu()
      if (!menu || window.browser.isDestroyed()) return null
      const zoom = window.contents.getZoomFactor()
      menu.popup({ window: window.browser, x: Math.round(x * zoom), y: Math.round(y * zoom) })
      return null
    },
  }
}

/**
 * `data` (base64) saved where the user picks in the system's save dialog, over `window`: its path, null if they cancel.
 * Asked here, not with the page's showSaveFilePicker, whose handles the window's session may not write (app-windows.ts
 * grants pages no file system permission), and whose bytes from another machine arrive after the click has gone.
 */
export async function saveFile(window: AppWindow, { name, data }: { name: string; data: string }): Promise<string | null> {
  if (typeof name !== 'string' || !name || typeof data !== 'string') throw new RpcError('invalid', 'A file to save needs a name and its data')
  const ext = extname(name).slice(1)
  const options = { defaultPath: name, ...(ext ? { filters: [{ name: ext.toUpperCase(), extensions: [ext] }] } : {}) }
  const { canceled, filePath } = window.browser.isDestroyed() ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(window.browser, options)
  if (canceled || !filePath) return null
  await writeFile(filePath, Buffer.from(data, 'base64'))
  return filePath
}

/** A call on the app's endpoint from `window`: one of its methods, else one of the app's actions. */
export function callApp(router: Router<AppActionContext>, window: AppWindow, method: string, params: unknown): Promise<unknown> {
  if (Object.hasOwn(window.methods, method)) return (window.methods as unknown as Record<string, (params: unknown) => Promise<unknown>>)[method]!(params)
  if (router.has(method)) return router.dispatch(method, params, { window }, { source: 'window' })
  throw new RpcError('unknown_method', `Unknown method ${method}`)
}

/** The app's own actions, besides the machines' (machines.ts). */
export function registerAppActions(router: Router<AppActionContext>, { app: appConfig, dataDir, packaged, windows, settings, cli, service, updates, move, layoutFile, sites, apps, themes, quit, restart, leave }: {
  app: AppConfig
  dataDir: string
  /** A packaged app: the developers' actions (profiling) are only for the command line there, not ⌘K. */
  packaged: boolean
  /** Called only as an action runs, so it may be made after. */
  windows: () => Pick<Windows, 'all'>
  settings: SettingsRegistry
  cli: ReturnType<typeof commandLine>
  /**
   * What sites in Browser panes may use: forgotten from Settings. Granted only in a page's pane, never by an action; and
   * the agent's sites, by the user's "Always allow" in a window (a consent action).
   */
  sites: Pick<SitePermissionsHandle<unknown>, 'forget' | 'allowAgent' | 'forgetAgent'>
  /** The apps sites open links in without asking: forgotten from Settings, kept only by the user's answer in a page's pane. */
  apps: Pick<OutsideAppsHandle<unknown>, 'forget'>
  service: Pick<Service, 'state' | 'act'>
  updates: Pick<AppUpdates, 'state' | 'check' | 'install'>
  /** Move the app to Applications, when macOS runs it from a temporary copy (translocation.ts); unset otherwise. */
  move?: () => Promise<void>
  layoutFile: LayoutFile
  /** Imported themes (<dataDir>/themes). */
  themes: ThemeStore
  quit(): void
  /** Quit and start again, onto the build on disk now. */
  restart(): void
  /** Whether the windows may go: what they hold unsaved asked about first (unsaved.ts). */
  leave(): Promise<boolean>
}) {
  router.register(defineAction({
    id: 'app.settings.set', title: 'Change an app setting', runs: 'app', expose: ['ui', 'cli'],
    params: obj({ key: str(), value: unknown() }),
    async run({ key, value }) { await settings.set(key, value as Json); return null },
  }))
  const theme = themeActions(themes, settings)
  router.register(defineAction({
    id: 'app.themes.add', title: 'Add an imported theme', runs: 'app', expose: ['ui'],
    params: obj({ theme: unknown() }),
    run: ({ theme: given }) => theme.add({ theme: given as Json }),
  }))
  router.register(defineAction({
    id: 'app.themes.remove', title: 'Remove an imported theme', runs: 'app', expose: ['ui'],
    params: obj({ id: str() }),
    run: ({ id }) => theme.remove({ id }),
  }))
  router.register(defineAction({
    id: 'app.cli.install', title: `Install the ${appConfig.id} command`, runs: 'app', expose: ['ui'],
    params: obj({}),
    run() { cli.install(); settings.invalidate(); return null },
  }))
  router.register(defineAction({
    id: 'app.cli.uninstall', title: `Remove the ${appConfig.id} command`, runs: 'app', expose: ['ui'],
    params: obj({}),
    run() { cli.uninstall(); settings.invalidate(); return null },
  }))
  router.register(defineAction({
    id: 'app.sites.forget', title: 'Forget what a site may use', runs: 'app', expose: ['ui'],
    params: obj({ origin: str() }),
    run({ origin }) { sites.forget(origin); return null },
  }))
  router.register(defineAction({
    id: 'app.sites.forgetApp', title: 'Forget that a site opens links in an app without asking', runs: 'app', expose: ['ui'],
    params: obj({ origin: str(), scheme: str() }),
    run({ origin, scheme }) { apps.forget(origin, scheme); return null },
  }))
  router.register(defineAction({
    id: 'app.sites.allowAgent', title: 'Let the agent use a site in every thread of a machine', runs: 'app', expose: ['ui'],
    // The user's "Always allow", in a window: never a daemon's, an extension's or an agent's to give.
    consent: true,
    params: obj({ machine: str(), site: str() }),
    run({ machine, site }) {
      if (!grantableSite(site)) throw new RpcError('invalid_params', `Not a site the agent can be let use: ${site}`)
      sites.allowAgent(machine, site)
      return null
    },
  }))
  router.register(defineAction({
    id: 'app.sites.forgetAgent', title: 'Forget that the agent may use a site', runs: 'app', expose: ['ui'],
    params: obj({ machine: str(), site: str() }),
    run({ machine, site }) { sites.forgetAgent(machine, site); return null },
  }))
  router.register(defineAction({
    id: 'service.act', title: 'Restart the daemon', runs: 'app', expose: ['ui'],
    params: obj({ action: union([lit('restart'), lit('interrupt'), lit('later'), lit('review')]) }),
    async run({ action }) { await service.act(action as ServiceAction); return service.state },
  }))
  router.register(defineAction({
    id: 'app.update.check', title: 'Check for updates', runs: 'app', expose: ['ui'],
    params: obj({}),
    run: () => updates.check(),
  }))
  router.register(defineAction({
    id: 'app.update.install', title: `Restart to update ${appConfig.name}`, runs: 'app', expose: ['ui'],
    params: obj({}),
    async run() {
      if (await leave()) await updates.install()
      return updates.state
    },
  }))
  if (move) router.register(defineAction({
    id: 'app.move', title: `Move ${appConfig.name} to Applications`, runs: 'app', expose: ['ui'],
    params: obj({}),
    async run() { await move(); return null },
  }))
  /** Where a view goes, as a window tells the layout file. */
  const placement = nullable(union([str(), arr(str()), lit(false)]))
  router.register(defineAction({
    id: 'app.layout.views', title: 'Tell the layout file the views a window has', runs: 'app', expose: ['ui'],
    params: obj({ views: arr(obj({ id: str(), title: str(), fits: arr(str()), default: opt(placement), narrow: opt(placement) })) }),
    async run({ views }, { window }) {
      if (!window) throw new RpcError('invalid', 'Only a window has views')
      // Each window's, until it closes.
      await layoutFile.setViews(window.id, views as LayoutView[])
      return null
    },
  }))
  router.register(defineAction({
    id: 'app.layout.open', title: 'Open the layout file in its own app', runs: 'app', expose: ['ui'],
    async run() { await layoutFile.read(); const error = await shell.openPath(layoutFile.path); if (error) throw new RpcError('failed', error); return null },
  }))
  // A file or folder on this computer in its own file manager (Finder, File Explorer, the desktop's): shown in its folder,
  // or opened as a double-click there would (a folder in the file manager, a file in its app). Only a window asks, for
  // what a pane of one of this computer's threads shows: `path` in `cwd` (the thread's folder), or absolute, or `~/…`.
  const onDisk = async (path: string, cwd: string | undefined) => {
    const named = path.replace(/^~(?=\/|$)/, homedir())
    if (!isAbsolute(named) && !cwd) throw new RpcError('invalid', `${path} is relative: say the folder it's in (cwd)`)
    const file = resolve(cwd ?? '/', named)
    // Not there (or not to be looked at): said so, as the file manager would show nothing.
    await stat(file).catch(() => { throw new RpcError('not_found', `${path} isn't there`) })
    return file
  }
  const where = obj({ path: str(), cwd: opt(str()) })
  router.register(defineAction({
    id: 'app.revealPath', title: 'Show a file in its folder, in the file manager', runs: 'app', expose: ['ui'], params: where,
    async run({ path, cwd }) { shell.showItemInFolder(await onDisk(path, cwd)); return null },
  }))
  router.register(defineAction({
    id: 'app.openPath', title: 'Open a file in its own app, or a folder in the file manager', runs: 'app', expose: ['ui'], params: where,
    async run({ path, cwd }) {
      const error = await shell.openPath(await onDisk(path, cwd))
      if (error) throw new RpcError('failed', error)
      return null
    },
  }))
  router.register(defineAction({
    id: 'app.profileRenderer', title: 'Profile the windows (CPU, for 10 seconds)', runs: 'app', expose: packaged ? ['cli'] : ['ui', 'cli'],
    description: "Profile every window's renderer (or one, by id) for some seconds: a CPU profile, layouts and style recalcs, what it showed, each process's CPU, and a trace, in <dataDir>/profiles",
    params: obj({ seconds: opt(num()), window: opt(str()), trace: opt(bool()) }),
    async run({ seconds = 10, window: id, trace = true }, { window }) {
      if (!(seconds > 0 && seconds <= 300)) throw new RpcError('invalid', 'seconds is between 0 and 300')
      const all = windows().all()
      const targets = id ? all.filter((w) => w.id === id) : all
      if (id && !targets.length) throw new RpcError('not_found', `No window ${id}; there are: ${all.map((w) => w.id).join(', ') || 'none'}`)
      const result = await profileRenderers({ dataDir, seconds, trace, windows: targets })
      // Asked from a window (⌘K): show where it went.
      if (window) shell.showItemInFolder(result.summary)
      return result
    },
  }))
  router.register(defineAction({ id: 'app.quit', title: `Quit ${appConfig.name}`, runs: 'app', run: quit }))
  router.register(defineAction({ id: 'app.restart', title: `Restart ${appConfig.name}`, runs: 'app', expose: ['ui'], async run() { if (await leave()) restart() } }))
}
