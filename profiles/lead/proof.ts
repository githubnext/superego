// A lane's proof: what it did to show its work is done, read off its own transcript rather than taken from its report.
// The checks it ran (a command whose intent is Test or Build: typecheck, tests, smoke, a build, look.sh) and how each
// last ended, and whether it edited a file after (then that check no longer speaks for the work); the screenshots it
// showed or looked at; and a check its report names that it never ran here. By rule, as intent.ts reads commands: no
// model, nothing the lane declares. Kept with its report on the board (`Report.proof`), and lane_land won't land a lane
// whose proof falls short (`shortOf`) unless told to.
import type { Proof, ProofCheck } from './shared.ts'
import { intentOf } from './intent.ts'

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

/**
 * Checks a report may name, each with what in a command runs it: one named in the report that no command of the lane's
 * ran is said (`unrun`).
 */
const NAMED: { name: string; said: RegExp; ran: RegExp }[] = [
  { name: 'typecheck', said: /\btype ?check(s|ed|ing)?\b|\btsc\b/i, ran: /\btypecheck\b|\btsc\b/ },
  { name: 'smoke', said: /\bsmoke\b/i, ran: /\bsmoke\b/ },
  { name: 'look.sh', said: /\blook\.sh\b/i, ran: /\blook\.sh\b/ },
  { name: 'lint', said: /\blint(s|ed|ing)?\b/i, ran: /\blint\b|\beslint\b|\bbiome\b/ },
]

/** A command as a check is named by: its first line, without what only wraps it (`env -u X`, `timeout N`). */
export function checkLabel(command: string): string {
  let line = command.trim().split('\n')[0]!.trim()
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
        if (!message.isError) edited = at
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
      const intent = intentOf(call.args.command)
      if (intent !== 'test' && intent !== 'build') continue
      const label = checkLabel(call.args.command)
      checks.delete(label)
      checks.set(label, { command: label, ok: !message.isError, at, ...(message.isError ? { last: lastLine(textOf(message.content)) } : {}) })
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

/**
 * Where a lane's proof falls short, in words, each a sentence for the lead and the board: a check that failed last, one
 * that ran before its last edit, one its report names that never ran. Nothing when it holds up (or there's no proof to
 * judge: a lane that changed no code ran no checks, and needn't have).
 */
export function shortOf(proof: Proof | undefined): string[] {
  if (!proof) return []
  return [
    ...proof.checks.filter((c) => !c.ok).map((c) => `\`${c.command}\` failed the last time it ran`),
    ...proof.checks.filter((c) => c.ok && c.stale).map((c) => `\`${c.command}\` ran before its last edit`),
    ...(proof.unrun ?? []).map((name) => `its report names ${name}, which it never ran`),
  ]
}
