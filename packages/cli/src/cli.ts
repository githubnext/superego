// The command line of an app built on Superego (`superego` for Superego itself). With no command it starts a thread in the current
// directory and opens it in the app. Everything else (threads, machines, settings, sign-in, the daemon itself) works on
// this computer or, with `-m <machine>`, on any machine the app knows. `<id> connect` is what `ssh <host> <id> connect`
// runs on the far side. An app's bin calls `runCli(app, { appDir, bin })`.
import { parseArgs } from 'node:util'
import { RpcError, type AppConfig } from '@superegotools/protocol'
import { modelsCommand, providersCommand, secretsCommand, settingsCommand } from './commands/config.ts'
import { bridge, daemonCommand } from './commands/daemon.ts'
import { machinesCommand, updateHere } from './commands/machines.ts'
import { actionsCommand, appCommand, doCommand, layoutCommand, mcpCommand, parseDo, webCommand } from './commands/misc.ts'
import { extensionCommand, extensionsCommand, profileCommand } from './commands/profiles.ts'
import { projectCommand } from './commands/projects.ts'
import { openCommand, readCommand, sendCommand, snoozeCommand, startThread, threadsCommand, unreadCommand, unsnoozeCommand } from './commands/threads.ts'
import { createRuntime, type CliOptions, type CliRuntime } from './runtime.ts'
import { skill } from './skill.ts'
import { ALIASES, commandHelp, commandNames, help } from './usage.ts'

export { parseDo, type CliOptions }

const CORE_OPTIONS = {
  machine: { type: 'string', short: 'm' }, prompt: { type: 'string', short: 'p' }, json: { type: 'boolean' }, profile: { type: 'string', short: 'P' }, worktree: { type: 'boolean', short: 'w' },
  user: { type: 'boolean' }, archived: { type: 'boolean' }, snoozed: { type: 'boolean' }, until: { type: 'string' }, ui: { type: 'boolean' }, tool: { type: 'boolean' }, badge: { type: 'boolean' }, thread: { type: 'string' },
  all: { type: 'boolean' }, name: { type: 'string' }, command: { type: 'string' }, via: { type: 'string' }, none: { type: 'boolean' }, reset: { type: 'boolean' }, icon: { type: 'string' },
  start: { type: 'boolean' }, update: { type: 'boolean' }, now: { type: 'boolean' }, replace: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, skill: { type: 'boolean' },
  wait: { type: 'boolean' }, timeout: { type: 'string' }, count: { type: 'boolean' }, seconds: { type: 'string' }, window: { type: 'string' }, 'no-trace': { type: 'boolean' },
  'base-url': { type: 'string' }, key: { type: 'string' }, model: { type: 'string', multiple: true },
} as const

type ParsedValues = ReturnType<typeof parseArgs<{ options: typeof CORE_OPTIONS; allowPositionals: true }>>['values']
type CoreHandler = (rt: CliRuntime, rest: string[], values: ParsedValues) => Promise<void> | void

const CORE_COMMANDS: Record<string, CoreHandler> = {
  open: (rt, rest, values) => openCommand(rt, rest[0], values.machine),
  threads: (rt, _rest, values) => threadsCommand(rt, values.machine, { archived: Boolean(values.archived), snoozed: Boolean(values.snoozed) }),
  snooze: (rt, rest, values) => snoozeCommand(rt, rest[0], values.until, values.machine),
  unsnooze: (rt, rest, values) => unsnoozeCommand(rt, rest[0], values.machine),
  unread: (rt, _rest, values) => unreadCommand(rt, values.machine, Boolean(values.count)),
  start: (rt, rest, values) => startThread(rt, { dir: rest[0], machine: values.machine, prompt: values.prompt, profile: values.profile, worktree: values.worktree, open: false }),
  profile: (rt, rest, values) => profileCommand(rt, rest[0], rest.slice(1), values),
  project: (rt, rest, values) => projectCommand(rt, rest[0], rest.slice(1), values),
  extensions: (rt, _rest, values) => extensionsCommand(rt, values),
  extension: (rt, rest, values) => extensionCommand(rt, rest[0], rest.slice(1), values),
  read: (rt, rest, values) => readCommand(rt, rest[0], values),
  send: (rt, rest, values) => sendCommand(rt, rest, values.machine),
  machines: (rt, rest, values) => machinesCommand(rt, rest[0], rest.slice(1), values),
  settings: (rt, rest, values) => settingsCommand(rt, rest[0], rest.slice(1), values),
  secrets: (rt, rest, values) => secretsCommand(rt, rest[0], rest.slice(1), values.machine),
  providers: (rt, rest, values) => providersCommand(rt, rest[0], rest.slice(1), values.machine, values),
  models: (rt, rest, values) => modelsCommand(rt, rest[0], rest.slice(1), values.machine),
  daemon: (rt, rest, values) => daemonCommand(rt, rest[0], Boolean(values.now), Boolean(values.replace)),
  connect: (rt, _rest, values) => values.update ? updateHere(rt, Boolean(values.now)) : bridge(rt, Boolean(values.start)),
  actions: (rt, rest, values) => actionsCommand(rt, rest[0], values),
  web: (rt, rest, values) => webCommand(rt, rest[0], rest.slice(1), values),
  layout: (rt) => layoutCommand(rt),
  app: (rt, rest, values) => appCommand(rt, rest[0], values),
  mcp: (rt, _rest, values) => mcpCommand(rt, values.machine),
}

