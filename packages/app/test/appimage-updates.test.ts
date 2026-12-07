// Updating the app on Linux, as an AppImage: electron-updater's AppImage updater, told where the AppImage is without it
// being in the environment, replacing the file in place, and its events and calls as `Updates` takes them.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, chmodSync } from 'node:fs'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppAdapter } from 'electron-updater/out/AppAdapter'
import { AppImageFileUpdater, appImageIO, listen, startWhenGone, withAppImage } from '../src/main/appimage-updates.ts'
import { Updates } from '../src/main/updates.ts'

let root: string

/** Electron's app, as electron-updater asks it: version 0.0.1, its cache and config in `root`. */
function adapter(): AppAdapter {
  return {
    version: '0.0.1', name: 'Superego', isPackaged: true,
    appUpdateConfigPath: join(root, 'resources/app-update.yml'), userDataPath: join(root, 'data'), baseCachePath: join(root, 'cache'),
    whenReady: async () => {}, relaunch() {}, quit() {}, onQuit() {},
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'appimage-updates-'))
  mkdirSync(join(root, 'resources'))
  writeFileSync(join(root, 'resources/app-update.yml'), 'updaterCacheDirName: superego-updater\n')
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.APPIMAGE
})

describe('withAppImage', () => {
  it('sets APPIMAGE only while the call runs synchronously', async () => {
    let atStart: string | undefined
    let afterAwait: string | undefined
    const running = withAppImage('/home/me/Superego.AppImage', async () => {
      atStart = process.env.APPIMAGE
      await Promise.resolve()
      afterAwait = process.env.APPIMAGE
    })
    expect(process.env.APPIMAGE).toBeUndefined()
    await running
    expect(atStart).toBe('/home/me/Superego.AppImage')
    expect(afterAwait).toBeUndefined()
  })
})

