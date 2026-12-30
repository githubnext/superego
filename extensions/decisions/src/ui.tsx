// decisions, UI half: the row (row.tsx), drawn where a decision was made (a small card between the steps, never in
// the way), in the thread that started that one, and in a section of its own on a board (Lead's), Direction: the
// project's standing decisions, new ones marked, folded by its heading, those cleared off that board folded away (Decisions (2)),
// and those that no longer stand. Asks before every standing one is cleared, and draws what points at one in a message as a chip.
import { useEffect, useRef, useState } from 'react'
import { call, CaretRightIcon, Chip, ConfirmDialog, Dialog, defineAction, defineUiExtension, has, type EntryProps, type SlotProps, type Store, type ToolCallProps, useDispatch } from '@superegotools/app/ui'
import { obj, str } from '@earendil-works/pi-schema'
import { decisionName, type Decision } from '@superegotools/protocol'
import { DecisionRow, Mark, Rows, useDecisions } from './row.tsx'
import { about, ACTIONS, aside, DECIDE, isNew, MADE, MENTION, named, newestFirst, withoutLeadingRefs, type Made } from './shared.ts'
import './styles.css'

/** One as it was said, where its record isn't at hand: no number to press, nothing to do about it. */
const AsSaid = ({ choice, instead }: { choice: string; instead?: string }) => (
  <div className="decision is-bare"><div className="decision__line">
    <Mark /><span className="decision__choice">{choice}</span>
    {instead && <span className="decision__aside">instead of {instead}</span>}
  </div></div>
)

/** A `decide` call, where the agent made it: the record as it is now; without one here, as it was given. */
function Decided({ machine, thread, call, result }: ToolCallProps) {
  const { scope, all } = useDecisions({ machine, thread })
  const id = (result?.details as { id?: string } | undefined)?.id
  const d = id && all?.find((x) => x.id === id)
  if (d) return <DecisionRow machine={machine} thread={thread} scope={scope} d={d} all={all!} />
  const { choice, instead } = call.arguments
  if (result?.isError) return <div className="decision-note superego-selectable">Not recorded: {result.text}</div>
  return <AsSaid choice={String(choice ?? '')} {...(typeof instead === 'string' ? { instead } : {})} />
}

/** What a thread decided, in the one that started it. */
function MadeThere({ machine, thread, entry }: EntryProps) {
  const { ids, said } = entry.data as Made
  const { scope, all } = useDecisions({ machine, thread })
  if (thread.copy || machine.state !== 'connected') return <>{said.map((d, i) => <AsSaid key={i} {...d} />)}</>
  const list = all?.filter((d) => ids.includes(d.id)) ?? []
  return list.length ? <Rows machine={machine} thread={thread} list={list} scope={scope} all={all!} /> : null
}

/** A line that folds what's under it: folded, it says how many are and which of them are new. */
function FoldLine({ title, open, toggle, count, unseen, away }: { title: string; open: boolean; toggle(): void; count: number | undefined; unseen: number; away?: boolean }) {
  return (
    <button type="button" className={`decisions-board__fold${away ? ' decisions-board__away' : ''}`} aria-expanded={open} onClick={(e) => { e.stopPropagation(); toggle() }}>
      <CaretRightIcon size={12} aria-hidden />{title}{count !== undefined && ` (${count})`}{unseen > 0 && <span>{unseen} new</span>}
    </button>
  )
}

/** The boards in this window, each unfolding what holds a decision and scrolling to it as a link to it is followed. */
const boards = new Set<(machine: string, id: string) => void>()

/**
 * On a board, a section of its own, Direction: what stands in the project, newest first, what's new marked (and kept so while the
 * board's open), what was there as the board was cleared folded to a line, and what no longer stands folded under that.
 * Its heading folds it all. Nothing while there's none.
 */
