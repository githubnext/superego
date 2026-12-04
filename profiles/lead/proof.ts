// A lane's proof: what it did to show its work is done, read off its own transcript rather than taken from its report.
// The checks it ran (a command whose intent is Test or Build: typecheck, tests, smoke, a build, look.sh) and how each
// last ended, and whether it edited a file after (then that check no longer speaks for the work); the screenshots it
// showed or looked at; and a check its report names that it never ran here. By rule, as intent.ts reads commands: no
// model, nothing the lane declares. Kept with its report on the board (`Report.proof`), and lane_land won't land a lane
// whose proof falls short (`shortOf`) unless told to.
//
// An edit is an edit tool's call, or a shell command that changes files or the branch: a rebase, merge, cherry-pick or
// pull, `sed -i`, a redirection into a file (`> src/a.ts`; not into /dev or /tmp). Not one that only writes a Markdown
// or text file (a changelog line after the checks): no check reads those. A check piped into another command
// (`pnpm test | tail`) without `pipefail` ends as the pipe's last command does, so how it went is read off its output:
// failed where it says so, passed where it says that, else unknown (`ProofCheck.unknown`), which falls short too.
import type { Proof, ProofCheck } from './shared.ts'
import { commandsOf, intentOf } from './intent.ts'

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
  const lines: string[] = []
  let ending: string | undefined
  for (const line of command.split('\n')) {
    if (ending !== undefined) { if (line.trim() === ending) ending = undefined; continue }
    // Each quote's insides blanked, its length kept: a place in what's left is that place in the line.
    const kept = line.replace(/'[^']*'|"(\\.|[^"\\])*"/g, (quoted) => `${quoted[0]}${' '.repeat(quoted.length - 2)}${quoted.at(-1)}`)
    lines.push(kept)
    const heredoc = /<<-?\s*(['"]?)([\w.-]+)\1/.exec(line)
    if (heredoc) ending = heredoc[2]
  }
  return lines.join('\n')
}

const GIT_EDITS = new Set(['rebase', 'merge', 'cherry-pick', 'am', 'apply', 'pull', 'revert', 'restore'])
const GIT_VALUED = ['-C', '-c', '--git-dir', '--work-tree', '--namespace']
const WRAPPED = /^(env|timeout|gtimeout|nice|nohup|time|command|exec|sudo)$/

/**
 * Whether a shell command changes files or the branch the lane works on: git's rebase, merge, cherry-pick, am, apply,
 * pull, revert or restore (not to abort one, nor `apply --check`), `reset --hard`, `checkout -- <file>`, `stash
 * pop|apply`; `sed -i`, `perl -i`; a redirection or `tee` into a file outside /dev and /tmp.
 */
export function editsFiles(command: string): boolean {
  const shell = unquoted(command)
  for (const [, target] of shell.matchAll(/(?<![&<>])>{1,2}\|?\s*([^\s;&|()<>]+)/g)) if (written(target!)) return true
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
        return true
      }
      if (sub === 'reset' && rest.includes('--hard')) return true
      if (sub === 'checkout' && rest.includes('--')) return true
      if (sub === 'stash' && (rest[0] === 'pop' || rest[0] === 'apply')) return true
      continue
    }
    if ((tool === 'sed' || tool === 'gsed' || tool === 'perl') && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) return true
    if (tool === 'tee' && args.some((a) => !a.startsWith('-') && written(a))) return true
  }
  return false
}

/** Whether writing to `target` changes the lane's work: not the null device, a descriptor, a temporary file or prose. */
const written = (target: string) => !/^(\/dev\/|\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\$\{?TMPDIR|&)/.test(target) && !PROSE.test(target)


/**
 * A command as a check is named by: its first line, without what only wraps it (`env -u X`, `timeout N`) or only trims
 * its output (`2>&1 | tail -20`), so the same check run again, piped or not, is one.
 */
export function checkLabel(command: string): string {
  let line = command.trim().split('\n')[0]!.trim().replace(/\s+\d?>&\d\b/g, '')
  const pipe = /(^|[^|])\|(?![|&])/.exec(unquoted(line))
  if (pipe) line = line.slice(0, pipe.index + pipe[1]!.length).trim()
  for (;;) {
    const next = line
      .replace(/^cd\s+\S+\s*(&&|;)\s*/, '')
      .replace(/^env(\s+-u\s+\S+|\s+\w+=\S*)+\s+/, '')
      .replace(/^timeout\s+\S+\s+/, '')
      .replace(/^(\w+=\S*\s+)+/, '')
    if (next === line) return line
    line = next
  }
}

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
      // A command that failed may have changed files before it did (a rebase stopped on a conflict).
      if (editsFiles(command)) edited = at
      const intent = intentOf(command)
      if (intent !== 'test' && intent !== 'build') continue
      const label = checkLabel(command)
      const output = textOf(message.content)
      const ended: Pick<ProofCheck, 'ok' | 'unknown'> = message.isError ? { ok: false }
        : !pipedBlind(command) ? { ok: true }
        : FAILED.test(output) ? { ok: false }
        : PASSED.test(output) ? { ok: true }
        : { ok: true, unknown: true }
      checks.delete(label)
      checks.set(label, { command: label, ...ended, at, ...(!ended.ok ? { last: lastLine(output) } : {}) })
    }
  }
  const list = [...checks.values()].map((c): ProofCheck => edited !== undefined && edited > c.at ? { ...c, stale: true as const } : c)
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
