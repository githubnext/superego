// Starting a process so it needs nothing from the daemon: its own session and process group, its output to its log
// file (appended to by the process itself, not through a pipe), stdin /dev/null, inside a small `sh` wrapper that writes
// its exit status to `<dir>/exit` once it ends. So it runs on while no daemon does, and how it ended is known after.
import { openSync, closeSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { spawnGroup, type SpawnedGroup } from '@superego/daemon/sdk'

/** The user's shell. */
export function userShell(): string {
  let file = process.env.SHELL
  if (!file) try { file = userInfo().shell ?? undefined } catch { /* no passwd entry: sh */ }
  return file || '/bin/sh'
}

/** What an sh-like shell started interactive with no terminal says of it, as it starts: not the command's output. */
const NO_TERMINAL = ["*'no job control in this shell'*", `*"can't access tty; job control turned off"*`, "*'cannot set terminal process group'*"]

const quoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/**
 * Shell code that prints what the startup files said in `file` (a shell word), less the lines that aren't theirs:
 * blank ones (ksh's) and `NO_TERMINAL`. The one filter, for both where it's read: the command's shell, as the command
 * begins, and the wrapper, for a shell that ended before. Read in the shell itself, no grep the PATH may lack nor an
 * alias of it.
 */
const startupSaid = (file: string) => `while IFS= read -r superego_line || [ -n "$superego_line" ]; do case $superego_line in ''|${NO_TERMINAL.join('|')}) ;; *) printf '%s\\n' "$superego_line" ;; esac; done < ${file}; unset superego_line`

/**
 * The wrapper: ignores TERM, HUP and INT itself (caught with a no-op, so the command it runs gets them as usual: a
 * caught signal is reset in a child) so that, stopped, it outlives its command long enough to write how it ended; then
 * exits with the command's status. `$1` is the exit file; `$2`, when not empty, a file the shell starts with its stderr
 * in (the command reads it back into the log and puts stderr back: see `shellArgs`), unless there's no such shell to
 * run, which it then says; what's left there (the shell ended before the command began) goes to the log as it ends,
 * less the same lines (`startupSaid`).
 * The rest is the shell and its arguments.
 */
const WRAPPER = `exit_file=$1; startup=$2; shift 2; trap : TERM HUP INT; if [ -n "$startup" ] && [ -x "$1" ]; then "$@" 2>"$startup"; else "$@"; fi; code=$?; if [ -n "$startup" ]; then [ ! -s "$startup" ] || { ${startupSaid('"$startup"')}; }; rm -f "$startup"; fi; printf '%s\\n' "$code" > "$exit_file.tmp" && mv -f "$exit_file.tmp" "$exit_file"; exit "$code"`

/**
 * How to run `command` in `shell`: as a login and interactive shell, so the user's PATH and aliases are there as in
 * their terminal; with job control off, so what it starts in the background stays in its process group (and stops
 * with it); and ending on SIGTERM, which an interactive shell otherwise ignores (a loop would last till the SIGKILL),
 * without the "logout" an interactive bash says as it exits, stopped or by the command's own `exit`.
 *
 * An sh-like shell started interactive with no terminal complains as it starts ("no job control in this shell", "can't
 * access tty": bash and dash always, whatever its flags; a blank line from ksh). That isn't the command's output, so
 * the shell starts with its stderr in `startup` (`startup: true`), and the command first puts it back with its stdout,
 * the log, then copies what the startup files said there, less those lines: a broken PATH line in `.zshrc` still shows.
 */
export function shellArgs(shell: string, command: string, startup: string): { args: string[]; startup: boolean } {
  const name = shell.split('/').pop() ?? ''
  if (name === 'fish') return { args: ['-l', '-i', '-c', `status job-control none; ${command}`], startup: false }
  if (/^(ba|z|k|da|mk)?sh$/.test(name)) {
    const file = quoted(startup)
    // Then emptied: the wrapper says what's left as it ends, for a shell that ended before getting here.
    const said = `${startupSaid(file)}; : > ${file}`
    // `exit` quiet (an alias, on a line before the command's: one on the same line isn't expanded yet): bash says
    // "logout" as a login shell's `exit` ends it, as sh too where sh is bash, a function wouldn't do in its POSIX mode.
    return { args: ['-l', '-i', '-c', `exec 2>&1; ${said}; set +m; trap 'exit 143 2>/dev/null' TERM; alias exit='exit 2>/dev/null'\n${command}`], startup: true }
  }
  return { args: ['-l', '-i', '-c', command], startup: false }
}

/**
 * What a process inherits from the daemon, less what is only the daemon's own (Electron run as Node, the dev server),
 * with colour asked for (it has no terminal, so tools would otherwise leave it out), then its own.
 */
export function processEnv(own: Record<string, string>, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !/^ELECTRON_(RUN_AS_NODE|RENDERER_URL|NO_ATTACH_CONSOLE)$|^OSC7577_TOKEN$/.test(key)) out[key] = value
  }
  return { ...out, FORCE_COLOR: '1', CLICOLOR_FORCE: '1', TERM: out.TERM || 'xterm-256color', LANG: out.LANG || 'en_US.UTF-8', ...own }
}

/** Where it writes how it ended. */
export const exitFile = (dir: string) => join(dir, 'exit')

/**
 * Start `command` in `cwd`, its output appended to `log`, as a group that outlives the daemon. The exit file of a run
 * before is removed first, so the one there after is this run's.
 */
export async function startDetached({ dir, log, command, cwd, env, grace, shell = userShell() }: {
  dir: string; log: string; command: string; cwd: string; env: Record<string, string>; grace: number; shell?: string
}): Promise<SpawnedGroup> {
  await rm(exitFile(dir), { force: true })
  const out = openSync(log, 'a')
  const startup = join(dir, 'startup')
  const { args, startup: captured } = shellArgs(shell, command, startup)
  try {
    return spawnGroup('/bin/sh', ['-c', WRAPPER, 'superego-process', exitFile(dir), captured ? startup : '', shell, ...args], {
      cwd, env: processEnv(env), stdio: ['ignore', out, out], grace, outlive: true,
    })
  } finally {
    // The process has its own: this one is the daemon's, done with.
    closeSync(out)
  }
}
