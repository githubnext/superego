// A lane's proof: what it did to show its work is done, read off its own transcript rather than taken from its report.
// The checks it ran and how each last ended, and whether it edited a file after (then that check no longer speaks for
// the work); the screenshots it showed or looked at; and a check its report names that it never ran here. By rule, as
// intent.ts reads commands: no model, nothing the lane declares. Kept with its report on the board (`Report.proof`),
// and lane_land won't land a lane whose proof falls short (`shortOf`) unless told to.
//
// A check is a command that runs one, as intent.ts reads it (Test): the tests (`test`, `test:related`, vitest…), a
// type check, smoke, look.sh or showcase, a lint, or a script the project names so (`check`, `verify`). Nothing else
// a lane ran counts, failed or not (a build, a script it tried something with). It's named by the line that runs it,
// without what only leads up to it (`cd x &&`) or wraps it. As AGENTS.md has lanes iterate on narrow checks and run the
// wide ones once at the end, a check that ran before the last edit stands down for one of its kind (`kindOf`: tests,
// typecheck, smoke, look, lint) that passed after it.
//
// An edit is an edit tool's call, or a shell command that changes files or the branch: a cherry-pick, `sed -i`, a
// redirection into a file (`> src/a.ts`; not into /dev or /tmp), a rebase it resolved conflicts in. Not one that only
// writes a Markdown or text file (a changelog line after the checks): no check reads those. Nor a rebase, merge or pull
// that went through clean: AGENTS.md asks no checks again after one (the lead's full check on main catches what two
// lanes break together), while one that stopped on a conflict is an edit. A check piped into another command (`pnpm
// test | tail`) without `pipefail` ends as the pipe's last command does, so how it went is read off its output: failed
// where it says so, passed where it says that, else unknown (`ProofCheck.unknown`), which falls short too.
import type { Proof, ProofCheck } from './shared.ts'
import { commandsOf, intentOfCommand } from './intent.ts'

type Block = { type: string; id?: string; name?: string; arguments?: Record<string, unknown>; text?: string }
type Message = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean; timestamp?: number }
/** A transcript entry as the lead reads one (`threads.entries`, `thread.history`): its model messages. */
export type EntryLike = { id?: unknown; model?: readonly unknown[] }

/** The tools that change files: a check run before one of these no longer speaks for the work after it. */
const EDITS = /^(edit|write|multiedit|notebookedit|apply_patch|str_replace_based_edit_tool)$/i
/** What an edit tool changes that no check reads: an edit only to these doesn't make a check stale. */
const PROSE = /\.(md|mdx|markdown|txt)$/i
const BASH = /^bash$/i
/** A shot: an image file it showed (show_images) or looked at (read). */
const IMAGE = /\.(png|jpe?g|gif|webp)$/i
/** How many shots are kept. */
const SHOTS = 8

/**
 * Checks a report may name, each with what in a command runs it: one named in the report that no command of the lane's
 * ran is said (`unrun`).
 */
const NAMED: { name: string; said: RegExp; ran: RegExp }[] = [
  { name: 'typecheck', said: /\btype ?check(s|ed|ing)?\b|\btsc\b/i, ran: /\btypecheck\b|\btsc\b/ },
  { name: 'smoke', said: /\bsmoke\b/i, ran: /\bsmoke\b/ },
  { name: 'look.sh', said: /\blook\.sh\b/i, ran: /\blook\.sh\b/ },
  { name: 'lint', said: /\blint(s|ed|ing)?\b/i, ran: /\blint\b|\beslint\b|\bbiome\b/ },
  {
    name: 'tests',
    said: /\b(tests?|vitest|specs?)\b[^.\n]{0,24}\b(pass(es|ed|ing)?|green|succeed(s|ed)?)\b|\b(ran|run|running)\b[^.\n]{0,12}\btests\b/i,
    ran: /\btest(s|:\S+)?\b|\bvitest\b|\bjest\b|\bpytest\b|\bspecs?\b/,
  },
]

/** What a check's output says when it failed, and when it passed: read only where its exit status can't be (a pipe). */
const FAILED = /\b[1-9]\d* (failed|failing|errors?)\b|\bFAIL(ED)?\b|\berror TS\d+|\bERR_PNPM_|\bCommand failed\b|\bnpm ERR!|^\s*(✗|×|✘)\s/m
const PASSED = /\bpassed\b|\bpassing\b|\b0 (errors|failed)\b|^\s*(✓|✔)\s/im

/** A command line that pipes one command into another (`a | b`, not `a || b`), and doesn't set `pipefail`. */
export function pipedBlind(command: string): boolean {
  if (/\bpipefail\b|\bPIPESTATUS\b/.test(command)) return false
  return /(^|[^|])\|(?![|&])/.test(unquoted(command))
}

/** A command line with what its quotes hold blanked and its heredocs' bodies taken out: what's left is the shell's own. */
function unquoted(command: string) {
  return shellLines(command).map(({ blanked }) => blanked).join('\n')
}

