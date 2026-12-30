// The user's login, interactive shell (`zsh -ilc …`), where their PATH, aliases and exported keys are set up: running a
// command in it as their terminal would (`loginShell`), and asking it something (`askLoginShell`).
//
// Asked, its startup files are theirs, so it's run so nothing in them can hold us up:
//
// - In a session of its own, without a terminal (spawnGroup: `setsid`; stdin /dev/null). An interactive shell started
//   with a controlling terminal takes it over for job control (tcsetpgrp), and whoever started it (the app, run from a
//   terminal) is stopped (SIGTTIN/SIGTTOU) the moment it touches it. Without one, a startup file that reads the
//   terminal gets an error, not a wait.
// - Within `timeout`: then its whole group gets SIGTERM, and SIGKILL after a short grace. An interactive shell ignores
//   SIGTERM; what its startup files started is in its group too.
import { userInfo } from 'node:os'
import { spawnGroup } from './process-group.ts'

/** The user's shell: `$SHELL`, else their passwd entry's; undefined when neither says. */
export function userShell(): string | undefined {
  if (process.env.SHELL) return process.env.SHELL
  try { return userInfo().shell || undefined } catch { return undefined /* no passwd entry */ }
}

/** What an sh-like shell started interactive with no terminal says of it, as it starts: not the command's output. */
const NO_TERMINAL = ["*'no job control in this shell'*", `*"can't access tty; job control turned off"*`, "*'cannot set terminal process group'*"]

/**
 * Shell code that says on stderr what the startup files said there (fd 8, from where it was last read), less the lines
 * that aren't theirs: blank ones (ksh's) and `NO_TERMINAL`. Read in the shell itself: no grep the PATH may lack, nor an
 * alias of it.
 */
const STARTUP_SAID = `while IFS= read -r superego_line || [ -n "$superego_line" ]; do case $superego_line in ''|${NO_TERMINAL.join('|')}) ;; *) printf '%s\\n' "$superego_line" ;; esac; done <&8 >&2; unset superego_line`

/**
 * What an sh-like shell is started by: a plain sh that keeps the shell's stderr in a file while its startup files run,
 * already unlinked (written by fd 2, read by fd 8), its real stderr on fd 9. The command puts that back and says what
 * was kept; what's left (a shell that ended before the command began, or couldn't start) is said here as it ends. TERM,
 * HUP and INT are caught with a no-op so it lasts to say it, and a caught signal is reset in a child: the shell gets them
 * as usual. Without a file to keep it in, nothing is kept: the shell's stderr goes where it's meant to, as it comes.
 */
const KEEP_STARTUP = `trap : TERM HUP INT; exec 9>&2; if superego_startup=$(mktemp); then exec 8<"$superego_startup" 2>"$superego_startup"; rm -f "$superego_startup"; else exec 8</dev/null; fi; "$@"; code=$?; exec 2>&9; ${STARTUP_SAID}; exit "$code"`

/**
 * (API ^5.108) How to run `command`, a shell command line, as the user's terminal would: in their shell (`shell`, else
 * `$SHELL`, else their passwd entry's, else sh), login and interactive, so their PATH, aliases and functions are there.
 * It starts nothing: give what it answers to `spawnGroup`, whose stop then reaches all of it.
 *
 *   const { file, args } = loginShell('pnpm build')
 *   const run = spawnGroup(file, args, { cwd, signal })
 *
 * In an sh-like shell (sh, bash, zsh, ksh, dash, mksh), job control is off, so what the command starts in the
 * background stays in its process group; SIGTERM ends it (exit code 143), which an interactive shell otherwise ignores;
 * and what the shell says of having no terminal, or as it logs out, is left out of stderr. What the user's startup files
 * print is still there, before the command's own. In fish, job control is off too. Any other shell is given the command
 * as it is. POSIX only.
 */
export function loginShell(command: string, { shell = userShell() ?? '/bin/sh' }: { shell?: string } = {}): { file: string; args: string[] } {
  const name = shell.split('/').pop() ?? ''
  const run = (code: string) => ['-l', '-i', '-c', code]
  if (name === 'fish') return { file: shell, args: run(`status job-control none; ${command}`) }
  if (!/^(ba|z|k|da|mk)?sh$/.test(name)) return { file: shell, args: run(command) }
  // `exit` quiet (an alias, on a line before the command's: one on the same line isn't expanded yet): bash says
  // "logout" as a login shell's `exit` ends it, as sh too where sh is bash, a function wouldn't do in its POSIX mode.
  const code = `exec 2>&9; ${STARTUP_SAID}; exec 8<&- 9>&-; set +m; trap 'exit 143 2>/dev/null' TERM; alias exit='exit 2>/dev/null'\n${command}`
  return { file: '/bin/sh', args: ['-c', KEEP_STARTUP, 'superego-login-shell', shell, ...run(code)] }
}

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
