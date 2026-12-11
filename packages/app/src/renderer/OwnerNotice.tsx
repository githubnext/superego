// "This Mac's daemon runs from ~/dev/superego": another install (a checkout, another copy of the app) has this
// computer's daemon, the service that starts it or its command line (main/owner.ts). Use this app instead, or leave it
// be, which is kept. Also a service whose last run failed, with its log. At the sidebar's foot. A browser's page has no
// app to switch to.
import { useEffect, useState } from 'react'
import { Button } from '@superegotools/ui'
import { useApp, useRegistry } from './registry.tsx'
import type { OwnerState } from '../shared/owner.ts'
import { thisComputer } from '../shared/site-permissions.ts'
import { APP } from '../shared/app-settings.ts'

/** What the notice says of what another install has: its daemon first, then its service, else its command line. */
export function ownerLabel(state: OwnerState, id: string, platform: string): string | undefined {
  const computer = thisComputer(platform).replace(/^t/, 'T')
  const daemon = state.foreign.find((part) => part.part === 'daemon')
  if (daemon) return `${computer}'s daemon runs from ${daemon.install}`
  const service = state.foreign.find((part) => part.part === 'service')
  if (service) return `${computer}'s daemon service runs ${service.install}`
  const command = state.foreign[0]
  if (command) return `The ${id} command runs from ${command.install}`
  return state.service && `${computer}'s daemon service failed${exit(state.service)}`
}

const exit = ({ lastExit }: NonNullable<OwnerState['service']>) => lastExit ? ` (exit ${lastExit})` : ''

/** Where to read why the service failed: with how its last run ended when the label is of another install. */
const serviceFailure = (service: NonNullable<OwnerState['service']>, foreign: boolean) =>
  `${foreign ? `Its last run failed${exit(service)}. ` : ''}See ${service.log}.`

export function OwnerNotice() {
  const { id } = useApp()
  const [state, setState] = useState<OwnerState>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (window.superego.web) return
    let live = true
    const off = window.superego.onEvent((event) => { if (event.machine === APP && event.method === 'owner.changed') setState(event.params as OwnerState) })
    void (window.superego.call(APP, 'owner.get', {}) as Promise<OwnerState>).then(
      (next) => { if (live) setState((current) => current ?? next) },
      (e: Error) => { console.error('owner.get:', e); if (live) setError(e.message) })
    return () => { live = false; off() }
  }, [])
  const dispatch = useRegistry().router.dispatch
  const label = state && ownerLabel(state, id, navigator.platform)
  const switching = state?.phase === 'switching'
  const failed = state?.phase === 'error'
  const failure = error ?? state?.error
  const foreign = Boolean(state?.foreign.length)
  // While switching, the other's daemon is stopped and no part may be another's for a moment: said until it's done.
  if (!switching && !failure && (!label || (foreign && state!.left))) return null

  const run = (action: string) => {
    setError(undefined)
    void dispatch(action, {}, { machine: APP, source: 'notice' }).catch((e: Error) => {
      console.error(`${action}:`, e)
      setError(e.message)
    })
  }
  return (
    <div className="service-notice owner-notice" role="status" aria-live="polite">
      <div className="service-notice__label">
        {switching ? 'Switching to this app…' : failed ? 'Couldn\'t switch to this app' : label ?? 'Couldn\'t tell which app runs the daemon'}
      </div>
      {failure && <div className="service-notice__detail">{failure}</div>}
      {!switching && state?.service && <div className="service-notice__detail">{serviceFailure(state.service, foreign)}</div>}
      {foreign && !switching && (
        <div className="service-notice__actions">
          <Button variant="primary" onClick={() => run('owner.use')}>{failed ? 'Try again' : 'Use this app'}</Button>
          {!state!.left && <Button onClick={() => run('owner.leave')}>Leave it</Button>}
        </div>
      )}
    </div>
  )
}
