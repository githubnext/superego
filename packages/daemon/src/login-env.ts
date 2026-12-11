// The environment of the user's login, interactive shell: where people export their API keys (`~/.zshrc`), where
// mise, Homebrew and npm put their programs on the PATH, and where a company's package registries are set
// (NPM_CONFIG_REGISTRY). A daemon the app started from the Dock, one launchd or systemd runs (`daemon install`), or one
// reached over ssh, doesn't have it. The daemon reads it once (`loginEnvReader`), as it starts, and takes it in under
// its own (`withLoginEnv`, daemon.ts): everything it starts has it, agents' commands, processes, MCP servers and
// extensions' programs alike, however the daemon was started. Keys a provider looks for are taken from it too
// (agent-settings.ts), and extensions have it as read (`superego.loginEnv()`).
import { delimiter } from 'node:path'
import { userInfo } from 'node:os'
import { envName, type AppConfig } from '@superegotools/protocol'
import { askLoginShell } from './login-shell.ts'
import { isOwnVariable, withoutOwnVariables } from './own-env.ts'

/**
 * What reading the login shell's environment found: its variables (none, when there's no shell to ask), or why it
 * couldn't be read.
 */
export type LoginEnv = { env: Record<string, string> } | { error: string }

/** The variable set (to 1) while the login shell is read, so its startup files can skip what's slow or for people. */
export const resolvingMark = (app: AppConfig) => envName(app, 'RESOLVING_ENVIRONMENT')

/**
 * What `env` says in the user's login, interactive shell (`shell`, else `$SHELL`, else their passwd entry's): nothing
 * when there's no shell to ask, why not when it fails or doesn't answer within `timeout` ms (askLoginShell: detached
 * from any terminal, and stopped for good at the timeout). `mark`: a variable set to 1 for the shell meanwhile, as
 * editors do (VSCODE_RESOLVING_ENVIRONMENT), so a `~/.zshrc` can skip a prompt theme or a greeting; not in what's read.
 */
export function readLoginEnv({ shell, timeout = 5000, mark: marked }: { shell?: string; timeout?: number; mark?: string } = {}): Promise<LoginEnv> {
  let program = shell ?? process.env.SHELL
  if (!program) try { program = userInfo().shell ?? undefined } catch { /* no passwd entry: no shell to ask */ }
  if (!program) return Promise.resolve({ env: {} })
  // Not as Electron's Node, as the daemon runs (own-env.ts).
  const env = { ...withoutOwnVariables(process.env), ...(marked ? { [marked]: '1' } : {}) }
  // Between markers: an interactive shell's startup files may print what they like. NUL-separated: values span lines.
  // By its path: what the shell's PATH has is what's being read, so it can't be how `env` is found.
  const mark = '__superego_env__'
  return askLoginShell(program, `printf '${mark}'; /usr/bin/env -0; printf '${mark}'`, { timeout, env }).then(({ stdout, error }) => {
    const between = stdout.split(mark)[1]
    if (between === undefined) return { error: `Couldn't read your login shell's environment (${program}): ${error ?? 'it printed nothing'}` }
    const out: Record<string, string> = {}
    for (const line of between.split('\0')) {
      const at = line.indexOf('=')
      if (at > 0) out[line.slice(0, at)] = line.slice(at + 1)
    }
    if (marked) delete out[marked]
    return { env: out }
  })
}

/**
 * `read` (readLoginEnv), once for everyone who asks: what it found is kept. One that failed (the shell didn't answer,
 * on a busy machine) is said on the console, and read again by the next to ask.
 */
export function loginEnvReader(read: () => Promise<LoginEnv> = readLoginEnv): () => Promise<LoginEnv> {
  let reading: Promise<LoginEnv> | undefined
  return () => reading ??= read().catch((error: Error) => ({ error: `Couldn't read your login shell's environment: ${error.message}` })).then((found) => {
    if ('error' in found) {
      console.error(found.error)
      reading = undefined
    }
    return found
  })
}

/** What a shell's `env` has that's the shell's own, not the user's: where it was, how deep, what it ran last. */
const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

/**
 * The daemon's environment (`own`) over its login shell's (`login`): what the daemon was started with wins (its own
 * variables, a key given to `superego daemon`, the service's), and the shell's fills in the rest. The PATH is the
 * shell's, then what of the daemon's it hasn't: a service's or the Dock's bare `/usr/bin:/bin` mustn't put the
 * system's programs before Homebrew's and mise's. Left out of the shell's: the shell's own (PWD, SHLVL), the app's and
 * the daemon's own (own-env.ts), and the app's settings (`SUPEREGO_*`): the daemon runs as it was told, whatever a
 * `~/.zshrc` says.
 */
export function withLoginEnv(own: NodeJS.ProcessEnv, login: Record<string, string>, app: AppConfig): Record<string, string> {
  const prefix = envName(app, '')
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(login)) if (!SHELL_OWN.has(key) && !isOwnVariable(key) && !key.startsWith(prefix)) out[key] = value
  for (const [key, value] of Object.entries(own)) if (value !== undefined) out[key] = value
  const path = [...new Set([login.PATH, own.PATH].flatMap((list) => list?.split(delimiter) ?? []).filter(Boolean))].join(delimiter)
  if (path) out.PATH = path
  return out
}
