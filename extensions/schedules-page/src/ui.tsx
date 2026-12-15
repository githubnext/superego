// A window-wide view of the schedules each connected daemon owns. The sidebar stays live even with the page closed.
import { useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { defineUiExtension, has, useMachines, useSelection, useThreads, useValueState, type MachineEntry } from '@superegotools/app/ui'
import { ALL_VALUE, visibleSchedule, type Schedule } from '@superegotools/schedules/shared'
import { status, useLiveSchedules, useToggle } from '@superegotools/schedules/live'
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
  const active = list?.filter((s) => !s.paused && !s.command?.asks && visibleSchedule(s)).length ?? 0
  useLayoutEffect(() => {
    setTotal((n) => n + active)
    return () => setTotal((n) => n - active)
  }, [active, setTotal])
  return null
}

function Page() {
  const machines = useConnected()
  const [empty, setEmpty] = useState(0)
  const showGuide = empty > 0 && empty === machines.filter(enabled).length
  return (
    <div className="schedules-page">
      <div className="schedules-page__list">
        {!machines.length && 'No machines connected.'}
        {showGuide && <div className="schedules-page__empty superego-selectable">
          <h3>No schedules yet.</h3>
          Try asking in a thread: “Remind me tomorrow at 9 to review the release notes.”
        </div>}
        {machines.map((machine) => (
          <section key={machine.id} hidden={showGuide && enabled(machine)}>
            {machines.length > 1 && <h3>{machine.label}</h3>}
            {enabled(machine) ? <Schedules machine={machine} setEmpty={setEmpty} /> : 'Schedules is off. Turn it on in Settings → Extensions & MCP.'}
          </section>
        ))}
      </div>
    </div>
  )
}

function Schedules({ machine, setEmpty }: { machine: MachineEntry; setEmpty: Dispatch<SetStateAction<number>> }) {
  const { list, problem } = useLiveSchedules(machine)
  const threads = useThreads(machine.id)
  const visible = list?.filter(visibleSchedule)
  const empty = visible?.length === 0 && !problem
  useLayoutEffect(() => {
    if (!empty) return
    setEmpty(n => n + 1)
    return () => setEmpty(n => n - 1)
  }, [empty, setEmpty])
  if (!list && !problem) return 'Loading…'
  if (empty) return 'No schedules on this machine.'
  return <>
    {problem && <div role="alert">{problem}</div>}
    {visible?.map((s) => <Row key={s.id} machine={machine.id} schedule={s} title={threads?.find((t) => t.id === s.thread)?.title ?? s.thread} />)}
  </>
}

function Row({ machine, schedule: s, title }: { machine: string; schedule: Schedule; title: string }) {
  const { select } = useSelection()
  const { busy, error, toggle } = useToggle(machine, s)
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
      {!s.command?.asks && <Button disabled={busy} onClick={toggle}>{s.paused ? 'Resume' : 'Pause'}</Button>}
    </div>
  )
}