/** Position of `do` in `argv` when preceded only by global flags (`--json`, `-m <name>`), or -1. */
function findDoCommand(argv: string[]): number {
  const at = argv.indexOf('do', 2)
  if (at < 0) return -1
  const before = argv.slice(2, at)
  const valid = before.every((a, i) => a === '--json' || a === '-m' || a === '--machine' || before[i - 1] === '-m' || before[i - 1] === '--machine')
  return valid ? at : -1
}

async function main(rt: CliRuntime, commands: Set<string>) {
  const added = rt.options.commands ?? []
  // `do` takes the action's own --params, which parseArgs would refuse.
  const doAt = findDoCommand(process.argv)
  if (doAt >= 0) {
    if (process.argv.slice(doAt + 1).some((a) => a === '--help' || a === '-h')) return void process.stdout.write(commandHelp(rt.app, ['do'], added)!)
    return doCommand(rt, [...process.argv.slice(2, doAt), ...process.argv.slice(doAt + 1)])
  }
  // The arguments after the script's path, by name: run from an AppImage, Node runs the CLI from `-e` (appimage.ts),
  // where parseArgs would take them from one place earlier.
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: Object.assign({}, ...added.map((command) => command.options ?? {}), CORE_OPTIONS) as typeof CORE_OPTIONS,
  })
  rt.json = Boolean(values.json)
  const [first, ...rest] = positionals
  // `<command> --help` and `help <command>`: that command's usage; else all of it.
  if (values.help || first === 'help') {
    const words = first === 'help' ? rest : positionals
    return void process.stdout.write((words[0] && commands.has(words[0]) && commandHelp(rt.app, words, added)) || help(rt.app, added))
  }
  if (values.skill) return void process.stdout.write(skill(first))
  // No command, or a directory: start a thread there and open it.
  if (!first || !commands.has(first)) return startThread(rt, { dir: first, machine: values.machine, prompt: values.prompt, profile: values.profile, worktree: values.worktree, open: true })
  const handler = CORE_COMMANDS[ALIASES[first] ?? first]
  if (handler) return handler(rt, rest, values)
  const command = added.find((c) => c.name === first)
  if (command) return command.run(rt.contextFor(rt.resolveMachine(values.machine)), rest[0], rest.slice(1), values as Record<string, string | boolean | undefined>)
}

/** Run the command line for `config`, with `process.argv`. */
export function runCli(config: AppConfig, cliOptions: CliOptions) {
  const rt = createRuntime(config, cliOptions)
  const added = cliOptions.commands ?? []
  const core = commandNames([])
  for (const command of added) if (core.has(command.name) || command.name === 'help') throw new Error(`${command.name} is a command of ${config.id}'s own`)
  const commands = new Set([...commandNames(added), 'help'])
  main(rt, commands).catch((error: unknown) => {
    // A command used wrong: where its usage is.
    const misused = (error instanceof RpcError && error.kind === 'usage') || String((error as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS')
    const command = process.argv.slice(2).find((arg) => !arg.startsWith('-'))
    const see = misused ? `\nSee: ${config.id}${command && commands.has(command) && command !== 'help' ? ` ${command}` : ''} --help` : ''
    const hint = (error instanceof RpcError && error.hint ? `\n${error.hint}` : '') + see
    console.error(`${config.id}: ${error instanceof Error ? error.message : String(error)}${hint}`)
    process.exit(1)
  })
}
