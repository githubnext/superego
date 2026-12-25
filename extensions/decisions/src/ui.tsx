// decisions, UI half: the row (row.tsx) where a decision was made, in the thread that started that one, on a board under
// its lane, and in the Decisions pane; the count on a project; and what points at one in a message, as a chip.
import { useEffect, useMemo, useState } from 'react'
import { call, Chip, defineUiExtension, has, PaneHeader, PaneMessage, PaneTabs, useDispatch, usePaneScroll, useValue, type Dispatch, type EntryProps, type PaneProps, type SlotProps, type ToolCallProps } from '@superegotools/app/ui'
import { decisionName, type Decision } from '@superegotools/protocol'
import { DecisionRow, Mark, Rows, useDecisions, useShow } from './row.tsx'
import { about, DECIDE, FRESH, isNew, isShown, MADE, MENTION, named, newestFirst, PANE, SHOW, withoutLeadingRefs, type Fresh, type Made } from './shared.ts'
import './styles.css'

/** One as it was said, where its record isn't at hand: no number to press, nothing to do about it. */
const AsSaid = ({ choice, instead }: { choice: string; instead?: string }) => (
  <div className="decision is-bare"><div className="decision__line">
    <Mark d={{ state: 'decided' }} /><span className="decision__choice">{choice}</span>
    {instead && <span className="decision__aside">instead of {instead}</span>}
  </div></div>
)

