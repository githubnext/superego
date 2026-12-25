// How a thread's work stands in git, for its suggestions (`ThreadState`): its folder's branch, what isn't committed,
// and what its upstream hasn't. Asked of git quickly; a folder that isn't a repository has none of it. For a draft's
// openers, a folder's recent commits and its open tk tickets too.
import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ThreadState } from './suggest.ts'

/** How long git may take: suggestions don't wait on a slow disk. */
const GIT_TIMEOUT = 3_000

/**
 * The state `git status --porcelain=v2 --branch` says: the branch (`(detached)` for none), the files changed and not
 * committed (untracked too), and the commits not pushed when the branch has an upstream.
 */
export function gitStateOf(porcelain: string): Pick<ThreadState, 'branch' | 'uncommitted' | 'unpushed'> {
  let branch = '(detached)'
  let uncommitted = 0
  let unpushed: number | undefined
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('# branch.head ')) branch = line.slice('# branch.head '.length)
    else if (line.startsWith('# branch.ab ')) unpushed = Number(/\+(\d+)/.exec(line)?.[1] ?? 0)
    else if (/^[12u?] /.test(line)) uncommitted++
  }
  return { branch, uncommitted, ...(unpushed !== undefined ? { unpushed } : {}) }
}

/** `cwd`'s git state, or none when it isn't in a repository (or git isn't there, or is too slow). */
export function gitState(cwd: string): Promise<Pick<ThreadState, 'branch' | 'uncommitted' | 'unpushed'> | undefined> {
  return new Promise((done) => execFile('git', ['-C', cwd, 'status', '--porcelain=v2', '--branch'], { timeout: GIT_TIMEOUT, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, out, err) => {
    // Not a repository is the common reason, and then there's nothing to say; anything else is logged. Either way the
    // suggestions go without it.
    if (error && !/not a git repository/i.test(String(err))) console.error(`suggestions: git status in ${cwd}:`, error)
    done(error ? undefined : gitStateOf(String(out)))
  }))
}

/** `cwd`'s newest commits' subjects, newest first: none when it isn't a repository (or has no commits yet). */
export function recentCommits(cwd: string, most = 8): Promise<string[]> {
  return new Promise((done) => execFile('git', ['-C', cwd, 'log', `-${most}`, '--format=%s'], { timeout: GIT_TIMEOUT }, (error, out, err) => {
    // Not a repository, or one with no commits yet: nothing to say. Anything else is logged; the openers go without.
    if (error && !/not a git repository|does not have any commits/i.test(String(err))) console.error(`suggestions: git log in ${cwd}:`, error)
    done(error ? [] : String(out).split('\n').map((s) => s.trim()).filter(Boolean))
  }))
}

/** A tk ticket as its file says it (`.tickets/<id>.md`): its status and priority (front matter) and its title (`# …`). */
export function ticketOf(markdown: string): { status: string; priority: number; title: string } | undefined {
  const head = /^---\n([\s\S]*?)\n---/.exec(markdown)
  const front = head?.[1]
  const title = /^# (.+)$/m.exec(markdown.slice(head?.[0].length ?? 0))?.[1]?.trim()
  if (front === undefined || !title) return undefined
  const field = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(front)?.[1]?.trim()
  return { status: field('status') ?? 'open', priority: Number(field('priority') ?? 2), title }
}

/** At most this many ticket files are read for a folder's open tickets: the most recently changed. */
export const TICKETS_READ = 200

/**
 * `cwd`'s open tk tickets (`.tickets/*.md`, not closed), most pressing first (in progress, then by priority), each in a
 * line: "[in progress] Fix the date parser", from the `TICKETS_READ` most recently changed. None where there's no
 * `.tickets` folder.
 */
export async function openTickets(cwd: string, most = 8): Promise<string[]> {
  const dir = join(cwd, '.tickets')
  let names: string[]
  try { names = (await readdir(dir)).filter((name) => name.endsWith('.md')) } catch (error) {
    // No tickets folder is the common case, and says nothing; anything else is logged, and the openers go without.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') console.error(`suggestions: reading ${dir}:`, error)
    return []
  }
  // A folder of thousands: only the most recently changed are read.
  if (names.length > TICKETS_READ) {
    const changed = await Promise.all(names.map((name) => stat(join(dir, name)).then((s) => s.mtimeMs, () => 0)))
    names = names.map((name, i) => ({ name, at: changed[i]! })).sort((a, b) => b.at - a.at).slice(0, TICKETS_READ).map(({ name }) => name)
  }
  const read = await Promise.all(names.map((name) => readFile(join(dir, name), 'utf8').then(ticketOf, (error: unknown) => {
    console.error(`suggestions: reading ticket ${name}:`, error)
    return undefined
  })))
  return read.filter((t) => t && t.status !== 'closed')
    .sort((a, b) => Number(b!.status === 'in_progress') - Number(a!.status === 'in_progress') || a!.priority - b!.priority)
    .slice(0, most).map((t) => `${t!.status === 'in_progress' ? '[in progress] ' : ''}${t!.title}`)
}
