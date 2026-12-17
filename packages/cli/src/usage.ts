// What the command line takes, printed from the commands' table (core.ts): `superego --help` prints all of it, and
// `superego <command> --help` (or `superego help <command>`) the entries of that command, with their options and
// examples. Both come from here, so they say the same.
// Commands an app adds (command.ts) have their entries here too, a group of their own each.
import type { AppConfig } from '@superegotools/protocol'
import type { CliCommand, HelpEntry as Entry, HelpOption as Option } from './command.ts'
import { coreCommands, coreGroups, type CoreCommand } from './core.ts'

/** Options that work on every command that talks to a machine. */
const GLOBAL: Option[] = [
  ['-m, --machine <name>', 'Work on another machine (default: this computer)'],
  ['    --json', 'Print JSON'],
  ['-h, --help', 'This help; after a command, that command\'s'],
]

/** The help, in groups (a blank line apart in the full help): the core's (core.ts), with the app's own commands' before the daemon's. */
function groups(id: string, name: string, added: CliCommand[]): Entry[][] {
  const { before, after } = coreGroups(id, name)
  const entries = (group: CoreCommand[]) => group.flatMap((command) => command.help)
  return [...before.map(entries), ...added.map((command) => command.help), ...after.map(entries)]
}

/** The words that name an entry's command: `extension test` of `extension test [extension] …`. `a|b` is either. */
const wordsOf = (entry: Entry) => {
  const words: string[] = []
  for (const token of entry.use.split(' ')) {
    if (/^[[<'-]/.test(token)) break
    words.push(token)
  }
  return words
}

/** The commands there are, by every name: what `superego <word>` runs rather than taking as a folder. */
export function commandNames(added: CliCommand[]): Set<string> {
  return new Set([...coreCommands().keys(), ...added.map((command) => command.name)])
}

const COLUMN = 40
/** An entry's lines: its use, then what it does in a column beside it (or under it, when its use is long). */
function lines(id: string, entry: Entry): string[] {
  const head = `  ${id} ${entry.use}`
  const [first = '', ...more] = entry.does.split('\n')
  const out = head.length + 1 < COLUMN ? [`${head.padEnd(COLUMN)}${first}`] : [head, `${' '.repeat(COLUMN)}${first}`]
  return [...out, ...more.map((line) => `${' '.repeat(COLUMN)}${line}`)]
}

const optionLines = (options: Option[]) => options.map(([flags, does]) => `  ${flags.padEnd(COLUMN - 2)}${does}`)

/** Every option once, the first said of each flag. */
const distinct = (options: Option[]) => [...new Map(options.map((o) => [o[0], o])).values()]

/** The whole command line. */
export function help(app: AppConfig, added: CliCommand[]): string {
  const all = groups(app.id, app.name, added)
  const body = all.map((group) => {
    const shared = distinct(group.flatMap((entry) => entry.options ?? []))
    return [...group.flatMap((entry) => lines(app.id, entry)), ...(shared.length ? optionLines(shared) : [])].join('\n')
  })
  return `${app.id}: ${app.name}\n\nUsage:\n${body.join('\n\n')}\n\nOptions:\n${optionLines(GLOBAL).join('\n')}\n\nOne command's: ${app.id} <command> --help\n`
}

/**
 * The help of the command `words` name (`['extension', 'test']`; arguments after them are left off), or undefined for
 * no command (a folder to start a thread in).
 */
export function commandHelp(app: AppConfig, given: string[], added: CliCommand[]): string | undefined {
  const entries = groups(app.id, app.name, added).flat()
  const words = given.map((word, i) => i === 0 ? coreCommands().get(word)?.name ?? word : word)
  const matches = (entry: Entry, count: number) => {
    const own = wordsOf(entry)
    return own.length >= count && words.slice(0, count).every((word, i) => own[i]!.split('|').includes(word))
  }
  for (let count = words.length; count > 0; count--) {
    // The entries of exactly these words when there are some (`extension test`), else every one under them (`profile`).
    const found = entries.filter((entry) => matches(entry, count))
    if (!found.length) continue
    const exact = found.filter((entry) => wordsOf(entry).length === count)
    const shown = count > 1 && exact.length ? exact : found
    const options = distinct(shown.flatMap((entry) => entry.options ?? []))
    const examples = shown.flatMap((entry) => entry.examples ?? [])
    return [
      `Usage:\n${shown.flatMap((entry) => lines(app.id, entry)).join('\n')}`,
      `Options:\n${optionLines([...options, ...GLOBAL]).join('\n')}`,
      ...(examples.length ? [`Examples:\n${examples.map((line) => `  ${line}`).join('\n')}`] : []),
    ].join('\n\n') + '\n'
  }
  return undefined
}
