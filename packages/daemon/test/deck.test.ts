// The deck (deck.ts): cards put off and ended per project, kept across a restart, History bounded and newest first, a
// card put off until a time back then; and the actions and the `deck` value a window uses.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DECK, DECK_HISTORY_LIMIT, defineApp, PROTOCOL_VERSION, type CardRecord, type DeckState, type EndedCard } from '@superegotools/protocol'
import { connectSocket, listen, openDaemon } from '../src/index.ts'
import { Deck } from '../src/deck.ts'
import { until } from './until.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-deck-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const card = (key: string, version = '1', more: Partial<CardRecord> = {}): CardRecord => ({
  key, version, at: 1, kind: 'Question', tone: 'ask', title: `${key}?`, face: [{ type: 'markdown', text: `About **${key}**` }], thread: 't1', extension: 'quiz', ...more,
})

it('keeps what is put off and ended per project, across a restart, and History newest first', async () => {
  let now = 1000
  let deck = await Deck.open(dir, () => now)
  deck.later('p1', 'a', '1', undefined)
  now = 2000
  deck.end('p1', card('b'), 'answered', { option: 1, label: 'green' })
  now = 3000
  deck.end('p1', card('c'), 'dismissed', undefined)
  deck.end('p2', card('z'), 'done', undefined)
  expect(deck.state()).toEqual({
    p1: { later: { a: { version: '1', at: 1000 } }, ended: { b: { version: '1', how: 'answered', at: 2000 }, c: { version: '1', how: 'dismissed', at: 3000 } } },
    p2: { later: {}, ended: { z: { version: '1', how: 'done', at: 3000 } } },
  })
  await deck.close()

  deck = await Deck.open(dir, () => now)
  expect(deck.history('p1', undefined, 10).map((c) => [c.key, c.how])).toEqual([['c', 'dismissed'], ['b', 'answered']])
  // Whole, as it was, with the answer.
  expect(deck.history('p1', undefined, 10)[1]).toEqual({ ...card('b'), how: 'answered', endedAt: 2000, answer: { option: 1, label: 'green' } })
  expect(deck.history('p1', 3000, 10).map((c) => c.key)).toEqual(['b'])
  expect(deck.state().p1).toMatchObject({ later: { a: { version: '1' } } })

  // Back: no longer ended, its History kept.
  deck.reopen('p1', 'c')
  expect(Object.keys((deck.state().p1 as DeckState).ended)).toEqual(['b'])
  expect(deck.history('p1', undefined, 10)).toHaveLength(2)
  await deck.close()
})

it(`keeps the last ${DECK_HISTORY_LIMIT} ended per project, dropping the oldest`, async () => {
  let now = 0
  const deck = await Deck.open(dir, () => ++now)
  for (let i = 0; i < DECK_HISTORY_LIMIT + 5; i++) deck.end('p', card(`k${i}`), 'done', undefined)
  const history = deck.history('p', undefined, 1000)
  expect(history).toHaveLength(DECK_HISTORY_LIMIT)
  expect(history[0]!.key).toBe(`k${DECK_HISTORY_LIMIT + 4}`)
  expect(history.at(-1)!.key).toBe('k5')
  expect(Object.keys((deck.state().p as DeckState).ended)).toHaveLength(DECK_HISTORY_LIMIT)
  await deck.close()
  const saved = JSON.parse(await readFile(join(dir, 'deck', 'p.json'), 'utf8')) as { history: EndedCard[] }
  expect(saved.history).toHaveLength(DECK_HISTORY_LIMIT)
})

it('brings a card put off until a time back then', async () => {
  const deck = await Deck.open(dir)
  deck.later('p', 'soon', '1', Date.now() + 40)
  deck.later('p', 'never', '1', undefined)
  expect(Object.keys((deck.state().p as DeckState).later).sort()).toEqual(['never', 'soon'])
  await until(() => Object.keys((deck.state().p as DeckState).later).length === 1)
  expect(Object.keys((deck.state().p as DeckState).later)).toEqual(['never'])
  await deck.close()
})

it('serves the deck as actions and a live value, by project', async () => {
  process.env.SUPEREGO_MODEL = 'faux'
  const daemon = await openDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), dataDir: dir, defaultCwd: dir, extensions: [] })
  const server = await listen(daemon, join(dir, 'superego.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'superego.sock'))
  try {
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    const values: unknown[] = []
    const watch = await peer.call<{ sub: string; value: DeckState | null }>('value.watch', { key: DECK, scope: 'p' })
    peer.on('value.changed', (params: { sub: string; value: unknown }) => { if (params.sub === watch.sub) values.push(params.value) })
    expect(watch.value).toBeNull()
    const run = (id: string, params: unknown) => peer.call('action.run', { id, params })
    await run('deck.later', { project: 'p', key: 'a', version: '2' })
    await run('deck.end', { project: 'p', key: 'b', how: 'answered', card: card('b'), answer: { text: 'yes' } })
    await until(() => values.length === 2)
    expect(values.at(-1)).toMatchObject({ later: { a: { version: '2' } }, ended: { b: { version: '1', how: 'answered' } } })
    expect(await peer.call<EndedCard[]>('action.run', { id: 'deck.history', params: { project: 'p' } })).toMatchObject([{ key: 'b', how: 'answered', answer: { text: 'yes' }, face: card('b').face }])
    // A face that isn't blocks isn't kept.
    await expect(run('deck.end', { project: 'p', key: 'x', how: 'done', card: card('x', '1', { face: [{ type: 'nope' }] as never }) })).rejects.toThrow(/isn't blocks/)
    await expect(run('deck.end', { project: 'p', key: 'y', how: 'done', card: card('x') })).rejects.toThrow(/not y/)
    // One that waits ends only answered: Done or Dismiss would leave it waiting on nothing.
    for (const how of ['done', 'dismissed']) {
      await expect(run('deck.end', { project: 'p', key: 'w', how, card: card('w', '1', { waits: true }) })).rejects.toThrow(/waits on an answer: answer it, or put it off for Later/)
    }
    // A Later forgotten at its version only.
    await run('deck.forget', { project: 'p', key: 'a', version: '1' })
    await run('deck.forget', { project: 'p', key: 'a', version: '2' })
    await until(() => !(values.at(-1) as DeckState).later.a)
    // A face of nothing: a card that's all title. A permission's tone.
    await run('deck.end', { project: 'p', key: 'e', how: 'answered', card: card('e', '1', { face: [], tone: 'permission' }), answer: { option: 0, label: 'Allow' } })
    // An agent's form, checked as an agent's (its buttons answer it, no action of their own), its answer with what was in it.
    const form = [{ type: 'text', id: 'name', label: 'Name' }, { type: 'buttons', buttons: [{ id: 'go', label: 'Go' }] }] as CardRecord['face']
    await expect(run('deck.end', { project: 'p', key: 'f', how: 'done', card: card('f', '1', { face: form }) })).rejects.toThrow(/isn't blocks/)
    await run('deck.end', { project: 'p', key: 'f', how: 'answered', card: card('f', '1', { face: form, form: { submit: 'Send' } }), answer: { values: { name: 'Ada' }, button: 'go', label: 'Go' } })
    expect((await peer.call<EndedCard[]>('action.run', { id: 'deck.history', params: { project: 'p', limit: 2 } }))).toMatchObject([
      { key: 'f', form: { submit: 'Send' }, answer: { values: { name: 'Ada' }, button: 'go', label: 'Go' } },
      { key: 'e', face: [], tone: 'permission' },
    ])
  } finally {
    socket.destroy()
    server.close()
    await daemon.close()
  }
})
