// What the window-wide list (schedules-page) shares: each machine's schedules watched, how each stands, and pausing
// and resuming one.
import { useState } from 'react'
import { useDispatch, useValueState, type MachineEntry } from '@superegotools/app/ui'
import { ACTIONS, ALL_VALUE, PROBLEM_VALUE, type Schedule } from './shared.ts'

/** Both answers must be fresh before a machine offers controls. */
export function useLiveSchedules(machine: MachineEntry) {
  const schedules = useValueState<Schedule[]>(machine, ALL_VALUE)
  const trouble = useValueState<string>(machine, PROBLEM_VALUE)
  const error = [schedules.error && `Couldn’t load schedules: ${schedules.error.message}`,
    trouble.error && `Couldn’t check for schedule errors: ${trouble.error.message}`].filter(Boolean).join(' ')
  if (error) return { problem: error, list: undefined }
  if (schedules.kept || trouble.kept || schedules.value === undefined || trouble.value === undefined) return { problem: null, list: undefined }
  return { problem: trouble.value || (schedules.value === null ? 'Schedules unavailable.' : null), list: schedules.value }
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
export function status(s: Schedule, compact = false) {
  if (s.command?.asks) return 'Waiting for your OK'
  if (s.paused) return 'Paused'
  if (s.pending?.process) return s.error ? 'Waiting for result' : 'Running'
  if (s.pending) return 'Waiting for thread'
  if (s.next === null) return 'No next run'
  if (compact) return date.format(s.next)
  return 'at' in s.when ? date.format(s.next) : `${s.said} · Next ${date.format(s.next)}`
}

export function useToggle(machine: string, s: Schedule) {
  const dispatch = useDispatch()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const toggle = async () => {
    setBusy(true)
    setError(undefined)
    const action = s.paused ? ACTIONS.resume : ACTIONS.pause
    try {
      await dispatch(action, { id: s.id }, { machine })
    } catch (e) {
      console.error(`${action} failed:`, e)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, toggle }
}
