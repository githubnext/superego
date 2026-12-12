// The deck: what the core keeps of extensions' cards (`superego.cards` in the window), per project, in the daemon of the
// machine whose thread made each card. A card's face and callbacks are its extension's, drawn in the window; its
// lifecycle is the core's: put off for Later (back when its `version` changes, or at `until`), ended (done, dismissed,
// or answered) and kept in History whole, as it was. Pure here, so the daemon (packages/daemon deck.ts) and the testing
// kit's fake machine keep it the same way.
import { blockErrors, type Block, type Value } from './blocks.ts'

/** The live value of every project's deck, by scope (`deckScope`): `DeckState`. Watch one project's with its scope. */
export const DECK = 'deck'

/** How many ended cards History keeps per project: past it, the oldest are dropped. */
export const DECK_HISTORY_LIMIT = 500

/** What a card is about, for how it looks: the colour it leads with. */
export type CardTone = 'ask' | 'proof' | 'artifact' | 'problem' | 'decision' | 'permission'
export const CARD_TONES = ['ask', 'proof', 'artifact', 'problem', 'decision', 'permission'] as const satisfies readonly CardTone[]

/** How a card ended: the user's Done or Dismiss, or an answer to it (an option picked, words replied). */
export type CardEnd = 'done' | 'dismissed' | 'answered'

/**
 * The answer that ended a card: the option picked (its index and label), or the words; a form's (`CardRecord.form`),
 * its inputs' `values` and the `button` pressed (`label`, its label); and where, when elsewhere.
 */
export type CardAnswer = { option?: number; label?: string; text?: string; values?: Record<string, Value>; button?: string; from?: string }

/**
 * A card as the deck keeps it: its face as it was (data, to draw anywhere), whose it was (`thread`, `extension`) and
 * the deck's `key` for it (`deckKey`).
 */
export type CardRecord = {
  key: string
  version: string
  at: number
  kind: string
  tone?: CardTone
  title: string
  face: Block[]
  options?: { label: string; description?: string }[]
  /** Its face is an agent's form (ask_ui's blocks), its submit button labelled `submit`: checked as an agent's blocks. */
  form?: { submit?: string }
  /** It waited on an answer: only answering it ends it (`deckEndRefused`). */
  waits?: boolean
  thread: string
  extension: string
}

/**
 * Why a card's face can't be kept (as the deck checks it: an extension's blocks, or an agent's form's): none if it can.
 * A face of nothing is a card that's all title.
 */
export const cardErrors = (card: Pick<CardRecord, 'face' | 'form' | 'extension'>): string[] =>
  card.face.length ? blockErrors(card.face, card.form ? { by: 'agent' } : { by: 'extension', extension: card.extension, thread: true }) : []

/**
 * A card's `version` from what it shows (its title, face, options: any JSON): the same for the same, another when any
 * of it changes. A short hash, not a digest to trust.
 */
export function cardVersion(shows: unknown): string {
  let hash = 0x811c9dc5
  for (const char of JSON.stringify(shows) ?? '') hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193)
  return (hash >>> 0).toString(36)
}

/** A card in History: as it was, how and when it ended, and the answer that ended it. */
export type EndedCard = CardRecord & { how: CardEnd; endedAt: number; answer?: CardAnswer }

/**
 * A project's deck as its live value has it: cards put off (`later`: back once their version isn't this one, or at
 * `until`) and ended (`ended`: gone while their version is this one), each by the deck's key.
 */
export type DeckState = {
  later: Record<string, { version: string; until?: number; at: number }>
  ended: Record<string, { version: string; how: CardEnd; at: number }>
}

/** A project's deck as it's stored: its state, and History, oldest first. */
export type ProjectDeck = DeckState & { history: EndedCard[] }

export const emptyDeck = (): ProjectDeck => ({ later: {}, ended: {}, history: [] })

/**
 * The deck a thread's cards are kept in: its project's (by id), else the thread's own (a thread in no project).
 */
