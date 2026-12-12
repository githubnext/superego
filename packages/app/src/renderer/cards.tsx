// Extensions' cards (`superego.cards`): what each puts before the user about a thread, its face as blocks. Gathered per
// thread on a board (`CardBoard`), each extension's hook drawn once for it (`CardHosts`), and read with the deck of the
// thread's machine (protocol's deck.ts: the `deck` value, by project), which keeps what's put off and what's ended.
// Bound here (`deckCards`): answering one that waits, or an action that `ends`, ends it on the deck, kept in History as
// it was. A thread draws its own waiting ones (`WaitingCards`, through its board of them, waiting.tsx); any
// thread's (`useThreadCards`) and a project's (`useProjectCards`) are watched window-wide (`WatchedCards`, in the shell).
import { memo, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { buttonsOf, DECK, deckKey, deckScope, type CardAnswer, type CardEnd, type CardRecord, type DeckState, type Reply, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { AnsweredFrom, Card } from './extension-api.ts'
import type { Waiting, WaitingBoard } from './waiting.tsx'
import { call, has, useHeardValue } from './client.ts'
import { Contained } from './contained.tsx'
import { seenIn, useRegistry, useRegistryVersion, type Owned, type Owner, type Registry } from './registry.tsx'
import { useAllThreads, useHidden, useMachines, useThreads } from './state.tsx'

/**
 * A card as the window has it, with where it's from and what the deck says of it: `id`, the deck's key for it;
 * `project`, the deck it's kept in (its thread's project's id, or the thread's own for one in none); `later`, while
 * it's put off at this version. Its `pick`, `reply` and actions end it on the deck as they should; `putOff`, `done`
 * and `dismiss` are the deck's own (a project page's buttons).
 */
export type DeckCard = Card & {
  id: string
  machine: string
  thread: string
  project: string
  extension: string
  later?: { until?: number }
  /**
   * Put it off: back once its version changes, or at `until` (ms since the epoch). Refused on a machine that keeps no
   * deck ("Update <machine> to keep cards").
   */
  putOff(until?: number): Promise<void>
  /** End it: done with, or dismissed. Refused for one that `waits` (answer it, or put it off), and where `putOff` is. */
  done(): Promise<void>
  dismiss(): Promise<void>
}

/** A card as a board holds it: whose, and the host (an extension's hook for the thread) it came from. */
type Held = Card & { owner: Owner; host: string }

// ── The board: what a thread's extensions show now ────────────────────────────────────────────────────────────────
export class CardBoard {
  private hosts = new Map<string, Held[]>()
  private listeners = new Set<() => void>()
  private sorted: Held[] = []
  version = 0

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

  /** What one extension's hook says now (none: it shows nothing). A key it gives twice is said, and the second left out. */
  publish(host: string, owner: Owner, cards: readonly Card[] | undefined) {
    if (cards?.length) {
      const seen = new Set<string>()
      const kept = cards.filter((card) => {
        if (!seen.has(card.key)) return seen.add(card.key)
        console.error(`Extension ${owner.extension}: two cards with the key "${card.key}"; the second isn't shown`)
        return false
      })
      this.hosts.set(host, kept.map((card) => ({ ...card, owner, host })))
    } else if (!this.hosts.delete(host)) return
    // Oldest first; made at once, as each extension lists them.
    this.sorted = [...this.hosts.values()].flat().map((card, order) => ({ card, order })).sort((a, b) => a.card.at - b.card.at || a.order - b.order).map(({ card }) => card)
    this.version++
    for (const listener of this.listeners) listener()
  }

  /** Every card shown, oldest first. */
  get list(): readonly Held[] { return this.sorted }
}

// ── Each extension's hook, drawn once for the thread ─────────────────────────────────────────────────────────────
type Entry = Registry['cards'][number]
const hostKeys = new WeakMap<object, string>()
let nextHost = 0
const hostKey = (entry: Entry) => {
  let key = hostKeys.get(entry)
  if (!key) hostKeys.set(entry, key = `${entry.owner.profile ?? ''}/${entry.owner.extension}/${++nextHost}`)
  return key
}

/** Every extension's `cards` hook for the thread, telling `board` what each says as it's drawn. */
export const CardHosts = memo(function CardHosts({ board, machine, thread }: { board: CardBoard; machine: MachineEntry; thread: ThreadInfo }) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  return (
    <>
      {seenIn(registry.cards, { machine: machine.id, thread }).map((entry) => (
        <Contained key={hostKey(entry)} name={entry.owner.extension} scope={entry.owner.profile}>
          <CardHost board={board} entry={entry} machine={machine} thread={thread} />
        </Contained>
      ))}
    </>
  )
})

function CardHost({ board, entry, machine, thread }: { board: CardBoard; entry: Owned<Entry>; machine: MachineEntry; thread: ThreadInfo }) {
  const cards = entry.use({ machine, thread })
  // Told each time it's drawn: what it says may hold new callbacks, whatever its words.
  useEffect(() => { board.publish(hostKey(entry), entry.owner, cards) })
  useEffect(() => () => board.publish(hostKey(entry), entry.owner, undefined), [board, entry])
  return null
}

// ── Bound to the deck ─────────────────────────────────────────────────────────────────────────────────────────────
/**
 * A thread's cards as the deck has them: those ended at their version left out, those put off marked, and each bound
 * so answering it, or an action that ends it, ends it on the deck (where the machine keeps one: `deck`).
 */
export function deckCards(list: readonly Held[], machine: MachineEntry, thread: string, scope: string, deck: DeckState | null | undefined): DeckCard[] {
  return list.flatMap((card) => bindCard(card, machine, thread, scope, deck) ?? [])
}

/** One card as the deck has it (`deckCards`): undefined while it's ended at its version, or its machine's deck isn't heard yet. */
function bindCard(card: Held, machine: MachineEntry, thread: string, scope: string, deck: DeckState | null | undefined): DeckCard | undefined {
  const keeps = has(machine, 'deck')
  const id = deckKey(thread, card.owner.extension, card.key)
  // Until its machine's deck is heard, none: one it ended would show meanwhile.
  if ((keeps && deck === undefined) || deck?.ended[id]?.version === card.version) return undefined
  const later = deck?.later[id]?.version === card.version ? deck.later[id] : undefined
  // A machine that keeps no deck (an older daemon): an answer is the extension's still, but Later, Done and Dismiss
  // are refused, saying so, not dropped.
  const keep = (method: string, params: object, needed = true) => keeps ? call(machine.id, method, { project: scope, key: id, ...params }).then(() => {})
    : needed ? Promise.reject(new Error(`Update ${machine.label} to keep cards`)) : Promise.resolve()
  const record = (): CardRecord => ({
    key: id, version: card.version, at: card.at, kind: card.kind, ...(card.tone ? { tone: card.tone } : {}), title: card.title, face: card.face,
    ...(card.options ? { options: card.options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })) } : {}),
    ...(card.form ? { form: card.form.submit ? { submit: card.form.submit } : {} } : {}),
    ...(card.waits ? { waits: true } : {}),
    thread, extension: card.owner.extension,
  })
  const end = (how: CardEnd, answer?: CardAnswer) => keep('deck.end', { how, card: record(), ...(answer ? { answer } : {}) }, how !== 'answered')
  const where = (from: AnsweredFrom | undefined) => from ? { from: from.where } : {}
  const { pick, reply, form, actions } = card
  // A form's answer as History keeps it: what was in it, the button pressed (its label) and any words.
  const formAnswer = (sent: Reply, from: AnsweredFrom | undefined): CardAnswer => {
    const label = sent.button === 'submit' ? form?.submit ?? 'Submit' : buttonsOf(card.face).find((b) => b.button.id === sent.button)?.button.label
    return { values: sent.values, ...(sent.button ? { button: sent.button } : {}), ...(label ? { label } : {}), ...(sent.text !== undefined ? { text: sent.text } : {}), ...where(from) }
  }
  const { owner: _owner, host: _host, ...own } = card
  return {
    ...own, id, machine: machine.id, thread, project: scope, extension: card.owner.extension,
    ...(later ? { later: later.until !== undefined ? { until: later.until } : {} } : {}),
    ...(pick ? {
      pick: async (index: number, from?: AnsweredFrom) => {
        await pick(index, from)
        await end('answered', { option: index, ...(card.options?.[index] ? { label: card.options[index].label } : {}), ...where(from) })
      },
    } : {}),
    ...(reply ? {
      reply: {
        placeholder: reply.placeholder,
        // Words end only one that waits on them: on a deck, a reply leaves it be.
        send: async (text: string, from?: AnsweredFrom) => { await reply.send(text, from); if (card.waits) await end('answered', { text, ...where(from) }) },
      },
    } : {}),
    ...(form ? {
      form: { ...form, send: async (sent: Reply, from?: AnsweredFrom) => { await form.send(sent, from); await end('answered', formAnswer(sent, from)) } },
    } : {}),
    // An action that ends one that waits answers it (the agent's waiting is over); any other's, done.
    ...(actions ? {
      actions: actions.map((action) => ({
        ...action,
        run: async () => { await action.run(); if (action.ends) await (card.waits ? end('answered', { label: action.label }) : end('done')) },
      })),
    } : {}),
    putOff: (until) => keep('deck.later', { version: card.version, ...(until !== undefined ? { until } : {}) }),
    done: () => end('done'),
    dismiss: () => end('dismissed'),
  }
}

