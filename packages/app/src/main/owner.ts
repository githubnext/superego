// Whether this app owns this computer's Superego: its daemon, the service that keeps it running and the command line
// (`~/.local/bin/<id>`) all run this app's install, not another's (a checkout, another copy of the app). Two installs
// on one computer fight over its daemon, so when another has a part of it the app says so, once, at the sidebar's foot,
// and offers to switch it all over to itself (`use`). Nothing is ever taken over unasked: "Leave it" is kept for those
// installs, and a developer running the app from a checkout beside another install says it once.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { foreignParts, homePath, serviceHealthAsync, takeOver, type ForeignPart } from '@superegotools/daemon/client'
import { defineAction, obj, RpcError, type AppConfig, type Router } from '@superegotools/protocol'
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
  const log = join(dataDir, 'daemon.log')
  /** The service's last run, when it failed (asked of launchd or systemd in the background: see `look`). */
  let failed: OwnerState['service']
  /** The service manager being asked (see `look`), until it answers. */
  let looking: Promise<void> | undefined
  let stopped = false
  /** Ask how the service has done, without blocking, and look again once it's said. */
  function look(pid: number | undefined) {
    if (looking || translocated || stopped) return
    looking = serviceHealthAsync({ app: appConfig }, pid).then((health) => {
      if (stopped) return
      const next = health?.failing ? { ...(health.lastExit ? { lastExit: health.lastExit } : {}), log: homePath(log) } : undefined
      if (JSON.stringify(next) === JSON.stringify(failed)) return
      if (next) console.error(`This computer's ${appConfig.name} service's last run failed${next.lastExit ? ` (exit ${next.lastExit})` : ''}. See ${log}.`)
      failed = next
      check()
    }, (error: unknown) => {
      if (!stopped) console.error("Couldn't ask how this computer's service has done:", error)
    }).finally(() => { looking = undefined })
  }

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
    const { error: _, service: __, ...rest } = state
    // A switch that failed is said until the next one, or nothing is another's any more; a look that failed, until one
    // doesn't.
    const phase = state.phase === 'error' && !parts.length ? 'idle' : state.phase
    const error = phase === 'error' ? state.error : problem
    set({ ...rest, phase, foreign, left: now.length > 0 && now.every((install) => left.includes(install)), ...(error ? { error } : {}), ...(failed && phase !== 'switching' ? { service: failed } : {}) })
    if (phase !== 'switching') look(hello?.machine.pid)
  }
  const every = setInterval(check, 5000)
  every.unref()

  /** Look no more; resolves once the service manager, if being asked, has answered (unheard). */
  async function stop() {
    stopped = true
    clearInterval(every)
    await looking
  }

  /** Whether the daemon this computer runs is another install's: its restarts aren't this app's to offer. */
  const daemonForeign = () => parts.some((part) => part.part === 'daemon')

  /**
   * Switch this computer over to this app: its service (rewritten to start this app's daemon), its command line, and
   * the daemon (stopped and started again from here). Restarting interrupts agents at work: asked first.
   */
  async function use(window?: BrowserWindow): Promise<OwnerState> {
    check()
    if (!parts.length || state.phase === 'switching') return state
    const { error: _, ...was } = state
    // Switching from here on, as it's asked: a second click meanwhile does nothing.
    set({ ...was, phase: 'switching' })
    const service = parts.find((part) => part.part === 'service')
    const restart = service || daemonForeign()
    const busy = restart ? machines.working('local').length : 0
    // Asked while agents work. Headless, there's nobody to ask: takeOver refuses.
    const now = busy > 0 && !headless && await confirm({
      type: 'warning', buttons: ['Switch and Restart', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${agentsAre(busy)} working`,
      detail: 'Switching restarts the daemon: agents stop mid-turn and pick up again after.',
    }, window)
    if (busy && !headless && !now) {
      set({ ...state, phase: 'idle' })
      return state
    }
    // A link stopped is stopped for good: linked again however the switch ends.
    let unlinked = false
    try {
      if (restart) {
        const link = machines.local()
        const hello = link?.state === 'connected' ? link.hello : undefined
        await takeOver({ app: appConfig }, {
          dataDir, working: busy, now,
          // Not linked meanwhile, so nothing starts a daemon before the service is this app's.
          before: () => { link?.stop(); unlinked = true },
          ...(service ? { service: { command: machines.daemonCommand, env: { ELECTRON_RUN_AS_NODE: '1' }, log } } : {}),
          ...(hello ? { pid: hello.machine.pid } : {}),
        }).then(({ installed }) => { for (const note of installed?.notes ?? []) console.error(note) })
        machines.restartLocal()
        unlinked = false
        await waitUntil(() => {
          const after = machines.local()
          return after?.state === 'connected' && after.hello && after.hello.machine.pid !== hello?.machine.pid ? true : undefined
        }, 30_000, `The daemon did not come back. See ${homePath(log)}.`)
      }
      if (parts.some((part) => part.part === 'command-line')) cli.install()
      const { error: _, ...rest } = state
      set({ ...rest, phase: 'idle' })
    } catch (error) {
      console.error('Switching to this app failed:', error)
      set({ ...state, phase: 'error', error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (unlinked) machines.restartLocal()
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
    check, daemonForeign, use, leave, registerActions, stop,
  }
}
