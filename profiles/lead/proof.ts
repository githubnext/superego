// A lane's proof: what it did to show its work is done, read off its own transcript rather than taken from its report.
// The checks it ran and how each last ended, and whether it edited a file after (then that check no longer speaks for
// the work); the screenshots it showed or looked at; and a check its report claims it ran but never did. By rule, as
// intent.ts reads commands: no model, nothing the lane declares. Kept with its report on the board (`Report.proof`),
// and lane_land won't land a lane whose proof falls short (`shortOf`) unless told to. So it says only what's so: a
// shortfall the lead learns to wave through (`anyway`) is no gate at all.
//
// A check is a command that runs one, as intent.ts reads it (Test): the tests (`test`, `test:related`, vitest…), a
// type check, smoke, look.sh or showcase, a lint, or a script the project names so (`check`, `verify`). Nothing else
// a lane ran counts, failed or not (a build, a script it tried something with). It's named by the line that runs it,
// without what only leads up to it (`cd x &&`) or wraps it.
//
// A check failed only where it ran and failed. One that never got going isn't a run at all (`notRun`): refused by a
// guard of the project's (`pnpm vitest` where its config says to run `pnpm test`), a config that didn't load, a command
// or script or package that isn't there, a usage error, no tests matching, or one the lane's tool stopped for taking
// too long (no verdict either way). A failure stands down for a later run that passed and covers it (`covers`): the
// same check, or one of its kind over the same or more (`pnpm test a b` for `pnpm test a`, a folder for a file in it,
// the whole suite for any part of it); or for later passing runs of each test file its output says failed
// (`failedFiles`), as when a flaky file passes run alone. And as AGENTS.md has lanes iterate on narrow checks and run
// the wide ones once at the end, a check that ran before the last edit stands down for one of its kind (`kindOf`:
// tests, typecheck, smoke, look, lint) that passed after it.
//
// A check that runs others and says so, a line for each (`check:diff: pass pnpm typecheck`, `check:diff: FAIL pnpm
// smoke panes (exit 1)`: `stepsOf`), is the checks it ran: passed, it covers each of them; failed, it's the ones that
// failed (and says which), and how it ended is read off those lines where a pipe hides its exit status. A step that
// passed already (a pass remembered through a clean rebase) passed.
//
// An edit is an edit tool's call, or a shell command that changes files or the branch: a cherry-pick, `sed -i`, a
// redirection into a file (`> src/a.ts`; not into /dev or /tmp), a rebase it resolved conflicts in. Not one that only
// changes prose (`isProse`: Markdown and text, a changelog, a licence, what's under docs/): no check is about those. Nor
// a rebase, merge or pull that went through clean, or stopped only on prose: AGENTS.md asks no checks again after one
// (the lead's full check on main catches what two lanes break together). A check piped into another command (`pnpm
// test | tail`) without `pipefail` ends as the pipe's last command does, so how it went is read off its output (or an
// `echo $?` right after it): failed where it says so, passed where it says that, else unknown (`ProofCheck.unknown`),
// which falls short too.
import type { Proof, ProofCheck } from './shared.ts'
import { commandsOf, intentOfCommand, unwrapped } from './intent.ts'

type Block = { type: string; id?: string; name?: string; arguments?: Record<string, unknown>; text?: string }
type Message = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean; timestamp?: number }
/** A transcript entry as the lead reads one (`threads.entries`, `thread.history`): its model messages. */
export type EntryLike = { id?: unknown; model?: readonly unknown[] }

/** The tools that change files: a check run before one of these no longer speaks for the work after it. */
const EDITS = /^(edit|write|multiedit|notebookedit|apply_patch|str_replace_based_edit_tool)$/i
const BASH = /^bash$/i
/** A shot: an image file it showed (show_images) or looked at (read). */
const IMAGE = /\.(png|jpe?g|gif|webp)$/i
/** How many shots are kept. */
const SHOTS = 8

const PROSE_EXT = /\.(md|mdx|markdown|txt|rst|adoc|asciidoc|org)$/i
/** Text files a build or a tool reads all the same. */
const NOT_PROSE = /(^|\/)(requirements[^/]*|constraints[^/]*|CMakeLists)\.txt$/i
const PROSE_NAME = /(^|\/)(CHANGELOG|CHANGES|HISTORY|NEWS|LICEN[CS]E|COPYING|AUTHORS|CONTRIBUTORS|NOTICE|README)(\.[\w-]+)?$/i
/** The docs folder, by a path from the checkout (an absolute one may have any folder above it). */
const DOCS = /^(\.\/)?docs?\//

/** Whether a file is prose, which no check is about: Markdown and text, a changelog, a licence, a readme, docs/. */
export const isProse = (path: string): boolean =>
  (PROSE_EXT.test(path) && !NOT_PROSE.test(path)) || PROSE_NAME.test(path) || DOCS.test(path)

