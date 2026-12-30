// The core's commands, as one table: each one's name (and other names), its help and what runs it, so `superego --help`
// (usage.ts prints it) and what `superego <word>` runs can't drift apart. Commands an app adds (command.ts) are its own.
import type { parseArgs } from 'node:util'
import type { HelpEntry as Entry, HelpOption as Option } from './command.ts'
import { modelsCommand, providersCommand, secretsCommand, settingsCommand } from './commands/config.ts'
import { bridge, daemonCommand } from './commands/daemon.ts'
import { machinesCommand, updateHere } from './commands/machines.ts'
import { actionsCommand, appCommand, askHomeCommand, layoutCommand, mcpCommand, webCommand } from './commands/misc.ts'
import { extensionCommand, extensionsCommand, profileCommand } from './commands/profiles.ts'
import { projectCommand } from './commands/projects.ts'
import { getCommand } from './commands/reads.ts'
import { openCommand, readCommand, sendCommand, snoozeCommand, startThread, threadsCommand, unreadCommand, unsnoozeCommand } from './commands/threads.ts'
import type { CliRuntime } from './runtime.ts'

export const CORE_OPTIONS = {
  machine: { type: 'string', short: 'm' }, prompt: { type: 'string', short: 'p' }, json: { type: 'boolean' }, profile: { type: 'string', short: 'P' }, worktree: { type: 'boolean', short: 'w' },
  user: { type: 'boolean' }, archived: { type: 'boolean' }, snoozed: { type: 'boolean' }, until: { type: 'string' }, ui: { type: 'boolean' }, tool: { type: 'boolean' }, badge: { type: 'boolean' }, thread: { type: 'string' }, folder: { type: 'string' }, scope: { type: 'string' },
  all: { type: 'boolean' }, name: { type: 'string' }, command: { type: 'string' }, via: { type: 'string' }, none: { type: 'boolean' }, reset: { type: 'boolean' }, icon: { type: 'string' },
  start: { type: 'boolean' }, update: { type: 'boolean' }, now: { type: 'boolean' }, replace: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, skill: { type: 'boolean' },
  wait: { type: 'boolean' }, timeout: { type: 'string' }, count: { type: 'boolean' }, seconds: { type: 'string' }, window: { type: 'string' }, 'no-trace': { type: 'boolean' },
  'base-url': { type: 'string' }, key: { type: 'string' }, model: { type: 'string', multiple: true },
} as const

export type ParsedValues = ReturnType<typeof parseArgs<{ options: typeof CORE_OPTIONS; allowPositionals: true }>>['values']

/**
 * A command of the core's: `superego <name> …` (or one of its `aliases`), its help (each entry's `use` starting with
 * the name) and what runs it, given the words after the name. Without a name, help alone: no command (a folder to start
 * a thread in), a flag (`--skill`), or more of a command named before it, listed where it reads best.
 */
export type CoreCommand = {
  name?: string
  aliases?: string[]
  help: Entry[]
  run?: (rt: CliRuntime, rest: string[], values: ParsedValues) => Promise<void> | void
}

