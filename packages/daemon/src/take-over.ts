// Taking this computer's daemon over from another install (a checkout, another copy of the app): the app's "Use this
// app" and `<id> daemon install --replace` both do it here, the same way. The service is one file and one label, whoever
// wrote it, so this install's is written over the other's: there's never a moment with none for a client to start. Then
// the other's daemon is stopped (by its service, and by a signal when it's known for sure which process it is), waited
// on, and this install's service started. Nothing blocks: the app's main process runs it.
import { join } from 'node:path'
import { RpcError } from '@superegotools/protocol'
import { dataDirOwner } from './claim.ts'
import { installServiceAsync, serviceJobAsync, startServiceAsync, stopServiceAsync, type ServiceContext, type ServiceInstall, type ServiceOptions } from './service.ts'

/** How long the other daemon is given to stop: it closes first, and its agents with it. */
export const TAKE_OVER_WAIT = 60_000

export type TakeOverOptions = {
  dataDir: string
  /**
   * This install's service, written over the other's. Without, the other's daemon is only stopped, for the caller to
   * start its own (no service is installed, or it's this install's already).
   */
  service?: ServiceOptions
  /** The running daemon's pid, as a hello on a live connection said. Without, the folder's owner's (`dataDirOwner`). */
  pid?: number
  /** Agents working in the other's daemon: it isn't stopped under them unless `now` (asked, or `--now`). */
  working: number
  now: boolean
  /** What to do about agents working, for the refusal. */
  hint?: string
  /** Run once it's going ahead, before anything is touched: the app lets its link go, so it starts no daemon meanwhile. */
  before?(): void
  wait?: number
}

export type TakeOver = { installed?: ServiceInstall; stopped: number[] }

/** Take this computer's daemon (and its service, with `service`) over from another install. See the top of the file. */
export async function takeOver(context: ServiceContext, options: TakeOverOptions): Promise<TakeOver> {
  const { dataDir, service, working, now } = options
  if (working && !now) {
    throw new RpcError('busy', `${working === 1 ? 'An agent is' : `${working} agents are`} working in the other install's daemon.`, options.hint ? { hint: options.hint } : {})
  }
  options.before?.()
  // Only a process known to be the daemon is signalled: one a pid file merely names may be anything by now.
  const pid = options.pid !== undefined && isAlive(options.pid) ? options.pid : dataDirOwner(dataDir)?.pid
  const waited = new Set(pid ? [pid] : [])
  let installed: ServiceInstall | undefined
  if (service) {
    // The service's own daemon, as its manager says: stopped by it.
    const job = await serviceJobAsync(context)
    if (job?.pid) waited.add(job.pid)
    installed = await installServiceAsync(context, service)
    try { await stopServiceAsync(context) } catch (error) {
      throw new Error(`Takeover incomplete after writing the new service file. ${error instanceof Error ? error.message : error}`, { cause: error })
    }
  }
  if (pid) {
    try { process.kill(pid, 'SIGTERM') } catch { /* gone with its service */ }
  }
  const left = await untilExited([...waited], options.wait ?? TAKE_OVER_WAIT)
  if (left.length) {
    throw new Error(`The other daemon (pid ${left.join(', ')}) is still running after ${Math.round((options.wait ?? TAKE_OVER_WAIT) / 1000)}s. See ${join(dataDir, 'daemon.log')}.`)
  }
  if (service && !(await startServiceAsync(context))) throw new Error(`Couldn't start the ${installed!.kind} service ${installed!.file}.`)
  return { ...(installed ? { installed } : {}), stopped: [...waited] }
}

/** Whether `pid` is a process (one of another user's counts). */
export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Wait until each of `pids` has exited, or `ms` passed: answers those still running. */
export async function untilExited(pids: number[], ms: number): Promise<number[]> {
  const end = Date.now() + ms
  for (;;) {
    const left = pids.filter(isAlive)
    if (!left.length || Date.now() > end) return left
    await new Promise((done) => setTimeout(done, 100))
  }
}
