// One notice for each machine waiting on a browser sign-in check (Tailscale SSH check mode): opens the auth URL in the
// system browser (desktop) or a new tab (mobile/web), or retries to get a fresh URL. Dismissed, it stays away until the
// auth URL changes, and clears automatically once the machine connects. At the sidebar's foot.
import { useState } from 'react'
import { Button, IconButton, XIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { APP } from '../shared/app-settings.ts'
import { useLocalState } from './local-state.ts'
import { nounOf } from './machine-state.ts'
import { useRegistry } from './registry.tsx'
import { useMachines } from './state.tsx'

/** Only open validated https:// URLs in a new tab / external browser. */
export function safeAuthUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && url.hostname ? url.toString() : undefined
  } catch {
    return undefined
  }
}

export function machineAuthUrl(machine: MachineEntry | undefined) {
  return machine?.state === 'needs-login' ? safeAuthUrl(machine.authUrl) : undefined
}

export function openAuthUrl(url: string) {
  const safe = safeAuthUrl(url)
  if (safe) window.open(safe, '_blank', 'noopener,noreferrer')
}

export const startCase = (words: string) => words.startsWith('the ') ? `T${words.slice(1)}` : words

export function Retry({ machine }: { machine: MachineEntry }) {
  const dispatch = useRegistry().router.dispatch
  const [failure, setFailure] = useState<string>()
  const retry = async () => {
    setFailure(undefined)
    try {
      // One an extension looks after is this computer's daemon's alone to link to: it asks how it stands, and brings it up.
      if (machine.owner) await dispatch('machine.wake', { id: machine.id }, { machine: 'local', source: 'notice' })
      else await dispatch('machine.reconnect', { id: machine.id }, { machine: APP, source: 'notice' })
    } catch (error) {
      console.error(error)
      setFailure(String(error))
    }
  }
  return <>
    <Button onClick={retry}>Retry</Button>
    {failure && <span role="alert">{failure}</span>}
  </>
}

/** The selected machine can be known before this window has any of its threads. */
export function ThreadConnection({ machine }: { machine: MachineEntry }) {
  const authUrl = machineAuthUrl(machine)
  const connecting = machine.state === 'connecting'
  return <div className="thread__connection" role="status">
    {authUrl ? <>
      <span>{machine.label}</span>
      <Button variant="primary" onClick={() => openAuthUrl(authUrl)}>Sign in to Tailscale</Button>
    </> : <span title={machine.error}>{connecting ? `Connecting to ${nounOf(machine)}…` : machine.errorKind === 'deleting' ? machine.error : `${startCase(nounOf(machine))} is offline`}</span>}
    {!connecting && machine.state !== 'disabled' && machine.errorKind !== 'deleting' && <Retry machine={machine} />}
  </div>
}

export function MachineAuthNotice() {
  const machines = useMachines()
  const [dismissed, setDismissed] = useLocalState<string[]>('machineAuth.dismissed', [], { shared: true })
  const all = machines.flatMap((machine) => {
    const authUrl = machineAuthUrl(machine)
    return authUrl ? [{ machine, authUrl, key: `${machine.id}/${authUrl}` }] : []
  })
  const shown = all.filter((notice) => !dismissed.includes(notice.key))
  if (!shown.length) return null
  // Only those still waiting on the same URL are kept dismissed: a fresh URL shows again, and the list doesn't grow.
  const dismiss = (key: string) => setDismissed((list) => [...list.filter((k) => all.some((n) => n.key === k)), key])

  return (
    <>
      {shown.map(({ machine, authUrl, key }) => (
        <div key={key} className="service-notice auth-notice machine-auth-notice" role="status" aria-live="polite" data-machine={machine.id}>
          <div className="auth-notice__head">
            <div className="service-notice__label" title={machine.error ?? authUrl}>{machine.label} needs Tailscale sign-in</div>
            <IconButton label="Dismiss" className="auth-notice__dismiss" onClick={() => dismiss(key)}><XIcon size={12} aria-hidden /></IconButton>
          </div>
          <div className="service-notice__actions">
            <Button variant="primary" onClick={() => openAuthUrl(authUrl)}>Open sign-in</Button>
            <Retry machine={machine} />
          </div>
        </div>
      ))}
    </>
  )
}