/**
 * A command line's own lines, without its heredocs' bodies: each as it is (`line`), and with what its quotes hold
 * blanked (`blanked`), its length kept, so a place in one is that place in the other.
 */
function shellLines(command: string) {
  const lines: { line: string; blanked: string }[] = []
  let ending: string | undefined
  for (const line of command.split('\n')) {
    if (ending !== undefined) { if (line.trim() === ending) ending = undefined; continue }
    const blanked = line.replace(/'[^']*'|"(\\.|[^"\\])*"/g, (quoted) => `${quoted[0]}${' '.repeat(quoted.length - 2)}${quoted.at(-1)}`)
    lines.push({ line, blanked })
    const heredoc = /<<-?\s*(['"]?)([\w.-]+)\1/.exec(line)
    if (heredoc) ending = heredoc[2]
  }
  return lines
}

const GIT_EDITS = new Set(['rebase', 'merge', 'cherry-pick', 'am', 'apply', 'pull', 'revert', 'restore'])
/** What only catches the branch up with another: an edit only when it stops on a conflict (`Edit`). */
const CATCH_UP = new Set(['rebase', 'merge', 'pull'])
const GIT_VALUED = ['-C', '-c', '--git-dir', '--work-tree', '--namespace']
const WRAPPED = /^(env|timeout|gtimeout|nice|nohup|time|command|exec|sudo)$/

/**
 * How a shell command changes files or the branch the lane works on: `catch-up`, a git rebase, merge or pull that only
 * brings in another branch (an edit only if it stops on a conflict); `edit`, anything else that does: git's
 * cherry-pick, am, apply, revert or restore, a rebase or merge going on after a conflict (`--continue`), an interactive
 * rebase (not to abort one, nor `apply --check`), `reset --hard`, `checkout -- <file>`, `stash pop|apply`; `sed -i`,
 * `perl -i`; a redirection or `tee` into a file outside /dev and /tmp. The weightier where it does both.
 */
export function editOf(command: string): 'edit' | 'catch-up' | undefined {
  const shell = unquoted(command)
  for (const [, target] of shell.matchAll(/(?<![&<>])>{1,2}\|?\s*([^\s;&|()<>]+)/g)) if (written(target!)) return 'edit'
  let found: 'catch-up' | undefined
  for (const words of commandsOf(command)) {
    let at = 0
    while (at < words.length && (/^[A-Za-z_]\w*=/.test(words[at]!) || WRAPPED.test(words[at]!) || /^-/.test(words[at]!) || /^\d+[smh]?$/.test(words[at]!))) at++
    const [name, ...args] = words.slice(at)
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
        const resolved = rest.some((a) => a === '--continue' || a === '--skip' || a === '-i' || a === '--interactive' || a === '-x' || a === '--exec' || a === '--edit-todo')
        if (CATCH_UP.has(sub) && !resolved) { found = 'catch-up'; continue }
        return 'edit'
      }
      if (sub === 'reset' && rest.includes('--hard')) return 'edit'
      if (sub === 'checkout' && rest.includes('--')) return 'edit'
      if (sub === 'stash' && (rest[0] === 'pop' || rest[0] === 'apply')) return 'edit'
      continue
    }
    if ((tool === 'sed' || tool === 'gsed' || tool === 'perl') && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) return 'edit'
    if (tool === 'tee' && args.some((a) => !a.startsWith('-') && written(a))) return 'edit'
  }
  return found
}

/** Whether a shell command changes files or the branch, cleanly or not (`editOf`). */
export const editsFiles = (command: string): boolean => editOf(command) !== undefined

/** What a catch-up (a rebase, merge or pull) says when it stopped on a conflict, which the lane then resolved. */
const CONFLICTED = /\bCONFLICT\b|\bcould not apply\b|\bResolve all conflicts\b|\bAutomatic merge failed\b/i

