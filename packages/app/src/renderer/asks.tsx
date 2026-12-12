// What a thread waits on the user for, as extensions ask it (`superego.asks`): an agent's questions and forms, Claude
// Agent's approvals, the browser's site and upload asks. Every extension's, oldest first, drawn in full at the end of
// the thread's transcript, where the agent asked, their context scrolling with the rest (`AskCards`); and above the
// composer, one line saying which one the composer answers, the oldest, and taking you back to it (`Answering`). The
// line holds the composer: what's typed there answers (`Ask.reply`), ⌃1–⌃9 pick an option, and from an empty box ↑/↓
// move a highlight through the options (shown on the card) that ⏎ picks. A thread's body keeps its board of them
// (`AskBoard`): each extension's hook drawn once for it (`AskHosts`), what they say read by the cards and the line.
// Extensions' cards that wait on the user (cards.tsx) are put on the same board, drawn and answered as asks are: their
// kind the word they lead with, their face (blocks) under their title, their actions as buttons.
import { createContext, memo, useContext, useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import type { Block, CardTone, ThreadInfo } from '@superegotools/protocol'
import { STATUS_WORDS } from '@superegotools/protocol'
import { Button, Glyph, type GlyphShape } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Ask, AskOption, Card, CardAction } from './extension-api.ts'
import { Blocks } from './blocks/blocks.tsx'
import { runViewAction } from './data-views.tsx'
import { Contained } from './contained.tsx'
import { useComposer, useComposerClaim } from './composer-view.tsx'
import { choiceDigit, choiceKeys, keyLabel } from './keys.ts'
import { Markdown } from './Markdown.tsx'
import { seenIn, useRegistry, useRegistryVersion, type Owned, type Owner, type Registry } from './registry.tsx'
import { scrollBehavior } from './scroll.ts'

// ── Keys ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>
/** What a key in the composer does to an ask's options: pick one, move the highlight (`undefined`: back to the box), or nothing. */
export type KeyMove = { pick: number } | { active: number | undefined } | undefined

/**
 * ⌃1–⌃9 (Alt+1–9 off macOS: `choiceKeys`) pick that option, by the key's place. With nothing typed, ↑/↓ move a highlight
 * through the options above the box (↑ from the box to `safe`, else the nearest; ↓ past the last back to it), ⏎ picks
 * it, esc drops it. A `deliberate` option (Always allow …) is passed by: it's ⌃ or a click, never ↑⏎ out of the habit
 * of recalling the last message.
 */
