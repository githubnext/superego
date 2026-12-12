// On deck, the sidebar's group above the projects (`sidebar.section`), while Project pages is on: each project with
// cards waiting on you (`useAllCards`, those that `wait`, not put off), how many, the most first; a row opens the
// project's page, where its deck is. A count in its heading, of them all. None waiting: no group. Threads in no project
// have theirs on Home's Needs you.
import { useMemo } from 'react'
import { ProjectIcon, useAllCards, useLit, useMachines, useSelection, useSidebarModel, type ProjectRow } from '@superegotools/app/ui'
import { HandIcon, List, ListItem } from '@superegotools/ui'
import { isOn } from './on.ts'
import './sidebar.css'

/** The projects in `rows` with cards waiting on you, how many each, the most first (then in the sidebar's order). */
export function waitingByProject(cards: readonly { project: string; waits?: boolean }[], rows: readonly ProjectRow[]): { row: ProjectRow; count: number }[] {
  const counts = new Map<string, number>()
  for (const card of cards) if (card.waits) counts.set(card.project, (counts.get(card.project) ?? 0) + 1)
  if (!counts.size) return []
  return rows.flatMap((row, order) => counts.has(row.id) ? [{ row, count: counts.get(row.id)!, order }] : [])
    .sort((a, b) => b.count - a.count || a.order - b.order).map(({ row, count }) => ({ row, count }))
}

export function OnDeckGroup() {
  return isOn(useMachines()) ? <Waiting /> : null
}

function Waiting() {
  const { all: rows } = useSidebarModel()
  const { open } = useAllCards()
  const { select } = useSelection()
  const { project: paged } = useLit()
  const list = useMemo(() => waitingByProject(open, rows), [open, rows])
  if (!list.length) return null
  const total = list.reduce((sum, { count }) => sum + count, 0)
  return (
    <section className="psb-deck" aria-label="On deck">
      <List>
        <ListItem className="psb-deck__head" leading={<HandIcon size={13} aria-hidden />} trailing={<span className="psb-deck__total">{total}</span>}>
          <span className="psb-deck__name">On deck</span>
        </ListItem>
        {list.map(({ row, count }) => (
          <ListItem key={row.id} className="psb-deck-row" data-deck={row.id} selected={paged === row.id}
            leading={<ProjectIcon machine={(row.machines.find((m) => m.online) ?? row.machines[0])?.id ?? 'local'} project={row} size={16} />}
            trailing={<span className="psb-deck-row__count" aria-label={`${count} waiting`}>{count}</span>}
            onClick={() => select({ project: row.id })}>
            <span className="psb-deck-row__name">{row.name}</span>
          </ListItem>
        ))}
      </List>
    </section>
  )
}