export const deckScope = (thread: { id: string; project?: { id?: string } }) => thread.project?.id ?? `thread-${thread.id}`

/** The deck's key for a card: its extension's `key`, made unique among every thread's and extension's. */
export const deckKey = (thread: string, extension: string, key: string) => `${thread}/${extension}/${key}`

/** Put a card off until its version changes, or `until` (ms since the epoch). */
export function deckLater(deck: ProjectDeck, key: string, version: string, until: number | undefined, now: number): ProjectDeck {
  return { ...deck, later: { ...deck.later, [key]: { version, ...(until !== undefined ? { until } : {}), at: now } } }
}

/**
 * End a card: gone from the deck at its version, kept in History (the newest `DECK_HISTORY_LIMIT`), its Later
 * forgotten. The deck's `ended` keeps as many as History does, the oldest dropped.
 */
export function deckEnd(deck: ProjectDeck, card: CardRecord, how: CardEnd, answer: CardAnswer | undefined, now: number): ProjectDeck {
  const { [card.key]: _, ...later } = deck.later
  const ended = Object.entries({ ...deck.ended, [card.key]: { version: card.version, how, at: now } })
    .sort(([, a], [, b]) => b.at - a.at).slice(0, DECK_HISTORY_LIMIT)
  const record: EndedCard = { ...card, how, endedAt: now, ...(answer ? { answer } : {}) }
  return { later, ended: Object.fromEntries(ended), history: [...deck.history, record].slice(-DECK_HISTORY_LIMIT) }
}

/**
 * Why the deck won't end `card` the way `how` says, if it won't: one that waits on an answer ends only answered (the
 * agent waits on it); Done or Dismiss would leave it waiting on nothing. Later puts it off instead.
 */
export function deckEndRefused(card: Pick<CardRecord, 'waits' | 'title'>, how: CardEnd): string | undefined {
  if (!card.waits || how === 'answered') return undefined
  return `“${card.title}” waits on an answer: answer it, or put it off for Later. It can't be ${how === 'done' ? 'marked done' : 'dismissed'}`
}

/**
 * Forget a card's Later at `version`, once its card has moved on (shown at another version) or is gone: the deck as it
 * was if it's put off at another version, or not at all.
 */
export function deckForget(deck: ProjectDeck, key: string, version: string): ProjectDeck {
  if (deck.later[key]?.version !== version) return deck
  const { [key]: _, ...later } = deck.later
  return { ...deck, later }
}

/** Bring an ended (or put off) card back: shown again while its extension shows it. Its History stays. */
export function deckReopen(deck: ProjectDeck, key: string): ProjectDeck {
  if (!(key in deck.ended) && !(key in deck.later)) return deck
  const { [key]: _e, ...ended } = deck.ended
  const { [key]: _l, ...later } = deck.later
  return { ...deck, later, ended }
}

/** Forget what's put off until a time now past (`until` ≤ `now`): back on the deck. The deck as it was if none is. */
export function deckExpire(deck: ProjectDeck, now: number): ProjectDeck {
  const due = Object.entries(deck.later).filter(([, l]) => l.until !== undefined && l.until <= now)
  if (!due.length) return deck
  const later = { ...deck.later }
  for (const [key] of due) delete later[key]
  return { ...deck, later }
}

/** The soonest a card put off until a time comes back, if any is. */
export const deckNextDue = (deck: ProjectDeck): number | undefined =>
  Object.values(deck.later).reduce<number | undefined>((soonest, l) => l.until !== undefined && (soonest === undefined || l.until < soonest) ? l.until : soonest, undefined)

/** History, newest first: those ended before `before` (ms), up to `limit`. */
export const deckHistory = (deck: ProjectDeck, before: number | undefined, limit: number): EndedCard[] =>
  deck.history.filter((c) => before === undefined || c.endedAt < before).reverse().slice(0, limit)

/** A deck's live part: what its value says. */
export const deckState = (deck: ProjectDeck): DeckState => ({ later: deck.later, ended: deck.ended })
