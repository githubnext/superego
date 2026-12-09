// Whether this app owns this computer's Superego: its daemon, the service that keeps it running and the command line
// (`~/.local/bin/<id>`) all run this app's install, not another's (a checkout, another copy of the app). Two installs
// on one computer fight over its daemon, so when another has a part of it the app says so, once, at the sidebar's foot,
// and offers to switch it all over to itself (`use`). Nothing is ever taken over unasked: "Leave it" is kept for those
// installs, and a developer running the app from a checkout beside another install says it once.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { foreignParts, homePath, installService, pidPath, uninstallService, type ForeignPart } from '@superego/daemon/client'
import { defineAction, obj, RpcError, type AppConfig, type Router } from '@superego/protocol'
import type { OwnerState } from '../shared/owner.ts'
import type { AppActionContext } from './app-endpoint.ts'
import type { commandLine } from './command-line.ts'
import { agentsAre, confirm } from './dialogs.ts'
import type { Machines } from './machines.ts'
import { waitUntil } from './wait.ts'

/** Its callbacks are never called while it's being made: what they reach may be made after it. */
export type OwnerOptions = {
  app: AppConfig
  dataDir: string
  headless: boolean
  /** Run by macOS from a temporary copy (translocation.ts): nothing is this copy's to take over; moving it comes first. */
  translocated: boolean
  machines: Pick<Machines, 'local' | 'working' | 'restartLocal' | 'daemonCommand'>
  cli: Pick<ReturnType<typeof commandLine>, 'install'>
  changed(state: OwnerState): void
}

export type Owner = ReturnType<typeof createOwner>

export function createOwner({ app: appConfig, dataDir, headless, translocated, machines, cli, changed }: OwnerOptions) {
  /** Where "Leave it" is kept: the installs it was said of. */
  const leftFile = join(dataDir, 'other-installs-left.json')
  const readLeft = (): string[] => {
    try { return JSON.parse(readFileSync(leftFile, 'utf8')) as string[] } catch { return [] }
  }
  let left = readLeft()
  let parts: ForeignPart[] = []
  let state: OwnerState = { foreign: [], left: false, phase: 'idle' }
  const set = (next: OwnerState) => {
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = next
    changed(state)
  }
  const installs = () => [...new Set(parts.map((part) => part.install))].sort()

  /** Look again: as this computer's daemon connects, and every few seconds (a service or command line written meanwhile). */
  function check() {
    const hello = machines.local()?.state === 'connected' ? machines.local()?.hello : undefined
    let problem: string | undefined
    try {
      parts = translocated ? [] : foreignParts({ app: appConfig }, { ours: machines.daemonCommand, ...(hello?.machine.command ? { running: hello.machine.command } : {}) })
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error)
      if (problem !== state.error) console.error("Couldn't tell which app runs this computer's daemon:", error)
      parts = []
    }
    const now = installs()
    const foreign = parts.map(({ part, install }) => ({ part, install: homePath(install) }))
    if (foreign.length && JSON.stringify(foreign) !== JSON.stringify(state.foreign)) {
      console.error(`Another install has this computer's ${parts.map((p) => `${p.part} (${p.install})`).join(', ')}`)
    }
    const { error: _, ...rest } = state
    // A switch that failed is said until the next one; a look that failed, until one doesn't.
    const error = state.phase === 'error' ? state.error : problem
    set({ ...rest, foreign, left: now.length > 0 && now.every((install) => left.includes(install)), ...(error ? { error } : {}) })
  }
  setInterval(check, 5000).unref()

  /** Whether the daemon this computer runs is another install's: its restarts aren't this app's to offer. */
  const daemonForeign = () => parts.some((part) => part.part === 'daemon')

  const daemonPid = () => {
    try { return Number(readFileSync(pidPath(dataDir), 'utf8')) || undefined } catch { return undefined }
  }
  const exited = (pid: number) => waitUntil(() => {
    try { process.kill(pid, 0) } catch { return true }
    return undefined
  }, 10_000, 'The other daemon did not stop. See daemon.log in the data dir.', 100)

  /**
   * Switch this computer over to this app: its service (rewritten to start this app's daemon), its command line, and
   * the daemon (stopped and started again from here). Restarting interrupts agents at work: asked first.
   */
  async function use(window?: BrowserWindow): Promise<OwnerState> {
    check()
    if (!parts.length || state.phase === 'switching') return state
    const service = parts.find((part) => part.part === 'service')
    const restart = service || daemonForeign()
    const busy = restart ? machines.working('local').length : 0
    if (busy && !headless && !await confirm({
      type: 'warning', buttons: ['Switch and Restart', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${agentsAre(busy)} working`,
      detail: `Switching restarts the daemon: agents stop mid-turn and pick up again after. Threads and their history are kept.`,
    }, window)) return state
    const { error: _, ...was } = state
    set({ ...was, phase: 'switching' })
    try {
      if (parts.some((part) => part.part === 'command-line')) cli.install()
      if (restart) {
        const link = machines.local()
        const pid = link?.hello?.machine.pid ?? daemonPid()
        // Not linked meanwhile, so nothing starts a daemon before the service is this app's.
        link?.stop()
        // Removing the other's service stops the daemon it runs; one it doesn't run is stopped here.
        if (service) uninstallService({ app: appConfig })
        if (pid) {
          try { process.kill(pid, 'SIGTERM') } catch { /* gone with its service */ }
          await exited(pid)
        }
        if (service) {
          const installed = installService({ app: appConfig }, { command: machines.daemonCommand, env: { ELECTRON_RUN_AS_NODE: '1' }, log: join(dataDir, 'daemon.log') })
          for (const note of installed.notes) console.error(note)
        }
        machines.restartLocal()
        await waitUntil(() => {
          const now = machines.local()
          return now?.state === 'connected' && now.hello && now.hello.machine.pid !== pid ? true : undefined
        }, 30_000, 'The daemon did not come back. See daemon.log in the data dir.')
      }
      const { error: _, ...rest } = state
      set({ ...rest, phase: 'idle' })
    } catch (error) {
      console.error('Switching to this app failed:', error)
      set({ ...state, phase: 'error', error: error instanceof Error ? error.message : String(error) })
    }
    check()
    return state
  }

  /** "Leave it": not said again of these installs. */
  function leave(): OwnerState {
    left = [...new Set([...left, ...installs()])]
    writeFileSync(leftFile, JSON.stringify(left))
    check()
    return state
  }

  function registerActions(router: Router<AppActionContext>) {
    router.register(defineAction({
      id: 'owner.use', title: `Run this computer's daemon and command line from this ${appConfig.name}`, runs: 'app', expose: ['ui'],
      params: obj({}),
      run: (_params, { window }) => use(window?.browser),
    }))
    router.register(defineAction({
      id: 'owner.leave', title: `Leave this computer's daemon to the other ${appConfig.name}`, runs: 'app', expose: ['ui'],
      params: obj({}),
      run: () => {
        if (!parts.length) throw new RpcError('invalid', 'Nothing here is another install\'s.')
        return leave()
      },
    }))
  }

  return {
    get state() { return state },
    check, daemonForeign, use, leave, registerActions,
  }
}
