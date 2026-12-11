// Updating the app on Linux, as an AppImage: electron-updater's AppImage updater, told where the AppImage is without it
// being in the environment, replacing the file in place, and its events and calls as `Updates` takes them.
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { closeSync, existsSync, chmodSync, openSync, readSync, statSync } from 'node:fs'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type RequestOptions, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppAdapter } from 'electron-updater/out/AppAdapter'
import { CLOSE_INHERITED } from '@superegotools/daemon/client'
import { AppImageFileUpdater, appImageIO, cantReplace, listen, replaceAppImage, startWhenGone, withAppImage } from '../src/main/appimage-updates.ts'
import { Updates } from '../src/main/updates.ts'
import { generateUpdateKey, signFile } from '../src/update-signature.ts'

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
  chmodSync(root, 0o755)
  for (const dir of readdirSync(root, { withFileTypes: true })) if (dir.isDirectory()) chmodSync(join(root, dir.name), 0o755)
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

/** Superego's key, made for the tests, and an update's signature by it (or by another key). */
const key = generateUpdateKey()
const otherKey = generateUpdateKey()
const UPDATE_URL = 'https://example.com/releases/v0.0.2/Superego-linux-x64.AppImage'

/** The signature of `content` as an AppImage, by `secretKey`. */
function signatureOf(content: string, secretKey = key.secretKey) {
  const file = join(root, 'to-sign')
  writeFileSync(file, content)
  const signature = signFile(file, secretKey)
  rmSync(file)
  return signature
}

/** An updater of `file`, whose signature downloads get `signature` (404 when undefined). */
function updaterOf(file: string, signature: string | undefined, restart = vi.fn()) {
  const fetched: string[] = []
  const updater = new AppImageFileUpdater({
    file, restart, publicKey: key.publicKey,
    fetch: async (url) => {
      fetched.push(url)
      return signature === undefined ? { status: 404, ok: false, text: async () => '' } : { status: 200, ok: true, text: async () => signature }
    },
  }, adapter())
  updater.logger = null
  return { updater, fetched, restart }
}

/** The library's download of `content` as the update, as its AppImage task does: reading APPIMAGE as it starts. */
function download(updater: AppImageFileUpdater, content: string, seen?: { oldFile?: string }) {
  const url = new URL(UPDATE_URL)
  const info = { version: '0.0.2', files: [{ url: url.href, sha512: 'x' }], path: url.href, sha512: 'x', releaseDate: '' }
  return (updater as unknown as { executeDownload(options: unknown): Promise<unknown> }).executeDownload({
    fileExtension: 'AppImage',
    fileInfo: { url, info: info.files[0] },
    downloadUpdateOptions: { updateInfoAndProvider: { info, provider: {} }, requestHeaders: {}, cancellationToken: {} },
    task: async (to: string) => {
      if (seen) seen.oldFile = process.env.APPIMAGE
      await Promise.resolve()
      writeFileSync(to, content)
    },
  })
}

