// git, as the daemon runs it: to find the repository a thread's folder is in.
import { execFile } from 'node:child_process'
import { basename, dirname } from 'node:path'

/**
 * git in `cwd`: its output, trimmed; its own message when it fails. `env`: more of its environment (how it reaches
 * another machine); `timeout`: ms before it's stopped.
 */
export function git(cwd: string, args: string[], { env, timeout }: { env?: Record<string, string>; timeout?: number } = {}): Promise<string> {
  return new Promise((done, fail) => execFile('git', ['-C', cwd, ...args], {
    maxBuffer: 16 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}), ...(timeout ? { timeout } : {}),
  }, (error, out, err) => error ? fail(new Error(String(err).trim() || error.message)) : done(String(out).trim())))
}

/**
 * The checkout a folder is in (`top`, a worktree's own), and its project's folder (`root`): the main checkout, for a
 * worktree. None outside a repository.
 */
export async function checkoutOf(dir: string): Promise<{ top: string; root: string } | undefined> {
  const top = await git(dir, ['rev-parse', '--show-toplevel']).catch(() => undefined)
  if (!top) return undefined
  const common = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => '')
  return { top, root: basename(common) === '.git' ? dirname(common) : top }
}

/** The project a folder is in, by its folder: its repository's main checkout, else the folder itself. */
export const projectRootOf = async (dir: string) => (await checkoutOf(dir))?.root ?? dir
