/// <reference path="./env.d.ts" />
// @superegotools/app/ui: the renderer side of an app. `mountApp(config, { extensions })` draws the shell; extensions and an app's
// own components use the hooks and components below.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BaseUI, TooltipProvider } from '@superegotools/ui'
import '@superegotools/ui/styles.css'
import './app.css'
import { bool, obj, opt, str, type AppConfig, type SettingsSnapshot } from '@superegotools/protocol'
import { watched } from './client.ts'
import { INTENTS_MODES, INTENTS_SETTING } from './intents.tsx'
import type { UiExtension } from './extension-api.ts'
import { createRegistry, extensionCommands, RegistryProvider, type Registry } from './registry.tsx'
import { layoutOf, placeScope, scopedViews } from './placement.tsx'
import { APP, LAYOUT } from '../shared/app-settings.ts'
import { placeView, type Place } from '../shared/layout.ts'
import { registerLayoutText } from './layout-text.tsx'
import { Profiles } from './settings/profiles.tsx'
import { ExtensionsSettings } from './extensions-view.tsx'
import { Providers } from './settings/providers.tsx'
import { ModelFavourites } from './settings/models.tsx'
import { CommandLine } from './command-line.tsx'
import { About } from './about.tsx'
import { SitePermissions } from './site-permissions.tsx'
import { WebAccess } from './web-access.tsx'
import { ConnectedClients } from './connected.tsx'
import { Storage } from './settings/storage.tsx'
import { Shell } from './Shell.tsx'
import { PINS, SHOW_PINNED } from './pins.ts'
import { PROJECT_PINS } from './sidebar/state.ts'
import { registerSidebar } from './sidebar/Sidebar.tsx'
import { registerRetiredSettings } from './retired-settings.tsx'
import { registerWslg } from './wslg.tsx'
import { DEFAULT_WIDTH, MAX_WIDTH, MIN_WIDTH, SIDEBAR_WIDTH } from '../shared/sidebar-width.ts'
import { ShellStateProvider } from './state.tsx'
import { coreActions, defineWindowAction } from './actions.tsx'
import { clearThreadAction } from './clear-thread.ts'
import { commandCompletions } from './slash-commands.ts'
import { webBridge } from './web-bridge.ts'
import { registerBuiltInPanes } from './panes.tsx'
import { paneReference } from './pane-reference.tsx'
import { registerToolRows } from './tool-rows.tsx'
import { registerLinks } from './links.tsx'
import { registerSeen } from './seen.ts'
import { registerSnooze } from './snooze.tsx'
import { registerAway } from './away-asks.tsx'
import { registerProfileUi } from './profile-ui-notice.tsx'
import { registerNotifications } from './notifications.tsx'
import { followViewport } from './viewport.ts'
import { asAwake } from './machine-state.ts'

export function mountApp(app: AppConfig, { extensions = [], root = document.getElementById('root')! }: { extensions?: UiExtension[]; root?: HTMLElement } = {}) {
  // In a browser there is no preload: the bridge is a WebSocket to the daemon that served the page.
  if (!window.superego) window.superego = webBridge()
  followViewport()
  const registry = windowRegistry(app, extensions)
  window.superegoRegistered = () => registeredIn(registry)
  void registry.router.load(APP)
  // Declared before anything renders, so a component reading or setting them finds them registered.
  for (const { owner: _owner, ...section } of registry.appSettings) void window.superego.call(APP, 'settings.register', { section }).catch((error) => console.error(error))
  createRoot(root).render(
    <StrictMode>
      <RegistryProvider registry={registry}>
        {/* On a phone a dialog is a sheet (Base UI's Drawer): the window steps back behind it, and forward again as it's
            swiped down, by the Indent's `--drawer-swipe-progress` (app.css). */}
        <BaseUI.Drawer.Provider>
          <BaseUI.Drawer.Indent className="app__indent">
            {/* One group for the window's tooltips: once one shows, the next along a bar or the sidebar shows at once. */}
            <TooltipProvider><ShellStateProvider><Shell /></ShellStateProvider></TooltipProvider>
          </BaseUI.Drawer.Indent>
        </BaseUI.Drawer.Provider>
      </RegistryProvider>
    </StrictMode>,
  )
}

declare global {
  interface Window {
    /** What the window's extensions registered now, by owner: for checks from outside (the evals, a debugging session). */
    superegoRegistered?: () => Registered
  }
}

/** Who registered something: an extension, of a profile (its key) or the app's. */
type RegisteredOwner = { extension: string; profile?: string }
export type Registered = {
  panes: (RegisteredOwner & { kind: string })[]
  slots: Record<string, RegisteredOwner[]>
  views: (RegisteredOwner & { id: string })[]
}

function registeredIn(registry: Registry): Registered {
  const owner = ({ extension, profile }: { extension: string; profile?: string }): RegisteredOwner => ({ extension, ...(profile ? { profile } : {}) })
  return {
    panes: registry.panes.map((p) => ({ kind: p.kind, ...owner(p.owner) })),
    slots: Object.fromEntries(Object.entries(registry.slots).map(([name, list]) => [name, list.map((s) => owner(s.owner))])),
    views: registry.views.map((v) => ({ id: v.id, ...owner(v.owner) })),
  }
}