// ── In its own thread: those waiting ──────────────────────────────────────────────────────────────────────────────
/**
 * The thread's cards that wait on the user, put on its board of them (`WaitingBoard`) to be drawn and answered, each
 * extension's apart. One without a reply holds the composer still, but says to answer it above.
 */
export function WaitingCards({ board, waiting, machine, thread }: { board: CardBoard; waiting: WaitingBoard; machine: MachineEntry; thread: ThreadInfo }) {
  useSyncExternalStore(board.subscribe, () => board.version, () => board.version)
  const scope = deckScope(thread)
  const deck = useHeardValue<DeckState>(machine, DECK, { scope })
  const published = useRef(new Set<string>())
  useEffect(() => {
    const byHost = new Map<string, { owner: Owner; list: Waiting[] }>()
    for (const held of board.list) {
      const card = held.waits ? bindCard(held, machine, thread.id, scope, deck) : undefined
      if (!card) continue
      const group = byHost.get(held.host) ?? { owner: held.owner, list: [] }
      byHost.set(held.host, group)
      group.list.push(asWaiting(card, machine, thread))
    }
    for (const host of published.current) if (!byHost.has(host)) waiting.publish(host, OWNERLESS, undefined)
    for (const [host, { owner, list }] of byHost) waiting.publish(host, owner, list)
    published.current = new Set(byHost.keys())
  }, [board.version, machine, thread, scope, deck, waiting])
  useEffect(() => () => { for (const host of published.current) waiting.publish(host, OWNERLESS, undefined) }, [waiting])
  return null
}
const OWNERLESS: Owner = { extension: '', optional: true }

