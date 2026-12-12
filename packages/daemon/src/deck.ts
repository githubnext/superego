// The deck (protocol's deck.ts): what this machine keeps of the cards its threads' extensions show, per project (or per
// thread, for one in no project: `deckScope`). Each project's in `<dataDir>/deck/<scope>.json`, read as the daemon
// opens, written whole as it changes; its live part (what's put off, what's ended) is the `deck` value, by scope; History
// is read with `deck.history`. A card put off until a time comes back then, on a timer.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  arr, bool, DECK, DECK_HISTORY_LIMIT, deckEnd, deckEndRefused, deckExpire, deckForget, deckHistory, deckLater, deckNextDue, deckReopen, deckState, emptyDeck, int, lit, num, obj, opt, RpcError, str, union, unknown,
  CARD_TONES, cardErrors, type CardRecord, type EndedCard, type Json, type ProjectDeck,
} from '@superegotools/protocol'
import { defineAction } from './extension.ts'
import type { Host } from './host.ts'
import { writeQueue } from './write-atomic.ts'

/** Where a scope's deck is kept: its name made safe as a file's (a repo file's project id is anyone's). */
const fileOf = (dir: string, scope: string) => join(dir, `${encodeURIComponent(scope)}.json`)

/** A deck as read from its file: what isn't one is left out, said. */
function readDeck(text: string, file: string): ProjectDeck | undefined {
  try {
    const data = JSON.parse(text) as Partial<ProjectDeck>
    const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, never> : {}
    return { later: record(data.later), ended: record(data.ended), history: Array.isArray(data.history) ? data.history : [] }
  } catch (error) {
    console.error(`Deck: ${file} isn't a deck, left out:`, error)
    return undefined
  }
}

export class Deck {
  #decks = new Map<string, ProjectDeck>()
  #writes = new Map<string, (text: string) => Promise<void>>()
  #pending = new Set<Promise<void>>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #listeners = new Set<() => void>()
  #closed = false
  readonly dir: string
  private now: () => number

  private constructor(dir: string, now: () => number) {
    this.dir = dir
    this.now = now
  }

