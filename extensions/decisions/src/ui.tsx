// decisions, UI half: the row (row.tsx), drawn where a decision was made (a small card between the steps, never in
// the way), in the thread that started that one, and in a section of its own on a board (Lead's), Direction: the
// project's standing decisions, new ones marked, those changed folded under them. And what points at one in a message, as a chip.
import { useState } from 'react'
import { call, Chip, defineUiExtension, has, type EntryProps, type SlotProps, type ToolCallProps } from '@superegotools/app/ui'
import { decisionName, type Decision } from '@superegotools/protocol'
import { DecisionRow, Mark, Rows, useDecisions } from './row.tsx'
import { about, DECIDE, isNew, MADE, MENTION, named, newestFirst, withoutLeadingRefs, type Made } from './shared.ts'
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

/**
 * On a board, a section of its own, Direction: what stands in the project, newest first, what's new marked (and kept so while the
 * board's open), and what was changed folded under it. Nothing while there's none.
 */
function OnBoard({ machine, thread }: SlotProps['board.section']) {
  const { scope, all } = useDecisions({ machine, thread })
  const [kept] = useState(() => new Set<string>())
  const [changed, setChanged] = useState(false)
  for (const d of all ?? []) if (isNew(d)) kept.add(d.id)
  const sorted = [...all ?? []].sort(newestFirst)
  const [standing, gone] = [sorted.filter((d) => d.state === 'decided'), sorted.filter((d) => d.state === 'changed')]
  if (!standing.length && !gone.length) return null
  return (
    <section className="decisions-board" aria-label="Direction">
      <h3>Direction</h3>
      <Rows board machine={machine} thread={thread} list={standing} scope={scope} all={all!} fresh={kept} />
      {gone.length > 0 && <button type="button" className="decisions-rows__more" aria-expanded={changed} onClick={(e) => { e.stopPropagation(); setChanged(!changed) }}>{changed ? 'Hide changed' : `${gone.length} changed`}</button>}
      {changed && <Rows board machine={machine} thread={thread} list={gone} scope={scope} all={all!} />}
    </section>
  )
}

type Pointed = { name: string; choice: string }
const FIRST_LINE = /^(\S+) · (.+)$/gm

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.tool(DECIDE, Decided, { fold: false })
    superego.entry(MADE, MadeThere)
    superego.slot('board.section', OnBoard)

    // `[D9](decision:<id>)`, as an agent names one in its report: the thread it was made in.
    superego.link({
      match: `${MENTION}:`,
      open: async (href, { machine, thread }) => {
        if (!machine || !thread) return 'Open it from a thread of its project'
        if (thread.copy) return 'It’s kept on that thread’s own machine'
        const ref = decodeURIComponent(href.slice(MENTION.length + 1))
        const d = named(await call<Decision[]>(machine, 'decisions.all', { thread: thread.id }), ref)
        if (!d) return `No decision ${ref} in ${thread.project.name}`
        if (!d.thread || d.thread.id === thread.id) return `${decisionName(d) ?? 'It'}: ${d.choice}`
        await superego.dispatch('thread.select', { machine, thread: d.thread.id })
        return undefined
      },
      target: (href) => decodeURIComponent(href.slice(MENTION.length + 1)),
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
        const all = await call<Decision[]>(machine.id, 'decisions.all', { thread: thread.id })
        return all.filter((d) => d.state !== 'changed').map((d) => ({ id: d.id, label: d.choice, detail: decisionName(d) ?? '', order: d.at }))
      },
    })
  },
})

function Icon({ size = 14 }: { size?: number }) {
  return <span className="decisions-icon" style={{ width: size, height: size }}><Mark /></span>
}