/** A waiting card as its thread draws and answers it: its title the question, its face under it, its kind and actions on its card. */
function asWaiting(card: DeckCard, machine: MachineEntry, thread: ThreadInfo): Waiting {
  const fallback = card.options?.length ? 'Pick an answer above' : 'Answer it above'
  return {
    // Its title as written (a command, a path), not Markdown.
    id: card.key, at: card.at, line: card.title, ...(card.title ? { question: <span className="superego-selectable">{card.title}</span> } : {}),
    ...(card.aside ? { aside: true } : {}),
    ...(card.options ? { options: card.options } : {}),
    ...(card.safe !== undefined ? { safe: card.safe } : {}),
    ...(card.pick ? { pick: card.pick } : {}),
    reply: card.reply ?? { placeholder: `${fallback}…`, send: () => Promise.reject(new Error(`${card.kind} takes no answer in words: ${fallback.toLowerCase()}.`)) },
    card: {
      id: card.id, kind: card.kind, ...(card.tone ? { tone: card.tone } : {}), face: card.face, ...(card.form ? { form: card.form } : {}),
      actions: card.actions ?? [], extension: card.extension, machine, thread,
    },
  }
}

// ── Any thread's, and a project's: watched window-wide ───────────────────────────────────────────────────────────
type Watched = { machine: string; thread: string; board: CardBoard; users: number; scope?: string; stop: () => void }

