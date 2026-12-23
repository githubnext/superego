// The command line of an app built on Superego (`superego` for Superego itself). With no command it starts a thread in the current
// directory and opens it in the app. Everything else (threads, machines, settings, sign-in, the daemon itself) works on
// this computer or, with `-m <machine>`, on any machine the app knows. `<id> connect` is what `ssh <host> <id> connect`
// runs on the far side. An app's bin calls `runCli(app, { appDir, bin })`.
import { parseArgs } from 'node:util'
import { RpcError, type AppConfig } from '@superegotools/protocol'
import { doCommand, parseDo } from './commands/misc.ts'
import { startThread } from './commands/threads.ts'
import { CORE_OPTIONS, coreCommands } from './core.ts'
import { createRuntime, type CliOptions, type CliRuntime } from './runtime.ts'
import { skill } from './skill.ts'
import { commandHelp, commandNames, help } from './usage.ts'

export { parseDo, type CliOptions }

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
  const core = coreCommands().get(first)
  if (core?.run) return core.run(rt, rest, values)
  const command = added.find((c) => c.name === first)
  if (command) return command.run(rt.contextFor(await rt.resolveMachine(values.machine)), rest[0], rest.slice(1), values as Record<string, string | boolean | undefined>)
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