/** Check names in a report and the commands that count for each. */
const NAMED: { name: string; said: RegExp; ran: RegExp }[] = [
  { name: 'typecheck', said: /\btype ?check(s|ed|ing)?\b|\btsc\b/i, ran: /\btypecheck\b|\btsc\b/ },
  { name: 'smoke', said: /\bsmoke\b/i, ran: /\bsmoke\b/ },
  { name: 'look.sh', said: /\blook\.sh\b/i, ran: /\blook\.sh\b/ },
  { name: 'lint', said: /\blint(s|ed|ing)?\b/i, ran: /\blint\b|\beslint\b|\bbiome\b/ },
  {
    name: 'tests',
    said: /\b(tests?|vitest|specs?)\b/i,
    ran: /\btest(s|:\S+)?\b|\bvitest\b|\bjest\b|\bpytest\b|\bspecs?\b/,
  },
]

/** What a check's output says when it failed, and when it passed: read only where its exit status can't be (a pipe). */
const FAILED = /\b[1-9]\d* (failed|failing|errors?)\b|\bFAIL(ED)?\b|\berror TS\d+|\bERR_PNPM_|\bCommand failed\b|\bnpm ERR!|^\s*(✗|×|✘)\s/m
const PASSED = /\bpassed( already)?\b|\bpassing\b|\b0 (errors|failed)\b|^\s*(✓|✔)\s/im

/** What says a check got going: its runner's tally, a test marked passed or failed, a type error. */
const STARTED = /\bTest Files\b|^\s*Tests:?\s+\d|^Test Suites:|\b\d+ (passed|failed|passing|failing|errors?)\b|\b\d+ examples?, \d+ failures?|\b\d+ runs?, \d+ assertions|^\s*(✓|✔|✗|×|✘)\s|^\s*FAIL\s|^FAILED\s|\berror TS\d+/m
const any = (...patterns: RegExp[]) => new RegExp(patterns.map((r) => r.source).join('|'), 'im')
/**
 * What says a failed check never got going: a guard's refusal (`refusing to run`, a test config that throws as it
 * loads), a script or command that isn't there.
 */
const NOT_STARTED = any(
  /\brefus(e|es|ed|ing) to run\b/, /\bStartup Error\b/, /\bfailed to load config\b/, /\bCommand exited with code 12[67]\b/,
  /\bERR_PNPM_NO_SCRIPT\b|\bERR_PNPM_RECURSIVE_EXEC_NO_PACKAGE\b|\bMissing script\b|\bERR_PNPM_NO_IMPORTER_MANIFEST_FOUND\b/,
)
/**
 * And from a test runner, a type checker or a linter, which say so when they ran (`STARTED`): a usage error, nothing to
 * run, what it needs not there (packages not installed). Not from smoke or a look, whose own output may say as much of
 * the app they run.
 */
const RUNNER_NOT_STARTED = any(
  /^\s*usage:/, /\bcommand not found\b/, /: not found$/, /\bunknown (option|argument|command)\b/,
  /\bunrecognized (option|arguments?)\b/, /\bNo test files found\b|\bNo tests found\b|\bno tests ran\b|\bcannot load such file\b/,
  /\bERR_MODULE_NOT_FOUND\b|\bCannot find (package|module) '[^']+' imported from\b/,
)
/** The lane's tool stopped it (too long, or interrupted), no verdict either way. */
const STOPPED = /\bCommand timed out after \d+|\bTool \w+ was interrupted\b/

/** What keeps a piped check's exit status: `pipefail`, or reading it off `PIPESTATUS`. */
const KEEPS_STATUS = /\bpipefail\b|\bPIPESTATUS\b/
/** A pipe from one command into another (`a | b`, not `a || b`). */
const PIPE = /(^|[^|])\|(?![|&])/

/**
 * A command line's own lines, as the shell reads them: a quote or a `\` at a line's end carries it on to the next, and
 * heredocs' bodies are left out. Each as it is (`line`), and with what its quotes and comments hold blanked
 * (`blanked`), its length kept, so a place in one is that place in the other.
 */
