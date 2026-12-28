// What a thread waits on the user for: its extensions' asks (`superego.asks`: an agent's questions and forms, Claude
// Agent's approvals, the browser's site and upload asks, a lead's board questions). Every extension's, oldest first, drawn in
// full at the end of the thread's transcript, where the agent asked, their context scrolling with the rest
// (`WaitingList`); and above the composer, one line saying which one the composer answers, by default the oldest, and
// taking you back to it (`Answering`). The line holds the composer: what's typed there answers (`reply`), ⌃1–⌃9 pick an
// option, and from an empty box ↑/↓ move a highlight through the options (shown on the ask) that ⏎ picks. A thread's
// body keeps its board of them (`WaitingBoard`), each extension's put there by asks.tsx (`WaitingAsks`), read by the
// asks and the line: their kind the word they lead with, their face (blocks) under their title, their actions as buttons.
import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import type { Block, ThreadInfo } from '@superegotools/protocol'
import { Button, Glyph, type GlyphShape } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { AnsweredFrom, Ask, AskAction, AskOption, AskTone } from './extension-api.ts'
import { Blocks } from './blocks/blocks.tsx'
import { runViewAction } from './data-views.tsx'
import { Contained } from './contained.tsx'
import { useComposer, useComposerClaim } from './composer-view.tsx'
import { choiceDigit, choiceKeys, keyLabel } from './keys.ts'
import { Markdown } from './Markdown.tsx'
import { useRegistry, type Owner, styleScope } from './registry.tsx'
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

/** What the line above the composer says of an ask: its title, else what it is. */
const lineOf = (ask: Pick<Waiting, 'line' | 'options'>) => plainLine(ask.line) || (ask.options?.length ? 'The question above' : 'The form above')

// ── The board: what waits in a thread now ─────────────────────────────────────────────────────────────────────────
/**
 * An ask as it's drawn (asks.tsx's `WaitingAsks`): the key its draft in the composer is kept by (unique among every
 * thread's and extension's), the word it leads with, its face, its actions; the machine and thread its face's buttons
 * run in.
 */
export type AskShown = {
  draft: string; kind: string; tone?: AskTone; face: Block[]; form?: Ask['form']; actions: readonly AskAction[]; extension: string; machine: MachineEntry; thread: ThreadInfo
}

/**
 * An ask, as the board answers it: its own key (`data-ask`, which `thread.select`'s `ask` finds; `data-answering`, on
 * the one the composer answers), when it
 * was made, its title (`line`, and drawn as `question`), its options and how they're answered; and how it's drawn.
 * One without a reply of its own refuses words, saying so.
 */
export type Waiting = {
  id: string
  at: number
  line: string
  question?: ReactNode
  aside?: boolean
  options?: readonly AskOption[]
  safe?: number
  pick?(index: number, from?: AnsweredFrom): Promise<unknown>
  reply?: { placeholder: string; send(text: string, from?: AnsweredFrom): Promise<unknown> }
  shown: AskShown
}

/** An ask as the board has it: whose (`owner`), and its key among every extension's. */
type Held = Waiting & { key: string; owner: Owner }

/** What waits in a thread, every extension's, and how answering each goes: what its asks and the line above the composer read. */
export class WaitingBoard {
  private hosts = new Map<string, Held[]>()
  private listeners = new Set<() => void>()
  private selected: string | undefined
  private sorted: Held[] = []
  /** The option the composer's ↑/↓ highlight, on which ask (by its `key`). */
  highlight: { key: string; index: number } | undefined
  /** Why answering one failed, by its `key` (unique among every extension's, as its id isn't); those being answered. */
  errors = new Map<string, string>()
  busy = new Set<string>()
  version = 0

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private changed() {
    this.version++
    for (const listener of this.listeners) listener()
  }

  /** What waits of one extension's now (none: nothing). */
  publish(host: string, owner: Owner, waiting: readonly Waiting[] | undefined) {
    if (waiting?.length) this.hosts.set(host, waiting.map((ask) => ({ ...ask, key: `${host}\n${ask.id}`, owner })))
    else if (!this.hosts.delete(host)) return
    // Oldest first; made at once, as each extension lists them.
    this.sorted = [...this.hosts.values()].flat().map((held, order) => ({ held, order })).sort((a, b) => a.held.at - b.held.at || a.order - b.order).map(({ held }) => held)
    const keys = new Set(this.sorted.map((held) => held.key))
    if (this.selected && !keys.has(this.selected)) this.selected = undefined
    for (const key of this.errors.keys()) if (!keys.has(key)) this.errors.delete(key)
    if (this.highlight && !keys.has(this.highlight.key)) this.highlight = undefined
    this.changed()
  }

