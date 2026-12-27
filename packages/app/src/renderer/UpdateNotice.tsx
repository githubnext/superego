// "Superego 0.1.9 is ready": an update of the app downloaded (main/updates.ts), and a restart onto it. Never a modal.
// It shows a download someone asked for too, and a download or an install that failed; a check that failed only says
// so in Settings → App & CLI → About. At the sidebar's foot. A browser's page has no app to update.
import { useEffect, useState } from 'react'
import { Button } from '@superegotools/ui'
import { useApp, useRegistry } from './registry.tsx'
import type { DesktopRuntime, UpdateState } from '../shared/updates.ts'
import { APP } from '../shared/app-settings.ts'

export function useUpdates() {
  const [state, setState] = useState<UpdateState>()
  const [runtime, setRuntime] = useState<DesktopRuntime>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (window.superego.web) return
    let live = true
    const off = window.superego.onEvent((event) => { if (event.machine === APP && event.method === 'update.changed') setState(event.params as UpdateState) })
    void (window.superego.call(APP, 'update.get', {}) as Promise<UpdateState & { runtime?: DesktopRuntime }>).then(
      (next) => {
        if (live) { setRuntime(next?.runtime); setState((current) => current ?? next) }
      },
      (e: Error) => { console.error('update.get:', e); if (live) setError(e.message) })
    return () => { live = false; off() }
  }, [])
  return { state, runtime, error }
}

export function UpdateNotice() {
  const { name } = useApp()
  const { state, error: loadError } = useUpdates()
  const [actionError, setError] = useState<string>()
  const error = actionError ?? loadError
  const dispatch = useRegistry().router.dispatch
  if (!state && !error) return null
  const phase = state?.phase
  const shown = error || phase === 'ready' || phase === 'installing' || (phase === 'downloading' && state?.asked) ||
    (phase === 'error' && (state?.failed !== 'check' || state.asked))
  if (!shown) return null

  const run = (action: string) => {
    setError(undefined)
    void dispatch(action, {}, { machine: APP, source: 'notice' }).catch((e: Error) => {
      console.error(`${action}:`, e)
      setError(e.message)
    })
  }
  const label = phase === 'ready' ? `${name} ${state?.next} is ready`
    : phase === 'installing' ? 'Restarting…'
    : phase === 'downloading' ? 'Downloading an update…'
    : 'Update failed'
  const failure = error ?? state?.error
  return (
    <div className="service-notice update-notice" role="status" aria-live="polite">
      <div className="service-notice__label">{label}</div>
      {failure && <div className="service-notice__detail">{failure}</div>}
      {(phase === 'ready' || phase === 'error') && (
        <div className="service-notice__actions">
          {phase === 'ready'
            ? <Button variant="primary" onClick={() => run('app.update.install')}>Restart</Button>
            : <Button onClick={() => run('app.update.check')}>Try again</Button>}
        </div>
      )}
    </div>
  )
}