/** The threads whose cards are wanted, by `machine\nthread`: each held while anything mounted wants it. */
const watched = new Map<string, Watched>()
/** The decks those threads' cards are kept in, by `machine\nscope`, as their machines say. */
const decks = new Map<string, DeckState | null | undefined>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version++; for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** Hold the threads `keys` (`machine\nthread`) watched while mounted. */
function useWatching(keys: readonly string[]) {
  const joined = keys.join('\0')
  useEffect(() => {
    const held = joined ? joined.split('\0').map((key) => {
      let entry = watched.get(key)
      if (!entry) {
        const [machine, thread] = key.split('\n') as [string, string]
        const board = new CardBoard()
        watched.set(key, entry = { machine, thread, board, users: 0, stop: board.subscribe(changed) })
      }
      entry.users++
      return entry
    }) : []
    if (held.length) changed()
    return () => {
      for (const entry of held) entry.users--
      // Let go of once nothing's taken them again: keys changing (a thread more) keep the threads they still have.
      queueMicrotask(() => {
        let gone = false
        for (const entry of held) {
          const key = `${entry.machine}\n${entry.thread}`
          if (entry.users > 0 || watched.get(key) !== entry) continue
          entry.stop()
          watched.delete(key)
          gone = true
        }
        if (gone) changed()
      })
    }
  }, [joined])
}

/** A watched thread's cards as the deck has them now. */
function cardsOf(key: string, machines: readonly MachineEntry[]): DeckCard[] {
  const entry = watched.get(key)
  const machine = entry && machines.find((m) => m.id === entry.machine)
  if (!entry?.scope || !machine) return []
  return deckCards(entry.board.list, machine, entry.thread, entry.scope, decks.get(`${entry.machine}\n${entry.scope}`))
}

/**
 * (API ^5.82) The cards of thread `thread` on machine `machine` (its id), shown or not: every extension's, oldest
 * first, those ended left out (`later` on those put off). Answer one with its own `pick`, `reply.send` or actions,
 * which reject with why they couldn't (yours to say).
 */
export function useThreadCards(machine: string, thread: string): readonly DeckCard[] {
  const key = `${machine}\n${thread}`
  useWatching(useMemo(() => [key], [key]))
  const machines = useMachines()
  const now = useSyncExternalStore(subscribe, () => version, () => version)
  return useMemo(() => cardsOf(key, machines), [now, key, machines])
}

/**
 * (API ^5.82) A project's cards (`project`, its id): every extension's in each of its threads in use, on every machine
 * the window reaches, oldest first, those ended left out: `open`, and `later`, those put off. Only live values are
 * read (each extension's hook, and each machine's deck), no transcripts.
 */
export function useProjectCards(project: string): { open: readonly DeckCard[]; later: readonly DeckCard[] } {
  return useCardsOf((t) => t.project?.id === project, project)
}

/**
 * (API ^5.82) Every card the window reaches: every extension's in each thread in use (not archived or hidden), on every
 * machine, in a project or none, as `useProjectCards` gives a project's: `open`, and `later`, those put off.
 */
export function useAllCards(): { open: readonly DeckCard[]; later: readonly DeckCard[] } {
  return useCardsOf((t) => !t.hidden, '')
}