  /** Every ask waiting, oldest first. */
  get list(): readonly Held[] { return this.sorted }

  /** Other… temporarily targets a specific ask, even one that normally leaves the composer alone. */
  get defaultAsk() { return this.sorted.find((held) => !held.aside) }
  get answered() { return this.sorted.find((held) => held.key === this.selected) ?? this.defaultAsk }

  select(held?: Held) {
    this.selected = held?.key
    this.highlight = undefined
    this.changed()
  }

  setHighlight(key: string, index: number | undefined) {
    if (index === undefined ? this.highlight?.key !== key : this.highlight?.key === key && this.highlight.index === index) return
    this.highlight = index === undefined ? undefined : { key, index }
    this.changed()
  }

  /** Answer `held` by `run`: busy meanwhile; a failure is kept to say on it and the line, and thrown on. */
  async answer(held: Held, run: () => Promise<unknown>): Promise<unknown> {
    this.errors.delete(held.key)
    this.busy.add(held.key)
    this.changed()
    try {
      return await run()
    } catch (error) {
      console.error(`Answering ${held.owner.extension}'s "${lineOf(held)}":`, error)
      this.errors.set(held.key, error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      this.busy.delete(held.key)
      this.changed()
    }
  }

  /** Answer with an option, from the ask or the composer's keys: a failure is said where it shows, so not thrown on. */
  pick(held: Held, index: number) {
    if (!held.pick || this.busy.has(held.key)) return
    // Said on the ask and the line (`errors`), and logged.
    this.answer(held, () => held.pick!(index)).catch(() => {})
  }
}

export const WaitingBoardContext = createContext<WaitingBoard | undefined>(undefined)

/** The board, followed: drawn again as it changes. */
function useBoard(): WaitingBoard | undefined {
  const board = useContext(WaitingBoardContext)
  useSyncExternalStore(board?.subscribe ?? noSubscribe, () => board?.version ?? 0, () => board?.version ?? 0)
  return board
}
const noSubscribe = () => () => {}

// ── At the end of the transcript ──────────────────────────────────────────────────────────────────────────────────
/**
 * Each ask waiting, in full, in the order made: its kind (and "2 of 3" when more wait), then what it asks.
 * `keys={false}`: with no composer to answer from (a thread shown read-only), the oldest's options show no ⌃1–⌃9.
 */
export function WaitingList({ keys = true }: { keys?: boolean } = {}) {
  const board = useBoard()
  if (!board?.list.length) return null
  const { list } = board
  return (
    <div className="asks">
      {list.map((held, index) => (
        <WaitingAsk key={held.key} board={board} held={held} composer={keys} place={list.length > 1 ? `${index + 1} of ${list.length}` : undefined} />
      ))}
    </div>
  )
}

/** The glyph an ask leads with, by its tone. */
const toneShape = (tone: AskTone | undefined): GlyphShape => tone === 'problem' ? 'error' : tone === 'permission' ? 'permission' : 'question'

function WaitingAsk({ board, held, place, composer }: { composer: boolean; board: WaitingBoard; held: Held; place: string | undefined }) {
  const answers = composer && board.answered === held
  const { shown } = held
  const error = board.errors.get(held.key)
  const busy = board.busy.has(held.key)
  return (
    <section className="ask" data-ask={held.id} data-answering={answers || undefined} data-tone={shown.tone} role="group" aria-label={shown.kind}>
      <div className="ask__label"><Glyph shape={toneShape(shown.tone)} />{shown.kind}{place && <span className="ask__place">{place}</span>}</div>
      <Contained name={held.owner.extension} scope={styleScope(held.owner)}>
        <QuestionView question={held.question} detail={<AskFace shown={shown} />} options={held.options}
          keys={answers} active={answers && board.highlight?.key === held.key ? board.highlight.index : undefined}
          busy={busy} pick={held.pick ? (index) => board.pick(held, index) : undefined} />
      </Contained>
      {composer && held.reply && (held.aside || Boolean(held.options?.length)) && (
        <div className="ask-actions">
          <Button variant="ghost" className="ask-other" disabled={busy} onClick={(event) => {
            board.select(held)
            event.currentTarget.closest('.thread')?.querySelector<HTMLTextAreaElement>('.dock .composer textarea')?.focus()
          }}>{held.options?.length ? 'Other…' : 'Answer…'}</Button>
        </div>
      )}
      {shown.actions.length > 0 && (
        <div className="ask-actions">
          {shown.actions.map((action) => (
            <Button key={action.id} variant={action.primary ? 'primary' : 'default'} disabled={busy} data-action={action.id}
              // Said on the ask (`errors`), and logged.
              onClick={() => { board.answer(held, action.run).catch(() => {}) }}>{action.label}</Button>
          ))}
        </div>
      )}
      {error && <div className="ask__error superego-selectable" role="alert">{error}</div>}
    </section>
  )
}

/** An ask's face: its blocks, their buttons running its extension's own actions; or an agent's form, answering it. */
function AskFace({ shown }: { shown: AskShown }) {
  const registry = useRegistry()
  if (!shown.face.length) return null
  const { form } = shown
  return (
    <div className="ask__face">
      {form
        ? <Blocks machine={shown.machine} thread={shown.thread} blocks={shown.face} host={{ by: 'agent', reply: (reply) => form.send(reply) }} {...(form.submit ? { submitLabel: form.submit } : {})} />
        : <Blocks machine={shown.machine} thread={shown.thread} blocks={shown.face}
          host={{ by: 'extension', extension: shown.extension, run: (action, params) => runViewAction(registry, shown.machine.id, shown.extension, action, params) }} />}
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
 * (API ^5.30) A question, answered, as the transcript keeps it where it was asked (a tool call's row): drawn as it was
 * waiting at the transcript's end, the option picked marked (`picked`), none pressable.
 */
export function Question(props: QuestionProps) {
  return <div className="question"><QuestionView {...props} picked={props.picked ?? -1} /></div>
}

export function QuestionView({ context, question, detail, options, picked, children, keys = false, active, busy = false, pick }: QuestionProps & {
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
 * the one picked is marked and none can be pressed.
 */
function Options({ options, keys, active, picked, busy, pick }: {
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

/** Scroll an ask (its `id`) into view, in the thread `from` is in. */
function reveal(from: Element | null, id: string) {
  const ask = (from?.closest('.thread') ?? document).querySelector(`[data-ask="${CSS.escape(id)}"]`)
  ask?.scrollIntoView({ block: 'start', behavior: scrollBehavior() })
}

// ── Above the composer ────────────────────────────────────────────────────────────────────────────────────────────
/** The composer answers the oldest non-aside ask unless another is explicitly selected. */
export function Answering() {
  const board = useBoard()
  const held = board?.answered
  if (!board || !held) return null
  return <AnsweringOne key={held.key} board={board} held={held} />
}

function AnsweringOne({ board, held }: { board: WaitingBoard; held: Held }) {
  const selected = held !== board.defaultAsk
  const holding = selected ? board.list : board.list.filter((ask) => !ask.aside)
  const fallback = held.options?.length ? 'Pick an answer above' : 'Answer it above'
  const line = useRef<HTMLButtonElement>(null)
  const own = board.highlight?.key === held.key ? board.highlight.index : undefined
  // Typing an answer in words drops the highlight: ⏎ then sends what's typed.
  const active = useComposer().text.trim() ? undefined : own
  const latest = useRef({ held, active })
  latest.current = { held, active }
  useEffect(() => { if (own !== undefined && active === undefined) board.setHighlight(held.key, undefined) }, [own, active])
  useEffect(() => () => board.setHighlight(held.key, undefined), [held.key])
  useComposerClaim({
    draftKey: held.shown.draft,
    placeholder: held.reply?.placeholder ?? `${fallback}…`,
    submit: async (typed) => {
      const { held: now } = latest.current
      // One answer at a time: what's typed while one is sent isn't a second, but comes back to the composer, saying so.
      if (board.busy.has(now.key)) throw new Error('Still sending your answer: try again once it’s sent.')
      return await board.answer(now, async () => {
        if (!now.reply) throw new Error(`${now.shown.kind} takes no answer in words: ${fallback.toLowerCase()}.`)
        return now.reply.send(typed)
      })
    },
    keyDown(event, typed) {
      const { held: now, active: at } = latest.current
      const move = keyMove(event, typed, at, now.options ?? [], now.safe)
      if (!move && selected && event.key === 'Escape') { board.select(); return true }
      if (!move) return false
      if ('pick' in move) board.pick(now, move.pick)
      else board.setHighlight(now.key, move.active)
      return true
    },
  })
  const error = board.errors.get(held.key)
  return (
    <div className="answering dock__join">
      <div className="answering__row">
        <button ref={line} type="button" className="answering__line" title="Show it" onClick={() => reveal(line.current, held.id)}>
          <span className="answering__word">Answering:</span>
          <span className="answering__text">{lineOf(held)}</span>
          {holding.length > 1 && <span className="answering__count">{holding.indexOf(held) + 1} of {holding.length}</span>}
        </button>
        {selected && <Button variant="ghost" onClick={() => board.select()}>Cancel</Button>}
      </div>
      {error && <div className="answering__error superego-selectable" role="alert">{error}</div>}
    </div>
  )
}
