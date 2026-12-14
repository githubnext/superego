import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { RpcError } from '@superegotools/protocol'

// The gap before a starting or returning thread is visible to list(). Reservations never
// wait on one another: a start can itself run hooks that archive another thread.
const starting = new Set<{ cwd: string }>()

// A delayed PTY exit remains a consumer even if archive stopped waiting for it.
const closing = new Set<{ cwd: string }>()
export async function closingShell(cwd: string, exited: Promise<unknown>) {
  const claim = { cwd }
  closing.add(claim)
  try { await exited } finally { closing.delete(claim) }
}

const removing = new Set<string>()
function within(root: string, cwd: string) {
  const rest = relative(root, cwd)
  return !isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`)
}

export async function usingFolder<T>(cwd: string, run: (move: (folder: string) => void) => Promise<T>) {
  const claim = { cwd }
  const move = (folder: string) => {
    if ([...removing].some(root => within(root, folder))) throw new RpcError('busy', 'This worktree is being removed')
    claim.cwd = folder
  }
  move(cwd)
  starting.add(claim)
  try { return await run(move) } finally { starting.delete(claim) }
}

export async function removingCheckout<T>(path: string, users: () => Promise<{ cwd: string }[]>, run: () => Promise<T>) {
  if (removing.has(path)) throw new Error('This worktree is being removed')
  removing.add(path)
  try {
    // Snapshot pending users first: they might become listed during the census.
    const pending = [...starting]
    if ([...pending, ...await users()].some(t => within(path, t.cwd))) throw new Error('Used by another thread')
    if ([...closing].some(t => within(path, t.cwd))) throw new Error('A terminal may still be running')
    if (await inUse(path)) throw new Error('A process may still be using it')
    return await run()
  } finally { removing.delete(path) }
}

/** Processes stops the jobs it owns in `archiving`. A remaining cwd or command match is a reason
 * to keep the worktree, never authority to signal a process. Failed inspections aren't empty lists. */
async function inUse(path: string) {
  const inspect = (command: string, args: string[]) => new Promise<string>((done, fail) => {
    execFile(command, args, { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, out, err) => {
      if (error || err.trim() || !out.trim()) fail(error ?? new Error(err.trim() || `${command} returned no processes`))
      else done(out)
    })
  })
  const paths = [path, await realpath(path)]
  const commands = await inspect('ps', ['-Aww', '-o', 'command='])
  if (paths.some(p => commands.includes(p))) return true
  const folders = await inspect('lsof', ['-w', '-a', '-d', 'cwd', '-n', '-P', '-Fpn'])
  if (!/^n\//m.test(folders)) throw new Error('Could not read working directories')
  return folders.split('\n').some(line => paths.some(p => line === `n${p}` || line.startsWith(`n${p}/`)))
}