/** A `decide` call, where the agent made it: the record as it is now; without one here, as it was given. */
function Decided({ machine, thread, call, result }: ToolCallProps) {
  const { scope, all } = useDecisions({ machine, thread })
  const show = useShow()
  const id = (result?.details as { id?: string } | undefined)?.id
  const d = id && all?.find((x) => x.id === id)
  if (d) return <DecisionRow machine={machine} thread={thread} scope={scope} d={d} all={all!} quiet={!isShown(d, show)} />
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

/** What a lane decided, or what's on record about it (its lead's word of a lane on another machine), under it on a board; the user's answers about it the board draws itself. */
function OnLane({ machine, thread, lane }: SlotProps['lane.below']) {
  const { scope, all } = useDecisions({ machine, thread })
  const list = all?.filter((d) => ((d.thread?.machine === lane.machine && d.thread.id === lane.thread) || d.about.some((name) => lane.names?.includes(name))) && !d.question && !d.taken) ?? []
  return list.length ? <Rows machine={machine} thread={thread} list={list} scope={scope} all={all!} /> : null
}

const WHOSE = [{ value: 'all', label: 'All' }, { value: 'agent', label: 'Agents’' }, { value: 'user', label: 'Yours' }]
const GROUPS = ['Yours to decide', 'New', 'Standing', 'Changed'] as const
const isGo = (d: Decision) => Boolean(d.once)

function DecisionsPane({ machine, thread, pane }: PaneProps) {
  const { scope, all } = useDecisions({ machine, thread })
  const [whose, setWhose] = useState('all')
  const { id, at } = (pane.params ?? {}) as { id?: string; at?: number }
  // Opened at one: shown, whoever's it is, and again each time a link to it is followed.
  useEffect(() => { if (id) setWhose('all') }, [id, at])
  const scroll = usePaneScroll<HTMLDivElement>()
  // What was new as the pane was opened, or came since, stays under New until it's left: nothing moves while it's read.
  const [kept] = useState(() => new Set<string>())
  for (const d of all ?? []) if (isNew(d)) kept.add(d.id)
  const groups = useMemo(() => {
    const list = [...all ?? []].sort(newestFirst).filter((d) => whose === 'all' || (d.by === 'user' || d.state === 'asked' ? 'user' : 'agent') === whose)
    const groupOf = (d: Decision): (typeof GROUPS)[number] => d.state === 'asked' ? 'Yours to decide' : d.state === 'changed' ? 'Changed' : kept.has(d.id) ? 'New' : 'Standing'
    return GROUPS.map((name) => ({ name, list: list.filter((d) => groupOf(d) === name) })).filter((g) => g.list.length)
  }, [all, whose, kept])
  if (!has(machine, `ext:${about.name}`) && !all) return <PaneMessage>{about.title} is off on {machine.label}.</PaneMessage>
  if (!all) return <PaneMessage>{machine.state === 'connected' ? 'Loading…' : `${machine.label} isn’t connected.`}</PaneMessage>
  const shown = id ? named(all, id)?.id : undefined
  return (
    <div className="decisions-pane" ref={scroll}>
      <PaneHeader><PaneTabs label="Whose decisions" options={WHOSE} value={whose} onChange={setWhose} /></PaneHeader>
      {groups.map(({ name, list }) => (
        <section key={name}>
          <h3>{name}</h3>
          <Rows machine={machine} thread={thread} list={list} scope={scope} all={all} fold={isGo} fresh={kept} {...(shown ? { shown, at } : {})} />
        </section>
      ))}
      {!groups.length && <PaneMessage>None</PaneMessage>}
    </div>
  )
}

/** The pane opened beside a thread (at `id`, if given), or brought forward where it's open. */
async function showPane(dispatch: Dispatch, { machine, thread }: { machine: string; thread: string }, id?: string) {
  const pane = await dispatch('pane.open', { thread, kind: PANE, ...(id ? { params: { id, at: Date.now() } } : {}) }, { machine }) as { id: string }
  await dispatch('pane.focus', { thread, pane: pane.id }, { machine })
}

/** "2 decided" on a project's row: what the user hasn't seen, as the dial has it; pressed, its conversation with the pane. */
function Count({ machine, project, conversation }: SlotProps['project.badge']) {
  const fresh = useValue<Fresh>(machine, FRESH)?.[project.id]
  const show = useShow()
  const dispatch = useDispatch()
  const count = fresh ? fresh.direction + (show === 'few' ? 0 : fresh.notable) : 0
  if (!count) return null
  const open = async () => {
    if (!conversation) return
    await dispatch('thread.select', conversation)
    await showPane(dispatch, conversation)
  }
  return (
    <button type="button" tabIndex={-1} className="decisions-count" title="Show decisions" disabled={!conversation}
      onClick={(e) => { e.stopPropagation(); void open().catch((error: unknown) => console.error('decisions: opening the pane failed:', error)) }}>{count} decided</button>
  )
}

type Pointed = { name: string; choice: string }
const FIRST_LINE = /^(\S+) · (.+)$/gm

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.appSettings({
      id: 'decisions', title: 'Decisions', order: 60, tab: 'workspace',
      settings: [{
        key: SHOW, title: 'Show', default: 'balanced', type: 'choice',
        description: 'Few: only those that change where a project goes, or go against something you said. The rest are folded.',
        options: [{ value: 'balanced', label: 'Balanced' }, { value: 'few', label: 'Few' }],
      }],
    })
    superego.pane(PANE, { title: 'Decisions', icon: PaneIcon, component: DecisionsPane, menu: true })
    superego.tool(DECIDE, Decided, { fold: false })
    superego.entry(MADE, MadeThere)
    superego.slot('lane.below', OnLane)
    superego.slot('project.badge', Count)

    // `[D9](decision:D9)`, as an agent names one in its report: the pane, at it.
    superego.link({
      match: `${MENTION}:`,
      open: (href, { machine, thread, openPane }) => {
        if (thread?.copy) return 'It’s kept on that thread’s own machine'
        const id = decodeURIComponent(href.slice(MENTION.length + 1))
        return thread && machine ? showPane(superego.dispatch, { machine, thread: thread.id }, id).then(() => undefined, (error: Error) => error.message) : openPane?.(PANE)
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
      component: ({ items }) => <>{items.map((item) => <Chip key={item.name} icon={<Mark d={{ state: 'decided' }} />} title={item.choice}><b>{item.name}</b> {item.choice}</Chip>)}</>,
      words: (text) => withoutLeadingRefs(text),
    })
    superego.composer.mention({
      kind: MENTION, title: 'Decisions', icon: PaneIcon, href: (id) => `${MENTION}:${id}`,
      async list({ machine, thread }) {
        if (!thread || !has(machine, `ext:${about.name}`)) return []
        const all = await call<Decision[]>(machine.id, 'decisions.all', { thread: thread.id })
        return all.filter((d) => d.state !== 'changed').map((d) => ({ id: d.id, label: d.choice, detail: decisionName(d) ?? '', order: d.at }))
      },
    })
  },
})

function PaneIcon({ size = 14 }: { size?: number }) {
  return <span className="decisions-icon" style={{ width: size, height: size }}><Mark d={{ state: 'decided' }} /></span>
}
