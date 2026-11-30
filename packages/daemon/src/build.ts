// Which build of the daemon's code something is, as a short hash of that code. The daemon records it when it starts; a
// client reads what is on disk now; when they differ, the running daemon is out of date and wants a restart. A bundled
// build has it written in as it's built (writeBuild), so reading it is one small file: the app looks every few seconds,
// and hashing the whole build each time (tens of megabytes, hundreds of files) held up everything else it did whenever
// the disk was busy.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Where a bundled build's hash is written in (see writeBuild). */
const BUILD_FILE = 'build.txt'

/**
 * The build of the daemon code in `dir`. Bundled (the app's `out/main`): as written in when it was built, or hashed (see
 * bundleBuild) where that's missing. From source (`packages/daemon/src`): a hash of the TypeScript of the packages the
 * daemon is made of.
 */
export function readBuild(dir: string): string {
  let written: string
  try {
    written = readFileSync(join(dir, BUILD_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return fromSource(dir) ? sourceBuild(dir) : unwritten(dir, bundleHash(readdirSync(dir), (name) => readFileSync(join(dir, name))))
  }
  return written.trim()
}

/**
 * A bundled build in `dir`, as written in (see writeBuild), read without holding up the caller: for the app's look every
 * few seconds. A bundle without it (a build cut short, an `out/` put together by hand) is hashed instead, once.
 */
export async function readBundledBuild(dir: string): Promise<string> {
  try {
    return (await readFile(join(dir, BUILD_FILE), 'utf8')).trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  let hashed = hashedBundles.get(dir)
  if (!hashed) {
    hashed = (async () => {
      const names = (await readdir(dir)).filter(bundled).sort()
      const files = new Map(await Promise.all(names.map(async (name) => [name, await readFile(join(dir, name))] as const)))
      return unwritten(dir, bundleHash(names, (name) => files.get(name)!))
    })()
    // A failure isn't kept: the next look tries again.
    hashed.catch(() => hashedBundles.delete(dir))
    hashedBundles.set(dir, hashed)
  }
  return await hashed
}
const hashedBundles = new Map<string, Promise<string>>()

/** A bundle's build hashed where it wasn't written in: said, as the bundle is incomplete (`writeBuild` didn't run). */
function unwritten(dir: string, build: string) {
  console.error(`build: ${join(dir, BUILD_FILE)} is missing, so the build was hashed instead (${build}). Build the app again to write it.`)
  return build
}

/**
 * Write the build of the bundle in `dir` into it, once it's built: a hash of its JavaScript, without the app's own
 * `main.js` (the window's main process, not the daemon).
 */
export function writeBuild(dir: string) {
  writeFileSync(join(dir, BUILD_FILE), `${bundleHash(readdirSync(dir), (name) => readFileSync(join(dir, name)))}\n`)
}

/** What of a bundle's files its build is: its JavaScript, but the app's own `main.js`. */
const bundled = (name: string) => name.endsWith('.js') && name !== 'main.js'
function bundleHash(names: string[], read: (name: string) => Buffer) {
  const hash = createHash('sha256')
  for (const name of names.filter(bundled).sort()) hash.update(name).update(read(name))
  return hash.digest('hex').slice(0, 12)
}

/** Whether `dir` is the daemon's source (`packages/daemon/src`, its sibling packages beside it), not a bundle. */
const fromSource = (dir: string) => existsSync(join(dir, '..', '..', 'protocol', 'src'))

/** The daemon's code from source, in `dir` (`packages/daemon/src`): its packages' TypeScript, hashed. */
function sourceBuild(dir: string) {
  const hash = createHash('sha256')
  for (const pkg of ['protocol', 'settings', 'daemon']) {
    const root = join(dir, '..', '..', pkg, 'src')
    for (const file of walk(root)) hash.update(file.slice(root.length)).update(readFileSync(file))
  }
  return hash.digest('hex').slice(0, 12)
}

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : name.endsWith('.ts') ? [path] : []
  })
}

/**
 * The git commit the code in `dir` was checked out at, and when it was made (ms): what tells one machine's Superego
 * from another's. A build has it written in (`commit.json`, see writeCommit), so a packaged app knows it too; from
 * source, it's the checkout's. Undefined outside a git checkout without one.
 */
export function readCommit(dir: string): { commit: string; committedAt: number } | undefined {
  try {
    const written = JSON.parse(readFileSync(join(dir, COMMIT_FILE), 'utf8')) as { commit?: unknown; committedAt?: unknown }
    if (typeof written.commit === 'string' && typeof written.committedAt === 'number') return { commit: written.commit, committedAt: written.committedAt }
  } catch {}
  try {
    const [commit, seconds] = execFileSync('git', ['-C', dir, 'log', '-1', '--format=%H %ct'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(' ')
    return commit && seconds ? { commit, committedAt: Number(seconds) * 1000 } : undefined
  } catch { return undefined }
}

const COMMIT_FILE = 'commit.json'

/** Write the commit of the checkout `source` is in next to a build's code in `dir`, for readCommit there. */
export function writeCommit(source: string, dir: string) {
  const commit = readCommit(source)
  if (commit) writeFileSync(join(dir, COMMIT_FILE), `${JSON.stringify(commit)}\n`)
}
