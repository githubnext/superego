// The released app updating itself on Linux, run as an AppImage: electron-updater's AppImage updater, from the feed
// beside the release's files (`latest-linux.yml`, `latest-linux-arm64.yml`: written by `pnpm release`, see
// docs/releasing.md). It downloads only what changed, by the blockmap electron-builder appends to every AppImage, and
// shows the same states as on the Mac (updates.ts).
//
// Two things differ from the library's own way:
// - It's told where the AppImage is. The library reads APPIMAGE from the environment, which the app leaves as it starts
//   (@superegotools/daemon's appimage.ts) so nothing it starts inherits it. It's put back only for the moment the download
//   reads it, synchronously, so no process can start meanwhile.
// - The update replaces the AppImage in place, whatever its name: the command line, the daemon, and any launcher the
//   desktop made run that file, and must find it there after. (The library would put a file named with a version in
//   the name beside it, under the update's name, and remove the old one.) It's copied beside the AppImage first, then
//   renamed over it, so there's never a moment the file is missing or half-written. The running app, and a daemon
//   started from the old file, go on from what they mounted, which stays theirs until they exit.
//
// Replacing the file needs the folder it's in to be writable: one that isn't (/opt, say) doesn't update at all
// (`cantReplace`), rather than download an update it can't install.
//
// And an update must be signed by Superego's key (update-signature.ts): its signature (`<AppImage>.sig`, beside it in
// the release) is downloaded with it and checked twice, once downloaded (a bad one fails the download, never `ready`)
// and on the very copy about to replace the AppImage (`verifyUpdate`). Missing or wrong, nothing's installed.
import { spawn } from 'node:child_process'
import { accessSync, chmodSync, constants, copyFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { AppImageUpdater, type AppUpdater } from 'electron-updater'
import type { AppAdapter } from 'electron-updater/out/AppAdapter'
import type { InstallOptions } from 'electron-updater/out/BaseUpdater'
import { CLOSE_INHERITED } from '@superegotools/daemon/client'
import { verifyFile } from '../update-signature.ts'
import type { UpdaterIO } from './updates.ts'

type DownloadTask = Parameters<AppImageUpdater['executeDownload']>[0]

export type AppImageUpdaterOptions = {
  /** The AppImage the app runs from: what an update replaces. */
  file: string
  /** Installed to restart onto (Restart, not quitting): the app quits next, to start again from `file`. */
  restart(file: string): void
  /** The public key updates must be signed by (update-key.ts's, minisign's format). */
  publicKey: string
  /** GET `url`: the update's signature (Electron's net.fetch in the app). */
  fetch(url: string): Promise<{ status: number; ok: boolean; text(): Promise<string> }>
}

/** An update refused: its signature is missing or doesn't verify. Said as it is, nothing installed. */
export class UpdateRefused extends Error {
  constructor(reason: string) {
    super(`The update isn't installed. ${reason}`)
  }
}

export class AppImageFileUpdater extends AppImageUpdater {
  readonly file: string
  readonly #options: AppImageUpdaterOptions
  /** The signature of the update being downloaded, or downloaded: its `.sig` file's text. */
  #signature: string | undefined

  constructor(options: AppImageUpdaterOptions, app?: AppAdapter) {
    super(null, app)
    this.file = options.file
    this.#options = options
  }

  // Made only for an AppImage, which the library would tell by APPIMAGE.
  override isUpdaterActive() { return true }

  protected override async executeDownload(options: DownloadTask) {
    this.#signature = undefined
    this.#signature = await this.#fetchSignature(`${options.fileInfo.url.href}.sig`)
    return super.executeDownload({
      ...options,
      // The library's task reads APPIMAGE as it starts, for the old file to download the difference from. Once it's
      // downloaded, the file's checked: a bad signature fails the download, and the library removes it.
      task: async (...args) => {
        await withAppImage(this.file, () => options.task(...args))
        this.verifyUpdate(args[0])
      },
    })
  }

  async #fetchSignature(url: string): Promise<string> {
    let response: Awaited<ReturnType<AppImageUpdaterOptions['fetch']>>
    try {
      response = await this.#options.fetch(url)
    } catch (error) {
      throw new UpdateRefused(`Its signature couldn't be downloaded (${url}: ${error instanceof Error ? error.message : String(error)}).`)
    }
    if (response.status === 404) throw new UpdateRefused(`It has no signature (${url}).`)
    if (!response.ok) throw new UpdateRefused(`Its signature couldn't be downloaded (${url}: HTTP ${response.status}).`)
    return response.text()
  }

  /**
   * The one place an update is checked before it replaces the AppImage: throws `UpdateRefused` unless `file` (the
   * download, then the copy about to be renamed over the AppImage) is signed by the app's key. electron-updater has
   * checked it against the feed's sha512 too, which comes from the same place, so proves nothing on its own.
   */
  verifyUpdate(file: string) {
    if (this.#signature === undefined) throw new UpdateRefused('Its signature wasn\'t downloaded.')
    try {
      verifyFile(file, this.#signature, this.#options.publicKey)
    } catch (error) {
      throw new UpdateRefused(error instanceof Error ? error.message : String(error))
    }
  }

  protected override doInstall(options: InstallOptions): boolean {
    const downloaded = this.installerPath
    if (!downloaded) throw new Error('Nothing downloaded to install')
    replaceAppImage(downloaded, this.file, (copy) => this.verifyUpdate(copy))
    if (options.isForceRunAfter) this.#options.restart(this.file)
    return true
  }
}

/**
 * Why the AppImage `file` can't be replaced by an update, or undefined when it can: its folder isn't writable (/opt,
 * say), or is shared (/tmp, sticky) and the file someone else's. Replacing it is a rename in that folder, which needs
 * only the folder: the file's own permissions don't matter.
 */
export function cantReplace(file: string): string | undefined {
  const folder = dirname(file)
  try {
    accessSync(folder, constants.W_OK | constants.X_OK)
  } catch {
    return `${folder} isn't writable`
  }
  try {
    const uid = process.getuid?.()
    const shared = statSync(folder)
    if (uid !== undefined && uid !== 0 && shared.mode & 0o1000 && shared.uid !== uid && statSync(file).uid !== uid) return `${file} belongs to someone else`
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return undefined
}

/**
 * Put the update `downloaded` in place of the AppImage `file`, under its name: copied beside it as `<file>.new` (the
 * download may be on another file system), made executable, checked (`verify`: throws to refuse it), then renamed
 * over it, which is atomic. The download goes once it's in place. A failure leaves `file` as it was, and says why
 * plainly.
 */
export function replaceAppImage(downloaded: string, file: string, verify: (copy: string) => void) {
  const next = `${file}.new`
  try {
    copyFileSync(downloaded, next)
    chmodSync(next, (statSync(file).mode & 0o777) | 0o755)
    verify(next)
    renameSync(next, file)
  } catch (error) {
    rmSync(next, { force: true })
    if (error instanceof UpdateRefused) throw error
    throw new Error(installFailure(error, file), { cause: error })
  }
  rmSync(downloaded, { force: true })
}

/** What went wrong replacing `file`, as the user reads it. */
function installFailure(error: unknown, file: string): string {
  const code = (error as NodeJS.ErrnoException).code
  const folder = dirname(file)
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return `Couldn't replace ${file}: ${folder} isn't writable. Move it somewhere you can write to, then try again.`
  if (code === 'ENOSPC' || code === 'EDQUOT') return `Couldn't replace ${file}: there's no space left in ${folder}.`
  if (code === 'ENOENT') return `Couldn't replace ${file}: it's gone, or the downloaded update is.`
  return `Couldn't replace ${file}: ${error instanceof Error ? error.message : String(error)}`
}

/**
 * Start `file` (the AppImage) with `args` once the process `pid` (this app) has exited, so it isn't taken for a second
 * launch. Electron's `app.relaunch` can't: its helper runs from the app's mount, unmounted as the app exits. A shell
 * waits instead, every value passed as an argument of its own, never in the script. It first closes what it inherited
 * beyond stdio: among it the old AppImage runtime's keepalive pipe, which would keep the old mount, and the replaced
 * file under it, for as long as the new app runs. Bash, which the AppImage's own AppRun needs anyway: sh (dash) can't
 * close a descriptor past 9.
 */
export function startWhenGone(file: string, args: readonly string[] = process.argv.slice(1), pid: number = process.pid) {
  const script = [
    CLOSE_INHERITED,
    'pid=$1 file=$2; shift 2',
    'while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done',
    'exec "$file" "$@"',
  ].join('\n')
  spawn('/bin/bash', ['-c', script, 'bash', String(pid), file, ...args], { detached: true, stdio: 'ignore' }).unref()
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

/**
 * The updater's events, as `Updates` takes them. A feed that isn't there (404) is no update: the newest release has
 * none for this architecture yet (its Linux packages go up after the Mac's), or at all.
 */
export function listen(updater: Pick<AppUpdater, 'on'>, updates: { checking(): void; available(): void; notAvailable(): void; downloaded(next: string): void; failed(error: unknown): void }) {
  updater.on('checking-for-update', () => updates.checking())
  updater.on('update-available', () => updates.available())
  updater.on('update-not-available', () => updates.notAvailable())
  updater.on('update-downloaded', (event) => updates.downloaded(event.version))
  updater.on('error', (error) => {
    if ((error as { code?: unknown }).code !== 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return updates.failed(error)
    console.warn(`Updating the app: the newest release has no Linux update for ${process.arch} yet (${error.message.split('\n')[0]})`)
    updates.notAvailable()
  })
}
