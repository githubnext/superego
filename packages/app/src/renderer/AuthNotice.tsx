// One notice for each provider that rejected a machine's credentials, however many threads it stopped: what happened,
// how many wait, and signing in again (or retrying now). The threads go on by themselves once it's signed in again.
// Dismissed, it stays away until the provider rejects them again. At the sidebar's foot.
import { Button, IconButton, XIcon } from '@superegotools/ui'
import { isLive } from './machine-state.ts'
import { waitingPhrase } from '../shared/notifications.ts'
import { useRegistry } from './registry.tsx'
import { useLocalState } from './local-state.ts'
import { useMachines, useRejections, useShell } from './state.tsx'

/**
 * The notices dismissed (`<machine>/<provider>/<since>`, every machine's) once `dismissed` is: of the `known` machines'
 * (those whose rejections are heard now), only those still `rejected`, so the list doesn't grow; another's (offline,
 * say) stays until its rejections are known again.
 */
export function keptDismissed(list: readonly string[], known: readonly string[], rejected: readonly string[], dismissed: string): string[] {
  return [...list.filter((k) => rejected.includes(k) || !known.some((machine) => k.startsWith(`${machine}/`))), dismissed]
}

export function AuthNotice() {
  const machines = useMachines()
  const rejections = useRejections()
  const { signIn } = useShell()
  const dispatch = useRegistry().router.dispatch
  const [dismissed, setDismissed] = useLocalState<string[]>('auth.dismissed', [], { shared: true })
  // The machines whose rejections are known now: connected, and heard.
  const known = machines.filter((machine) => isLive(machine) && rejections[machine.id])
  const all = known.flatMap((machine) => rejections[machine.id]!.map((rejection) => ({
    machine, rejection, key: `${machine.id}/${rejection.provider}/${rejection.since}`,
  })))
  const shown = all.filter((notice) => !dismissed.includes(notice.key))
  if (!shown.length) return null
  const dismiss = (key: string) => setDismissed((list) => keptDismissed(list, known.map((m) => m.id), all.map((n) => n.key), key))

  return (
    <>
      {shown.map(({ machine, rejection, key }) => {
        const label = `${rejection.summary}${machine.remote ? ` on ${machine.label}` : ''}`
        return (
          <div key={key} className="service-notice auth-notice" role="status" aria-live="polite">
            <div className="auth-notice__head">
              <div className="service-notice__label" title={rejection.detail}>{label}.</div>
              <IconButton label="Dismiss" className="auth-notice__dismiss" onClick={() => dismiss(key)}><XIcon size={12} aria-hidden /></IconButton>
            </div>
            <div className="auth-notice__detail">{rejection.retrying ? 'Retrying…' : waitingPhrase(rejection.threads.length)}</div>
            <div className="service-notice__actions">
              <Button variant="primary" onClick={() => signIn(machine.id, rejection.provider)}>Sign in again</Button>
              <Button disabled={rejection.retrying} onClick={() => void dispatch('auth.retry', { provider: rejection.provider }, { machine: machine.id, source: 'notice' }).catch((error) => console.error(error))}>
                Retry now
              </Button>
            </div>
          </div>
        )
      })}
    </>
  )
}
