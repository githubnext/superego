// Asking the user's login, interactive shell something (`zsh -ilc …`): where their PATH and exported keys are set up.
// Its startup files are theirs, so it's run so nothing in them can hold us up:
//
// - In a session of its own, without a terminal (spawnGroup: `setsid`; stdin /dev/null). An interactive shell started
//   with a controlling terminal takes it over for job control (tcsetpgrp), and whoever started it (the app, run from a
//   terminal) is stopped (SIGTTIN/SIGTTOU) the moment it touches it. Without one, a startup file that reads the
//   terminal gets an error, not a wait.
// - Within `timeout`: then its whole group gets SIGTERM, and SIGKILL after a short grace. An interactive shell ignores
//   SIGTERM; what its startup files started is in its group too.
import { spawnGroup } from './process-group.ts'

/** What the shell printed, and why it didn't finish well (it timed out, failed, or couldn't start), if it didn't. */
export type LoginShellAnswer = { stdout: string; error?: string }

/** The most of its output kept: an environment is a few kB, a startup file that loops could print without end. */
const MAX_OUTPUT = 8 * 1024 * 1024

/**
 * Run `command` in `shell` as a login, interactive shell (`-ilc`), detached from any terminal, and stopped (its whole
 * process group, unignorably) if it hasn't finished within `timeout` ms. Resolves, never rejects, once none of it is
 * left: at most `timeout` + `grace` ms (and a moment) after it started.
 */
export function askLoginShell(shell: string, command: string, { timeout = 5000, grace = 500, env }: { timeout?: number; grace?: number; env?: NodeJS.ProcessEnv } = {}): Promise<LoginShellAnswer> {
  const run = spawnGroup(shell, ['-ilc', command], { stdio: ['ignore', 'pipe', 'pipe'], grace, ...(env ? { env } : {}) })
  const out: Buffer[] = []
  const err: Buffer[] = []
  let size = 0
  let overflow = false
  const collect = (into: Buffer[]) => (chunk: Buffer) => {
    size += chunk.length
    if (size <= MAX_OUTPUT) into.push(chunk)
    else if (!overflow) {
      overflow = true
      void run.stop()
    }
  }
  run.child.stdout!.on('data', collect(out))
  run.child.stderr!.on('data', collect(err))
  // Output still in the pipes once the group's gone: read before it's taken as all there is. Something that left the
  // group (a daemon its startup files started, which setsid's) may hold them open still: not waited for.
  const drained = Promise.all([run.child.stdout!, run.child.stderr!].map((stream) => new Promise((resolve) => stream.once('close', resolve))))

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void run.stop()
  }, timeout)

  return run.exited.then(async ({ code, signal, error }) => {
    clearTimeout(timer)
    await Promise.race([drained, new Promise((resolve) => setTimeout(resolve, 100))])
    run.child.stdout!.destroy()
    run.child.stderr!.destroy()
    const stdout = Buffer.concat(out).toString()
    const why = error ? error.message
      : timedOut ? `it didn't answer within ${+(timeout / 1000).toFixed(1)}s`
      : overflow ? `it printed more than ${MAX_OUTPUT / 1024 / 1024} MB`
      : code !== 0 ? `it exited with ${code === null ? signal : `code ${code}`}${tail(Buffer.concat(err).toString())}`
      : undefined
    return why ? { stdout, error: why } : { stdout }
  })
}

/** The last line of what it said on stderr, after a colon: most often why it failed. */
const tail = (stderr: string) => {
  const last = stderr.trim().split('\n').at(-1)?.trim()
  return last ? `: ${last}` : ''
}
