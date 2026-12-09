// The agent's shell, kept from hanging: its `bash` (pi-durable's, wrapped) stops a command after a timeout when none is
// given, saying so and how to run it longer; and notes a command that looks like a server or a watcher, which runs until
// stopped, for process_start instead. Its commands run with ssh and git kept from prompting (`quietSsh`): they fail.
//
// A command stopped (its timeout, or the user's stop) is stopped with all it started: the environment runs each as a
// process group of its own and kills the group (NodeExecutionEnv). What leaves the group on purpose (`setsid`, a daemon
// that detaches) isn't followed.
import { execFileSync } from 'node:child_process'
import { defineTool } from '@earendil-works/pi-durable'
import { createBashTool } from '@earendil-works/pi-durable/tools'
import { num, obj, opt, str } from '@superego/protocol'

/** How long a command given no timeout runs before it's stopped, in seconds. */
export const DEFAULT_TIMEOUT = 15 * 60

/** What pi-durable's `bash` throws when a command ran out its timeout. */
const TIMED_OUT = /^Command timed out/

const minutes = (seconds: number) => seconds % 60 === 0 ? `${seconds / 60} minute${seconds === 60 ? '' : 's'}` : `${seconds} second${seconds === 1 ? '' : 's'}`

/** What the agent is told of a command stopped at its timeout. */
export function timedOut(timeout: number, given: boolean) {
  return `Command timed out after ${minutes(timeout)}${given ? '' : ' (the default, as no timeout was given)'} and was stopped, with everything it started. If it's expected to take this long, run it again with a longer timeout; if it's a server or watcher, start it with process_start instead.`
}

/** What the agent is told of a command that looks like a server or a watcher (`serverLike`'s word). */
export function serverNote(what: string) {
  return `\`${what}\` looks like a server or watcher, which runs until stopped: start it with process_start instead (load the processes extension if you don't have it), and read its output there.`
}

/** Words that run the command after them: env assignments, `npx`, `pnpm exec`, `bundle exec`… (not `timeout`, which bounds it). */
const WRAPPER = /^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+|env\s+|exec\s+|nohup\s+|time\s+|sudo\s+|npx\s+(?:-y\s+|--yes\s+)?|bunx\s+|(?:pnpm|yarn)\s+(?:exec|dlx)\s+|bundle\s+exec\s+)/
/** A package manager's script run, with the options that pick where: `pnpm --filter app dev`, `npm run start`. */
const SCRIPT = /^(?:npm|pnpm|yarn|bun)(?:\s+(?:--filter|-F|-C|--prefix|--dir|--cwd)\s+\S+|\s+-r|\s+--recursive)*\s+(?:run\s+)?(dev|start|serve|watch)\b/
const SERVERS: RegExp[] = [
  /^(?:\S*\/)?vite(?=\s*$|\s+(?:dev|serve|preview)\b|\s+-)/,
  /^(?:\S*\/)?(?:next|astro|nuxt|nuxi|remix|wrangler|webpack|ng|eleventy|hugo|jekyll)\s+(?:dev|serve|server|start)\b/,
  /^(?:\S*\/)?rails\s+(?:s|server)\b/,
  /^bin\/dev\b/,
  /^(?:\S*\/)?(?:nodemon|puma)\b/,
  /^tail\b.*\s-\w*[fF]/,
  /^python[\d.]*\s+-m\s+http\.server\b/,
]

/**
 * The part of `command` that looks like a server or a watcher, run in the foreground, if one does: a `vite`, `rails s`,
 * `python -m http.server`, `pnpm dev`, anything with `--watch`… Each part of a pipeline or list is looked at, past the
 * words that run another (`npx`, `bundle exec`). One bounded by `timeout` doesn't count.
 */
export function serverLike(command: string): string | undefined {
  for (const raw of command.split(/&&|\|\||[;|&\n(){}]/)) {
    let part = raw.trim()
    for (let before = ''; before !== part;) [before, part] = [part, part.replace(WRAPPER, '')]
    if (!part || /^timeout\s/.test(part)) continue
    if (/(?:^|\s)--watch(?:\s|$|=(?!false|0))/.test(part)) return part
    if (SCRIPT.test(part)) return part
    if (SERVERS.some((re) => re.test(part))) return part
  }
  return undefined
}

const shell = createBashTool()

/** The agent's `bash`: pi-durable's, with a default timeout and a note on servers. */
export function agentBashTool(defaultTimeout = DEFAULT_TIMEOUT) {
  return defineTool({
    ...shell,
    description: `${shell.description.replace(/ Optionally provide a timeout in seconds\.$/, '')} Stopped after a timeout in seconds: ${minutes(defaultTimeout)} unless given. Never run a server or watcher here: start it with process_start.`,
    parameters: obj({
      command: str({ description: 'Bash command to execute' }),
      timeout: opt(num({ description: `Timeout in seconds (${minutes(defaultTimeout)} unless given)` })),
    }, { open: true }),
    async execute(args, api, context) {
      const given = args.timeout !== undefined
      const timeout = args.timeout ?? defaultTimeout
      const server = serverLike(args.command)
      if (server) api.diagnostic({ severity: 'warn', code: 'foreground_server', message: serverNote(server) })
      try {
        return await shell.execute({ ...args, timeout }, api, context)
      } catch (error) {
        if (error instanceof Error && TIMED_OUT.test(error.message) && !context.abortSignal?.aborted) throw new Error(timedOut(timeout, given))
        throw error
      }
    },
  })
}

let configured: boolean | undefined
/** Whether the user's git config has its own ssh command (`core.sshCommand`), which `GIT_SSH_COMMAND` would override. */
function sshCommandConfigured() {
  if (configured === undefined) {
    try {
      configured = execFileSync('git', ['config', '--global', '--get', 'core.sshCommand'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== ''
    } catch {
      configured = false // Unset (git exits 1), or no git.
    }
  }
  return configured
}

/** The ssh git runs for an agent: no prompts (a passphrase, a new host), and a host that doesn't answer fails soon. */
export const QUIET_GIT_SSH = 'ssh -o BatchMode=yes -o ConnectTimeout=10'

/**
 * What the agent's commands add to the environment so ssh and git fail rather than wait on a prompt nobody sees: no
 * askpass program, and git's ssh in batch mode. The user's own ssh command for git (`GIT_SSH_COMMAND`, `GIT_SSH` or
 * `core.sshCommand`) is left as it is.
 */
export function quietSsh(env: NodeJS.ProcessEnv = process.env, ownSshCommand = sshCommandConfigured): Record<string, string> {
  const own = Boolean(env.GIT_SSH_COMMAND || env.GIT_SSH) || ownSshCommand()
  return { SSH_ASKPASS: '', ...(own ? {} : { GIT_SSH_COMMAND: QUIET_GIT_SSH }) }
}