/** The table, in groups (a blank line apart in the full help). `id` is the command's name, `name` the app's. */
export function coreGroups(id: string, name: string): { before: CoreCommand[][]; after: CoreCommand[][] } {
  const threadProfile: Option = ['-P, --profile <name>', "Start with this profile (default: the folder's default, the project's before yours)"]
  const worktree: Option = ['-w, --worktree', `In a git repository, work in a worktree of its own (~/.${id}/worktrees) instead of the checkout`]
  const prompt: Option = ['-p, --prompt <text>', 'Its first message']
  const extensionProfile: Option = ['-P, --profile <name>', "The profile (default: the one whose folder you're in, else the folder's default)"]
  const user: Option = ['    --user', `Yours (~/.${id}/profiles), not this project's`]
  const before: CoreCommand[][] = [
    [
      // No command: `superego [dir]` starts a thread there and opens it (cli.ts).
      { help: [{ use: '[dir] [-p prompt] [-P profile] [-w]', does: 'Start a thread in dir (default: here) and open it in the app', options: [prompt, threadProfile, worktree] }] },
      { name: 'open', help: [{ use: 'open <thread>', does: 'Open a thread in the app' }], run: (rt, rest, values) => openCommand(rt, rest[0], values.machine) },
      {
        name: 'threads', aliases: ['ls'],
        help: [{ use: 'threads [--archived|--snoozed]', does: `List threads, or the archived or snoozed ones (also: ${id} ls)` }],
        run: (rt, _rest, values) => threadsCommand(rt, values.machine, { archived: Boolean(values.archived), snoozed: Boolean(values.snoozed) }),
      },
      {
        name: 'snooze',
        help: [{
          use: 'snooze <thread> [--until <when>]', does: "Put a thread out of the list while it runs on: back by itself at <when>, or once it\nneeds you (a question, a failure, something new to read), you write to it, or unsnooze it",
          options: [['    --until <when>', 'A while (30m, 2h, 3d, 1w), a time (9:00, 2pm: the next one), tomorrow [9:00], or a date']],
          examples: [`${id} snooze <thread> --until tomorrow`, `${id} snooze <thread> --until 2h`, `${id} snooze <thread>`],
        }],
        run: (rt, rest, values) => snoozeCommand(rt, rest[0], values.until, values.machine),
      },
      { name: 'unsnooze', help: [{ use: 'unsnooze <thread>', does: 'Bring a snoozed thread back to the list now' }], run: (rt, rest, values) => unsnoozeCommand(rt, rest[0], values.machine) },
      {
        name: 'unread',
        help: [{
          use: 'unread [--count]', does: "Threads that finished, failed or need you, unseen, on every machine this\ncomputer reaches: the app icon's count. 0 while the daemon isn't running.\n--json: { count, threads: [{ machine, id, title, state }] }",
          options: [['    --count', 'Just how many']],
          examples: [`${id} unread --count`, `${id} unread --json | jq .count`],
        }],
        run: (rt, _rest, values) => unreadCommand(rt, values.machine, Boolean(values.count)),
      },
      {
        name: 'start', aliases: ['new'],
        help: [{
          use: 'start [dir] [-p prompt] [-P profile] [-w]', does: 'Start a thread without opening the app; prints its id (also: new)', options: [prompt, threadProfile, worktree],
          examples: [`${id} start . -p "Summarise the open TODOs"`],
        }],
        run: (rt, rest, values) => startThread(rt, { dir: rest[0], machine: values.machine, prompt: values.prompt, profile: values.profile, worktree: values.worktree, open: false }),
      },
      {
        name: 'send',
        help: [{ use: 'send <thread> <text...>', does: 'Send a message to a thread', examples: [`${id} send <thread> "Now the tests" && ${id} read <thread> --wait`] }],
        run: (rt, rest, values) => sendCommand(rt, rest, values.machine),
      },
      {
        name: 'read',
        help: [{
          use: 'read <thread> [--wait]', does: 'Where a thread stands, and its last answer;\n--wait: once it has stopped working (on a message just sent too)',
          options: [['    --wait', 'Wait while it works, then print its answer']],
          examples: [`id=$(${id} start . -p "Summarise the open TODOs")`, `${id} read "$id" --wait`],
        }],
        run: (rt, rest, values) => readCommand(rt, rest[0], values),
      },
    ],
    [
      {
        name: 'profile',
        help: [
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
        run: (rt, rest, values) => profileCommand(rt, rest[0], rest.slice(1), values),
      },
    ],
    [
      {
        name: 'project',
        help: [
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
        run: (rt, rest, values) => projectCommand(rt, rest[0], rest.slice(1), values),
      },
    ],
    [
      {
        name: 'extensions',
        help: [{
          use: 'extensions [--thread T]', does: "What each extension on this machine is, where it's from, how it stands and\nwhat it registered; with --thread, what that thread goes without, and why",
          options: [['    --thread <thread>', 'What that thread goes without, and why']],
        }],
        run: (rt, _rest, values) => extensionsCommand(rt, values),
      },
      {
        name: 'extension',
        help: [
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
        run: (rt, rest, values) => extensionCommand(rt, rest[0], rest.slice(1), values),
      },
    ],
    [
      {
        name: 'machines',
        help: [
          { use: 'machines [--timeout s]', does: 'List machines and whether they answer', options: [['    --timeout <seconds>', 'How long each has to answer (default: 15)']] },
          { use: 'machines add <ssh-target> [--name N] [--command C]', does: 'Add a machine reached with ssh', options: [['    --name <name>', 'What to call it'], ['    --command <cmd>', `How to run ${id} there`]] },
          { use: "machines add --via '<cmd>' [--name N]", does: 'Add a machine reached by any command piping stdio to it' },
          { use: 'machines wake <machine>', does: 'Wake a machine an extension made (a cloud VM) that sleeps' },
          { use: 'machines login <machine>', does: 'Log in with ssh in this terminal (a password, a code), so connections can ride it' },
          { use: 'machines rm|enable|disable|trust <machine>', does: 'Remove it, turn it on or off, or trust whoever answers there now' },
          {
            use: 'machines update <machine> [--now]', does: `Update ${name} there (its scripts/install-machine.sh) and restart its daemon;\n--now even while agents work there (they resume after)`,
          },
        ],
        run: (rt, rest, values) => machinesCommand(rt, rest[0], rest.slice(1), values),
      },
    ],
    [
      {
        name: 'settings',
        help: [
          { use: 'settings', does: 'List settings and their values' },
          { use: 'settings set <key> <value> [--all]', does: 'Change a setting (value is JSON, or plain text)', options: [['    --all', 'On every enabled machine']], examples: [`${id} settings set agent.model anthropic/claude-sonnet-4-5`] },
          { use: 'settings reset <key> [--all]', does: 'Back to the default', options: [['    --all', 'On every enabled machine']] },
        ],
        run: (rt, rest, values) => settingsCommand(rt, rest[0], rest.slice(1), values),
      },
      {
        name: 'secrets',
        help: [
          { use: 'secrets', does: "List extensions' secrets (keys, tokens) and whether each is set: never their values" },
          {
            use: 'secrets set <key>', does: "Set one (prompted without echo, or read from stdin): kept in the OS keychain,\nelse encrypted in the data folder. Yours to do: a thread's shell is refused",
            examples: [`${id} secrets set email.token`, `pbpaste | ${id} secrets set email.token`],
          },
          { use: 'secrets clear <key>', does: 'Forget one (also one whose extension is gone)' },
        ],
        run: (rt, rest, values) => secretsCommand(rt, rest[0], rest.slice(1), values.machine),
      },
      {
        name: 'layout',
        help: [{ use: 'layout', does: "Where the window's views go: layout.json (edit it; Edit layout… in ⌘K), with the\nviews there are and the places each fits" }],
        run: (rt) => layoutCommand(rt),
      },
      {
        name: 'app',
        help: [{
          use: 'app profile [--seconds 10] [--window <id>]', does: `Profile the running app's windows: each renderer's CPU profile, what it showed, every\nprocess's CPU and a trace, in ~/.${id}/profiles; prints the hot spots`,
          options: [['    --seconds <n>', 'How long (default 10)'], ['    --window <id>', 'Only this window'], ['    --no-trace', 'Without the trace']],
          examples: [`${id} app profile --seconds 15`],
        }],
        run: (rt, rest, values) => appCommand(rt, rest[0], values),
      },
      {
        name: 'providers',
        help: [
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
        ],
        run: (rt, rest, values) => providersCommand(rt, rest[0], rest.slice(1), values.machine, values),
      },
      {
        name: 'models',
        help: [
          { use: 'models', does: 'List the models of the providers signed in, favourites (★) first' },
          { use: 'models favourite|unfavourite <provider/model>', does: 'Star a model, or unstar it: the model menus list favourites first' },
        ],
        run: (rt, rest, values) => modelsCommand(rt, rest[0], rest.slice(1), values.machine),
      },
    ],
    [
      {
        name: 'web',
        help: [
          { use: 'web pair', does: 'Pair a browser or phone with this machine: a link, its QR code, and a code to type' },
          { use: 'web devices', does: 'The devices paired, and your own on the tailnet: approved, or waiting to be' },
          { use: 'web approve <device>', does: "Let in a device of yours on the tailnet that's waiting" },
          { use: 'web revoke|rename <device> [name]', does: 'Unpair a device, or rename it' },
        ],
        run: (rt, rest, values) => webCommand(rt, rest[0], rest.slice(1), values),
      },
    ],
    [
      {
        name: 'actions',
        help: [{ use: 'actions [--all]', does: 'List the actions a machine takes from the command line (--all: every action)' }],
        run: (rt, rest, values) => actionsCommand(rt, rest[0], values),
      },
      // `do` and `call` run before the options are parsed (cli.ts): each takes the action's or method's own.
      {
        name: 'do',
        help: [{
          use: "do <action> [--<param> <value>...] [--params '<json>']", does: "Run an action; values are coerced to the action's schema",
          examples: [`${id} do thread.rename --thread <thread> --title "Release notes"`],
        }],
      },
      { help: [{ use: 'actions log', does: 'Its newest dispatches, from anywhere' }] },
      {
        name: 'get',
        help: [{
          use: 'get <value> [--thread <id>]', does: "Print an extension's live value as it is now",
          options: [
            ['    --thread <id>', "A thread's, of a value kept by thread"],
            ['    --folder <dir>', "A folder's, of one kept by folder"],
            ['    --scope <scope>', 'Any other scope (a project\'s id); without one, every scope\'s'],
          ],
          examples: [`${id} get processes.list --thread <thread>`],
        }],
        run: (rt, rest, values) => getCommand(rt, rest, values),
      },
      {
        name: 'call',
        help: [{
          use: "call <method> [--<param> <value>...] [--params '<json>']", does: `Read with an extension's method, and print its answer.\nWhat extensions offer to get and call: ${id} extensions`,
          examples: [`${id} call worktrees.status --thread <thread>`],
        }],
      },
      {
        name: 'ask-home',
        help: [{
          use: "ask-home <question> ['<json>'|-]", does: 'On a machine an extension made (a cloud VM), ask the computer it belongs to something\nits extension answers there; - reads what goes with it from stdin. Prints the answer as JSON',
        }],
        run: (rt, rest, values) => askHomeCommand(rt, rest, values.machine),
      },
      { name: 'mcp', help: [{ use: 'mcp', does: "Serve a machine's actions exposed to outside agents as MCP tools, over stdio" }], run: (rt, _rest, values) => mcpCommand(rt, values.machine) },
    ],
  ]
  // An app's own commands go between these and the rest.
  const after: CoreCommand[][] = [
    [
      {
        name: 'daemon',
        help: [
          { use: 'daemon [status|stop]', does: "Run this computer's daemon in the foreground, or check on it" },
          { use: 'daemon restart [--now]', does: 'Restart it onto the installed code; --now interrupts working agents' },
          { use: 'daemon install [--replace] [--now]', does: "Run it as a service (systemd user unit, launchd agent) that outlives logouts and reboots;\n--replace another install's service or daemon (--now even while agents work in it)" },
          { use: 'daemon uninstall', does: 'Remove the service, stopping its daemon' },
        ],
        run: (rt, rest, values) => daemonCommand(rt, rest[0], Boolean(values.now), Boolean(values.replace)),
      },
      {
        name: 'connect',
        help: [{ use: 'connect [--start]', does: "Bridge stdio to this computer's daemon (ssh runs this)" }],
        run: (rt, _rest, values) => values.update ? updateHere(rt, Boolean(values.now)) : bridge(rt, Boolean(values.start)),
      },
    ],
    [
      { help: [{ use: '--skill [topic]', does: `How to use and extend ${name}, for agents: an overview and its topics` }] },
    ],
  ]
  return { before, after }
}

/** The core's commands by name and by each other name: what `superego <word>` runs. */
export function coreCommands(): Map<string, CoreCommand> {
  const byName = new Map<string, CoreCommand>()
  const { before, after } = coreGroups('', '')
  for (const command of [...before, ...after].flat()) {
    if (!command.name) continue
    for (const word of [command.name, ...command.aliases ?? []]) byName.set(word, command)
  }
  return byName
}