describe('AppImageFileUpdater', () => {
  it('downloads with the old file known, and installs a signed update over it in place, to start again from it', async () => {
    const file = join(root, 'Apps', 'Superego-0.0.1-linux-x64.AppImage')
    mkdirSync(join(root, 'Apps'))
    writeFileSync(file, 'old', { mode: 0o755 })
    const { updater, fetched, restart } = updaterOf(file, signatureOf('new'))
    expect(updater.isUpdaterActive()).toBe(true)
    const downloaded = vi.fn()
    updater.on('update-downloaded', downloaded)

    const seen: { oldFile?: string } = {}
    await download(updater, 'new', seen)
    expect(seen.oldFile).toBe(file)
    expect(process.env.APPIMAGE).toBeUndefined()
    // Its signature, from beside it.
    expect(fetched).toEqual([`${UPDATE_URL}.sig`])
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
    const { updater, restart } = updaterOf(file, signatureOf('new'))
    await download(updater, 'new')
    expect(updater.install(true, false)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(restart).not.toHaveBeenCalled()
  })

  it('says so when there is nothing to install, and stays', async () => {
    const file = join(root, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    const { updater, restart } = updaterOf(file, signatureOf('new'))
    const errors: Error[] = []
    updater.on('error', (error) => errors.push(error))
    expect(updater.install(true, true)).toBe(false)
    expect(errors.map((error) => error.message)).toEqual([expect.stringMatching(/No update filepath|Nothing downloaded/)])
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(restart).not.toHaveBeenCalled()
  })
})

describe('an update\'s signature', () => {
  /** A download that fails: nothing ready, nothing installed, the AppImage as it was. */
  async function refused(signature: string | undefined, content = 'new') {
    const file = join(root, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    const { updater, restart } = updaterOf(file, signature)
    const downloaded = vi.fn()
    updater.on('update-downloaded', downloaded)
    const failure = await download(updater, content).then(() => undefined, (error: Error) => error.message)
    expect(downloaded).not.toHaveBeenCalled()
    expect(updater.install(true, true)).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(restart).not.toHaveBeenCalled()
    return failure
  }

  it('missing, the download fails and nothing is installed', async () => {
    expect(await refused(undefined)).toBe(`The update isn't installed. It has no signature (${UPDATE_URL}.sig).`)
  })

  it('of another file, the download fails and nothing is installed', async () => {
    expect(await refused(signatureOf('something else'))).toBe('The update isn\'t installed. Its signature doesn\'t match: the file isn\'t the one Superego signed.')
  })

  it('by another key, the download fails and nothing is installed', async () => {
    expect(await refused(signatureOf('new', otherKey.secretKey))).toMatch(/^The update isn't installed\. It's signed by another key \([0-9A-F]{16}\), not Superego's/)
  })

  it('unreadable, the download fails and nothing is installed', async () => {
    expect(await refused('not a signature')).toBe('The update isn\'t installed. Its signature is unreadable.')
  })

  it('is checked again on the copy about to replace the AppImage: a download changed since is refused, the AppImage kept', async () => {
    const file = join(root, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    const { updater, restart } = updaterOf(file, signatureOf('new'))
    const errors: Error[] = []
    updater.on('error', (error) => errors.push(error))
    await download(updater, 'new')
    writeFileSync((updater as unknown as { installerPath: string }).installerPath, 'tampered')
    expect(updater.install(true, true)).toBe(false)
    expect(errors.map((error) => error.message)).toEqual(['The update isn\'t installed. Its signature doesn\'t match: the file isn\'t the one Superego signed.'])
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(readdirSync(root)).not.toContain('Superego-linux-x64.AppImage.new')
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
    startWhenGone(appImage, [], app.pid!)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(existsSync(started)).toBe(false)
    app.kill()
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 3000 })
  })

  it('starts it with the arguments the app had, each as it was, none run by the shell', async () => {
    const said = join(root, 'said')
    const folder = join(root, 'my "apps" $(touch pwned)')
    mkdirSync(folder)
    const appImage = join(folder, 'Superego.AppImage')
    writeFileSync(appImage, `#!/bin/sh\nfor arg in "$@"; do printf '%s\\n' "$arg"; done > '${said}'\n`)
    chmodSync(appImage, 0o755)
    const args = ['--ozone-platform=wayland', 'two words', '$(touch pwned)', '`touch pwned`', '"quoted"', '']
    startWhenGone(appImage, args, 999_999_999)
    await vi.waitFor(() => expect(existsSync(said)).toBe(true), { timeout: 3000 })
    await vi.waitFor(() => expect(readFileSync(said, 'utf8')).toBe(args.map((arg) => `${arg}\n`).join('')), { timeout: 3000 })
    expect(readdirSync(root).filter((name) => name.includes('pwned') && !name.includes('apps'))).toEqual([])
    expect(existsSync(join(process.cwd(), 'pwned'))).toBe(false)
  })

  it.skipIf(process.platform !== 'linux')('leaves behind what the app inherited, like the old AppImage runtime\'s keepalive pipe', () => {
    // A shell holding descriptors it didn't open, as Electron passes on the runtime's (3, and past 9), closing them.
    const fds = execFileSync('/bin/bash', ['-c', 'exec 3</dev/null 12</dev/null; exec /bin/bash -c "$0"', `${CLOSE_INHERITED}; ls /proc/$$/fd`], { encoding: 'utf8' })
    // stdio, and the one ls reads the folder by.
    expect(fds.trim().split('\n').map(Number).filter((fd) => fd > 2 && fd !== 3)).toEqual([])
    expect(execFileSync('/bin/bash', ['-c', 'exec 3</dev/null 12</dev/null; exec /bin/bash -c "$0"', 'ls /proc/$$/fd'], { encoding: 'utf8' }).split('\n')).toContain('12')
  })
})

describe('replaceAppImage', () => {
  it('renames a full copy over the AppImage: the old file is never missing or half-written, nothing left beside it', () => {
    const file = join(root, 'Superego-linux-x64.AppImage')
    const downloaded = join(root, 'cache-download')
    writeFileSync(file, 'old', { mode: 0o700 })
    writeFileSync(downloaded, 'new', { mode: 0o644 })
    const before = statSync(file).ino
    // A process that has the old file open (the running app's mount) goes on reading it whole.
    const open = openSync(file, 'r')
    replaceAppImage(downloaded, file, () => {})
    const buffer = Buffer.alloc(3)
    readSync(open, buffer, 0, 3, 0)
    closeSync(open)
    expect(buffer.toString()).toBe('old')
    expect(readFileSync(file, 'utf8')).toBe('new')
    // A new file renamed into place, not the old one truncated and written.
    expect(statSync(file).ino).not.toBe(before)
    expect(statSync(file).mode & 0o777).toBe(0o755)
    expect(readdirSync(root).sort()).toEqual(['Superego-linux-x64.AppImage', 'resources'])
  })

  it('leaves the AppImage as it was, and says why plainly, when it fails', () => {
    const file = join(root, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    expect(() => replaceAppImage(join(root, 'gone'), file, () => {})).toThrow(`Couldn't replace ${file}: it's gone, or the downloaded update is.`)
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(existsSync(`${file}.new`)).toBe(false)
  })
})

describe('a folder the AppImage can\'t be replaced in', () => {
  it('is found before anything downloads, and only the folder matters, not the file', () => {
    const folder = join(root, 'opt')
    mkdirSync(folder)
    const file = join(folder, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old', { mode: 0o555 })
    expect(cantReplace(file)).toBeUndefined()
    chmodSync(folder, 0o555)
    expect(cantReplace(file)).toBe(`${folder} isn't writable`)
  })

  it('fails an install with a plain message, the AppImage untouched', () => {
    const folder = join(root, 'opt')
    mkdirSync(folder)
    const file = join(folder, 'Superego-linux-x64.AppImage')
    writeFileSync(file, 'old')
    writeFileSync(join(root, 'downloaded'), 'new')
    chmodSync(folder, 0o555)
    expect(() => replaceAppImage(join(root, 'downloaded'), file, () => {})).toThrow(`Couldn't replace ${file}: ${folder} isn't writable. Move it somewhere you can write to, then try again.`)
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(readdirSync(folder)).toEqual(['Superego-linux-x64.AppImage'])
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

describe('a release without this architecture\'s feed', () => {
  let server: Server
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())))

  /** The real updater and provider checking a feed folder served here, over Node's http (Electron's net isn't here). */
  async function check(status: number) {
    server = createServer((_req, res) => { res.statusCode = status; res.end() })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    // electron-updater's own HttpExecutor (builder-util-runtime, its dependency), asking with Node's http.
    const { HttpExecutor } = createRequire(createRequire(import.meta.url).resolve('electron-updater'))('builder-util-runtime') as { HttpExecutor: abstract new () => object }
    class NodeExecutor extends HttpExecutor {
      createRequest(options: RequestOptions, callback: (response: IncomingMessage) => void) { return request(options, callback) }
    }
    const { updater } = updaterOf(join(root, 'Superego.AppImage'), undefined)
    Object.assign(updater, { httpExecutor: new NodeExecutor() })
    updater.setFeedURL({ provider: 'generic', url: `http://127.0.0.1:${port}/releases/latest/download/` })
    const updates = new Updates('0.0.1', appImageIO(updater, { online: () => true, prepare: async () => true, recover: vi.fn(), changed() {} }))
    listen(updater, updates)
    return updates.check(true)
  }

  it('is no update: the Linux packages go up after the Mac\'s, or there are none for it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await check(404)).toMatchObject({ phase: 'idle', checked: expect.any(Number) })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('has no Linux update'))
    warn.mockRestore()
  })

  it('but a feed that fails otherwise is a failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await check(500)).toMatchObject({ phase: 'error', failed: 'check' })
    error.mockRestore()
  })
})
