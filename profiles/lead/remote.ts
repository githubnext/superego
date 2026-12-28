// Lanes on other machines, as Lead's daemon half reaches them: which machine a name means and whether lanes may run
// there, what the lead keeps of each lane there (`Remote`), the brief's landing footer, the words a lane there is named
// in (it can't be linked: a link names a thread of the reader's machine), and git here. Its reports are worded as
// Thread reports words a lane's here (`describeReport`, from 'superego', in lead.ts: this file takes only its types).
import { execFile } from 'node:child_process'
import type { MachineEntry } from 'superego'
import type { Proof } from './shared.ts'

/**
 * A lane on another machine, as its lead keeps it (`State.remote`, by `remoteKey`): the machine by its daemon id (stable
 * across links), its thread there, its title and project, when it started, and the activity (`activeAt`) its last
 * report and its last stall were of, so each is told once, restarts too. `archived`: when the lead was told it was
 * archived there with work not landed here (kept for that work, until it's landed, unarchived or let go). `taken`: the
 * user took it over there (wrote to it), so it's no longer reported. `proof`: its last report's (proof.ts).
 */
export type Remote = {
  machine: string; thread: string; title: string; project: string; at: number; reported?: number; warned?: number; archived?: number; taken?: boolean; proof?: Proof
  /** A takeover seen before this handback must not be posted afterwards. */
  handbacks?: number
  /** Its last report: how it ended and what it said (its Proof flag's), and whether it's landed here since (`landed`). */
  outcome?: 'done' | 'error' | 'question'; said?: string; landed?: true
}

export { isRemoteKey, remoteKey } from './shared.ts'

/** What a lane there needs of its daemon: threads started for a thread here, and what they're doing. */
const FEATURES = ['parent-at', 'thread-activity']

/** A machine this one reaches, by its link id, daemon id, label or hostname. */
export function machineNamed(machines: readonly MachineEntry[], name: string): MachineEntry | undefined {
  const wanted = name.trim().toLowerCase()
  return machines.find((m) => m.id === name || m.machine?.id === name) ??
    machines.find((m) => m.label.toLowerCase() === wanted || m.machine?.hostname.toLowerCase() === wanted)
}

/**
 * Whether the "Lanes may run on" setting allows `machine`: empty, every machine this one reaches; `none`, none; else
 * the machines it names, comma-separated (labels, hostnames or ids).
 */
export function mayRunOn(setting: string | null | undefined, machine: MachineEntry) {
  const names = (setting ?? '').split(',').map((n) => n.trim()).filter(Boolean)
  if (!names.length) return true
  if (names.length === 1 && names[0]!.toLowerCase() === 'none') return false
  return names.some((n) => machineNamed([machine], n))
}

/** Whether a machine an extension owns rests: only the user wakes it, and what's asked of it waits until they do. */
export const resting = (machine: Pick<MachineEntry, 'state'> | undefined) => machine?.state === 'asleep' || machine?.state === 'waking'
/** That it rests, and what the lead is to do about it. */
export const restingWords = (machine: MachineEntry) => machine.state === 'waking'
  ? `${machine.label} is waking: try again in a moment`
  : `${machine.label} is asleep: only the user can wake it, so ask them to${machine.sleep?.problem ? ` (${machine.sleep.problem})` : ''}`
/** A lane can't start on a machine as it rests. */
export class Resting extends Error {
  readonly machine: MachineEntry
  constructor(machine: MachineEntry, words = restingWords(machine)) { super(words); this.machine = machine }
}

/** The machine a lane may start on now, by name: refused, saying why, unless it's reached, allowed, connected and new enough. */
export function laneMachine(machines: readonly MachineEntry[], name: string, setting: string | null | undefined): MachineEntry & { machine: { id: string; hostname: string } } {
  // One that belongs to a thread is no other's to run lanes on.
  machines = machines.filter((m) => m.thread === undefined)
  const found = machineNamed(machines, name)
  if (!found) throw new Error(`No machine ${name} here${machines.length ? `: ${machines.map((m) => m.label).join(', ')}` : '; this machine reaches no others'}`)
  if (!mayRunOn(setting, found)) throw new Error(`Lanes may not run on ${found.label} (Settings → Agents & Profiles → Lanes may run on)`)
  if (found.machine && resting(found)) throw new Resting(found)
  if (found.state !== 'connected' || !found.machine) throw new Error(`${found.label} is ${found.state}${found.error ? ` (${found.error})` : ''}: lanes can't start there now`)
  const missing = FEATURES.filter((f) => !found.features?.includes(f))
  if (missing.length) throw new Error(`${found.label} runs a Superego too old for lanes (it lacks ${missing.join(', ')}): update it there`)
  return found as MachineEntry & { machine: { id: string; hostname: string } }
}

/** An error from a machine or its git, as the lead reads it: its message, its hint, and a `via` machine's refusal in words. */
export function machineError(error: unknown, label: string) {
  // An RpcError's, read by shape: this file takes only types from 'superego', so tests import it as it is.
  const { kind, hint } = (error ?? {}) as { kind?: unknown; hint?: unknown }
  if (kind === 'unsupported') {
    return new Error(`Lanes can't run on ${label}: it's reached through a command, not ssh, so git can't reach its checkout. Only machines reached over ssh take lanes for now`)
  }
  if (error instanceof Error && typeof hint === 'string' && hint) return new Error(`${error.message} (${hint})`)
  return error instanceof Error ? error : new Error(String(error))
}

/** A thread here, as a link the lead reads (a lane there can't be linked: `named`). */
export const linkTo = (t: { id: string; title: string }) => `[${t.title.replace(/[[\]]/g, '')}](thread:${t.id})`

