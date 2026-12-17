// What the command line takes, as one table: `superego --help` prints all of it, and `superego <command> --help` (or
// `superego help <command>`) the entries of that command, with their options and examples. Both come from here, so
// they say the same.
// Commands an app adds (command.ts) have their entries here too, a group of their own each.
import type { AppConfig } from '@superegotools/protocol'
import type { CliCommand, HelpEntry as Entry, HelpOption as Option } from './command.ts'

/** Options that work on every command that talks to a machine. */
const GLOBAL: Option[] = [
  ['-m, --machine <name>', 'Work on another machine (default: this computer)'],
  ['    --json', 'Print JSON'],
  ['-h, --help', 'This help; after a command, that command\'s'],
]

/**
 * The table, in groups (a blank line apart in the full help), with the app's own commands' before the daemon's. `id`
 * is the command's name, `name` the app's.
 */
function groups(id: string, name: string, added: CliCommand[]): Entry[][] {
  const threadProfile: Option = ['-P, --profile <name>', "Start with this profile (default: the folder's default, the project's before yours)"]
  const worktree: Option = ['-w, --worktree', `In a git repository, work in a worktree of its own (~/.${id}/worktrees) instead of the checkout`]
  const prompt: Option = ['-p, --prompt <text>', 'Its first message']
  const extensionProfile: Option = ['-P, --profile <name>', "The profile (default: the one whose folder you're in, else the folder's default)"]
  const user: Option = ['    --user', `Yours (~/.${id}/profiles), not this project's`]
  return [
    [
      { use: '[dir] [-p prompt] [-P profile] [-w]', does: 'Start a thread in dir (default: here) and open it in the app', options: [prompt, threadProfile, worktree] },
      { use: 'open <thread>', does: 'Open a thread in the app' },
      { use: 'threads [--archived|--snoozed]', does: `List threads, or the archived or snoozed ones (also: ${id} ls)` },
      {
        use: 'snooze <thread> [--until <when>]', does: "Put a thread out of the list while it runs on: back by itself at <when>, or once it\nneeds you (a question, a failure, something new to read), you write to it, or unsnooze it",
        options: [['    --until <when>', 'A while (30m, 2h, 3d, 1w), a time (9:00, 2pm: the next one), tomorrow [9:00], or a date']],
        examples: [`${id} snooze <thread> --until tomorrow`, `${id} snooze <thread> --until 2h`, `${id} snooze <thread>`],
      },
      { use: 'unsnooze <thread>', does: 'Bring a snoozed thread back to the list now' },
      {
        use: 'unread [--count]', does: "Threads that finished, failed or need you, unseen, on every machine this\ncomputer reaches: the app icon's count. 0 while the daemon isn't running.\n--json: { count, threads: [{ machine, id, title, state }] }",
        options: [['    --count', 'Just how many']],
        examples: [`${id} unread --count`, `${id} unread --json | jq .count`],
      },
      {
        use: 'start [dir] [-p prompt] [-P profile] [-w]', does: 'Start a thread without opening the app; prints its id (also: new)', options: [prompt, threadProfile, worktree],
        examples: [`${id} start . -p "Summarise the open TODOs"`],
      },
      { use: 'send <thread> <text...>', does: 'Send a message to a thread', examples: [`${id} send <thread> "Now the tests" && ${id} read <thread> --wait`] },
      {
        use: 'read <thread> [--wait]', does: 'Where a thread stands, and its last answer;\n--wait: once it has stopped working (on a message just sent too)',
        options: [['    --wait', 'Wait while it works, then print its answer']],
        examples: [`id=$(${id} start . -p "Summarise the open TODOs")`, `${id} read "$id" --wait`],
      },
    ],
    [
      { use: 'profile', does: 'List the profiles a thread here could start with' },
      { use: 'profile new [name] [--user]', does: `Make a profile in this project's .superego/profiles (or yours, ~/.${id}/profiles)`, options: [user], examples: [`${id} profile new support`] },
      {
        use: 'profile types [name] [--user]', does: `Give this project's profiles (or one, or yours) types for an editor: a tsconfig.json,\nand node_modules linked to this computer's ~/.${id}/types`,
        options: [user],
      },
      {
        use: 'profile default [name] [--none] [--reset] [--user]', does: "Which profile new threads here start with; pick one for this project (or yours, with --user),\nnone for it, or --reset to unpick",
        options: [user], examples: [`${id} profile default lead --user`, `${id} profile default support`],
      },
      { use: 'profile allow [name]', does: "Let this project's profile run (again, after it changed)" },
      { use: 'profile allow-ui <name|dir> -m <machine>', does: "Let that machine's profile or installed extension's UI run in this computer's window, as it is now" },
      { use: 'profile revoke-ui <name|dir> -m <machine>', does: 'Stop it running here' },
      {
        use: 'profile install <source>', does: `Add a source of your own profiles: a git repo (cloned to ~/.${id}/sources) or a folder (read in place).\nIts profiles/<name>/profile.ts are yours, after ~/.${id}/profiles: they run unasked, so install only code you trust`,
        examples: [`${id} profile install git:github.com/mikker/superego-profiles`, `${id} profile install ~/dev/superego-profiles`, `${id} profile install git:github.com/acme/profiles@v1.2`],
      },
      { use: 'profile remove <source>', does: "Drop a profile source (a git one's clone too)" },
      { use: 'profile update [source]', does: 'Pull the git profile sources (git pull --ff-only), or the one named; pinned ones (@ref) stay' },
      { use: 'profile sources', does: 'List the profile sources, their state and their profiles' },
    ],
    [
      { use: 'project [list]', does: "List this machine's projects: icon, name, id, paths, remote" },
      {
        use: 'project add [dir] [--name <name>] [--icon <icon>]', does: "Make a project of a folder (default: here; in a repository, its main checkout).\nA repository whose root has a committed .superego/project.json is one already",
        options: [['    --name <name>', "Its name (default: its project file's, else the folder's)"], ['    --icon <icon>', "An emoji, an icon's name (rocket-launch) or an image file"]],
        examples: [`${id} project add ~/dev/acme --name Acme --icon 🚀`],
      },
      { use: 'project rename [project] <name>', does: 'Rename a project (default: the one you\'re in); a project is named by id, name or a folder in it' },
      { use: 'project icon [project] <icon> | --reset', does: "Give it an icon: an emoji, an icon's name, or an image file; --reset, back to its\nproject file's (or none)", examples: [`${id} project icon 🦊`, `${id} project icon ./logo.svg`] },
      {
        use: 'project path [add|rm] [project] <dir>', does: "List a project's paths on this machine, add a folder to it, or take one off.\nWith -m, on that machine: a project of this computer's joins it there",
        examples: [`${id} project path add ~/dev/acme -m workbox`],
      },
      { use: 'project unjoin [project]', does: "Undo a project joining another machine's by its remote: a project here before is its own\nagain, a checkout that joined is in no project" },
      { use: 'project rm [project]', does: 'Remove a project from this machine; its threads stay, outside any project' },
    ],
    [
      {
        use: 'extensions [--thread T]', does: "What each extension on this machine is, where it's from, how it stands and\nwhat it registered; with --thread, what that thread goes without, and why",
        options: [['    --thread <thread>', 'What that thread goes without, and why']],
      },
      {
        use: 'extension new <name> [--tool] [--ui] [--badge] [-P profile] [--user]',
        does: "Make an extension in this project's profile (or yours), in the shape of the job, with a test that\npasses as made: an agent tool (the default), a pane, a sidebar mark, or a tool and a pane",
        options: [
          ['    --tool', 'An agent tool, in a daemon half (the default)'],
          ['    --ui', 'A pane, UI half only (ui.tsx); with --tool, a pane of what the tool did'],
          ['    --badge', 'A mark in the sidebar from a fact: a daemon half that sets it, a UI half that draws it'],
          extensionProfile, user,
        ],
        examples: [`${id} extension new weather --user`, `${id} extension new board --ui --user`, `${id} extension new failed --badge`, `${id} extension new todos --tool --ui`],
      },
      {
        use: 'extension test [extension] [-P profile] [--user] [--timeout s]', does: "Check the profile's types and run its tests (superego/testing), or one\nextension's (its folder) or test file's. It's the type checker and runtime: no Node needed",
        options: [extensionProfile, user, ['    --timeout <seconds>', 'Stop a test file that runs longer, naming the test it was in (default: 60)']],
        examples: [`${id} extension test weather --user`, `cd ~/.${id}/profiles/default && ${id} extension test`],
      },
      {
        use: 'extension reload [-P profile] [--user]', does: "Load the profile's changes now, as its next turn would", options: [extensionProfile, user],
        examples: [`${id} extension reload --user`],
      },
    ],
    [
      { use: 'machines [--timeout s]', does: 'List machines and whether they answer', options: [['    --timeout <seconds>', 'How long each has to answer (default: 15)']] },
      { use: 'machines add <ssh-target> [--name N] [--command C]', does: 'Add a machine reached with ssh', options: [['    --name <name>', 'What to call it'], ['    --command <cmd>', `How to run ${id} there`]] },
      { use: "machines add --via '<cmd>' [--name N]", does: 'Add a machine reached by any command piping stdio to it' },
      { use: 'machines login <machine>', does: 'Log in with ssh in this terminal (a password, a code), so connections can ride it' },
      { use: 'machines rm|enable|disable|trust <machine>', does: 'Remove it, turn it on or off, or trust whoever answers there now' },
      {
        use: 'machines update <machine> [--now]', does: `Update ${name} there (its scripts/install-machine.sh) and restart its daemon;\n--now even while agents work there (they resume after)`,
      },
    ],
    [
      { use: 'settings', does: 'List settings and their values' },
      { use: 'settings set <key> <value> [--all]', does: 'Change a setting (value is JSON, or plain text)', options: [['    --all', 'On every enabled machine']], examples: [`${id} settings set agent.model anthropic/claude-sonnet-4-5`] },
      { use: 'settings reset <key> [--all]', does: 'Back to the default', options: [['    --all', 'On every enabled machine']] },
      { use: 'secrets', does: "List extensions' secrets (keys, tokens) and whether each is set: never their values" },
      {
        use: 'secrets set <key>', does: "Set one (prompted without echo, or read from stdin): kept in the OS keychain,\nelse encrypted in the data folder. Yours to do: a thread's shell is refused",
        examples: [`${id} secrets set email.token`, `pbpaste | ${id} secrets set email.token`],
      },
      { use: 'secrets clear <key>', does: 'Forget one (also one whose extension is gone)' },
      { use: 'layout', does: "Where the window's views go: layout.json (edit it; Edit layout… in ⌘K), with the\nviews there are and the places each fits" },
      {
        use: 'app profile [--seconds 10] [--window <id>]', does: `Profile the running app's windows: each renderer's CPU profile, what it showed, every\nprocess's CPU and a trace, in ~/.${id}/profiles; prints the hot spots`,
        options: [['    --seconds <n>', 'How long (default 10)'], ['    --window <id>', 'Only this window'], ['    --no-trace', 'Without the trace']],
        examples: [`${id} app profile --seconds 15`],
      },
      { use: 'providers', does: 'List providers and how they are signed in (Settings → Models & Providers), signed-in ones first' },
      { use: 'providers key <provider>', does: 'Sign in with an API key (prompted, or read from stdin); a provider that\nasks more (a region, an account) asks it here' },
      { use: 'providers sign-out <provider>', does: 'Remove a stored credential' },
      { use: 'providers retry [provider]', does: 'Retry the threads waiting for sign-in now (they retry by themselves when the credentials change)' },
      {
        use: 'providers add --name <name> --base-url <url> [--key -] [--model <id>...]',
        does: "Add an OpenAI-compatible provider (Ollama, LM Studio, vLLM, a proxy): its models\nare those it lists at <url>/models, unless given",
        options: [['    --key -', 'Its API key, read from stdin (or prompted)'], ['    --model <id>', 'A model it offers; again for each one']],
        examples: [`${id} providers add --name Ollama --base-url http://localhost:11434/v1`],
      },
      { use: 'providers remove <provider>', does: 'Remove a provider you added, and its key' },
      { use: 'models', does: 'List the models of the providers signed in, favourites (★) first' },
      { use: 'models favourite|unfavourite <provider/model>', does: 'Star a model, or unstar it: the model menus list favourites first' },
    ],
    [
      { use: 'web pair', does: 'Pair a browser or phone with this machine: a link, its QR code, and a code to type' },
      { use: 'web devices', does: 'The devices paired, and your own on the tailnet: approved, or waiting to be' },
      { use: 'web approve <device>', does: "Let in a device of yours on the tailnet that's waiting" },
      { use: 'web revoke|rename <device> [name]', does: 'Unpair a device, or rename it' },
    ],
    [
      { use: 'actions [--all]', does: 'List the actions a machine takes from the command line (--all: every action)' },
      {
        use: "do <action> [--<param> <value>...] [--params '<json>']", does: "Run an action; values are coerced to the action's schema",
        examples: [`${id} do thread.rename --thread <thread> --title "Release notes"`],
      },
      { use: 'actions log', does: 'Its newest dispatches, from anywhere' },
      { use: 'mcp', does: "Serve a machine's actions exposed to outside agents as MCP tools, over stdio" },
    ],
    ...added.map((command) => command.help),
    [
      { use: 'daemon [status|stop]', does: "Run this computer's daemon in the foreground, or check on it" },
      { use: 'daemon restart [--now]', does: 'Restart it onto the installed code; --now interrupts working agents' },
      { use: 'daemon install [--replace] [--now]', does: "Run it as a service (systemd user unit, launchd agent) that outlives logouts and reboots;\n--replace another install's service or daemon (--now even while agents work in it)" },
      { use: 'daemon uninstall', does: 'Remove the service, stopping its daemon' },
      { use: 'connect [--start]', does: "Bridge stdio to this computer's daemon (ssh runs this)" },
    ],
    [
      { use: '--skill [topic]', does: `How to use and extend ${name}, for agents: an overview and its topics` },
    ],
  ]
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

/** Other names commands go by, as the dispatch takes them. */
export const ALIASES: Record<string, string> = { ls: 'threads', new: 'start' }

/** The commands the table names, first words: what `superego <word>` runs rather than taking as a folder. */
export function commandNames(added: CliCommand[]): Set<string> {
  const names = new Set(groups('', '', added).flat().map((entry) => wordsOf(entry)[0]).filter((word): word is string => Boolean(word) && !word!.startsWith('-')))
  for (const alias of Object.keys(ALIASES)) names.add(alias)
  return names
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
  const words = given.map((word, i) => i === 0 ? ALIASES[word] ?? word : word)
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
