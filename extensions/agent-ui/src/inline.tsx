// What waits on the user, as agent-ui draws it and Claude Agent's approvals do too: in full at the end of the transcript
// (`transcript.end`), where the agent asked, its context scrolling with the rest; and above the composer, one line saying
// what the composer answers (the oldest that waits) and taking you back to it. The line holds the composer: what's
// typed there answers, ⌃1–⌃9 pick an option, and from an empty box ↑/↓ move a highlight through the options (shown on
// the card) that ⏎ picks.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Glyph, keyLabel, useComposer, useComposerClaim, type ComposerClaim } from '@superego/app/ui'
import { keyMove } from './question.ts'
import './inline.css'

type Shape = Parameters<typeof Glyph>[0]['shape']

// ── The highlight: moved from the composer, shown on the card in the transcript ───────────────────────────────────
const highlights = new Map<string, number>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
function setHighlight(key: string, index: number | undefined) {
  if (highlights.get(key) === index) return
  if (index === undefined) highlights.delete(key)
  else highlights.set(key, index)
  for (const listener of listeners) listener()
}
/** The option the composer's ↑/↓ highlight on what waits (`key`: its machine's id and its own), for ⏎ to pick. */
export const useHighlight = (key: string) => useSyncExternalStore(subscribe, () => highlights.get(key))

/** Scroll the card of what waits (`id`) into view, in the thread `from` is in. */
export function revealAsk(from: Element | null, id: string) {
  const card = (from?.closest('.thread') ?? document).querySelector(`[data-ask="${CSS.escape(id)}"]`)
  card?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

/** A Markdown line as plain words, for the line above the composer. */
export const plainLine = (text: string) => (text.trim().split('\n').find((line) => line.trim()) ?? '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').trim()

// ── At the end of the transcript ──────────────────────────────────────────────────────────────────────────────────
/** What waits, drawn in full: "Question" (and "2 of 3" when more wait), then what it asks. */
export function AskCard({ id, shape, word, place, children }: { id: string; shape: Shape; word: string; place?: string | undefined; children: ReactNode }) {
  return (
    <section className="agent-ui-ask" data-ask={id} role="group" aria-label={word}>
      <div className="agent-ui-ask__label"><Glyph shape={shape} />{word}{place && <span className="agent-ui-ask__place">{place}</span>}</div>
      {children}
    </section>
  )
}

export type OptionItem = { label: string; description?: string | undefined }

/**
 * The answers offered, a button each. The one the composer answers shows its keys (⌃1–⌃9) and the highlight; answered,
 * the one picked is marked and none can be pressed.
 */
export function Options({ options, keys = false, active, picked, pick }: {
  options: OptionItem[]; keys?: boolean; active?: number | undefined; picked?: number | undefined; pick?: ((index: number) => void) | undefined
}) {
  const highlighted = useRef<HTMLButtonElement>(null)
  // Moved to from the composer, it's brought into view: the transcript may be scrolled elsewhere.
  useEffect(() => { highlighted.current?.scrollIntoView({ block: 'nearest' }) }, [active])
  const answered = picked !== undefined || !pick
  return (
    <div className={`agent-ui-options ${answered ? 'is-answered' : ''}`}>
      {options.map((option, index) => (
        <button key={`${index}:${option.label}`} ref={index === active ? highlighted : undefined} type="button" disabled={answered}
          className={`agent-ui-option ${index === active ? 'is-active' : ''} ${index === picked ? 'is-picked' : ''}`}
          onClick={() => pick?.(index)}>
          <span className="agent-ui-option__key" aria-hidden>{index === picked ? '✓' : keys && index < 9 ? keyLabel(`ctrl+${index + 1}`) : ''}</span>
          <span className="agent-ui-option__text">
            <span className="agent-ui-option__label">{option.label}</span>
            {option.description && <span className="agent-ui-option__description">{option.description}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}

// ── Above the composer ────────────────────────────────────────────────────────────────────────────────────────────
/** "Answering: <what>", and "1 of 3" when more wait: pressed, the transcript scrolls to it. */
export function AnsweringLine({ id, text, count, error }: { id: string; text: string; count: number; error?: string | undefined }) {
  const line = useRef<HTMLButtonElement>(null)
  return (
    <div className="agent-ui-answering dock__join">
      <button ref={line} type="button" className="agent-ui-answering__line" title="Show it" onClick={() => revealAsk(line.current, id)}>
        <span className="agent-ui-answering__word">Answering:</span>
        <span className="agent-ui-answering__text">{text}</span>
        {count > 1 && <span className="agent-ui-answering__count">1 of {count}</span>}
      </button>
      {error && <div className="agent-ui-answering__error" role="alert">{error}</div>}
    </div>
  )
}

/**
 * Take the composer for what waits (`key`), with `count` options: what's typed goes to `submit`, ⌃1–⌃9 and ↑/↓ ⏎
 * to `pick` (the highlight shown on its card, `useHighlight(key)`). `arrows`: where ↑ lands and how far ↑/↓ go
 * (`keyMove`'s `first` and `reach`).
 */
export function useAnswerKeys(key: string, count: number, claim: Omit<ComposerClaim, 'keyDown'>, pick: (index: number) => void, arrows: { first?: number; reach?: number } = {}) {
  const [active, setActive] = useState<number>()
  // Typing a free answer drops it: ⏎ then sends what's typed.
  const highlighted = useComposer().text.trim() ? undefined : active
  useEffect(() => { setHighlight(key, highlighted) }, [key, highlighted])
  useEffect(() => () => setHighlight(key, undefined), [key])
  useComposerClaim({
    ...claim,
    keyDown(event, typed) {
      const move = keyMove(event, typed, highlighted, count, arrows)
      if (!move) return false
      if ('pick' in move) pick(move.pick)
      else setActive(move.active)
      return true
    },
  })
}