/** The window's registry: the core's own (its panes, rows, links, actions, the sidebar's), then `extensions`. */
export function windowRegistry(app: AppConfig, extensions: UiExtension[]) {
  // The Providers settings section is the core's own custom component.
  const registry = createRegistry(app, extensions, (core) => {
    core.settings('providers', Providers)
    core.settings('models', ModelFavourites)
    core.settings('web', WebAccess)
    core.settings('clients', ConnectedClients)
    core.settings('storage', Storage)
    core.settings('profiles', Profiles)
    core.settings('extensions', ExtensionsSettings)
    core.settings('command-line', CommandLine)
    core.settings('sites', SitePermissions)
    core.settings('about', About)
    core.appSettings({
      id: 'navigation', title: 'Navigation', order: 60, tab: 'workspace',
      settings: [
        { key: SHOW_PINNED, title: 'Show pinned', default: true, type: 'boolean' },
      ],
    })
    core.appSettings({
      id: 'diff', title: 'Changes', order: 63, tab: 'workspace',
      settings: [
        { key: INTENTS_SETTING, title: 'Group changes by intent', default: 'off', type: 'choice', options: INTENTS_MODES,
          description: "Offers By intent in Changes and a pull request's Files: its changes grouped by what each part is for, by the thread's model." },
      ],
    })
    // Changed by dragging the sidebar's edge, and by pinning threads and projects, not in Settings.
    core.appSettings({
      id: 'sidebar', title: 'Sidebar', order: 61,
      settings: [
        { key: SIDEBAR_WIDTH, title: 'Sidebar width', default: DEFAULT_WIDTH, type: 'number', min: MIN_WIDTH, max: MAX_WIDTH, step: 1, hidden: true },
        { key: PINS, title: 'Pinned threads', default: [], type: 'pins', hidden: true },
        { key: PROJECT_PINS, title: 'Pinned projects', default: [], type: 'ids', hidden: true },
      ],
    })
    registerBuiltInPanes(core)
    // What a message went with about the panes beside its thread: the lines selected, under it; what was open, never.
    core.composer.sentWith(paneReference)
    registerToolRows(core)
    registerLinks(core)
    registerSeen(core)
    registerProfileUi(core)
    registerNotifications(core)
    for (const action of coreActions(app)) core.action(action)
    // The registry when it runs: being made, it isn't there yet.
    core.action(clearThreadAction(() => registry))
    // Its own commands, `/clear`, and extensions', completed before the skills a `/` also names.
    core.composer.complete(commandCompletions((machine, thread) => extensionCommands(registry, machine, thread)))
    // A view put in a place, or taken out (toggled, unless `on` says); `from`: taken out of that one too, moved there.
    // The user's layout keeps it; `narrow`, the phone's layer of it. Worked out from the view as the place is drawn
    // for `machine` and `thread` (else the selected thread): its declaration there, where it is there now.
    core.action(defineWindowAction({
      id: 'layout.place', title: 'Put a view in a place',
      params: obj({ view: str(), place: str(), on: opt(bool()), from: opt(str()), narrow: opt(bool()), machine: opt(str()), thread: opt(str()) }),
      run({ view, place, on, from, narrow, machine, thread }, c) {
        // Changed from the settings as last heard: before they're heard, there's nothing to change it from.
        if (!watched<SettingsSnapshot>(APP, 'settings.watch', {})) throw new Error("The layout isn't loaded yet")
        const at = machine && thread ? { machine, thread } : c.selection
        const found = at && c.threadOf(at)
        const info = found && asAwake(c.machines.find((m) => m.id === at.machine), found)
        if (machine && thread && !info) throw new Error(`No thread ${thread} on ${machine} here`)
        const where = at && info ? { machine: at.machine, thread: info } : undefined
        const scope = placeScope(place as Place, where) ?? (from ? placeScope(from as Place, where) : undefined)
        const value = placeView(scopedViews(registry, scope), layoutOf(c.appSetting(LAYOUT)), view, place as Place, {
          ...(on === undefined ? {} : { on }), ...(from ? { from: from as Place } : {}), ...(narrow ? { narrow } : {}),
        })
        return c.dispatch('app.settings.set', { key: LAYOUT, value }, { machine: APP, source: 'layout' })
      },
    }))
    // Every view back where it goes by default, wide and on a phone: in a browser too, which keeps its layout itself.
    core.action(defineWindowAction({
      id: 'layout.reset', title: 'Reset layout',
      run: (_params, c) => c.dispatch('app.settings.set', { key: LAYOUT, value: {} }, { machine: APP, source: 'layout' }),
    }))
    registerLayoutText(core)
    registerSidebar(core)
    registerSnooze(core)
    registerAway(core)
    registerRetiredSettings(core)
    registerWslg(core)
  })
  return registry
}

// Everything an extension can import: the stable author surface (what profiles get as 'superego/ui') and the window's
// own workings (their 'superego/unstable'). Bundled extensions take both from here.
export { useValueState } from './client.ts'
export * from './sdk-ui.ts'
export * from './sdk-unstable.ts'
export { ThreadRefCard } from './thread-ref.tsx'
// Blocks, for the bundled extensions that draw them (agent-ui): not in `superego/ui` or `superego/unstable` (yet).
export { Blocks, type BlocksHost, type BlocksProps } from './blocks/blocks.tsx'
// A project's settings form (extensions' project settings), for the bundled extensions that edit a project: not in `superego/ui` (yet).
export { ProjectSettingsDialog, ProjectSettingsForm } from './project-settings.tsx'