function OnBoard({ machine, thread }: SlotProps['board.section']) {
  const { scope, all } = useDecisions({ machine, thread })
  const [kept] = useState(() => new Set<string>())
  const [folded, setFolded] = useState(false)
  const [retired, setRetired] = useState(false)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLElement>(null)
  const [linked, setLinked] = useState<{ id: string }>()
  for (const d of all ?? []) if (isNew(d)) kept.add(d.id)
  const sorted = [...all ?? []].sort(newestFirst)
  const [standing, gone] = [sorted.filter((d) => d.state === 'decided'), sorted.filter((d) => d.state === 'changed')]
  const isAway = (d: Decision) => Boolean(d.clearedFrom?.includes(thread.id))
  const [shown, away] = [standing.filter((d) => !isAway(d)), standing.filter(isAway)]
  // Cleared again, what's just folded away isn't left open to see.
  const lastAway = Math.max(0, ...sorted.filter(isAway).map((d) => d.number ?? 0))
  useEffect(() => setOpen(false), [lastAway])
  useEffect(() => {
    const show = (on: string, id: string) => {
      if (on !== machine.id || !all?.some((d) => d.id === id)) return
      setFolded(false)
      setOpen((was) => was || !shown.some((d) => d.id === id))
      setRetired((was) => was || gone.some((d) => d.id === id))
      setLinked({ id })
    }
    boards.add(show)
    return () => { boards.delete(show) }
  })
  useEffect(() => {
    if (linked) box.current?.querySelector(`[data-decision="${CSS.escape(linked.id)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [linked])
  if (!standing.length && !gone.length) return null
  // Only under its heading: with nothing in view it has none, and nothing to fold.
  const hidden = folded && shown.length > 0
  return (
    // Its buttons and rows take the keys that press them, not the board's cursor.
    <section ref={box} className="decisions-board" aria-label="Decisions" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation() }}>
      {shown.length > 0 && <h3><FoldLine title="Direction" open={!folded} toggle={() => setFolded(!folded)} count={folded ? shown.length : undefined} unseen={folded ? shown.filter(isNew).length : 0} /></h3>}
      {!hidden && <>
        {shown.length > 0 && <Rows board machine={machine} thread={thread} list={shown} scope={scope} all={all!} fresh={kept} />}
        {away.length > 0 && <FoldLine away title="Decisions" open={open} toggle={() => setOpen(!open)} count={away.length} unseen={away.filter(isNew).length} />}
        {open && away.length > 0 && <Rows board machine={machine} thread={thread} list={away} scope={scope} all={all!} fresh={kept} />}
        {gone.length > 0 && (open || !away.length) && <>
          <button type="button" className="decisions-rows__more" aria-expanded={retired} onClick={(e) => { e.stopPropagation(); setRetired(!retired) }}>{retired ? 'Hide retired' : `${gone.length} retired`}</button>
          {retired && <Rows board machine={machine} thread={thread} list={gone} scope={scope} all={all!} />}
        </>}
      </>}
    </section>
  )
}

/** What's to be cleared, as it stood when the user asked: `where`, whose they are. */
type Clearing = { machine: string; scope: string; where: string; decisions: { id: string; words: number; name: string; said: string; fresh: boolean }[] }

/** Asked before a project's decisions are cleared: just those that stood as it opened. */
function ConfirmClear({ asked }: { asked: Store<Clearing | null> }) {
  const clearing = asked.use()
  const dispatch = useDispatch()
  if (!clearing) return null
  const { machine, scope, where, decisions } = clearing
  const what = decisions.length === 1 ? '1 decision' : `${decisions.length} decisions`
  return (
    <ConfirmDialog tone="danger" title={`Clear ${what} in ${where}?`} confirmLabel={`Clear ${what}`}
      description="Threads here are told with their next message, and may follow them until then. Lanes on other machines keep what they were told. You can still read them on the board, but not bring them back."
      onConfirm={async () => { await dispatch(ACTIONS.clear, { scope, confirmed: decisions.map(({ id, words }) => ({ id, words })) }, { machine }) }} onClose={() => asked.set(null)}>
      <details className="decisions-clear">
        <summary>Show {what}</summary>
        <ul>{decisions.map((d) => <li key={d.id}><b>{d.name}</b> {d.said}{d.fresh && <i>new</i>}</li>)}</ul>
      </details>
    </ConfirmDialog>
  )
}

const reference = (href: string) => decodeURIComponent(href.slice(MENTION.length + 1))
const records = (machine: string, thread: string) => call<Decision[]>(machine, 'decisions.all', { thread })

function preview(d: Decision, all: Decision[]) {
  const detail = aside(d, all)
  return <div className="decision-preview">
    <strong>{d.choice}</strong>
    {detail && <div>{detail}</div>}
    {d.why && <div>{d.why}</div>}
  </div>
}

type Pointed = { name: string; choice: string }
const FIRST_LINE = /^(\S+) · (.+)$/gm

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.tool(DECIDE, Decided, { fold: false })
    superego.entry(MADE, MadeThere)
    superego.slot('board.section', OnBoard)

    // Over the window, so it outlives the menu it's picked in.
    const asked = superego.store<Clearing | null>('clearing', null)
    superego.slot('overlay', () => <ConfirmClear asked={asked} />)
    superego.action(defineAction({
      id: ACTIONS.askClear, title: 'Clear decisions…', params: obj({ machine: str(), thread: str() }),
      async run({ machine, thread }, { machines, threadOf }) {
        const [scope, all] = await Promise.all([call<string>(machine, 'decisions.scope', { thread }), records(machine, thread)])
        const decisions = all.filter((d) => d.state === 'decided').sort(newestFirst)
          .map((d) => ({ id: d.id, words: d.words, name: decisionName(d) ?? '', said: d.answer ? `${d.choice} → ${d.answer.text}` : d.choice, fresh: isNew(d) }))
        const project = threadOf({ machine, thread })?.project
        const where = project?.id ? project.name : 'this conversation'
        if (!decisions.length) throw new Error(`No decisions stand in ${where}`)
        // Each machine keeps its own.
        const on = machines.length > 1 ? ` on ${machines.find((m) => m.id === machine)?.label ?? machine}` : ''
        asked.set({ machine, scope, where: where + on, decisions })
      },
    }))

    const shown = superego.store<{ d: Decision; all: Decision[] } | null>('shown', null)
    superego.slot('overlay', () => {
      const item = shown.use()
      return item && <Dialog title={decisionName(item.d) ?? 'Decision'} size="small" onClose={() => shown.set(null)}>
        <div className="superego-selectable">{preview(item.d, item.all)}</div>
      </Dialog>
    })

    // `[D9](decision:<id>)`, as an agent names one in its report: the thread it was made in.
    superego.link({
      match: `${MENTION}:`,
      async preview(href, { machine, thread }) {
        if (!machine || !thread || thread.copy) return null
        const all = await records(machine, thread.id)
        const d = named(all, reference(href))
        if (!d) return null
        return preview(d, all)
      },
      open: async (href, { machine, thread }) => {
        if (!machine || !thread) return 'Open it from a thread of its project'
        if (thread.copy) return 'It’s kept on that thread’s own machine'
        const ref = reference(href)
        const all = await records(machine, thread.id)
        const d = named(all, ref)
        if (!d) return `No decision ${ref} in ${thread.project.name}`
        for (const show of boards) show(machine, d.id)
        if (!d.thread || d.thread.id === thread.id) shown.set({ d, all })
        else await superego.dispatch('thread.select', { machine, thread: d.thread.id })
        return undefined
      },
      target: reference,
    })

    // Pointed at in a message: a chip each, in place of the references it opens with and the records sent after it.
    superego.composer.sentWith<Pointed>({
      read(blocks) {
        const at = blocks.flatMap((b, i) => b.type === 'text' && /^<decisions(_changed)?>\n/.test(b.text ?? '') ? [i] : [])
        if (!at.length) return undefined
        const items = at.flatMap((i) => blocks[i]!.text!.startsWith('<decisions>') ? [...blocks[i]!.text!.matchAll(FIRST_LINE)].map((m) => ({ name: m[1]!, choice: m[2]! })) : [])
        return { items, blocks: at }
      },
      component: ({ items }) => <>{items.map((item) => <Chip key={item.name} icon={<Mark />} title={item.choice}><b>{item.name}</b> {item.choice}</Chip>)}</>,
      words: (text) => withoutLeadingRefs(text),
    })
    superego.composer.mention({
      kind: MENTION, title: 'Decisions', icon: Icon, href: (id) => `${MENTION}:${id}`,
      async list({ machine, thread }) {
        if (!thread || !has(machine, `ext:${about.name}`)) return []
        const all = await records(machine.id, thread.id)
        return all.filter((d) => d.state !== 'changed').map((d) => ({ id: d.id, label: d.choice, detail: decisionName(d) ?? '', order: d.at }))
      },
    })
  },
})

function Icon({ size = 14 }: { size?: number }) {
  return <span className="decisions-icon" style={{ width: size, height: size }}><Mark /></span>
}