export function keyMove(event: Key, text: string, active: number | undefined, options: readonly Pick<AskOption, 'deliberate'>[], safe?: number): KeyMove {
  const count = options.length
  if (!count) return undefined
  const digit = choiceDigit(event)
  if (digit !== undefined) return digit <= count ? { pick: digit - 1 } : undefined
  if (text.trim() || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return undefined
  const reached = options.flatMap((option, index) => option.deliberate ? [] : [index])
  if (!reached.length) return undefined
  const at = active === undefined ? -1 : reached.indexOf(active)
  if (event.key === 'ArrowUp') {
    if (at < 0) return { active: safe !== undefined && reached.includes(safe) ? safe : reached.at(-1) }
    return { active: reached[Math.max(at - 1, 0)] }
  }
  if (event.key === 'ArrowDown' && at >= 0) return { active: reached[at + 1] }
  if (event.key === 'Enter' && active !== undefined) return { pick: active }
  if (event.key === 'Escape' && active !== undefined) return { active: undefined }
  return undefined
}

/** A Markdown line as plain words, for the line above the composer. */
export const plainLine = (text: string) => (text.trim().split('\n').find((line) => line.trim()) ?? '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').trim()

/** What the line above the composer says of an ask: its `line`, else its question's first line, else what it is. */
const lineOf = (ask: Pick<Ask, 'line' | 'question' | 'options'>) =>
  plainLine(ask.line ?? (typeof ask.question === 'string' ? ask.question : '')) || (ask.options?.length ? 'The question above' : 'The form above')

// ── The board: what a thread's asks say now ───────────────────────────────────────────────────────────────────────
/**
 * A waiting card as it's drawn among the asks (cards.tsx's `WaitingCards`): the deck's key for it (`data-card`), the
 * word it leads with, its face, its actions; the machine and thread its face's buttons run in.
 */
export type CardShown = {
  id: string; kind: string; tone?: CardTone; face: Block[]; form?: Card['form']; actions: readonly CardAction[]; extension: string; machine: MachineEntry; thread: ThreadInfo
}

/** An ask as the board has it: whose (`owner`), and its key among every extension's; a card's, how it's drawn. */
type Held = Ask & { key: string; owner: Owner; card?: CardShown }

/** A thread's asks, every extension's, and how answering each goes: what the cards and the line above the composer read. */
export class AskBoard {
  private hosts = new Map<string, Held[]>()
  private listeners = new Set<() => void>()
  private sorted: Held[] = []
  /** The option the composer's ↑/↓ highlight, on which ask (by its `key`). */
  highlight: { key: string; index: number } | undefined
  /** Why answering an ask failed, by its `key` (unique among every extension's, as its id isn't); those being answered. */
  errors = new Map<string, string>()
  busy = new Set<string>()
  version = 0

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private changed() {
    this.version++
    for (const listener of this.listeners) listener()
  }

  /** What one extension's hook says now (none: it asks nothing). */
  publish(host: string, owner: Owner, asks: readonly (Ask & { card?: CardShown })[] | undefined) {
    if (asks?.length) this.hosts.set(host, asks.map((ask) => ({ ...ask, key: `${host}\n${ask.id}`, owner })))
    else if (!this.hosts.delete(host)) return
    // Oldest first; asked at once, as each extension lists them.
    this.sorted = [...this.hosts.values()].flat().map((ask, order) => ({ ask, order })).sort((a, b) => a.ask.at - b.ask.at || a.order - b.order).map(({ ask }) => ask)
    const keys = new Set(this.sorted.map((ask) => ask.key))
    for (const key of this.errors.keys()) if (!keys.has(key)) this.errors.delete(key)
    if (this.highlight && !keys.has(this.highlight.key)) this.highlight = undefined
    this.changed()
  }

  /** Every ask waiting, oldest first. */
  get list(): readonly Held[] { return this.sorted }

  /** The ones that hold the composer (not `aside`), oldest first: the first is the one it answers. */
  get holding(): readonly Held[] { return this.sorted.filter((ask) => !ask.aside) }

  /** The ask the composer answers: the oldest not `aside`. */
  get answered(): Held | undefined { return this.sorted.find((ask) => !ask.aside) }

  setHighlight(key: string, index: number | undefined) {
    if (index === undefined ? this.highlight?.key !== key : this.highlight?.key === key && this.highlight.index === index) return
    this.highlight = index === undefined ? undefined : { key, index }
    this.changed()
  }

  /** Answer `ask` by `run`: busy meanwhile; a failure is kept to say on its card and the line, and thrown on. */
  async answer(ask: Held, run: () => Promise<unknown>): Promise<unknown> {
    this.errors.delete(ask.key)
    this.busy.add(ask.key)
    this.changed()
    try {
      return await run()
    } catch (error) {
      console.error(`Answering ${ask.owner.extension}'s "${lineOf(ask)}":`, error)
      this.errors.set(ask.key, error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      this.busy.delete(ask.key)
      this.changed()
    }
  }

  /** Answer with an option, from its card or the composer's keys: a failure is said where it shows, so not thrown on. */
  pick(ask: Held, index: number) {
    if (!ask.pick || this.busy.has(ask.key)) return
    // Said on its card and the line (`errors`), and logged.
    this.answer(ask, () => ask.pick!(index)).catch(() => {})
  }
}

export const AskBoardContext = createContext<AskBoard | undefined>(undefined)

/** The board, followed: drawn again as it changes. */
function useBoard(): AskBoard | undefined {
  const board = useContext(AskBoardContext)
  useSyncExternalStore(board?.subscribe ?? noSubscribe, () => board?.version ?? 0, () => board?.version ?? 0)
  return board
}
const noSubscribe = () => () => {}

// ── Each extension's hook, drawn once for the thread ─────────────────────────────────────────────────────────────
type Entry = Registry['asks'][number]
const keys = new WeakMap<object, string>()
let next = 0
const hostKey = (entry: Entry) => {
  let key = keys.get(entry)
  if (!key) keys.set(entry, key = `${entry.owner.profile ?? ''}/${entry.owner.extension}/${++next}`)
  return key
}

/** Every extension's `asks` hook for the thread, telling `board` what each says as it's drawn. */
export const AskHosts = memo(function AskHosts({ board, machine, thread }: { board: AskBoard; machine: MachineEntry; thread: ThreadInfo }) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  return (
    <>
      {seenIn(registry.asks, { machine: machine.id, thread }).map((entry) => (
        <Contained key={hostKey(entry)} name={entry.owner.extension} scope={entry.owner.profile}>
          <AskHost board={board} entry={entry} machine={machine} thread={thread} />
        </Contained>
      ))}
    </>
  )
})

function AskHost({ board, entry, machine, thread }: { board: AskBoard; entry: Owned<Entry>; machine: MachineEntry; thread: ThreadInfo }) {
  const asks = entry.use({ machine, thread })
  // Told each time it's drawn: what it says may hold new callbacks and nodes, whatever its words.
  useEffect(() => { board.publish(hostKey(entry), entry.owner, asks) })
  useEffect(() => () => board.publish(hostKey(entry), entry.owner, undefined), [board, entry])
  return null
}

// ── At the end of the transcript ──────────────────────────────────────────────────────────────────────────────────
/**
 * Each ask waiting, in full, in the order asked: "Question" (and "2 of 3" when more wait), then what it asks.
 * `keys={false}`: with no composer to answer from (a thread shown read-only), the oldest's options show no ⌃1–⌃9.
 */
export function AskCards({ keys = true }: { keys?: boolean } = {}) {
  const board = useBoard()
  if (!board?.list.length) return null
  const { list } = board
  const answered = board.answered
  return (
    <div className="asks">
      {list.map((ask, index) => (
        <AskCard key={ask.key} board={board} ask={ask} place={list.length > 1 ? `${index + 1} of ${list.length}` : undefined} answers={keys && ask === answered} />
      ))}
    </div>
  )
}

/** The glyph a card leads with, by its tone. */
const toneShape = (tone: CardTone | undefined): GlyphShape => tone === 'problem' ? 'error' : tone === 'permission' ? 'permission' : 'question'

function AskCard({ board, ask, place, answers }: { board: AskBoard; ask: Held; place: string | undefined; answers: boolean }) {
  const { card } = ask
  const word = card ? card.kind : STATUS_WORDS[ask.kind ?? 'question']
  const error = board.errors.get(ask.key)
  const busy = board.busy.has(ask.key)
  return (
    <section className={`ask ${card ? 'ask--card' : ''}`} data-ask={ask.id} data-card={card?.id} data-tone={card?.tone} role="group" aria-label={word}>
      <div className="ask__label"><Glyph shape={card ? toneShape(card.tone) : ask.kind ?? 'question'} />{word}{place && <span className="ask__place">{place}</span>}</div>
      <Contained name={ask.owner.extension} scope={ask.owner.profile}>
        <QuestionView context={ask.context} question={ask.question} detail={card ? <CardFace card={card} /> : ask.detail} options={ask.options}
          keys={answers} active={answers && board.highlight?.key === ask.key ? board.highlight.index : undefined}
          busy={busy} pick={ask.pick ? (index) => board.pick(ask, index) : undefined} />
      </Contained>
      {card && card.actions.length > 0 && (
        <div className="ask-actions">
          {card.actions.map((action) => (
            <Button key={action.id} variant={action.primary ? 'primary' : 'default'} disabled={busy} data-action={action.id}
              // Said on its card (`errors`), and logged.
              onClick={() => { board.answer(ask, action.run).catch(() => {}) }}>{action.label}</Button>
          ))}
        </div>
      )}
      {error && <div className="ask__error superego-selectable" role="alert">{error}</div>}
    </section>
  )
}

/** A card's face: its blocks, their buttons running its extension's own actions; or an agent's form, answering it. */
function CardFace({ card }: { card: CardShown }) {
  const registry = useRegistry()
  if (!card.face.length) return null
  const { form } = card
  return (
    <div className="ask__face">
      {form
        ? <Blocks machine={card.machine} thread={card.thread} blocks={card.face} host={{ by: 'agent', reply: (reply) => form.send(reply) }} {...(form.submit ? { submitLabel: form.submit } : {})} />
        : <Blocks machine={card.machine} thread={card.thread} blocks={card.face}
          host={{ by: 'extension', extension: card.extension, run: (action, params) => runViewAction(registry, card.machine.id, card.extension, action, params) }} />}
    </div>
  )
}

/** A question as it's drawn: what leads up to it, the question, what it's about, the answers offered; then `children`. */
export type QuestionProps = {
  context?: ReactNode
  question?: ReactNode
  detail?: ReactNode
  options?: readonly AskOption[] | undefined
  /** Answered with this option: it's marked, and none can be pressed. */
  picked?: number | undefined
  /** Under it all: the answer it got in words, say. */
  children?: ReactNode
}

/**
 * (API ^5.30) An ask, answered, as the transcript keeps it where it was asked (a tool call's row): drawn as it was
 * waiting at the transcript's end (`Ask`), the option picked marked (`picked`), none pressable.
 */
export function Question(props: QuestionProps) {
  return <div className="question"><QuestionView {...props} picked={props.picked ?? -1} /></div>
}

function QuestionView({ context, question, detail, options, picked, children, keys = false, active, busy = false, pick }: QuestionProps & {
  keys?: boolean; active?: number | undefined; busy?: boolean; pick?: ((index: number) => void) | undefined
}) {
  return (
    <>
      {context !== undefined && context !== null && context !== '' && <div className="ask__context">{typeof context === 'string' ? <Markdown text={context} /> : context}</div>}
      {question !== undefined && question !== null && question !== '' && <div className="ask__question">{typeof question === 'string' ? <Markdown text={question} /> : question}</div>}
      {detail !== undefined && detail !== null && <div className="ask__detail">{detail}</div>}
      {options && options.length > 0 && <Options options={options} keys={keys} active={active} picked={picked} busy={busy} pick={pick} />}
      {children}
    </>
  )
}

/**
 * The answers offered, a button each. The one the composer answers shows its keys (⌃1–⌃9) and the highlight; answered,
 * the one picked is marked and none can be pressed. A project's deck draws a card's with it too.
 */
export function Options({ options, keys, active, picked, busy, pick }: {
  options: readonly AskOption[]; keys: boolean; active: number | undefined; picked: number | undefined; busy: boolean; pick: ((index: number) => void) | undefined
}) {
  const highlighted = useRef<HTMLButtonElement>(null)
  // Moved to from the composer, it's brought into view: the transcript may be scrolled elsewhere.
  useEffect(() => { highlighted.current?.scrollIntoView({ block: 'nearest' }) }, [active])
  const answered = picked !== undefined || !pick
  return (
    <div className={`ask-options ${answered ? 'is-answered' : ''}`}>
      {options.map((option, index) => (
        <button key={`${index}:${option.label}`} ref={index === active ? highlighted : undefined} type="button" disabled={answered || busy}
          className={`ask-option ${index === active ? 'is-active' : ''} ${index === picked ? 'is-picked' : ''}`}
          onClick={() => pick?.(index)}>
          <span className="ask-option__key" aria-hidden>{index === picked ? '✓' : keys && index < 9 ? keyLabel(choiceKeys(index + 1)) : ''}</span>
          <span className="ask-option__text">
            <span className="ask-option__label">{option.label}</span>
            {option.description && <span className="ask-option__description">{option.description}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}

/** Scroll the card of an ask (`id`) into view, in the thread `from` is in. */
function revealAsk(from: Element | null, id: string) {
  const card = (from?.closest('.thread') ?? document).querySelector(`[data-ask="${CSS.escape(id)}"]`)
  card?.scrollIntoView({ block: 'start', behavior: scrollBehavior() })
}

// ── Above the composer ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * While anything waits: "Answering: <what>", "1 of 3" when more wait, holding the composer for the oldest. An `aside`
 * ask is passed by: the composer stays the thread's.
 */
export function Answering() {
  const board = useBoard()
  const first = board?.answered
  if (!board || !first) return null
  return <AnsweringOne key={first.key} board={board} ask={first} count={board.holding.length} />
}

function AnsweringOne({ board, ask, count }: { board: AskBoard; ask: Held; count: number }) {
  const line = useRef<HTMLButtonElement>(null)
  const own = board.highlight?.key === ask.key ? board.highlight.index : undefined
  // Typing an answer in words drops the highlight: ⏎ then sends what's typed.
  const active = useComposer().text.trim() ? undefined : own
  const latest = useRef({ ask, active })
  latest.current = { ask, active }
  useEffect(() => { if (own !== undefined && active === undefined) board.setHighlight(ask.key, undefined) }, [own, active])
  useEffect(() => () => board.setHighlight(ask.key, undefined), [ask.key])
  useComposerClaim({
    placeholder: ask.reply.placeholder,
    submit: async (typed) => {
      const { ask: now } = latest.current
      // One answer at a time: what's typed while one is sent isn't a second, but comes back to the composer, saying so.
      if (board.busy.has(now.key)) throw new Error('Still sending your answer: try again once it’s sent.')
      return await board.answer(now, () => now.reply.send(typed))
    },
    keyDown(event, typed) {
      const { ask: now, active: at } = latest.current
      const move = keyMove(event, typed, at, now.options ?? [], now.safe)
      if (!move) return false
      if ('pick' in move) board.pick(now, move.pick)
      else board.setHighlight(now.key, move.active)
      return true
    },
  })
  const error = board.errors.get(ask.key)
  return (
    <div className="answering dock__join">
      <button ref={line} type="button" className="answering__line" title="Show it" onClick={() => revealAsk(line.current, ask.id)}>
        <span className="answering__word">Answering:</span>
        <span className="answering__text">{lineOf(ask)}</span>
        {count > 1 && <span className="answering__count">1 of {count}</span>}
      </button>
      {error && <div className="answering__error superego-selectable" role="alert">{error}</div>}
    </div>
  )
}
