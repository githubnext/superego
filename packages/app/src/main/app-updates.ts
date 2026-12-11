// The released app updating itself, from its feed (written by `pnpm release`, see docs/releasing.md): on macOS with
// Electron's autoUpdater (Squirrel.Mac), whose feed is a JSON file that names the newest release and where its zip is;
// on Linux, run as an AppImage, with electron-updater's AppImage updater (appimage-updates.ts), whose feed is the folder
// of the release's files, where `latest-linux.yml` names the newest AppImage. Either way it checks a little after launch
// and every few hours, downloads in the background, and the windows offer a restart once one is ready (updates.ts has
// the logic, the same for both). Only a released app has a feed: run from source, or packaged here, it never updates
// itself. Nor does one macOS runs translocated (translocation.ts): Squirrel can't replace that copy, so it waits to be
// moved. Nor, on Linux, one unpacked from the tar.gz: there's no AppImage to replace; nor an AppImage in a folder it
// can't write to (/opt, say): it waits to be moved too, rather than download what it can't install.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, autoUpdater, dialog, net } from 'electron'
import { appEnv } from '@superegotools/daemon/client'
import { envName, type AppConfig } from '@superegotools/protocol'
import type { UpdateState } from '../shared/updates.ts'
import type { Service } from './service.ts'
import type { MoveWording } from './translocation.ts'
import { Updates, type UpdaterIO } from './updates.ts'
import { parsePublicKey } from '../update-signature.ts'
import { UPDATE_PUBLIC_KEY } from '../update-key.ts'
import { AppImageFileUpdater, appImageIO, cantReplace, listen, startWhenGone } from './appimage-updates.ts'

const FIRST_CHECK = 10_000
const EVERY = 4 * 60 * 60_000

/** Which updater updates the app: Squirrel.Mac's on macOS, the AppImage's on Linux, none elsewhere (nor for Linux's tar.gz). */
export function updaterFor(platform: NodeJS.Platform, appImage: string | undefined): 'squirrel' | 'appimage' | undefined {
  if (platform === 'darwin') return 'squirrel'
  if (platform === 'linux' && appImage) return 'appimage'
  return undefined
}

/**
 * Where this app's updates come from: `updateFeed` in its package.json, which a release's build writes there (on macOS
 * the app config's `updateFeed`, on Linux the folder it's in), or `<ID>_UPDATE_FEED` (a feed of test builds, say). None
 * but in a packaged app (`dir`, its out/main, in an app.asar): `app.isPackaged` is true of `pnpm dev`'s Electron too.
 * `release`: a release's build (its package.json has the feed).
 */
export function updateFeed(appConfig: AppConfig, dir: string): { url: string; release: boolean } | undefined {
  const override = appEnv(appConfig)('UPDATE_FEED')
  // Not passed on to the daemon this starts, nor its agents.
  delete process.env[envName(appConfig, 'UPDATE_FEED')]
  if (!/\.asar([/\\]|$)/.test(dir)) return undefined
  let feed: unknown
  try {
    ({ updateFeed: feed } = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as { updateFeed?: unknown })
  } catch (error) {
    console.error(`Updates are off: the app's package.json can't be read (${error instanceof Error ? error.message : String(error)})`)
    return undefined
  }
  const release = typeof feed === 'string' && feed !== ''
  if (override) return { url: override, release }
  return release ? { url: feed as string, release } : undefined
}

/**
 * The public key Linux updates must be signed by: the one built in (update-key.ts), or `<ID>_UPDATE_KEY` in a build
 * that isn't a release's (`release` false: packaged here, to try an update signed by a throwaway key). A release's
 * build never takes another key.
 */
export function updatePublicKey(appConfig: AppConfig, release: boolean): string {
  const override = appEnv(appConfig)('UPDATE_KEY')
  delete process.env[envName(appConfig, 'UPDATE_KEY')]
  if (!override) return UPDATE_PUBLIC_KEY
  if (release) {
    console.error(`Updating the app: ${envName(appConfig, 'UPDATE_KEY')} is ignored by a release's build: its updates are checked against the key built in`)
    return UPDATE_PUBLIC_KEY
  }
  try {
    parsePublicKey(override)
  } catch (error) {
    console.error(`Updating the app: ${envName(appConfig, 'UPDATE_KEY')} isn't a public key (${error instanceof Error ? error.message : String(error)}): the key built in it is`)
    return UPDATE_PUBLIC_KEY
  }
  return override
}

export type AppUpdates = ReturnType<typeof createAppUpdates>

