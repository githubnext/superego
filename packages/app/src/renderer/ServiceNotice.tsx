// "Restart required": the daemon runs older code than is installed. Outside the transcript and never a
// modal: restart now, when idle, or later (which leaves a quiet reminder). At the sidebar's foot.
import { useEffect, useState } from 'react'
import { Button } from '@superegotools/ui'
import { useRegistry } from './registry.tsx'
import type { ServiceAction, ServiceState } from '../shared/service.ts'
import { APP } from '../shared/app-settings.ts'

export function ServiceNotice() {
  const [state, setState] = useState<ServiceState>()
  useEffect(() => {
    let live = true
    const off = window.superego.onEvent((event) => { if (event.machine === APP && event.method === 'service.changed') setState(event.params as ServiceState) })
    void (window.superego.call(APP, 'service.get', {}) as Promise<ServiceState>).then((next) => { if (live) setState((current) => current ?? next) })
    return () => { live = false; off() }
  }, [])
  const dispatch = useRegistry().router.dispatch
  if (!state || state.phase === 'current') return null

  const act = (action: ServiceAction) => void dispatch('service.act', { action }, { machine: APP, source: 'notice' }).catch((error: Error) => {
    setState((current) => current && { ...current, phase: 'error', deferred: false, error: error.message })
  })
  const restarting = state.phase === 'restarting'
  const waiting = state.phase === 'waiting'
  const label = restarting ? 'Restarting…' : waiting ? 'Restart when idle' : state.phase === 'error' ? 'Restart failed' : 'Restart required'
  const detail = state.error ?? (waiting
    ? 'The daemon restarts once no agent is working.'
    : 'The daemon runs older code than is installed. Restarting keeps threads and their history.')

  if (state.deferred) {
    return <div className="service-notice restart-notice is-deferred"><Button title={detail} onClick={() => act('review')}>Restart required…</Button></div>
  }
  return (
    <div className="service-notice restart-notice" role="status" aria-live="polite">
      <div className="service-notice__label" title={detail}>{label}</div>
      {state.phase === 'error' ? <div className="service-notice__detail">{state.error}</div> : null}
      {!restarting && (
        <div className="service-notice__actions">
          {!waiting && (state.busy
            ? <Button onClick={() => act('restart')}>Restart when idle</Button>
            : <Button variant="primary" onClick={() => act('restart')}>{state.phase === 'error' ? 'Try again' : 'Restart now'}</Button>)}
          {(waiting || state.busy) && <Button onClick={() => act('interrupt')} title="Stops working agents now; they resume after the restart">Now…</Button>}
          <Button onClick={() => act('later')}>{waiting ? 'Cancel' : 'Later'}</Button>
        </div>
      )}
    </div>
  )
}
