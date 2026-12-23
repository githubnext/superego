import { useState } from 'react'
import { PROFILE_DEVELOPMENT, type ProfileDevelopment } from '@superegotools/protocol'
import { Button } from '@superegotools/ui'
import { isLive } from './machine-state.ts'
import { useHeardValue } from './client.ts'
import { useRegistry } from './registry.tsx'
import { useMachines } from './state.tsx'

export function useLocalDesktop(target: string) {
  const machines = useMachines()
  if (target === 'local' && !window.superego.web) return machines.find(m => m.id === target && isLive(m))
}

export function DevelopmentButton({ dir, hash, start }: { dir: string; hash: string; start: boolean }) {
  const { router } = useRegistry()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // Both decisions are confirmed natively by the local daemon. Only its live value changes the status.
  const request = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await router.dispatch('profile.develop', { dir, hash, start }, { machine: 'local', source: 'profiles' })
    } catch (e) {
      console.error(`Profile development for ${dir}:`, e)
      setError((e as Error).message)
    } finally { setBusy(false) }
  }
  return (
    <div>
      <Button disabled={busy} onClick={() => void request()}>{start ? 'Develop for 1 hour…' : 'Stop development…'}</Button>
      {error && <div role="alert" className="setting__error">{error}</div>}
    </div>
  )
}

export function developmentStatus(active: ProfileDevelopment) {
  return `Development until ${new Date(active.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

/** Keep Stop within reach even if the profile disappears from Settings. */
export function DevelopmentNotice() {
  const active = useHeardValue<ProfileDevelopment>(useLocalDesktop('local'), PROFILE_DEVELOPMENT)
  if (!active) return null
  return (
    <div role="status" className="service-notice profile-development">
      <div className="service-notice__label" title={active.dir}>{active.dir.split('/').at(-4)} / {active.name}</div>
      <div className="service-notice__note">{developmentStatus(active)}</div>
      <div className="service-notice__actions"><DevelopmentButton key={active.expiresAt} dir={active.dir} hash={active.hash} start={false} /></div>
    </div>
  )
}