export function createAppUpdates({ app: appConfig, headless, translocated, appImage, offerMove, service, quitting, changed }: {
  app: AppConfig
  headless: boolean
  /** Run by macOS from a temporary copy: it can't update until it's moved to Applications. */
  translocated: boolean
  /** The AppImage the app runs from, on Linux: what an update replaces. */
  appImage: string | undefined
  /** Offer, in `wording`, to move the app to Applications, as the menu's Check for Updates… does when it's translocated. */
  offerMove(wording: MoveWording): Promise<void>
  service: Pick<Service, 'stopForUpdate' | 'relink'>
  /** The app is about to quit: every window open comes back after the update. */
  quitting(): void
  changed(state: UpdateState): void
}) {
  const updater = updaterFor(process.platform, appImage)
  const packaged = headless ? undefined : updateFeed(appConfig, import.meta.dirname)
  if (packaged && !updater && process.platform === 'linux') console.error(`Updates are off: only ${appConfig.name}'s AppImage updates itself, not the tar.gz's (${process.execPath})`)
  const released = updater && packaged?.url
  // Read either way: not passed on to the daemon either.
  const publicKey = updatePublicKey(appConfig, packaged?.release ?? true)
  // A released app run from a temporary copy: no feed until it's moved.
  // Or an AppImage that can't replace itself where it is.
  const unwritable = released && updater === 'appimage' ? cantReplace(appImage!) : undefined
  const stuck = released && translocated ? { phase: 'translocated' as const } : unwritable ? { phase: 'unwritable' as const, error: unwritable } : undefined
  if (stuck?.phase === 'translocated') console.error(`Updates are off: ${appConfig.name} runs from a temporary folder (App Translocation), not Applications`)
  if (unwritable) console.error(`Updates are off: ${appConfig.name} can't replace its AppImage (${unwritable})`)
  const feed = stuck ? undefined : released
  const common = {
    online: () => net.isOnline(),
    prepare: () => service.stopForUpdate(),
    recover: () => service.relink(),
    changed,
  } satisfies Partial<UpdaterIO>
  const appImageUpdater = feed && updater === 'appimage' ? new AppImageFileUpdater({
    file: appImage!,
    restart(file) {
      // Installed, and the app quits next: its windows come back in the new one, started from the file as this one was.
      quitting()
      startWhenGone(file, process.argv.slice(1))
    },
    publicKey,
    fetch: (url) => net.fetch(url, { cache: 'no-store' }),
  }) : undefined
  const io: UpdaterIO | undefined = !feed ? undefined : appImageUpdater ? appImageIO(appImageUpdater, common) : {
    ...common,
    check: () => autoUpdater.checkForUpdates(),
    install() {
      // quitAndInstall closes the windows before the app's before-quit: they'd be forgotten as closed.
      quitting()
      autoUpdater.quitAndInstall()
    },
  }
  const updates = new Updates(app.getVersion(), io, stuck)

  function start() {
    if (!feed) return
    if (appImageUpdater) {
      listen(appImageUpdater, updates)
      // What it says beyond the events (a download falling back from the difference to the whole file, say).
      appImageUpdater.logger = { info() {}, warn: (message) => console.warn(`Updating the app: ${message}`), error: (message) => console.error(`Updating the app: ${message}`) }
      appImageUpdater.setFeedURL({ provider: 'generic', url: feed })
    } else {
      autoUpdater.on('checking-for-update', () => updates.checking())
      autoUpdater.on('update-available', () => updates.available())
      autoUpdater.on('update-not-available', () => updates.notAvailable())
      autoUpdater.on('update-downloaded', (_event, _notes, name) => updates.downloaded(name))
      autoUpdater.on('error', (error) => updates.failed(error))
      try {
        autoUpdater.setFeedURL({ url: feed, serverType: 'json' })
      } catch (error) {
        // Unsigned, say: Squirrel can't tell an update is this app's. Settings says so.
        updates.failed(error)
        return
      }
    }
    setTimeout(() => void updates.check(), FIRST_CHECK).unref()
    setInterval(() => void updates.check(), EVERY).unref()
  }

  /** The app menu's Check for Updates…: says how it went, unless the update is coming (the windows' notice shows it). */
  async function checkFromMenu() {
    const state = await updates.check(true)
    if (state.phase === 'translocated') {
      await offerMove({
        message: `Move ${appConfig.name} to Applications to receive updates`,
        detail: `It's running from a temporary folder, like Downloads, where it can't update.`,
      })
    } else if (state.phase === 'unwritable') {
      await dialog.showMessageBox({
        type: 'warning',
        message: `Move ${appConfig.name} somewhere you can write to, like your home folder, to receive updates`,
        detail: `It can't replace itself where it is: ${state.error}.`,
      })
    } else if (state.phase === 'idle') {
      await dialog.showMessageBox({ message: `${appConfig.name} ${state.version} is up to date.` })
    } else if (state.phase === 'error') {
      await dialog.showMessageBox({ type: 'warning', message: 'Couldn\'t check for updates', detail: state.error ?? '' })
    }
  }

  return {
    get state() { return updates.state },
    /** A released app: the menu has Check for Updates… (which, translocated, offers the move). */
    on: Boolean(released),
    start,
    check: () => updates.check(true),
    checkFromMenu,
    install: () => updates.install(),
  }
}
