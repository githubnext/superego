// On deck, a project page's section under its pins (the core's, above Threads): the project's cards (`useProjectCards`,
// every machine's), those that wait on you first, then the newest. One drawn whole (its kind, the thread it's from as
// a link, its age, Later and Dismiss; its title, its face as blocks, its options, its actions, a reply box where it
// takes words), the others a line each under it that opens it in place; ‹ › go along them. Filters: Open, each kind
// there is (Questions, Proofs, …), Later (those put off, each to bring back) and History (`deck.history` of each
// machine: ended cards as they were, how they ended, each to reopen). Nothing open, put off or ended: no section.
// Only Done, Dismiss, an answer or an action that `ends` ends a card: looking, replying, opening its thread never do.
// One that waits has no Done or Dismiss (answered, or put off for Later); a machine that keeps no deck, no Later either.
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import type { CardTone, EndedCard, Reply as FormReply, ThreadInfo } from '@superegotools/protocol'
import { ArrowUpIcon, Button, CaretLeftIcon, CaretRightIcon, XIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { Options } from './waiting.tsx'
import { Blocks } from './blocks/blocks.tsx'
import { useProjectCards, type DeckCard } from './cards.tsx'
import { call, has } from './client.ts'
import { runViewAction } from './data-views.tsx'
import type { ProjectSlotProps } from './extension-api.ts'
import { useRegistry } from './registry.tsx'
import { ago } from './sidebar/model.ts'
import { useAllThreads, useMachines, useSelection } from './state.tsx'
import './on-deck.css'

/** Where On deck goes among a project page's sections: first, right under its pins. */
export const ON_DECK_ORDER = 10

/** How many ended cards History asks each machine for. */
const HISTORY = 50

/** Where an answer given here was given, kept with it. */
const FROM = { where: 'on its project page' }

type Filter = 'open' | 'later' | 'history' | `kind:${string}`

/** An ended card as History lists it: with the machine whose deck keeps it. */
type Ended = EndedCard & { machine: string }

/** What the section lists: a card on the deck, or one ended. */
type Item = { id: string; deck: DeckCard; ended?: undefined } | { id: string; ended: Ended; deck?: undefined }

/** Waiting ones first, then the newest. */
const byUrgency = (a: DeckCard, b: DeckCard) => Number(Boolean(b.waits)) - Number(Boolean(a.waits)) || b.at - a.at

/** A kind's filter's word: "Questions", "Proofs"; one that's no noun ("Stalled") as it is. */
export const plural = (kind: string) =>
  /(s|ed)$/i.test(kind) ? kind : /[^aeiou]y$/i.test(kind) ? `${kind.slice(0, -1)}ies` : `${kind}s`

export function OnDeck({ project, machines }: ProjectSlotProps) {
  const { open, later } = useProjectCards(project.id)
  const [filter, setFilter] = useState<Filter>('open')
  const [at, setAt] = useState<{ id?: string; index: number }>({ index: 0 })
  const sortedOpen = useMemo(() => [...open].sort(byUrgency), [open])
  const sortedLater = useMemo(() => [...later].sort(byUrgency), [later])
  const decks = machines.filter((m) => m.state === 'connected' && has(m, 'deck'))
  const history = useHistory(project.id, decks, `${filter === 'history'}\n${open.map((c) => c.id).join()}`)

  const kinds = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of sortedOpen) counts.set(card.kind, (counts.get(card.kind) ?? 0) + 1)
    return [...counts]
  }, [sortedOpen])
  // A kind none's left of, or Later with nothing put off: Open again.
  const gone = filter.startsWith('kind:') ? !kinds.some(([kind]) => `kind:${kind}` === filter) : filter === 'later' && !later.length
  const shown: Filter = gone ? 'open' : filter
  const items: Item[] = shown === 'history'
    ? history.list.map((ended) => ({ id: `${ended.machine}\n${ended.key}\n${ended.endedAt}`, ended }))
    : (shown === 'later' ? sortedLater : shown === 'open' ? sortedOpen : sortedOpen.filter((c) => `kind:${c.kind}` === shown)).map((deck) => ({ id: deck.id, deck }))
  if (!open.length && !later.length && !history.list.length) return null

  // The one drawn whole: the one picked, else the one at its place (the next, once it ended), else the first.
  const current = items.find((item) => item.id === at.id) ?? items[Math.min(at.index, items.length - 1)]
  const place = current ? items.indexOf(current) : 0
  const go = (to: number) => { const item = items[(to + items.length) % items.length]; if (item) setAt({ id: item.id, index: items.indexOf(item) }) }
  const choose = (next: Filter) => { setFilter(next); setAt({ index: 0 }) }
  const tab = (id: Filter, label: string, count?: number) => (
    <button key={id} type="button" className="on-deck__filter" data-filter={id} aria-pressed={shown === id} onClick={() => choose(id)}>
      {label}{count !== undefined && <b>{count}</b>}
    </button>
  )
  const reopened = (id: string) => { setFilter('open'); setAt({ id, index: 0 }) }

  return (
    <section className="project-section on-deck" aria-label="On deck">
      <h2 className="project-section__title on-deck__head">
        <span>On deck</span>
        {items.length > 1 && (
          <>
            <span className="project-section__count on-deck__place">{place + 1} of {items.length}</span>
            <button type="button" className="on-deck__step" aria-label="Previous" onClick={() => go(place - 1)}><CaretLeftIcon size={11} weight="bold" aria-hidden /></button>
            <button type="button" className="on-deck__step" aria-label="Next" onClick={() => go(place + 1)}><CaretRightIcon size={11} weight="bold" aria-hidden /></button>
          </>
        )}
        <span className="on-deck__filters">
          {tab('open', 'Open', open.length)}
          {kinds.length > 1 && kinds.map(([kind, count]) => tab(`kind:${kind}`, plural(kind), count))}
          {later.length > 0 && tab('later', 'Later', later.length)}
          {tab('history', 'History')}
        </span>
      </h2>
      {shown === 'history' && history.error && <div className="on-deck__error superego-selectable" role="alert">{history.error}</div>}
      {current
        ? current.deck ? <OpenCard key={current.id} card={current.deck} later={shown === 'later'} /> : <EndedView key={current.id} card={current.ended} projectId={project.id} onReopened={reopened} />
        : <p className="on-deck__none">{shown === 'history' ? 'Nothing ended yet.' : 'Nothing open.'}</p>}
      {items.length > 1 && (
        <ul className="project-section__rows on-deck__rows">
          {items.map((item, i) => item === current ? null : (
            <DeckRow key={item.id} item={item} onOpen={() => setAt({ id: item.id, index: i })} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** Each machine's History of the project, newest first, asked again as `again` changes (a card ended, History opened). */
function useHistory(project: string, machines: readonly MachineEntry[], again: string): { list: Ended[]; error?: string } {
  const [state, setState] = useState<{ list: Ended[]; error?: string }>({ list: [] })
  const ids = machines.map((m) => m.id).join()
  useEffect(() => {
    let live = true
    void Promise.allSettled(machines.map((m) => call<EndedCard[]>(m.id, 'deck.history', { project, limit: HISTORY })
      .then((list) => list.map((card): Ended => ({ ...card, machine: m.id })))))
      .then((answers) => {
        if (!live) return
        const failed = answers.flatMap((a, i) => a.status === 'rejected' ? [`${machines[i]!.label}: ${(a.reason as Error)?.message ?? String(a.reason)}`] : [])
        if (failed.length) console.error(`On deck: couldn’t read History\n${failed.join('\n')}`)
        const list = answers.flatMap((a) => a.status === 'fulfilled' ? a.value : []).sort((a, b) => b.endedAt - a.endedAt)
        setState({ list, ...(failed.length ? { error: `Couldn’t read History from ${failed.join('; ')}` } : {}) })
      })
    return () => { live = false }
  }, [project, ids, again])
  return state
}

/** A card's thread and machine, as the window has them. */
function useWhere(machineId: string, threadId: string): { machine: MachineEntry | undefined; thread: ThreadInfo | undefined } {
  const machine = useMachines().find((m) => m.id === machineId)
  const thread = useAllThreads()[machineId]?.find((t) => t.id === threadId)
  return { machine, thread }
}

/** The word a card leads with, in its tone's colour. */
function Kind({ kind, tone }: { kind: string; tone: CardTone | undefined }) {
  return <span className="deck-kind" data-tone={tone}>{kind}</span>
}

/** The thread a card is from, a link to it (opening it ends nothing). */
function From({ machine, thread, id }: { machine: string; thread: ThreadInfo | undefined; id: string }) {
  const { select } = useSelection()
  return (
    <span className="deck-card__from">from{' '}
      <button type="button" className="deck-card__thread" data-thread={`${machine}/${id}`} onClick={() => select({ machine, thread: id })}>{thread?.title ?? 'a thread'}</button>
    </span>
  )
}

/**
 * A card as blocks, its buttons running its extension's actions; or an agent's form (`form`), answering it (`send`),
 * or showing the answer it got (`answer`), locked.
 */
function Face({ card, machine, thread, still = false, form }: {
  card: { face: EndedCard['face']; extension: string }; machine: MachineEntry | undefined; thread: ThreadInfo | undefined; still?: boolean
  form?: { submit?: string; send?(reply: FormReply): Promise<unknown>; answer?: FormReply } | undefined
}) {
  const registry = useRegistry()
  if (!card.face.length || !machine) return null
  return (
    <div className="deck-card__face" inert={still}>
      {form
        ? <Blocks machine={machine} thread={thread} blocks={card.face} host={{ by: 'agent', ...(form.send ? { reply: form.send } : {}) }}
          {...(form.submit ? { submitLabel: form.submit } : {})} {...(form.answer ? { answer: form.answer } : {})} />
        : <Blocks machine={machine} thread={thread} blocks={card.face}
          host={{ by: 'extension', extension: card.extension, run: (action, params) => runViewAction(registry, machine.id, card.extension, action, params) }} />}
    </div>
  )
}

/** Run what a card's button does: busy meanwhile, a failure said on the card (and logged). */
function useRunning() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const run = async (doing: string, fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try { await fn(); return true } catch (e) {
      console.error(`On deck: ${doing}`, e)
      setError(`${doing}: ${(e as Error)?.message ?? String(e)}`)
      return false
    } finally { setBusy(false) }
  }
  return { busy, error, run }
}

/** A card on the deck, whole: what it says, and everything it can be answered or done with. */
function OpenCard({ card, later }: { card: DeckCard; later: boolean }) {
  const { machine, thread } = useWhere(card.machine, card.thread)
  const { busy, error, run } = useRunning()
  const ending = card.actions?.some((a) => a.ends)
  // Later, Done and Dismiss are the deck's: none where the card's machine keeps none. One that waits is only answered,
  // or put off: Done or Dismiss would leave its thread waiting on nothing.
  const keeps = has(machine, 'deck')
  const closable = keeps && !card.waits && !ending
  return (
    <article className="deck-card" data-card={card.id} data-tone={card.tone} data-waits={card.waits ? '' : undefined}>
      <div className="deck-card__top">
        <Kind kind={card.kind} tone={card.tone} />
        <From machine={card.machine} thread={thread} id={card.thread} />
        <span className="deck-card__age">{ago(card.at)}</span>
        {later
          ? <button type="button" className="deck-card__link" disabled={busy} onClick={() => void run('Couldn’t bring it back', () => call(card.machine, 'deck.reopen', { project: card.project, key: card.id }))}>Bring back</button>
          : keeps && <button type="button" className="deck-card__link" disabled={busy} onClick={() => void run('Couldn’t put it off', () => card.putOff())}>Later</button>}
        {keeps && !card.waits && (
          <button type="button" className="deck-card__link deck-card__dismiss" aria-label="Dismiss" title="Dismiss" disabled={busy} onClick={() => void run('Couldn’t dismiss it', () => card.dismiss())}>
            <XIcon size={12} aria-hidden />
          </button>
        )}
      </div>
      <h3 className="deck-card__title superego-selectable">{card.title}</h3>
      <Face card={card} machine={machine} thread={thread}
        form={card.form && { ...(card.form.submit ? { submit: card.form.submit } : {}), send: (reply) => card.form!.send(reply, FROM) }} />
      {card.options && card.options.length > 0 && (
        <Options options={card.options} keys={false} active={undefined} picked={undefined} busy={busy}
          pick={card.pick ? (index) => void run('Couldn’t answer it', () => card.pick!(index, FROM)) : undefined} />
      )}
      {(card.reply || card.actions?.length || closable) && (
        <div className="deck-card__answer">
          {card.reply && <Reply placeholder={card.reply.placeholder} busy={busy} send={(text) => run('Couldn’t send it', () => card.reply!.send(text, FROM))} />}
          {card.actions?.map((action) => (
            <Button key={action.id} variant={action.primary ? 'primary' : 'default'} disabled={busy} data-action={action.id}
              onClick={() => void run(`Couldn’t ${action.label}`, () => action.run())}>{action.label}</Button>
          ))}
          {closable && <Button disabled={busy} data-action="done" onClick={() => void run('Couldn’t mark it done', () => card.done())}>Done</Button>}
        </div>
      )}
      {error && <div className="on-deck__error superego-selectable" role="alert">{error}</div>}
    </article>
  )
}

/** Words for a card: ⏎ or the arrow sends them, the box emptied once they're taken. */
function Reply({ placeholder, busy, send }: { placeholder: string; busy: boolean; send(text: string): Promise<boolean> }) {
  const [text, setText] = useState('')
  const submit = async () => { if (text.trim() && await send(text.trim())) setText('') }
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void submit()
  }
  return (
    <label className="deck-reply">
      <input value={text} placeholder={placeholder} disabled={busy} onChange={(e) => setText(e.target.value)} onKeyDown={keys} />
      <button type="button" className="deck-reply__send" aria-label="Send" disabled={busy || !text.trim()} onClick={() => void submit()}><ArrowUpIcon size={13} weight="bold" aria-hidden /></button>
    </label>
  )
}

/** How a card ended, in a few words. */
export const endedWord = (card: EndedCard) => card.how === 'done' ? 'Done' : card.how === 'dismissed' ? 'Dismissed'
  : `Answered${card.answer?.label ? `: ${card.answer.label}` : card.answer?.text ? `: “${card.answer.text}”` : ''}${card.answer?.from ? ` ${card.answer.from}` : ''}`

/** A card from History, as it was, read only: how it ended, and Reopen. */
function EndedView({ card, projectId, onReopened }: { card: Ended; projectId: string; onReopened(id: string): void }) {
  const { machine, thread } = useWhere(card.machine, card.thread)
  const { busy, error, run } = useRunning()
  const reopen = async () => { if (await run('Couldn’t reopen it', () => call(card.machine, 'deck.reopen', { project: projectId, key: card.key }))) onReopened(card.key) }
  return (
    <article className="deck-card is-ended" data-card={card.key} data-tone={card.tone}>
      <div className="deck-card__top">
        <Kind kind={card.kind} tone={card.tone} />
        <From machine={card.machine} thread={thread} id={card.thread} />
        <span className="deck-card__age" title={new Date(card.endedAt).toLocaleString()}>{ago(card.endedAt)}</span>
        <button type="button" className="deck-card__link" disabled={busy} onClick={() => void reopen()}>Reopen</button>
      </div>
      <h3 className="deck-card__title superego-selectable">{card.title}</h3>
      <Face card={card} machine={machine} thread={thread} still
        form={card.form && { ...card.form, answer: { values: card.answer?.values ?? {}, ...(card.answer?.button ? { button: card.answer.button } : {}), ...(card.answer?.text !== undefined ? { text: card.answer.text } : {}) } }} />
      {card.options && card.options.length > 0 && (
        <Options options={card.options} keys={false} active={undefined} picked={card.answer?.option ?? -1} busy={false} pick={undefined} />
      )}
      <div className="deck-card__ended superego-selectable">{endedWord(card)}</div>
      {error && <div className="on-deck__error superego-selectable" role="alert">{error}</div>}
    </article>
  )
}

/** One of the others, on a line: its kind, title, thread and age; pressed, drawn whole in its place. */
function DeckRow({ item, onOpen }: { item: Item; onOpen(): void }) {
  const card = item.deck ?? item.ended
  const thread = useAllThreads()[card.machine]?.find((t) => t.id === card.thread)
  return (
    <li className="project-row">
      <button type="button" className="project-row__button deck-row" data-card={item.deck ? item.deck.id : item.ended.key} onClick={onOpen}>
        <Kind kind={card.kind} tone={card.tone} />
        <span className="project-row__title">{card.title}</span>
        <span className="project-row__end">
          <span className="project-row__detail">{item.ended ? endedWord(item.ended) : thread?.title}</span>
          <span className="project-row__when">{ago(item.ended ? item.ended.endedAt : item.deck.at)}</span>
        </span>
      </button>
    </li>
  )
}
