// Over the composer of an Antigravity thread waiting for `agy` to be signed in on its machine: the way to sign in
// (`agy acp --login`, in a terminal beside the thread that Superego opens and leaves to the user), and a look again once
// it is. The thread goes on by itself once `agy` is signed in; Check again only saves waiting for the next look.
import { useState } from 'react'
import { useDispatch, useValue, type SlotProps } from '@superegotools/app/ui'
import { Button } from '@superegotools/ui'
import { about, CHECK, SIGNED_OUT, TERMINAL, type AgyCheck } from './shared.ts'

export function SignInNotice({ machine, thread }: SlotProps['composer.above']) {
  const waits = useValue<boolean>(machine, SIGNED_OUT, { scope: thread.id })
  const dispatch = useDispatch()
  const [error, setError] = useState<string>()
  const [looking, setLooking] = useState(false)
  if (!waits || thread.archived) return null
  const on = { machine: machine.id, source: about.name }
  const terminal = () => {
    setError(undefined)
    dispatch(TERMINAL, { thread: thread.id }, on).catch((e: Error) => { console.error('Opening agy acp --login in a terminal failed', e); setError(e.message) })
  }
  const look = () => {
    setError(undefined)
    setLooking(true)
    dispatch(CHECK, {}, on).then(
      (found) => {
        setLooking(false)
        const check = found as AgyCheck
        if (!check.installed) setError("Antigravity's agy isn't installed here.")
        else if (!check.loggedIn) setError(check.error ?? 'Still not signed in.')
      },
      (e: Error) => { console.error('Looking at Antigravity failed', e); setLooking(false); setError(e.message) })
  }
  return (
    <div className="service-notice antigravity-agent-signin" role="status" aria-live="polite">
      <div className="service-notice__label">Antigravity isn’t signed in{machine.id === 'local' ? '' : ` on ${machine.label}`}.</div>
      <div className="service-notice__actions">
        <Button variant="primary" onClick={terminal}>Sign in to Antigravity</Button>
        <Button onClick={look} disabled={looking}>{looking ? 'Looking…' : 'Check again'}</Button>
      </div>
      {error && <div className="service-notice__detail">{error}</div>}
    </div>
  )
}