  /** This machine's decks, read from `<dataDir>/deck/`. */
  static async open(dataDir: string, now = Date.now): Promise<Deck> {
    const deck = new Deck(join(dataDir, 'deck'), now)
    const names = await readdir(deck.dir).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const file = join(deck.dir, name)
      const read = readDeck(await readFile(file, 'utf8'), file)
      if (read) deck.#decks.set(decodeURIComponent(name.slice(0, -'.json'.length)), read)
    }
    deck.#expire()
    return deck
  }

  /** Every scope's live part, by scope: the `deck` value. */
  state(): Record<string, Json> {
    return Object.fromEntries([...this.#decks].map(([scope, deck]) => [scope, deckState(deck) as unknown as Json]))
  }

  onChange(listener: () => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }

  get(scope: string): ProjectDeck { return this.#decks.get(scope) ?? emptyDeck() }

  later(scope: string, key: string, version: string, until: number | undefined) {
    this.#set(scope, deckLater(this.get(scope), key, version, until, this.now()))
  }

  end(scope: string, card: CardRecord, how: EndedCard['how'], answer: EndedCard['answer']) {
    this.#set(scope, deckEnd(this.get(scope), card, how, answer, this.now()))
  }

  /** Forget a card's Later at `version`: its card moved on, or is gone. */
  forget(scope: string, key: string, version: string) {
    const deck = this.get(scope)
    const next = deckForget(deck, key, version)
    if (next !== deck) this.#set(scope, next)
  }

  reopen(scope: string, key: string) {
    const deck = this.get(scope)
    const next = deckReopen(deck, key)
    if (next !== deck) this.#set(scope, next)
  }

  history(scope: string, before: number | undefined, limit: number) { return deckHistory(this.get(scope), before, limit) }

  /** Every write done: nothing of the deck is written once this resolves. */
  async close() {
    this.#closed = true
    clearTimeout(this.#timer)
    await Promise.allSettled([...this.#pending])
  }

  #set(scope: string, deck: ProjectDeck) {
    this.#decks.set(scope, deck)
    this.#save(scope, deck)
    this.#schedule()
    for (const listener of this.#listeners) listener()
  }

  #save(scope: string, deck: ProjectDeck) {
    let write = this.#writes.get(scope)
    if (!write) this.#writes.set(scope, write = writeQueue(fileOf(this.dir, scope)))
    const saving = write(`${JSON.stringify(deck)}\n`).catch((error: unknown) => console.error(`Deck: saving ${scope}'s failed:`, error))
    this.#pending.add(saving)
    void saving.finally(() => this.#pending.delete(saving))
  }

  /** Those put off until a time now past, back; the timer set for the next. */
  #expire() {
    const now = this.now()
    for (const [scope, deck] of this.#decks) {
      const next = deckExpire(deck, now)
      if (next !== deck) this.#set(scope, next)
    }
    this.#schedule()
  }

  #schedule() {
    clearTimeout(this.#timer)
    if (this.#closed) return
    const due = [...this.#decks.values()].map(deckNextDue).filter((at): at is number => at !== undefined)
    if (!due.length) return
    // Capped: a timer longer than ~24 days fires at once.
    const wait = Math.min(Math.max(0, Math.min(...due) - this.now()), 2 ** 31 - 1)
    this.#timer = setTimeout(() => this.#expire(), wait)
    this.#timer.unref?.()
  }
}

const KEYED = { project: str({ minLength: 1 }), key: str({ minLength: 1 }) }
const CARD = obj({
  key: str({ minLength: 1 }), version: str(), at: num(), kind: str(), tone: opt(union(CARD_TONES.map((t) => lit(t)))), title: str(),
  face: arr(unknown()), options: opt(arr(obj({ label: str(), description: opt(str()) }))), form: opt(obj({ submit: opt(str()) })), waits: opt(bool()), thread: str(), extension: str(),
}, { open: true })
const ANSWER = obj({
  option: opt(int({ minimum: 0 })), label: opt(str()), text: opt(str()), values: opt(obj({}, { open: true })), button: opt(str()), from: opt(str()),
})

/** The `deck.*` actions and the `deck` value, for the daemon's life (until what's returned). */
export function registerDeck(host: Host, deck: Deck): () => Promise<void> {
  const { router } = host
  const setDeck = host.values.core(DECK, deck.state())
  const off = deck.onChange(() => setDeck(deck.state()))
  router.register(defineAction({
    id: 'deck.later', title: 'Put a card off', expose: ['ui', 'cli'],
    description: "Put a card of a project's deck (`project`: its deck's scope; `key`: the deck's key for the card) off for later: back once its extension shows another `version` of it than this, or at `until` (ms since the epoch).",
    params: obj({ ...KEYED, version: str(), until: opt(num()) }),
    run: ({ project, key, version, until }) => { deck.later(project, key, version, until); return null },
  }))
  router.register(defineAction({
    id: 'deck.end', title: 'End a card', expose: ['ui', 'cli'],
    description: "End a card of a project's deck: `how` it ended (`done`, `dismissed`, or `answered`, with the `answer`), and the `card` as it was (its face whole), kept in History. It's gone from the deck while its extension shows it at that version. One that `waits` ends only answered: Done or Dismiss is refused (put it off for Later instead).",
    params: obj({ ...KEYED, how: union([lit('done'), lit('dismissed'), lit('answered')]), card: CARD, answer: opt(ANSWER) }),
    run: ({ project, key, how, card, answer }) => {
      if (card.key !== key) throw new RpcError('invalid', `The card is ${card.key}, not ${key}`)
      const errors = cardErrors(card as CardRecord)
      if (errors.length) throw new RpcError('invalid', `The card's face isn't blocks: ${errors.join('; ')}`)
      const refused = deckEndRefused(card, how)
      if (refused) throw new RpcError('invalid', refused)
      deck.end(project, card as CardRecord, how, answer)
      return null
    },
  }))
  router.register(defineAction({
    id: 'deck.forget', title: "Forget a card's Later", expose: ['ui', 'cli'],
    description: "Forget that a card of a project's deck is put off at `version`, once its card has moved on from it (shown at another version) or is gone. Nothing if it's put off at another version, or not at all.",
    params: obj({ ...KEYED, version: str() }),
    run: ({ project, key, version }) => { deck.forget(project, key, version); return null },
  }))
  router.register(defineAction({
    id: 'deck.reopen', title: 'Bring a card back', expose: ['ui', 'cli'],
    description: "Bring a card ended or put off back onto a project's deck, shown again while its extension shows it. Its History stays.",
    params: obj(KEYED),
    run: ({ project, key }) => { deck.reopen(project, key); return null },
  }))
  router.register(defineAction({
    id: 'deck.history', title: "A project's ended cards", expose: ['ui', 'cli'],
    description: `A project's ended cards, newest first: each as it was (its face whole), how and when it ended, and the answer. \`before\`: those ended before then (ms), to page back; \`limit\`: how many (50 unless given). The last ${DECK_HISTORY_LIMIT} are kept.`,
    params: obj({ project: str({ minLength: 1 }), before: opt(num()), limit: opt(int({ minimum: 1, maximum: 500 })) }),
    run: ({ project, before, limit }): EndedCard[] => deck.history(project, before, limit ?? 50),
  }))
  return async () => { off(); await deck.close() }
}
