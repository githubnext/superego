// One section between Board and Threads. Only a mounted project page watches these machines.
import { useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { has, ProjectSection, useAllThreads, useSelection, type MachineEntry, type SlotProps } from '@superegotools/app/ui'
import { MachineName } from '@superegotools/ui'
import { ClockFace } from './clock.tsx'
import { status, useLiveSchedules, useToggle } from './live.ts'
import { visibleSchedule, type Schedule } from './shared.ts'

const SHOWN = 5
type Sources = Map<string, ReturnType<typeof useLiveSchedules>>

/** A hook per connected machine; withdraw its contribution before paint on disconnect or disable. */
function Source({ machine, update }: { machine: MachineEntry; update: Dispatch<SetStateAction<Sources>> }) {
  const { list, problem } = useLiveSchedules(machine)
  useLayoutEffect(() => {
    update((prev) => new Map(prev).set(machine.id, { list, problem }))
    return () => update((prev) => {
      const next = new Map(prev)
      next.delete(machine.id)
      return next
    })
  }, [machine.id, list, problem, update])
  return null
}

export function ProjectSchedules({ project, machines }: SlotProps['project.section']) {
  const threads = useAllThreads()
  const [sources, update] = useState<Sources>(() => new Map())
  const [expanded, expand] = useState<string>()
  const all = expanded === project.id
  const on = machines.filter((m) => m.state === 'connected' && has(m, 'ext:schedules'))
  const problems: string[] = []
  const rows = on.flatMap((machine) => {
    const source = sources.get(machine.id)
    if (source?.problem) problems.push(`${machine.label}: ${source.problem}`)
    if (!source?.list?.length || source.problem) return []
    const owners = new Map(threads[machine.id]?.filter((t) => t.project.id === project.id && !t.archived && !t.without?.includes('schedules')).map((t) => [t.id, t]))
    return source.list.flatMap((s) => {
      const owner = owners.get(s.thread)
      return owner && visibleSchedule(s) ? [{ machine, s, title: owner.title }] : []
    })
  }).sort(({ s: a }, { s: b }) => Number(a.paused) - Number(b.paused) || (a.next ?? Infinity) - (b.next ?? Infinity))
  const action = { label: all ? 'Show fewer' : 'Show all', onClick: () => expand(all ? undefined : project.id) }
  return <>
    {on.map((machine) => <Source key={machine.id} machine={machine} update={update} />)}
    {(rows.length > 0 || problems.length > 0) && (
      <ProjectSection title="Schedules" count={rows.length} {...(rows.length > SHOWN ? { action } : {})}>
        {problems.map((text) => <li key={text} className="schedules-problem superego-selectable" role="alert">{text}</li>)}
        {(all ? rows : rows.slice(0, SHOWN)).map((row) => <Row key={`${row.machine.id}/${row.s.id}`} {...row} />)}
      </ProjectSection>
    )}
  </>
}

/** Two sibling buttons: opening the thread and pausing the schedule are separate actions. */
function Row({ machine, s, title }: { machine: MachineEntry; s: Schedule; title: string }) {
  const { select } = useSelection()
  const { busy, error, toggle } = useToggle(machine.id, s)
  return (
    <li className="project-row schedules-project" data-machine={machine.id}>
      <button type="button" className="project-row__button" title={`${s.label} · ${title}`} onClick={() => select({ machine: machine.id, thread: s.thread })}>
        <ClockFace at={s.paused ? null : s.next} aria-hidden />
        <span className="project-row__title">{s.label}</span>
        <MachineName machine={machine} />
        <span className="project-row__when">{status(s, true)}</span>
      </button>
      {!s.command?.asks && <button type="button" className="project-section__action" disabled={busy} onClick={toggle}>{s.paused ? 'Resume' : 'Pause'}</button>}
      {(error || s.error) && <div className="schedules-row__error superego-selectable" role="alert">{error || s.error}</div>}
    </li>
  )
}
