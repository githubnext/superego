// git, as the daemon runs it: to find the repository a thread's folder is in.
import { execFile } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * What Superego's own git goes by: it never takes a lock it can do without (`status` holds the index to write down what
 * it found), so a thread's `git add` or commit doesn't fail on it. In every git started in the background
 * (`repo-lint.test.ts` checks), and never the daemon's own environment, which agents' shells have.
 * `diff` of a checkout's files takes it all the same: it needs an index of its own (the git extension's run.ts).
 *
 * git in `cwd`: its output, trimmed; its own message when it fails. `env`: more of its environment (how it reaches
 * another machine); `timeout`: ms before it's stopped.
 */
export function git(cwd: string, args: string[], { env, timeout }: { env?: Record<string, string>; timeout?: number } = {}): Promise<string> {
  return new Promise((done, fail) => execFile('git', ['-C', cwd, ...args], {
    maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...env }, ...(timeout ? { timeout } : {}),
  }, (error, out, err) => error ? fail(new Error(String(err).trim() || error.message)) : done(String(out).trim())))
}

export type Checkout = { top: string; root: string }

/**
 * Short-lived cache of `checkoutOf` by resolved directory: avoids re-walking or spawning `git` when starting threads,
 * resolving default profiles, or opening projects in the same folder in rapid succession.
 */
const CHECKOUT_TTL_MS = 2_000
const CHECKOUT_MAX = 512
const checkoutCache = new Map<string, { value: Checkout | undefined; at: number }>()

/** Clear the `checkoutOf` cache (for tests or after moving/creating repos in place). */
export function clearCheckoutCache() {
  checkoutCache.clear()
}

/**
 * Resolve a directory's git checkout directly from `.git` markers on disk, without spawning `git`.
 * Handles normal repos (`.git/` directory), worktrees (`.git` file with `gitdir:` + `commondir`),
 * and submodules (`.git` file with `gitdir:` inside `<super>/.git/modules/...`, where `root === top`).
 * Returns `undefined` when outside a work tree (including bare repos or inside a `.git` directory).
 */
async function checkoutOfFs(dir: string): Promise<Checkout | undefined> {
  const real = await realpath(dir).catch(() => undefined)
  if (!real) return undefined
  let current = real
  while (true) {
    // Inside a `.git` directory itself: `git rev-parse --show-toplevel` fails there.
    if (basename(current) === '.git') return undefined
    const dotGit = join(current, '.git')
    const info = await lstat(dotGit).catch(() => undefined)
    if (info?.isDirectory()) {
      return { top: current, root: current }
    }
    if (info?.isFile()) {
      const content = await readFile(dotGit, 'utf8').catch(() => '')
      const match = /^gitdir:\s*(.+)$/m.exec(content)
      if (!match) return undefined
      const gitDir = resolve(current, match[1]!.trim())
      const commonRel = (await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => '')).trim()
      const commonDir = commonRel ? resolve(gitDir, commonRel) : gitDir
      const root = basename(commonDir) === '.git' ? dirname(commonDir) : current
      return { top: current, root }
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/**
 * The checkout a folder is in (`top`, a worktree's own), and its project's folder (`root`): the main checkout, for a
 * worktree. None outside a repository.
 */
export async function checkoutOf(dir: string): Promise<Checkout | undefined> {
  const key = resolve(dir)
  const now = Date.now()
  const cached = checkoutCache.get(key)
  if (cached && now - cached.at < CHECKOUT_TTL_MS) return cached.value
  const value = await checkoutOfFs(key)
  if (checkoutCache.size >= CHECKOUT_MAX) checkoutCache.delete(checkoutCache.keys().next().value!)
  checkoutCache.set(key, { value, at: now })
  return value
}

/** The project a folder is in, by its folder: its repository's main checkout, else the folder itself. */
export const projectRootOf = async (dir: string) => (await checkoutOf(dir))?.root ?? dir