/** The cards of the threads in use that `wanted` picks (`key` names the pick, for when to pick again). */
function useCardsOf(wanted: (thread: ThreadInfo) => boolean, key: string): { open: readonly DeckCard[]; later: readonly DeckCard[] } {
  const all = useAllThreads()
  const keys = useMemo(() => Object.entries(all).flatMap(([machine, threads]) =>
    (threads ?? []).filter((t) => !t.archived && wanted(t)).map((t) => `${machine}\n${t.id}`)).sort(), [all, key])
  useWatching(keys)
  const machines = useMachines()
  const now = useSyncExternalStore(subscribe, () => version, () => version)
  return useMemo(() => {
    const cards = keys.flatMap((key) => cardsOf(key, machines)).sort((a, b) => a.at - b.at)
    return { open: cards.filter((card) => !card.later), later: cards.filter((card) => card.later) }
  }, [now, keys, machines])
}

/** The hooks of every thread watched (`useThreadCards`, `useProjectCards`), each drawn once, and their decks. */
export function WatchedCards() {
  useSyncExternalStore(subscribe, () => version, () => version)
  const entries = [...watched.entries()]
  const scopes = new Set(entries.flatMap(([, entry]) => entry.scope ? [`${entry.machine}\n${entry.scope}`] : []))
  return (
    <>
      {entries.map(([key, entry]) => <WatchedThread key={key} entry={entry} />)}
      {[...scopes].map((key) => <WatchedDeck key={key} at={key} />)}
    </>
  )
}

/** One thread's hooks, once its machine and the thread are known to the window; and the deck it's kept in. */
function WatchedThread({ entry }: { entry: Watched }) {
  const machine = useMachines().find((m) => m.id === entry.machine)
  const listed = useThreads(entry.machine)
  const hidden = useHidden(entry.machine)
  const thread = listed?.find((t) => t.id === entry.thread) ?? hidden?.find((t) => t.id === entry.thread)
  const scope = thread && deckScope(thread)
  useEffect(() => {
    if (entry.scope === scope) return
    if (scope) entry.scope = scope
    else delete entry.scope
    changed()
  }, [entry, scope])
  usePruneLater(entry, machine)
  if (!machine || !thread) return null
  return <CardHosts board={entry.board} machine={machine} thread={thread} />
}

/** Laters forgotten already asked for, by `machine\nscope\nkey\nversion`: each asked once. */
const forgetting = new Set<string>()

/**
 * Forget the thread's cards' Laters that are moot: one put off at a version its card has moved on from, or one whose
 * card was shown here and is gone. (One never shown here may only not be drawn yet: left be.)
 */
function usePruneLater(entry: Watched, machine: MachineEntry | undefined) {
  const shown = useRef(new Set<string>())
  const now = useSyncExternalStore(subscribe, () => version, () => version)
  useEffect(() => {
    const deck = entry.scope ? decks.get(`${entry.machine}\n${entry.scope}`) : undefined
    if (!machine || !entry.scope || !deck || !has(machine, 'deck')) return
    const versions = new Map(entry.board.list.map((card) => [deckKey(entry.thread, card.owner.extension, card.key), card.version]))
    for (const id of versions.keys()) shown.current.add(id)
    for (const [id, later] of Object.entries(deck.later)) {
      if (!id.startsWith(`${entry.thread}/`)) continue
      const at = versions.get(id)
      if (at === undefined ? !shown.current.has(id) : at === later.version) continue
      const asked = `${machine.id}\n${entry.scope}\n${id}\n${later.version}`
      if (forgetting.has(asked)) continue
      forgetting.add(asked)
      call(machine.id, 'deck.forget', { project: entry.scope, key: id, version: later.version })
        .then(() => { forgetting.delete(asked) }, (error: unknown) => { forgetting.delete(asked); console.error(`Cards: couldn’t forget ${id}'s Later`, error) })
    }
  }, [now, entry, machine])
}

/** A deck (`machine\nscope`), as its machine says, for the cards kept in it. */
function WatchedDeck({ at }: { at: string }) {
  const [id, scope] = at.split('\n') as [string, string]
  const machine = useMachines().find((m) => m.id === id)
  const deck = useHeardValue<DeckState>(machine, DECK, { scope })
  useEffect(() => {
    if (decks.get(at) === deck) return
    decks.set(at, deck)
    changed()
  }, [deck])
  useEffect(() => () => { decks.delete(at) }, [at])
  return null
}
