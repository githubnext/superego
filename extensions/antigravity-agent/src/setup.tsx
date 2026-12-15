// On first-run setup, among what was found on the machine: Antigravity's agy, when it's installed there, and whether
// it's signed in (whether `agy models` lists the plan's models), asked again on Check again once the user has signed in.
// Using it makes the first of its models the machine's default: new threads then run on Antigravity, with the user's
// "antigravity" profile (made with the first of them).
import { useEffect, useRef, useState } from 'react'
import { SetupRow, useDispatch, type MachineEntry, type SetupFound } from '@superegotools/app/ui'
import { Button, TerminalIcon } from '@superegotools/ui'
import { about, CHECK, signedIn, type AgyCheck } from './shared.ts'

export function AntigravityFound({ machine, use }: { machine: MachineEntry; use(found: SetupFound): Promise<void> | void }) {
  const dispatch = useDispatch()
  const [status, setStatus] = useState<AgyCheck | { failed: string }>()
  const [checking, setChecking] = useState(false)
  const [using, setUsing] = useState(false)
  const usingRef = useRef(false)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const check = (live: () => boolean = () => true) => {
    setChecking(true)
    dispatch(CHECK, {}, { machine: machine.id, source: 'setup' }).then(
      (said) => { if (live()) setStatus(said as AgyCheck) },
      (error: Error) => { console.error('Asking whether Antigravity is signed in failed', error); if (live()) setStatus({ failed: error.message }) },
    ).finally(() => { if (live()) setChecking(false) })
  }
  useEffect(() => {
    let live = true
    check(() => live)
    return () => { live = false }
  }, [machine.id])
  if (!status || ('installed' in status && !status.installed)) return null
  const icon = <TerminalIcon size={14} />
  if ('failed' in status) return <SetupRow icon={icon} title="Antigravity" detail={<span className="setup__error">{status.failed}</span>} />
  const [first] = status.models
  if (!status.loggedIn) {
    return (
      <SetupRow icon={icon} title="Antigravity" detail={status.error ? signedIn(status) : 'Not signed in: run agy acp --login'}
        end={<Button disabled={checking} onClick={() => check()}>{checking ? 'Checking…' : 'Check again'}</Button>} />
    )
  }
  const detail = `${signedIn(status)} · experimental`
  // Signed in, yet offering no model to run on: nothing to use.
  if (!first) return <SetupRow icon={icon} title="Antigravity" detail={`${signedIn(status)}, but its plan lists no models`} />
  const pick = () => {
    if (usingRef.current) return
    usingRef.current = true
    setUsing(true)
    void Promise.resolve(use({ label: 'Antigravity', detail, model: `${about.name}/${first.value}` })).finally(() => {
      usingRef.current = false
      if (mounted.current) setUsing(false)
    })
  }
  return (
    <SetupRow icon={icon} title="Antigravity" detail={detail}
      end={<Button disabled={using} onClick={pick}>{using ? 'Using…' : 'Use'}</Button>} />
  )
}