function shellLines(command: string) {
  const lines: { line: string; blanked: string }[] = []
  const physical = command.split('\n')
  let i = 0
  while (i < physical.length) {
    let line = ''
    let blanked = ''
    let quote: string | undefined
    for (;;) {
      const text = physical[i++]!
      let j = 0
      for (; j < text.length; j++) {
        const c = text[j]!
        if (quote) {
          if (c === quote) { quote = undefined; blanked += c }
          else if (quote === '"' && c === '\\' && j + 1 < text.length) { blanked += '  '; j++ }
          else blanked += ' '
        } else if (c === '\\' && j + 1 < text.length) { blanked += '\\ '; j++ }
        else if (c === "'" || c === '"') { quote = c; blanked += c }
        else if (c === '#' && (j === 0 || /[\s;&|(]/.test(text[j - 1]!))) { blanked += ' '.repeat(text.length - j); j = text.length }
        else blanked += c
      }
      line += text
      const goesOn = quote !== undefined || (blanked.endsWith('\\') && !blanked.endsWith('\\ '))
      if (!goesOn || i >= physical.length) break
      line += '\n'
      blanked += ' '
    }
    lines.push({ line, blanked })
    // Its heredocs' bodies, each to its delimiter alone on a line.
    for (const heredoc of blanked.matchAll(/(?<!<)<<-?(?!<)\s*/g)) {
      const delimiter = /^(['"]?)([\w.-]+)\1/.exec(line.slice(heredoc.index + heredoc[0].length))?.[2]
      if (!delimiter) continue
      while (i < physical.length && physical[i++]!.trim() !== delimiter) { /* its body */ }
    }
  }
  return lines
}

const GIT_EDITS = new Set(['rebase', 'merge', 'cherry-pick', 'am', 'apply', 'pull', 'revert', 'restore'])
/** What only catches the branch up with another: an edit only when it stops on a conflict over code (`Edit`). */
const CATCH_UP = new Set(['rebase', 'merge', 'pull'])
const GIT_VALUED = ['-C', '-c', '--git-dir', '--work-tree', '--namespace']

/** What a command's words name as files: those with an extension, not options, nor a sed expression. */
const filesIn = (args: string[]) => args.filter((a) => !a.startsWith('-') && /\.[A-Za-z0-9]+$/.test(a) && !/^[sy]([^\w\s]).*\1/.test(a))
/** Whether the files a command changes are all prose (and it names some). */
const onlyProse = (files: string[]) => files.length > 0 && files.every(isProse)

/**
 * How a shell command changes files or the branch the lane works on: `catch-up`, a git rebase, merge or pull that only
 * brings in another branch (an edit only if it stops on a conflict over code); `resume`, a rebase, merge or cherry-pick
 * going on after a conflict (`--continue`: an edit, but for one only over prose); `edit`, anything else that does: git's
 * cherry-pick, am, apply, revert or restore, an interactive rebase or one skipping a commit (not to abort one, nor
 * `apply --check`), `reset --hard`, `checkout -- <file>`, `stash pop|apply`; `sed -i`, `perl -i`; a redirection or
 * `tee` into a file outside /dev and /tmp. Not where what it changes is only prose (`sed -i … CHANGELOG.md`). The
 * weightier where it does several.
 */
export function editOf(command: string): 'edit' | 'resume' | 'catch-up' | undefined {
  let found: 'resume' | 'catch-up' | undefined
  /** In a temporary folder (`cd /tmp/x`), where what it writes by a relative path is no part of the work. */
  let temp = false
  for (const { line, blanked } of shellLines(command)) for (const { start, end } of sequence(blanked)) {
    for (const [, target] of blanked.slice(start, end).matchAll(/(?<![&<>=])>{1,2}\|?\s*([^\s;&|()<>]+)/g)) if (written(target!, temp)) return 'edit'
    for (const words of commandsOf(line.slice(start, end))) {
      if (words[0] === 'cd') { temp = TEMPORARY.test(words[1] ?? '') || (temp && !/^[/~$]/.test(words[1] ?? '/')); continue }
      const [name, ...args] = unwrapped(words)
      if (!name) continue
      const tool = name.slice(name.lastIndexOf('/') + 1)
      if (tool === 'git') {
        let i = 0
        while (i < args.length && args[i]!.startsWith('-')) i += GIT_VALUED.includes(args[i]!) ? 2 : 1
        const [sub, ...rest] = args.slice(i)
        if (!sub) continue
        if (rest.some((a) => a === '--abort' || a === '--quit' || a === '--check' || a === '--stat')) continue
        if (GIT_EDITS.has(sub)) {
          // Only the index: the files stay as they are.
          if (sub === 'restore' && rest.some((a) => a === '--staged' || a === '-S') && !rest.some((a) => a === '-W' || a === '--worktree')) continue
          if (sub === 'restore' && onlyProse(rest.filter((a) => !a.startsWith('-')))) continue
          if (rest.some((a) => a === '-i' || a === '--interactive' || a === '-x' || a === '--exec' || a === '--edit-todo' || a === '--skip')) return 'edit'
          if (rest.includes('--continue')) { found = 'resume'; continue }
          if (CATCH_UP.has(sub)) { found ??= 'catch-up'; continue }
          return 'edit'
        }
        if (sub === 'reset' && rest.includes('--hard')) return 'edit'
        if (sub === 'checkout' && rest.includes('--') && !onlyProse(rest.slice(rest.indexOf('--') + 1))) return 'edit'
        if (sub === 'stash' && (rest[0] === 'pop' || rest[0] === 'apply')) return 'edit'
        continue
      }
      if ((tool === 'sed' || tool === 'gsed' || tool === 'perl') && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
        if (!onlyProse(filesIn(args))) return 'edit'
      }
      if (tool === 'tee' && args.some((a) => !a.startsWith('-') && written(a, temp))) return 'edit'
    }
  }
  return found
}

/** What git says when a rebase, merge or cherry-pick stopped on a conflict, for the lane to resolve. */
const CONFLICTED = /^CONFLICT \(|^error: could not apply\b|^Could not apply\b|\bResolve all conflicts manually\b|^Automatic merge failed\b/m

/** What a catch-up stopped on, by what git says: a conflict only over prose, one over code, or none. */
function conflictOf(output: string): 'prose' | 'code' | undefined {
  if (!CONFLICTED.test(output)) return undefined
  const files = [...output.matchAll(/^CONFLICT \([^)]*\): (?:Merge conflict in )?(\S+)/gm)].map((m) => m[1]!)
  return onlyProse(files) ? 'prose' : 'code'
}

const TEMPORARY = /^(\/tmp|\/private\/tmp|\/var\/folders|\$\{?TMPDIR\}?)(\/|$)/
/**
 * Whether writing to `target` changes the lane's work: not the null device, a descriptor, a temporary file (or one by a
 * relative path in a temporary folder: `temp`) or prose.
 */
const written = (target: string, temp: boolean) =>
  !/^(\/dev\/|&)/.test(target) && !TEMPORARY.test(target) && !(temp && !/^[/~$]/.test(target)) && !isProse(target)


/** What a check run only to look at it (its help, its version, the tests it would run) isn't: a check. */
const NOT_A_RUN = new Set(['--help', '-h', '--version', '-v', '--list', 'list', '--listTests'])

/** Whether one simple command runs a check (intent.ts's Test), and not only to say how it would. */
const isCheck = (words: string[]) => intentOfCommand(words) === 'test' && !words.some((w) => NOT_A_RUN.has(w))

/** Where a line splits into commands run one after another (`&&`, `||`, `;`), in its blanked form (`shellLines`). */
const SEQUENCE = /&&|\|\||;/g
/** A line's commands one after another, each by where it is in the line (its blanked form). */
function sequence(blanked: string) {
  const parts: { start: number; end: number }[] = []
  let start = 0
  for (const match of blanked.matchAll(SEQUENCE)) { parts.push({ start, end: match.index }); start = match.index + match[0].length }
  parts.push({ start, end: blanked.length })
  return parts
}
/** An `echo` of the exit status (`echo "exit=$?"`). */
const ECHOES_STATUS = /\becho\b[^;&|\n]*\$\?/

/**
 * The checks a command line runs, each line of it that runs one as it's named (`checkLabel`); whether it's piped
 * (`piped`: how it ended is the pipe's last command's); and whether an `echo $?` right after it says how it ended
 * (`echoed`).
 */
function checksIn(command: string) {
  const found: { label: string; piped: boolean; echoed: boolean; cwd?: string }[] = []
  let cwd: string | undefined
  const cds = (text: string) => { for (const words of commandsOf(text)) if (words[0] === 'cd') cwd = cdTo(cwd, words[1]) }
  for (const { line, blanked } of shellLines(command)) {
    const parts = sequence(blanked)
    const checks = parts.map(({ start, end }) => commandsOf(line.slice(start, end)).some(isCheck))
    const first = checks.indexOf(true)
    if (first < 0) { cds(line); continue }
    const last = checks.lastIndexOf(true)
    const from = parts[first]!.start
    cds(line.slice(0, from))
    const echo = ECHOES_STATUS.exec(line.slice(parts[last]!.end))
    const upTo = echo ? parts[last]!.end + echo.index : line.length
    found.push({
      label: trimmed(line.slice(from, parts[last]!.end), blanked.slice(from, parts[last]!.end)),
      piped: PIPE.test(blanked.slice(from, upTo)),
      echoed: Boolean(echo),
      ...(cwd ? { cwd } : {}),
    })
    cds(line.slice(from))
  }
  return found
}

/**
 * Where a `cd` leaves the commands after it, from the checkout's root (undefined): a folder in it, or the root again
 * for one it can't place (absolute, `~`, `-`: a lane goes back to its checkout so).
 */
function cdTo(dir: string | undefined, to: string | undefined) {
  if (!to || /^[/~$-]/.test(to)) return undefined
  const path = pathOf(dir ? `${dir}/${to}` : to)
  return path === '.' ? undefined : path
}

/**
 * The check a command line runs, as it's named: the line of it that runs one (or each, where several do), without the
 * commands before and after it that run none (`cd app &&`, `; echo done`) and without what only wraps it (`env -u X`,
 * `timeout N`, a loop's `do`, a subshell's brackets) or only trims its output (`2>&1 | tail -20`), so the same check run
 * again, piped or not, is one. Undefined for a line that runs no check (`ls`, `python3 - <<EOF`, `pnpm build`).
 */
export function checkLabel(command: string): string | undefined {
  const labels = checksIn(command).map(({ label }) => label)
  return labels.length ? labels.join('; ') : undefined
}

/** A check's commands without what only wraps them or trims their output. */
function trimmed(part: string, blanked: string) {
  let line = part
  const pipe = PIPE.exec(blanked)
  if (pipe) line = line.slice(0, pipe.index + pipe[1]!.length)
  line = line.trim().replace(/\s+\d?>&\d\b/g, '')
  for (;;) {
    const next = line
      .replace(/^(?:(?:do|then|else|elif|if|while|until|time|!)\s+|[({]\s*)/, '')
      .replace(/^env(\s+-u\s+\S+|\s+\w+=\S*)+\s+/, '')
      .replace(/^timeout\s+\S+\s+/, '')
      .replace(/^(\w+=\S*\s+)+/, '')
    if (next === line) break
    line = next
  }
  // A subshell's or a group's closing bracket, its opening one left behind.
  while (/[)}]$/.test(line) && count(line, /[)}]/g) > count(line, /[({]/g)) line = line.slice(0, -1).trimEnd()
  return line
}
const count = (text: string, what: RegExp) => text.match(what)?.length ?? 0

/**
 * What kind of check it is, for a later one to stand in for an earlier one of its kind: smoke, look (look.sh,
 * showcase), typecheck, lint, else tests.
 */
function kindOf(label: string): string {
  if (/\bsmoke\b/.test(label)) return 'smoke'
  if (/\blook(\.sh)?\b|\bshowcase\b/.test(label)) return 'look'
  if (/\btype ?check\b|\btsc\b|\btsgo\b|\bvue-tsc\b|\bsvelte-check\b|\bmypy\b|\bpyright\b/.test(label)) return 'typecheck'
  if (/\blint\b|\beslint\b|\boxlint\b|\bbiome\b|\bruff\b|\bclippy\b|\brubocop\b|\bshellcheck\b/.test(label)) return 'lint'
  return 'tests'
}

/**
 * One command of a check's, for one run to stand in for another: its kind; its runner, the words that say what runs
 * (`pnpm test`, `pnpm vitest run`, `bin/rails test`, `python -m pytest`); the files and folders it runs it on
 * (`targets`, none for all of them); and what narrows it to some tests by name (`filter`: `-t`, `-k`, `--grep`).
 */
type Part = { kind: string; runner: string; targets: string[]; filter?: string }

const MANAGERS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx'])
const MANAGER_VALUED = new Set(['--filter', '-F', '-C', '--dir', '--cwd', '--prefix', '-w', '--workspace'])
const SUBCOMMANDS = new Set(['run', 'exec', 'x', 'dlx', 'test', 't', 'related', 'spec', 'check', 'lint', 'vet', 'clippy', 'nextest', 'typecheck'])
const FILTERS = new Set(['-t', '--testNamePattern', '--test-name-pattern', '-k', '--grep', '-g', '--filter', '--testPathPattern', '-m', '-n', '--name', '-e', '--example'])
const FILTER_SET = /^(-t|--testNamePattern|--test-name-pattern|-k|--grep|-g|--filter|--testPathPattern|-m|-n|--name|-e|--example)=/

/** A file or folder as named, the same whichever way it's written (`./a/`, `a`, `b/../a`). */
function pathOf(path: string) {
  const segments: string[] = []
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..' && segments.length && segments.at(-1) !== '..') segments.pop()
    else segments.push(segment)
  }
  return `${path.startsWith('/') ? '/' : ''}${segments.join('/')}` || '.'
}
/** Whether `path` is `target` or in it. */
const within = (path: string, target: string) => target === '.' || path === target || path.startsWith(`${target}/`)

/** A check's commands, each a `Part`; `cwd`, the folder it ran in, from the checkout's root. */
function partsOf(label: string, cwd?: string): Part[] {
  return commandsOf(label).filter(isCheck).map((all) => {
    const words = unwrapped(all)
    const runner = words.slice(0, 1)
    let rest = words.slice(1)
    const take = () => { runner.push(rest[0]!); rest = rest.slice(1) }
    if (rest[0] === '-m' && rest[1]) { take(); take() }
    if (runner[0] && MANAGERS.has(runner[0].slice(runner[0].lastIndexOf('/') + 1))) {
      while (rest[0]?.startsWith('-')) { const option = rest[0]; take(); if (MANAGER_VALUED.has(option) && rest.length) take() }
      while (rest[0] === 'run' || rest[0] === 'exec' || rest[0] === 'x' || rest[0] === 'dlx') take()
      if (rest[0] && !rest[0].startsWith('-')) take()
    }
    while (rest[0] && SUBCOMMANDS.has(rest[0])) take()
    const targets: string[] = []
    const filters: string[] = []
    for (let i = 0; i < rest.length; i++) {
      const word = rest[i]!
      if (FILTERS.has(word)) filters.push(word, rest[++i] ?? '')
      else if (FILTER_SET.test(word)) filters.push(word)
      else if (word !== '--' && !word.startsWith('-')) targets.push(pathOf(cwd && !word.startsWith('/') ? `${cwd}/${word}` : word))
    }
    // Its kind by what runs, not by the files it runs on (`repo-lint.test.ts` is a test).
    const kind = kindOf([...runner, ...rest.filter((w) => !/\/|\.\w+$/.test(w))].join(' '))
    return { kind, runner: `${cwd ? `${cwd}: ` : ''}${runner.join(' ')}`, targets, ...(filters.length ? { filter: filters.join(' ') } : {}) }
  })
}

/** The kinds of check a project has one of, whichever way it's run (`pnpm smoke`, `pnpm --filter app smoke`). */
const ONE_OF = new Set(['smoke', 'typecheck', 'lint'])

/**
 * Whether a check's command that passed covers one of another's: of its kind, not narrowed by a name the other isn't;
 * and all of it (no targets: the same runner's, or any smoke, typecheck or lint), or targets that hold all of the
 * other's.
 */
function coversPart(passed: Part, failed: Part) {
  if (passed.kind !== failed.kind) return false
  if (passed.filter !== undefined && passed.filter !== failed.filter) return false
  if (!passed.targets.length) return passed.runner === failed.runner || ONE_OF.has(passed.kind)
  return failed.targets.length > 0 && failed.targets.every((t) => passed.targets.some((p) => within(t, p)))
}

/** A check run, as the transcript has it; `key`, the check it is (its label, in the folder it ran in). */
type Run = ProofCheck & { key: string; parts: Part[]; failedFiles?: string[]; steps?: string[] }

/**
 * The test files a run's output says failed, where it says which all of them are: vitest's and jest's `FAIL` lines as
 * many as their tally of failed files; pytest's `FAILED`, rspec's and minitest's rerun lines as many as their failures.
 * Undefined where it can't tell (an error outside the tests, a tally that doesn't match, output cut short).
 */
export function failedFiles(output: string): string[] | undefined {
  if (/^\s*Errors\s+\d+ errors?\b|\bUnhandled (Errors?|Rejection)\b|^ERROR\s/m.test(output)) return undefined
  const files = (pattern: RegExp) => [...output.matchAll(pattern)].map((m) => pathOf(m[1]!))
  const exactly = (found: string[], tally: number | undefined) =>
    found.length && tally !== undefined && tally === found.length ? [...new Set(found)] : undefined
  const tallied = (pattern: RegExp) => { const m = pattern.exec(output); return m ? m.slice(1).reduce((sum, n) => sum + Number(n ?? 0), 0) : undefined }
  // vitest, jest: a FAIL line per failed test (vitest) or file (jest); a tally of failed files.
  const fail = [...new Set(files(/^\s*FAIL\s+(?:\|[^|\n]*\|\s+)?([^\s>]+)/gm))]
  if (fail.length) return exactly(fail, tallied(/^\s*Test Files\s+(\d+) failed/m) ?? tallied(/^Test Suites:\s+(\d+) failed/m))
  // pytest: a FAILED line per failed test.
  const pytest = files(/^FAILED (\S+?)::/gm)
  if (pytest.length) return exactly(pytest, tallied(/^=+ .*?\b(\d+) failed\b/m))
  // rspec, minitest: a line to rerun each failure.
  const rspec = files(/^rspec (\S+?):\d+/gm)
  if (rspec.length) return exactly(rspec, tallied(/\b\d+ examples?, (\d+) failures?/))
  const minitest = files(/^(?:bin\/)?rails test (\S+?):\d+/gm)
  if (minitest.length) return exactly(minitest, tallied(/\b\d+ runs?, \d+ assertions?, (\d+) failures?, (\d+) errors?/))
  return undefined
}

/** Whether a check's run that failed never got going (`NOT_STARTED`), or was stopped before it had a verdict. */
function notRun(output: string, parts: Part[]) {
  if (STOPPED.test(output)) return true
  if (STARTED.test(output)) return false
  if (NOT_STARTED.test(output)) return true
  return parts.every((p) => p.kind !== 'smoke' && p.kind !== 'look') && RUNNER_NOT_STARTED.test(output)
}

/**
 * The checks a check that runs others says it ran, each by its line (`<name>: pass <command>`, `<name>: FAIL <command>
 * (exit N)`), as it last said so: `ok`, and `line`, what it said. None where it runs no others, or doesn't say.
 */
function stepsOf(output: string): { command: string; ok: boolean; line: string }[] {
  const steps = new Map<string, { command: string; ok: boolean; line: string }>()
  for (const match of output.matchAll(STEP)) {
    const label = checkLabel(match[3]!)
    if (!label) continue
    steps.delete(label)
    steps.set(label, { command: label, ok: match[2] === 'pass', line: `${match[1]}${match[2]} ${match[3]}${match[4] ?? ''}` })
  }
  return [...steps.values()]
}
/** A step's line: its runner's name, pass or FAIL, the command, its exit status, how long it took. */
const STEP = /^([\w.:-]+:\s+)(pass|FAIL)\s+(.+?)(\s+\(exit \d+[^)\n]*\))?(?:\s+\(\d+(?:\.\d+)?m?s\))?\s*$/gm

// Look for a run or result attached to a check or list of checks ("typecheck, tests and smoke passed").
// A name alone may be what the lane changed, not what it ran.
const ITEM = `(?:${NAMED.map(({ said }) => said.source).join('|')})`
const LIST = new RegExp(`${ITEM}(?: *(?:, *(?:and )?|and |& |\\+ )(?:the |full |pnpm )*${ITEM})*`, 'gi')
const BEFORE = /(?:\b(ran|reran|executed|passed|verified)\b:?|\b(checks|proof):|✅|✓) *(?:(?:the|full|focused|pnpm|npm|yarn) +)*$/i
const AFTER = /^[: —-]*(?:(?:all|both|also|is|are|have|has|suite|checks?) +)*(?:\b(pass(es|ed|ing)?|green|clean|ok|succeed(s|ed)?|ran|failed|completed)\b|✅|✓)/i
const NEGATION = /\b(no|not|never|without|nor|skip(s|ped|ping)?|unneeded|unnecessary|needless)\b|n['’]t\b/i

function claimedChecks(answer: string) {
  // Keep the check, not its arguments. Outside backticks, stop at a result or the next list item.
  const text = answer
    .replace(/`(?:pnpm|npm|yarn) (?:run |exec )?([\w-]+)[^`\n&;|]*`/gi, '$1')
    .replace(/[*`]/g, '').replaceAll('&&', 'and')
    .replace(/\b(?:pnpm|npm|yarn) (?:run |exec )?([\w-]+)((?: +(?!(?:and|but)\b)[\w./=:@'’-]*[\w/])*)/gi, (command, check, args: string) => {
      if (!NAMED.some(({ said }) => said.test(check))) return command
      const words = args.split(/ +/)
      const end = words.findIndex((word) => AFTER.test(word) || NEGATION.test(word))
      return end < 0 ? check : `${check} ${words.slice(end).join(' ')}`
    })
    .replace(/\bsmoke +tests?\b/gi, 'smoke')
  const claimed = new Set<string>()
  for (const { index, 0: list } of text.matchAll(LIST)) {
    const before = text.slice(0, index).split(/[.;!?\n,(]|\b(?:but|and)\b/i).at(-1)!.trim().split(/\s+/).slice(-6).join(' ')
    const after = text.slice(index + list.length).split(/[.;!?\n,(]|\b(?:but|and)\b/i)[0]!.trim().split(/\s+/).slice(0, 6).join(' ')
    if (!BEFORE.test(before) && !AFTER.test(after) && !/\b(typechecked|linted)\b/i.test(list)) continue
    if (NEGATION.test(before.split(':').at(-1)!) || NEGATION.test(after)) continue
    for (const { name, said } of NAMED) if (said.test(list)) claimed.add(name)
  }
  return claimed
}

/** The exit status an `echo $?` after a check printed (`exit=0`, `EXIT 1`), where it printed one. */
function echoedStatus(output: string) {
  const said = [...output.matchAll(/(?:^|[^A-Za-z])(?:exit|status|code|rc)\b[\s=:]*(\d+)\s*$/gim)]
  return said.length === 1 ? Number(said[0]![1]) : undefined
}

const textOf = (content: unknown) => Array.isArray(content)
  ? (content as Block[]).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
  : typeof content === 'string' ? content : ''

/** The proof in a lane's transcript (oldest first), and what its report says (`answer`). */
export function proofOf(entries: readonly EntryLike[], answer = ''): Proof {
  const calls = new Map<string, { name: string; args: Record<string, unknown>; at: number }>()
  const runs: Run[] = []
  const shots: string[] = []
  let edited: number | undefined
  /** What the rebase or merge the lane is in the middle of stopped on. */
  let conflict: 'prose' | 'code' | undefined
  let order = 0
  for (const entry of entries) {
    for (const message of (entry.model ?? []) as Message[]) {
      const at = message.timestamp ?? ++order
      if (message.role === 'assistant' && Array.isArray(message.content)) {
        for (const block of message.content as Block[]) {
          if (block.type !== 'toolCall' || !block.id || !block.name) continue
          calls.set(block.id, { name: block.name, args: block.arguments ?? {}, at })
        }
      }
      if (message.role !== 'toolResult' || !message.toolCallId) continue
      const call = calls.get(message.toolCallId)
      if (!call) continue
      if (EDITS.test(call.name)) {
        const path = call.args.path ?? call.args.file_path ?? call.args.notebook_path
        if (!message.isError && !(typeof path === 'string' && isProse(path))) edited = at
        continue
      }
      if (call.name === 'show_images') {
        for (const image of Array.isArray(call.args.images) ? call.args.images as { path?: unknown }[] : []) {
          if (typeof image?.path === 'string' && !shots.includes(image.path)) shots.push(image.path)
        }
        continue
      }
      if (/^read$/i.test(call.name)) {
        const path = call.args.path ?? call.args.file_path
        if (typeof path === 'string' && IMAGE.test(path) && !message.isError && !shots.includes(path)) shots.push(path)
        continue
      }
      if (!BASH.test(call.name) || typeof call.args.command !== 'string') continue
      const command = call.args.command
      const output = textOf(message.content)
      // A command that failed may have changed files before it did. A rebase or merge is an edit where it stopped on
      // code, as is going on with one (`--continue`) that had: not where it went through, or stopped only on prose.
      const edit = editOf(command)
      if (edit === 'edit') edited = at
      else if (edit) {
        if (edit === 'resume' && conflict !== 'prose') edited = at
        conflict = conflictOf(output)
        if (conflict === 'code') edited = at
      }
      const found = checksIn(command)
      if (!found.length) continue
      const label = found.map((c) => c.label).join('; ')
      const parts = found.flatMap((c) => partsOf(c.label, c.cwd))
      const blind = !KEEPS_STATUS.test(command) && found.some((c) => c.piped)
      const echoed = found.every((c) => c.echoed) ? echoedStatus(output) : undefined
      const steps = stepsOf(output)
      const ended: Pick<ProofCheck, 'ok' | 'unknown'> = echoed !== undefined ? { ok: echoed === 0 }
        : message.isError ? { ok: false }
        : !blind ? { ok: true }
        : steps.length ? { ok: steps.every((s) => s.ok) }
        : FAILED.test(output) ? { ok: false }
        : PASSED.test(output) ? { ok: true }
        : { ok: true, unknown: true }
      if ((!ended.ok || ended.unknown) && !steps.length && notRun(output, parts)) continue
      // A check that ran others is those it ran: all of them where it passed, those that failed where it didn't (each
      // in the folder it ran in, as check:diff runs them from the checkout's root).
      const failedSteps = steps.filter((s) => !s.ok)
      const stepParts = (ended.ok ? steps : failedSteps).flatMap((s) => partsOf(s.command))
      const covers = stepParts.length ? stepParts : parts
      const failed = !ended.ok && covers.length === 1 ? failedFiles(output) : undefined
      const key = found.map((c) => `${c.cwd ?? ''}:${c.label}`).join('; ')
      const last = failedSteps.length ? clipped(failedSteps.map((s) => s.line).join('; ')) : lastLine(output)
      runs.push({
        command: label, key, ...ended, at, ...(!ended.ok ? { last } : {}), parts: covers,
        ...(steps.length ? { steps: steps.map((s) => s.command) } : {}), ...(failed ? { failedFiles: failed } : {}),
      })
    }
  }
  // Each check as it last ended; a failure standing down for a later pass that covers it, or for each file it failed
  // passing since.
  const passes = runs.filter((r) => r.ok && !r.unknown)
  const covered = (failed: Run) =>
    passes.some((p) => p.at > failed.at && failed.parts.length > 0 && failed.parts.every((f) => p.parts.some((q) => coversPart(q, f)))) ||
    Boolean(failed.failedFiles?.every((file) => passes.some((p) => p.at > failed.at &&
      p.parts.some((q) => q.kind === 'tests' && q.filter === undefined && q.targets.some((t) => within(file, t))))))
  const latest = new Map<string, Run>()
  for (const run of runs) { latest.delete(run.key); latest.set(run.key, run) }
  const marked = [...latest.values()].filter((r) => r.ok || !covered(r))
    .map((r): Run => edited !== undefined && edited > r.at ? { ...r, stale: true as const } : r)
  // A check run before the last edit stands down where each of its kinds passed since (`pnpm test a.test.ts` while
  // iterating, `pnpm test:related` at the end).
  const kindsOf = (r: Run) => new Set(r.parts.map((p) => p.kind))
  const passed = new Set(marked.filter((c) => c.ok && !c.stale && !c.unknown).flatMap((c) => [...kindsOf(c)]))
  const kept = marked.filter((c) => !c.stale || ![...kindsOf(c)].every((kind) => passed.has(kind)))
  const list = kept.map(({ key: _key, parts: _parts, failedFiles: _files, steps: _steps, ...check }): ProofCheck => check)
  const claimed = claimedChecks(answer)
  const unrun = NAMED.filter(({ name, ran }) => claimed.has(name) && !kept.some((c) => [c.command, ...c.steps ?? []].some((command) => ran.test(command))))
    .map(({ name }) => name)
  return {
    checks: list,
    shots: shots.slice(-SHOTS),
    ...(unrun.length ? { unrun } : {}),
    ...(edited !== undefined ? { edited } : {}),
  }
}

/** A failed check's last line that says something (where it failed). */
function lastLine(output: string) {
  const line = output.split('\n').map((l) => l.trim()).filter(Boolean).filter((l) => !/^Command exited with code \d+$/.test(l)).at(-1)
  return line && clipped(line)
}
const clipped = (line: string) => line.length > 160 ? `${line.slice(0, 159)}…` : line

/** What's short of a lane whose proof can't be read (its transcript, here or on its machine). */
export const UNREADABLE = "its proof couldn't be read"

/** Where a lane's proof read now falls short, as landing weighs it: unread (undefined), that's short too. */
export const shortOfRead = (proof: Proof | undefined): string[] => proof ? shortOf(proof) : [UNREADABLE]

/**
 * Where a lane's proof falls short, in words, each a sentence for the lead and the board: a check that failed last, one
 * that ran before its last edit, one whose ending a pipe hid, one its report names that never ran, and edits with no
 * check at all. Nothing when it holds up, or when a lane edited nothing and names no check (it changed no code, and
 * needn't have run any). No proof (none kept with a report) is nothing here: landing says `UNREADABLE` for its own.
 */
export function shortOf(proof: Proof | undefined): string[] {
  if (!proof) return []
  return [
    ...proof.checks.filter((c) => !c.ok).map((c) => `\`${c.command}\` failed the last time it ran`),
    ...proof.checks.filter((c) => c.ok && c.unknown && !c.stale).map((c) => `\`${c.command}\` was piped, so how it ended can't be told`),
    ...proof.checks.filter((c) => c.ok && c.stale).map((c) => `\`${c.command}\` ran before its last edit`),
    ...(proof.unrun ?? []).map((name) => `its report names ${name}, which it never ran`),
    ...(proof.edited !== undefined && !proof.checks.length ? ['it edited files and ran no checks'] : []),
  ]
}
