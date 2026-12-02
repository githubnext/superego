// How a thread's work stands in git, for its suggestions (`ThreadState`): its folder's branch, what isn't committed,
// and what its upstream hasn't. Asked of git quickly; a folder that isn't a repository has none of it.
import { execFile } from 'node:child_process'
import type { ThreadState } from './suggest.ts'

/** How long git may take: suggestions don't wait on a slow disk. */
const GIT_TIMEOUT = 3_000

/**
 * The state `git status --porcelain=v2 --branch` says: the branch (`(detached)` for none), the files changed and not
 * committed (untracked too), and the commits not pushed when the branch has an upstream.
 */
export function gitStateOf(porcelain: string): Pick<ThreadState, 'branch' | 'uncommitted' | 'unpushed'> {
  let branch = '(detached)'
  let uncommitted = 0
  let unpushed: number | undefined
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('# branch.head ')) branch = line.slice('# branch.head '.length)
    else if (line.startsWith('# branch.ab ')) unpushed = Number(/\+(\d+)/.exec(line)?.[1] ?? 0)
    else if (/^[12u?] /.test(line)) uncommitted++
  }
  return { branch, uncommitted, ...(unpushed !== undefined ? { unpushed } : {}) }
}

/** `cwd`'s git state, or none when it isn't in a repository (or git isn't there, or is too slow). */
export function gitState(cwd: string): Promise<Pick<ThreadState, 'branch' | 'uncommitted' | 'unpushed'> | undefined> {
  return new Promise((done) => execFile('git', ['-C', cwd, 'status', '--porcelain=v2', '--branch'], { timeout: GIT_TIMEOUT, maxBuffer: 4 * 1024 * 1024 }, (error, out, err) => {
    // Not a repository is the common reason, and then there's nothing to say; anything else is logged. Either way the
    // suggestions go without it.
    if (error && !/not a git repository/i.test(String(err))) console.error(`suggestions: git status in ${cwd}:`, error)
    done(error ? undefined : gitStateOf(String(out)))
  }))
}
