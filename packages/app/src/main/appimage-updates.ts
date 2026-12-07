// The released app updating itself on Linux, run as an AppImage: electron-updater's AppImage updater, from the feed
// beside the release's files (`latest-linux.yml`, `latest-linux-arm64.yml`: written by `pnpm release`, see
// docs/releasing.md). It downloads only what changed, by the blockmap electron-builder appends to every AppImage, and
// shows the same states as on the Mac (updates.ts).
//
// Two things differ from the library's own way:
// - It's told where the AppImage is. The library reads APPIMAGE from the environment, which the app leaves as it starts
//   (@superego/daemon's appimage.ts) so nothing it starts inherits it. It's put back only for the moment the download
//   reads it, synchronously, so no process can start meanwhile.
// - The update replaces the AppImage in place, whatever its name: the command line, the daemon, and any launcher the
//   desktop made run that file, and must find it there after. (The library would put a file named with a version in
//   the name beside it, under the update's name, and remove the old one.) The running app, and a daemon started from
//   the old file, go on from what they mounted, which stays theirs until they exit.
import { execFileSync, spawn } from 'node:child_process'
import { AppImageUpdater, type AppUpdater } from 'electron-updater'
import type { AppAdapter } from 'electron-updater/out/AppAdapter'
import type { InstallOptions } from 'electron-updater/out/BaseUpdater'
import type { UpdaterIO } from './updates.ts'

type DownloadTask = Parameters<AppImageUpdater['executeDownload']>[0]

export class AppImageFileUpdater extends AppImageUpdater {
  readonly file: string
  /** Installed to restart onto (Restart, not quitting): the app quits next, to start again from `file`. */
  readonly #restart: (file: string) => void

  constructor(file: string, restart: (file: string) => void, app?: AppAdapter) {
    super(null, app)
    this.file = file
    this.#restart = restart
  }

  // Made only for an AppImage, which the library would tell by APPIMAGE.
  override isUpdaterActive() { return true }

  protected override executeDownload(options: DownloadTask) {
    return super.executeDownload({
      ...options,
      // The library's task reads APPIMAGE as it starts, for the old file to download the difference from.
      task: (...args) => withAppImage(this.file, () => options.task(...args)),
    })
  }

  protected override doInstall(options: InstallOptions): boolean {
    const downloaded = this.installerPath
    if (!downloaded) throw new Error('Nothing downloaded to install')
    // Over the AppImage, under its name (`mv`, as the library does: the download may be on another file system).
    execFileSync('mv', ['-f', downloaded, this.file])
    if (options.isForceRunAfter) this.#restart(this.file)
    return true
  }
}

/**
 * Start `file` (the AppImage) once the process `pid` (this app) has exited, so it isn't taken for a second launch.
 * Electron's `app.relaunch` can't: its helper runs from the app's mount, unmounted as the app exits. A shell waits
 * instead.
 */
export function startWhenGone(file: string, pid: number = process.pid) {
  spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.1; done; exec "$1"', String(pid), file], { detached: true, stdio: 'ignore' }).unref()
}

/** `run`, with APPIMAGE set to `file` while it runs synchronously (an async one: until its first await). */
export function withAppImage<T>(file: string, run: () => T): T {
  const before = process.env.APPIMAGE
  process.env.APPIMAGE = file
  try {
    return run()
  } finally {
    if (before === undefined) delete process.env.APPIMAGE
    else process.env.APPIMAGE = before
  }
}

/** What `Updates` asks of the AppImage updater, and what it tells `Updates` (by `heard`). */
export function appImageIO(updater: Pick<AppUpdater, 'checkForUpdates' | 'quitAndInstall'>, { online, prepare, recover, changed }: Omit<UpdaterIO, 'check' | 'install'>): UpdaterIO {
  return {
    check() {
      // How it goes comes as events; the promises fail as the `error` event says.
      void updater.checkForUpdates().then((result) => result?.downloadPromise?.catch(() => {}), () => {})
    },
    online,
    prepare,
    // Installs now (doInstall, which has the app start again from the file), then quits. A failure is an `error`.
    install: () => updater.quitAndInstall(true, true),
    recover,
    changed,
  }
}

/** The updater's events, as `Updates` takes them. */
export function listen(updater: Pick<AppUpdater, 'on'>, updates: { checking(): void; available(): void; notAvailable(): void; downloaded(next: string): void; failed(error: unknown): void }) {
  updater.on('checking-for-update', () => updates.checking())
  updater.on('update-available', () => updates.available())
  updater.on('update-not-available', () => updates.notAvailable())
  updater.on('update-downloaded', (event) => updates.downloaded(event.version))
  updater.on('error', (error) => updates.failed(error))
}