/** A lane there, named in words: `"Fix dates" (thread 7 on workbox)`. */
export const named = (lane: { title: string; thread?: string; id?: string }, label: string) =>
  `"${lane.title.replace(/"/g, "'")}" (thread ${lane.thread ?? lane.id} on ${label})`

/**
 * What a remote lane's brief ends with when it works in a worktree: how its work lands. It never merges or pushes;
 * the lead lands it (`lane_land`).
 */
export const landingFooter = (mirror: string, here: string) => [
  '---',
  `The thread that started you runs on another machine (${here}). Its main branch is mirrored here as \`${mirror}\`, kept current as it moves, and your worktree starts from it.`,
  `To land your work: rebase onto \`${mirror}\` once, right before you report, run the project's before-merging checks here, commit, and report. Never merge into main and never push: the thread that started you lands it from your branch, and rebases it itself if main moved on since, unless that conflicts.`,
].join('\n')

/**
 * The main checkout of the repository `dir` is in (the first `git worktree list` names, as AGENTS.md has it), its main
 * branch (`main`, else `master`) and the branch it's on now ('' when detached).
 */
export async function mainCheckout(dir: string): Promise<{ path: string; branch: string; on: string }> {
  const path = /^worktree (.+)$/m.exec(await git(dir, 'worktree', 'list', '--porcelain'))?.[1]
  if (!path) throw new Error(`${dir} isn't in a git repository`)
  const has = (branch: string) => git(path, 'rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`).then(() => true, () => false)
  const branch = await has('main') ? 'main' : await has('master') ? 'master' : undefined
  if (!branch) throw new Error(`${path} has no main branch (main or master)`)
  // Detached: no branch, which a failing symbolic-ref says.
  const on = await git(path, 'symbolic-ref', '-q', '--short', 'HEAD').catch(() => '')
  return { path, branch, on }
}

/** The main checkout of `dir`'s repository, refused unless it's on its main branch: what's mirrored and landed on. */
export async function onMain(dir: string) {
  const main = await mainCheckout(dir)
  if (main.on !== main.branch) {
    throw new Error(`The main checkout ${main.path} is on ${main.on ? `branch ${main.on}` : 'a detached HEAD'}, not ${main.branch}: switch it back to ${main.branch} first`)
  }
  return main
}

/** The paths `git status` says are uncommitted in `cwd` (changed, added or untracked). */
export async function uncommitted(cwd: string) {
  const out = await gitRaw(cwd, 'status', '--porcelain', '-z', '--untracked-files=all')
  const paths: string[] = []
  const entries = out.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    if (entry.length < 4) continue
    paths.push(entry.slice(3))
    // A rename or copy names where it came from next: that path is touched too.
    if (entry[0] === 'R' || entry[0] === 'C') paths.push(entries[++i]!)
  }
  return paths
}

/** A list of paths in a line, the first few: `a.ts, b.ts and 3 more`. */
export function someOf(paths: readonly string[], most = 5) {
  const shown = paths.slice(0, most).map((p) => `\`${p}\``)
  return paths.length > most ? `${shown.join(', ')} and ${paths.length - most} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown.join('')
}

/** git in `cwd`, its output trimmed; a failure rejects with what git said. */
export const git = (cwd: string, ...args: string[]) => gitRaw(cwd, ...args).then((out) => out.trim())
/** git in `cwd`, its output as it is (a status's leading space kept). */
function gitRaw(cwd: string, ...args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message))
      else resolve(stdout)
    })
  })
}
/** Whether commit `a` is `b` or comes before it; a failing git (a commit it doesn't have) rejects. */
export function isAncestor(cwd: string, a: string, b: string) {
  return new Promise<boolean>((resolve, reject) => {
    execFile('git', ['-C', cwd, 'merge-base', '--is-ancestor', a, b], { encoding: 'utf8' }, (error, _, stderr) => {
      if (!error) resolve(true)
      else if (error.code === 1) resolve(false)
      else reject(new Error(stderr.trim() || error.message))
    })
  })
}

/** How much of what a lane there says it decided is passed on. */
const DECIDED = { lines: 12, chars: 400 }
/**
 * What a lane's report says it decided: the items under its own "Decided:" (a heading, bold, or plain), or what follows it
 * on the line. Decisions' `decide` has a lane started from another machine write that.
 */
export function decidedIn(report: string): string[] {
  const lines = report.split('\n')
  for (const [i, line] of lines.entries()) {
    const head = /^\s*(#+\s*|>\s*)?[*_]*decided[*_]*\s*(:?)[*_]*\s*(.*)$/i.exec(line)
    if (!head || !(head[2] || (head[1] && !head[3]))) continue
    const items: string[] = head[3] ? [head[3]] : []
    if (!items.length) for (const next of lines.slice(i + 1)) {
      const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(next)
      if (item) items.push(item[1]!)
      else if (next.trim() && /^\s/.test(next) && items.length) items[items.length - 1] += ` ${next.trim()}`
      else if (next.trim()) break
    }
    return items.map((item) => item.trim()).filter((item) => item && !/^(none|nothing|n\/a)\b.{0,20}$/i.test(item))
      .slice(0, DECIDED.lines).map((item) => item.length > DECIDED.chars ? `${item.slice(0, DECIDED.chars - 1)}…` : item)
  }
  return []
}
/** Those, for the lead to take one by one: its list and its board have nothing of them until it does. */
export function decidedWords(report: string, lane: string): string {
  const items = decidedIn(report)
  return items.length ? `\n\nIt decided ${items.length === 1 ? '1 thing' : `${items.length} things`}, on its own machine's list. It found each worth the user knowing: record each now with decide, from the words here, \`about: ["${lane}"]\`. Pass over one only if it's on record already or no defining decision (an implementation detail), and name it in your reply.\n${items.map((item, i) => `${i + 1}. ${item}`).join('\n')}` : ''
}
