// A window-wide view of the schedules each connected daemon owns. The sidebar stays live even with the page closed.
import { useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { defineUiExtension, has, useDispatch, useMachines, useSelection, useThreads, useValueState, type MachineEntry } from '@superegotools/app/ui'
import { ACTIONS, ALL_VALUE, PROBLEM_VALUE, type Schedule } from '@superegotools/schedules/shared'
import { Button, ClockIcon } from '@superegotools/ui'
import { about } from './shared.ts'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(api) {
    api.destination({ id: about.name, label: 'Schedules', icon: <ClockIcon size={15} aria-hidden />, count: Count, component: Page })
  },
})

const enabled = (machine: MachineEntry) => has(machine, 'ext:schedules')
const useConnected = () => useMachines().filter((m) => m.state === 'connected')

function Count() {
  const [total, setTotal] = useState(0)
  return <>{useConnected().filter(enabled).map((machine) => <Contribution key={machine.id} machine={machine} setTotal={setTotal} />)}{total}</>
}

// One hook per machine, withdrawing its contribution when it changes, disconnects or turns Schedules off.
function Contribution({ machine, setTotal }: { machine: MachineEntry; setTotal: Dispatch<SetStateAction<number>> }) {
  const schedules = useValueState<Schedule[]>(machine, ALL_VALUE)
  const list = schedules.error || schedules.kept ? undefined : schedules.value
  const active = list?.filter((s) => !s.paused && !s.command?.asks && s.held === undefined).length ?? 0
  useLayoutEffect(() => {
    setTotal((n) => n + active)
    return () => setTotal((n) => n - active)
  }, [active, setTotal])
  return null
}

function Page() {
  const machines = useConnected()
  return (
    <div className="schedules-page">
      <div className="schedules-page__list">
        {!machines.length && 'No machines connected.'}
        {machines.map((machine) => (
          <section key={machine.id}>
            {machines.length > 1 && <h3>{machine.label}</h3>}
            {enabled(machine) ? <Schedules machine={machine} /> : 'Schedules is off. Turn it on in Settings → Extensions & MCP.'}
          </section>
        ))}
      </div>
    </div>
  )
}

function Schedules({ machine }: { machine: MachineEntry }) {
  const schedules = useValueState<Schedule[]>(machine, ALL_VALUE)
  const trouble = useValueState<string>(machine, PROBLEM_VALUE)
  const threads = useThreads(machine.id)
  if (schedules.error || trouble.error) return <>
    {schedules.error && <div role="alert">Couldn’t load schedules: {schedules.error.message}</div>}
    {trouble.error && <div role="alert">Couldn’t check for schedule errors: {trouble.error.message}</div>}
  </>
  const { value: list } = schedules
  const { value: problem } = trouble
  if (schedules.kept || trouble.kept || list === undefined || problem === undefined) return 'Loading…'
  if (!list?.length) {
    if (problem || list === null) return <div role="alert">{problem || 'Schedules unavailable.'}</div>
    return 'No schedules yet.'
  }
  return <>
    {problem && <div role="alert">{problem}</div>}
    {list.map((s) => <Row key={s.id} machine={machine.id} schedule={s} title={threads?.find((t) => t.id === s.thread)?.title ?? s.thread} />)}
  </>
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
function status(s: Schedule) {
  if (s.held !== undefined) return 'Thread archived'
  if (s.command?.asks) return 'Waiting for your OK'
  if (s.paused) return 'Paused'
  if (s.pending?.process) return s.error ? 'Waiting for result' : 'Running'
  if (s.pending) return 'Waiting for thread'
  if (s.next === null) return 'No next run'
  return 'at' in s.when ? date.format(s.next) : `${s.said} · Next ${date.format(s.next)}`
}

function Row({ machine, schedule: s, title }: { machine: string; schedule: Schedule; title: string }) {
  const { select } = useSelection()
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
  return (
    <div className="schedules-page__row">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden>
        <rect x="2" y="3" width="12" height="11" rx="1" /><path d="M5 1.5v3m6-3v3M2 6.5h12" />
      </svg>
      <div>
        {s.label}
        <div className="schedules-page__meta">
          {status(s)} · <button type="button" onClick={() => select({ machine, thread: s.thread })}>{title}</button>
        </div>
        {s.error && <div role="alert">{s.error}</div>}
        {error && <div role="alert">{error}</div>}
      </div>
      {s.held === undefined && !s.command?.asks && <Button disabled={busy} onClick={toggle}>{s.paused ? 'Resume' : 'Pause'}</Button>}
    </div>
  )
}