/** Whether writing to `target` changes the lane's work: not the null device, a descriptor, a temporary file or prose. */
const written = (target: string) => !/^(\/dev\/|\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\$\{?TMPDIR|&)/.test(target) && !PROSE.test(target)


/** What a check run only to look at it (its help, its version, the tests it would run) isn't: a check. */
const NOT_A_RUN = new Set(['--help', '-h', '--version', '-v', '--list', 'list', '--listTests'])

/** Whether one simple command runs a check (intent.ts's Test), and not only to say how it would. */
const isCheck = (words: string[]) => intentOfCommand(words) === 'test' && !words.some((w) => NOT_A_RUN.has(w))

/** Where a line splits into commands run one after another (`&&`, `||`, `;`), in its blanked form (`shellLines`). */
const SEQUENCE = /&&|\|\||;/g

/**
 * The check a command line runs, as it's named: the line of it that runs one (or each, where several do), without the
 * commands before and after it that run none (`cd app &&`, `; echo done`) and without what only wraps it (`env -u X`,
 * `timeout N`) or only trims its output (`2>&1 | tail -20`), so the same check run again, piped or not, is one.
 * Undefined for a line that runs no check (`ls`, `python3 - <<EOF`, `pnpm build`).
 */
export function checkLabel(command: string): string | undefined {
  const labels: string[] = []
  for (const { line, blanked } of shellLines(command)) {
    // Its commands one after another, each by where it is in the line.
    const parts: { start: number; end: number }[] = []
    let start = 0
    for (const match of blanked.matchAll(SEQUENCE)) { parts.push({ start, end: match.index }); start = match.index + match[0].length }
    parts.push({ start, end: line.length })
    const checks = parts.map(({ start, end }) => commandsOf(line.slice(start, end)).some(isCheck))
    const first = checks.indexOf(true)
    if (first < 0) continue
    const last = checks.lastIndexOf(true)
    labels.push(trimmed(line.slice(parts[first]!.start, parts[last]!.end), blanked.slice(parts[first]!.start, parts[last]!.end)))
  }
  return labels.length ? labels.join('; ') : undefined
}

/** A check's commands without what only wraps them or trims their output. */
function trimmed(part: string, blanked: string) {
  let line = part
  const pipe = /(^|[^|])\|(?![|&])/.exec(blanked)
  if (pipe) line = line.slice(0, pipe.index + pipe[1]!.length)
  line = line.trim().replace(/\s+\d?>&\d\b/g, '')
  for (;;) {
    const next = line
      .replace(/^env(\s+-u\s+\S+|\s+\w+=\S*)+\s+/, '')
      .replace(/^timeout\s+\S+\s+/, '')
      .replace(/^(\w+=\S*\s+)+/, '')
    if (next === line) return line
    line = next
  }
}

/**
 * What kind of check it is, for a later one to stand in for an earlier one of its kind: smoke, look (look.sh,
 * showcase), typecheck, lint, else tests.
 */
export function kindOf(label: string): string {
  if (/\bsmoke\b/.test(label)) return 'smoke'
  if (/\blook(\.sh)?\b|\bshowcase\b/.test(label)) return 'look'
  if (/\btype ?check\b|\btsc\b|\btsgo\b|\bvue-tsc\b|\bsvelte-check\b|\bmypy\b|\bpyright\b/.test(label)) return 'typecheck'
  if (/\blint\b|\beslint\b|\boxlint\b|\bbiome\b|\bruff\b|\bclippy\b|\brubocop\b|\bshellcheck\b/.test(label)) return 'lint'
  return 'tests'
}

/** The kinds of check a label runs: each of its commands' (`a && b`, or several lines'). */
const kindsOf = (label: string) => new Set(label.split(/&&|\|\||;/).map((part) => kindOf(part)))

const textOf = (content: unknown) => Array.isArray(content)
  ? (content as Block[]).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
  : typeof content === 'string' ? content : ''

/** The proof in a lane's transcript (oldest first), and what its report says (`answer`). */
export function proofOf(entries: readonly EntryLike[], answer = ''): Proof {
  const calls = new Map<string, { name: string; args: Record<string, unknown>; at: number }>()
  const checks = new Map<string, ProofCheck>()
  const shots: string[] = []
  let edited: number | undefined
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
        if (!message.isError && !(typeof path === 'string' && PROSE.test(path))) edited = at
        continue
      }
      if (/^show_images$/.test(call.name)) {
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
      // A command that failed may have changed files before it did; a rebase stopped on a conflict has.
      const edit = editOf(command)
      if (edit === 'edit' || (edit === 'catch-up' && (message.isError || CONFLICTED.test(output)))) edited = at
      const label = checkLabel(command)
      if (!label) continue
      const ended: Pick<ProofCheck, 'ok' | 'unknown'> = message.isError ? { ok: false }
        : !pipedBlind(command) ? { ok: true }
        : FAILED.test(output) ? { ok: false }
        : PASSED.test(output) ? { ok: true }
        : { ok: true, unknown: true }
      checks.delete(label)
      checks.set(label, { command: label, ...ended, at, ...(!ended.ok ? { last: lastLine(output) } : {}) })
    }
  }
  const marked = [...checks.values()].map((c): ProofCheck => edited !== undefined && edited > c.at ? { ...c, stale: true as const } : c)
  // A check run before the last edit stands down where each of its kinds passed since (`pnpm test a.test.ts` while
  // iterating, `pnpm test:related` at the end).
  const passed = new Set(marked.filter((c) => c.ok && !c.stale && !c.unknown).flatMap((c) => [...kindsOf(c.command)]))
  const list = marked.filter((c) => !c.stale || ![...kindsOf(c.command)].every((kind) => passed.has(kind)))
  const unrun = NAMED.filter(({ said, ran }) => said.test(answer) && !list.some((c) => ran.test(c.command))).map(({ name }) => name)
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
  return line && line.length > 160 ? `${line.slice(0, 159)}…` : line
}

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