describe('AppImageFileUpdater', () => {
  it('downloads with the old file known, and installs over it in place, to start again from it', async () => {
    const file = join(root, 'Apps', 'Superego-0.0.1-linux-x64.AppImage')
    mkdirSync(join(root, 'Apps'))
    writeFileSync(file, 'old', { mode: 0o755 })
    const restart = vi.fn()
    const updater = new AppImageFileUpdater(file, restart, adapter())
    updater.logger = null
    expect(updater.isUpdaterActive()).toBe(true)
    const downloaded = vi.fn()
    updater.on('update-downloaded', downloaded)

    // The library's download, which reads APPIMAGE as its task starts, for the old file to download the difference from.
    let oldFile: string | undefined
    const url = new URL('https://example.com/releases/v0.0.2/Superego-linux-x64.AppImage')
    const info = { version: '0.0.2', files: [{ url: url.href, sha512: 'x' }], path: url.href, sha512: 'x', releaseDate: '' }
    await (updater as unknown as { executeDownload(options: unknown): Promise<unknown> }).executeDownload({
      fileExtension: 'AppImage',
      fileInfo: { url, info: info.files[0] },
      downloadUpdateOptions: { updateInfoAndProvider: { info, provider: {} }, requestHeaders: {}, cancellationToken: {} },
      task: async (to: string) => {
        oldFile = process.env.APPIMAGE
        await Promise.resolve()
        writeFileSync(to, 'new')
      },
    })
    expect(oldFile).toBe(file)
    expect(process.env.APPIMAGE).toBeUndefined()
    expect(downloaded).toHaveBeenCalledWith(expect.objectContaining({ version: '0.0.2' }))

    // Restart (quitAndInstall's install, before it quits): the update goes where the AppImage is, under its name, with
    // a version in it or not, nothing beside it; and the app starts again from it.
    expect(updater.install(true, true)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(readdirSync(join(root, 'Apps'))).toEqual(['Superego-0.0.1-linux-x64.AppImage'])
    expect(restart).toHaveBeenCalledWith(file)
  })

  it('installs as the app quits, without starting it again', async () => {
    const file = join(root, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    const restart = vi.fn()
    const updater = new AppImageFileUpdater(file, restart, adapter())
    updater.logger = null
    Object.defineProperty(updater, 'installerPath', { get: () => join(root, 'downloaded') })
    Object.defineProperty(updater, 'downloadedUpdateHelper', { get: () => ({ downloadedFileInfo: {} }) })
    writeFileSync(join(root, 'downloaded'), 'new')
    expect(updater.install(true, false)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(restart).not.toHaveBeenCalled()
  })

  it('says so when there is nothing to install, and stays', async () => {
    const file = join(root, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    const restart = vi.fn()
    const updater = new AppImageFileUpdater(file, restart, adapter())
    updater.logger = null
    const errors: Error[] = []
    updater.on('error', (error) => errors.push(error))
    expect(updater.install(true, true)).toBe(false)
    expect(errors.map((error) => error.message)).toEqual([expect.stringMatching(/No update filepath|Nothing downloaded/)])
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(restart).not.toHaveBeenCalled()
  })
})

describe('startWhenGone', () => {
  it('starts the AppImage once the app has exited, not before', async () => {
    const started = join(root, 'started')
    const appImage = join(root, 'Superego.AppImage')
    writeFileSync(appImage, `#!/bin/sh\ntouch '${started}'\n`)
    chmodSync(appImage, 0o755)
    const app = spawn('sleep', ['30'])
    startWhenGone(appImage, app.pid!)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(existsSync(started)).toBe(false)
    app.kill()
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 3000 })
  })
})

describe('appImageIO', () => {
  /** The updater's part `Updates` uses, standing in. */
  function fake() {
    const emitter = new EventEmitter()
    return Object.assign(emitter, {
      checkForUpdates: vi.fn(async () => null),
      quitAndInstall: vi.fn(),
    })
  }

  it('checks, downloads and is ready, as the updater says, and restarts by it once the daemon is safe', async () => {
    const updater = fake()
    const prepare = vi.fn(async () => true)
    const updates = new Updates('0.0.1', appImageIO(updater as never, { online: () => true, prepare, recover: vi.fn(), changed() {} }))
    listen(updater as never, updates)
    const done = updates.check(true)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    updater.emit('checking-for-update')
    updater.emit('update-available', { version: '0.0.2' })
    expect(await done).toMatchObject({ phase: 'downloading' })
    updater.emit('update-downloaded', { version: '0.0.2' })
    expect(updates.state).toMatchObject({ phase: 'ready', next: '0.0.2' })
    await updates.install()
    expect(prepare).toHaveBeenCalledOnce()
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('finds nothing newer', async () => {
    const updater = fake()
    const updates = new Updates('0.0.2', appImageIO(updater as never, { online: () => true, prepare: async () => true, recover: vi.fn(), changed() {} }))
    listen(updater as never, updates)
    const done = updates.check()
    updater.emit('update-not-available', { version: '0.0.2' })
    expect(await done).toMatchObject({ phase: 'idle' })
  })

  it('says a failed check, and a failed install goes back to ready with the daemon linked again', async () => {
    const updater = fake()
    updater.checkForUpdates.mockImplementation(async () => { throw new Error('HttpError: 404') })
    const recover = vi.fn()
    const updates = new Updates('0.0.1', appImageIO(updater as never, { online: () => true, prepare: async () => true, recover, changed() {} }))
    listen(updater as never, updates)
    const done = updates.check(true)
    // electron-updater says it as an event too; the promise's failure is no unhandled rejection.
    updater.emit('error', new Error('HttpError: 404'))
    expect(await done).toMatchObject({ phase: 'error', error: 'HttpError: 404', failed: 'check' })

    updates.downloaded('0.0.2')
    updater.quitAndInstall.mockImplementation(() => updater.emit('error', new Error('EACCES: permission denied')))
    await updates.install()
    expect(recover).toHaveBeenCalledOnce()
    expect(updates.state).toMatchObject({ phase: 'ready', error: 'EACCES: permission denied', failed: 'install' })
  })
})
