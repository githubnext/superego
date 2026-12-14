// @vitest-environment happy-dom
// Cards, a project page's section (on-deck.tsx), and the sidebar's group (sidebar.tsx), with Project pages on: the project's cards, waiting ones first then the newest,
// one drawn whole and the rest a line each that opens it in place, ‹ › along them; filtered by kind, Later (brought
// back) and History (ended cards as they were, reopened). Only Done, Dismiss, an answer or an action that ends ends one:
// a reply to one that doesn't wait, and opening its thread, leave it be.
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { FEATURES, type Project } from '@superegotools/protocol'
import { defineUiExtension, useProjectCards, useValue, type Card } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import projectPages from '../src/ui.tsx'
import { plural } from '../src/on-deck.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const deck = () => $('.on-deck')
const whole = () => $('.on-deck .deck-card')
const rows = () => $$('.on-deck .deck-row').map((r) => r.dataset.card)
const filters = () => $$('.on-deck__filter').map((f) => f.textContent)
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

type Spec = { key: string; at: number; kind: string; tone?: Card['tone']; waits?: boolean; version?: string; options?: boolean; reply?: boolean; ship?: boolean }
const said: string[] = []
const quiz = defineUiExtension({
  name: 'quiz',
  setup(superego) {
    superego.cards(({ machine, thread }) => (useValue<Spec[]>(machine, 'quiz.cards', { scope: thread.id }) ?? []).map((c): Card => ({
      key: c.key, version: c.version ?? '1', at: c.at, kind: c.kind, ...(c.tone ? { tone: c.tone } : {}), title: `${c.key}?`,
      face: [{ type: 'markdown', text: `About **${c.key}**.` }],
      ...(c.waits ? { waits: true } : {}),
      ...(c.options ? { options: [{ label: 'Yes' }, { label: 'No' }], pick: async (index) => { said.push(`${c.key}: pick ${index}`) } } : {}),
      ...(c.reply ? { reply: { placeholder: `Tell ${c.key}…`, send: async (text) => { said.push(`${c.key}: ${text}`) } } } : {}),
      ...(c.ship ? { actions: [{ id: 'ship', label: 'Ship it', primary: true, ends: true, run: async () => { said.push(`${c.key}: ship`) } }] } : {}),
    })))
  },
})

const now = Date.now()
const site: Project = { id: 'site', name: 'Site', settings: {}, conversations: {}, createdAt: 1, updatedAt: 5, paths: ['/dev/site'] }
const inside = (id: string, title: string) => testThread({ id, title, cwd: '/dev/site', project: { root: '/dev/site', name: 'site', id: 'site' }, profile: null })
const machine = (cards: Record<string, Spec[]>) => fakeMachine({
  extensions: ['project-pages'], threads: [inside('a', 'Lane A'), inside('b', 'Lane B')], features: [...FEATURES],
  values: { projects: [site] as never, 'quiz.cards': cards as never },
  methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
})
const open = async (m: ReturnType<typeof fakeMachine>) => {
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, quiz] })
  await ui.select({ project: 'site' })
  await ui.until(() => $('.project-page')?.dataset.project === 'site', 'the page')
}

it('draws nothing with no open, postponed or ended cards', async () => {
  await open(machine({}))
  await ui!.until(() => Boolean($('.project-page__sections')), 'the sections')
  await new Promise((r) => setTimeout(r, 50))
  expect(deck()).toBeNull()
})

it('lists waiting cards first then the newest, one whole and the rest as lines, ‹ › and a line opening it in place, filtered by kind', async () => {
  const m = machine({
    a: [{ key: 'proof', at: now - 60_000, kind: 'Proof', tone: 'proof', ship: true }, { key: 'q1', at: now - 600_000, kind: 'Question', waits: true, options: true, reply: true }],
    b: [{ key: 'stalled', at: now - 30_000, kind: 'Stalled', tone: 'problem', reply: true }, { key: 'q2', at: now - 120_000, kind: 'Question', waits: true, options: true }],
  })
  await open(m)
  await ui!.until(() => rows().length === 3, 'four cards')
  // Waiting first (the newest of them first), then the newest.
  expect(whole()!.dataset.card).toBe('b/quiz/q2')
  expect(rows()).toEqual(['a/quiz/q1', 'b/quiz/stalled', 'a/quiz/proof'])
  expect($('.on-deck__place')!.textContent).toBe('1 of 4')
  expect(filters()).toEqual(['Open4', 'Questions2', 'Stalled1', 'Proofs1', 'History'])
  // The card: its kind, the thread it's from, its title and face, its options.
  expect(whole()!.querySelector('.deck-kind')!.textContent).toBe('Question')
  expect(whole()!.querySelector('.deck-card__thread')!.textContent).toBe('Lane B')
  expect(whole()!.querySelector('.deck-card__title')!.textContent).toBe('q2?')
  expect(whole()!.querySelector('.deck-card__face')!.textContent).toContain('About q2.')
  expect([...whole()!.querySelectorAll('.ask-option__label')].map((o) => o.textContent)).toEqual(['Yes', 'No'])

  button('Next')!.click()
  await ui!.until(() => whole()!.dataset.card === 'a/quiz/q1', 'the next')
  expect($('.on-deck__place')!.textContent).toBe('2 of 4')
  button('Previous')!.click()
  await ui!.until(() => whole()!.dataset.card === 'b/quiz/q2', 'back to the first')
  button('Previous')!.click()
  await ui!.until(() => whole()!.dataset.card === 'a/quiz/proof', 'around to the last')
  $('.deck-row[data-card="b/quiz/stalled"]')!.click()
  await ui!.until(() => whole()!.dataset.card === 'b/quiz/stalled', 'opened in place')
  expect($('.on-deck__place')!.textContent).toBe('3 of 4')

  button('Questions2')!.click()
  await ui!.until(() => whole()!.dataset.card === 'b/quiz/q2' && rows().length === 1, 'questions only')
  expect(rows()).toEqual(['a/quiz/q1'])
  button('Open4')!.click()
  await ui!.until(() => rows().length === 3, 'all again')
  expect(m.deck('site').history).toEqual([])
})

it('ends a card only by an answer, an action that ends, Done or Dismiss; a reply to one that doesn’t wait or opening its thread leave it be', async () => {
  said.length = 0
  const m = machine({
    a: [{ key: 'q', at: now - 1000, kind: 'Question', waits: true, options: true, reply: true }, { key: 'proof', at: now - 2000, kind: 'Proof', tone: 'proof', ship: true }],
    b: [{ key: 'stalled', at: now - 3000, kind: 'Stalled', tone: 'problem', reply: true }, { key: 'art', at: now - 4000, kind: 'Artifact', tone: 'artifact' }],
  })
  await open(m)
  await ui!.until(() => rows().length === 3, 'the cards')

  // A reply to one that doesn't wait: said, not ended.
  $('.deck-row[data-card="b/quiz/stalled"]')!.click()
  await ui!.until(() => whole()?.dataset.card === 'b/quiz/stalled', 'stalled')
  await ui!.type('.deck-card .deck-reply input', 'keep going')
  await ui!.key('enter')
  await ui!.until(() => said.includes('stalled: keep going'), 'replied')
  expect(m.deck('site').history).toEqual([])
  expect(whole()!.dataset.card).toBe('b/quiz/stalled')
  expect(($('.deck-card .deck-reply input') as HTMLInputElement).value).toBe('')

  // An option picked: answered, from the page.
  $('.deck-row[data-card="a/quiz/q"]')!.click()
  await ui!.until(() => whole()?.dataset.card === 'a/quiz/q', 'the question')
  ;[...whole()!.querySelectorAll<HTMLButtonElement>('.ask-option')][1]!.click()
  await ui!.until(() => m.deck('site').history.length === 1, 'answered')
  expect(m.deck('site').history[0]).toMatchObject({ key: 'a/quiz/q', how: 'answered', answer: { option: 1, label: 'No', from: 'on its project page' } })
  await ui!.until(() => !$('[data-card="a/quiz/q"]'), 'gone')

  // An action that ends: done.
  $('.deck-row[data-card="a/quiz/proof"]')?.click()
  await ui!.until(() => whole()?.dataset.card === 'a/quiz/proof', 'the proof')
  button('Ship it', whole()!)!.click()
  await ui!.until(() => m.deck('site').history.length === 2, 'shipped')
  expect(m.deck('site').history[1]).toMatchObject({ key: 'a/quiz/proof', how: 'done' })
  expect(said).toContain('proof: ship')

  // Done, on one that neither waits nor has an action that ends.
  await ui!.until(() => Boolean($('[data-card="b/quiz/art"]')), 'the artifact')
  $('.deck-row[data-card="b/quiz/art"]')?.click()
  await ui!.until(() => whole()?.dataset.card === 'b/quiz/art', 'the artifact whole')
  button('Done', whole()!)!.click()
  await ui!.until(() => m.deck('site').history.length === 3, 'done')
  expect(m.deck('site').history[2]).toMatchObject({ key: 'b/quiz/art', how: 'done' })

  // Its thread opened: the card's still there.
  await ui!.until(() => whole()?.dataset.card === 'b/quiz/stalled', 'the last one')
  whole()!.querySelector<HTMLButtonElement>('.deck-card__thread')!.click()
  await ui!.until(() => !$('.project-page'), 'its thread')
  expect(m.deck('site').history).toHaveLength(3)
  await ui!.select({ project: 'site' })
  await ui!.until(() => whole()?.dataset.card === 'b/quiz/stalled', 'still open')
  button('Dismiss', whole()!)!.click()
  await ui!.until(() => m.deck('site').history.length === 4, 'dismissed')
  expect(m.deck('site').history[3]).toMatchObject({ key: 'b/quiz/stalled', how: 'dismissed' })
  // Nothing open, but History: the section stays, saying so.
  await ui!.until(() => $('.on-deck__none')?.textContent === 'Nothing open.', 'nothing open')
})

it('puts one off for Later and brings it back; History lists ended ones as they were, each to reopen', async () => {
  const m = machine({ a: [{ key: 'q', at: now - 1000, kind: 'Question', waits: true, options: true }, { key: 'proof', at: now - 2000, kind: 'Proof', tone: 'proof' }] })
  await open(m)
  await ui!.until(() => rows().length === 1, 'two cards')

  button('Later', whole()!)!.click()
  await ui!.until(() => filters().includes('Later1'), 'put off')
  expect(m.deck('site').later['a/quiz/q']).toMatchObject({ version: '1' })
  expect(whole()!.dataset.card).toBe('a/quiz/proof')
  expect(filters()).toEqual(['Open1', 'Later1', 'History'])
  button('Later1')!.click()
  await ui!.until(() => whole()?.dataset.card === 'a/quiz/q', 'the one put off')
  button('Bring back', whole()!)!.click()
  await ui!.until(() => !filters().some((f) => f.startsWith('Later')), 'back')
  expect(filters()[0]).toBe('Open2')

  // Picked, then in History: its face, the option it got, how it ended.
  await ui!.until(() => whole()?.dataset.card === 'a/quiz/q' && !whole()!.querySelector<HTMLButtonElement>('.ask-option')!.disabled, 'the question again')
  ;[...whole()!.querySelectorAll<HTMLButtonElement>('.ask-option')][0]!.click()
  await ui!.until(() => m.deck('site').history.length === 1, 'answered')
  button('History')!.click()
  await ui!.until(() => whole()?.classList.contains('is-ended') === true, 'History')
  expect(whole()!.dataset.card).toBe('a/quiz/q')
  expect(whole()!.querySelector('.deck-card__face')!.textContent).toContain('About q.')
  expect(whole()!.querySelector('.ask-option.is-picked .ask-option__label')!.textContent).toBe('Yes')
  expect(whole()!.querySelector('.deck-card__ended')!.textContent).toBe('Answered: Yes on its project page')
  expect(whole()!.querySelector<HTMLButtonElement>('.ask-option')!.disabled).toBe(true)

  // Reopened: on the deck again, shown.
  button('Reopen', whole()!)!.click()
  await ui!.until(() => !whole()!.classList.contains('is-ended') && whole()!.dataset.card === 'a/quiz/q', 'reopened')
  expect(filters()[0]).toBe('Open2')
  expect(m.deck('site').history).toHaveLength(1)
})

it("answers an agent's form there (`form`), and shows it locked on its answer in History", async () => {
  const sent: unknown[] = []
  const asker = defineUiExtension({
    name: 'asker',
    setup(superego) {
      superego.cards(({ thread }) => thread.id !== 'a' ? [] : [{
        key: 'f', version: '1', at: now - 1000, kind: 'Question', tone: 'ask', waits: true, title: 'Pick a layout',
        face: [{ type: 'choice', id: 'layout', options: [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list' }] }, { type: 'text', id: 'name' }],
        form: { submit: 'Use it', send: async (reply) => { sent.push(reply) } },
      }])
    },
  })
  const m = machine({})
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, asker] })
  await ui.select({ project: 'site' })
  await ui.until(() => whole()?.dataset.card === 'a/asker/f', 'the form')
  // Drawn as the agent's form: its buttons need no action of their own.
  expect(whole()!.querySelector('.blocks-error')).toBeNull()
  button('List', whole()!)!.click()
  await ui.settle()
  button('Use it', whole()!)!.click()
  await ui.until(() => m.deck('site').history.length === 1, 'answered')
  expect(sent).toEqual([{ values: { layout: 'list', name: '' }, button: 'submit' }])
  expect(m.deck('site').history[0]).toMatchObject({ form: { submit: 'Use it' }, answer: { values: { layout: 'list' }, button: 'submit', label: 'Use it', from: 'on its project page' } })
  button('History')!.click()
  await ui.until(() => whole()?.classList.contains('is-ended') === true, 'History')
  expect(whole()!.querySelector('.blocks-error')).toBeNull()
  expect(whole()!.querySelector('.blocks.is-locked')).not.toBeNull()
  expect(whole()!.querySelector('.deck-card__ended')!.textContent).toBe('Answered: Use it on its project page')
})

it('words a kind’s filter as a plural', () => {
  expect(['Question', 'Proof', 'Stalled', 'Discovery', 'Day', 'Status'].map(plural)).toEqual(['Questions', 'Proofs', 'Stalled', 'Discoveries', 'Days', 'Status'])
})

it("groups the projects with cards waiting on you above the sidebar's projects, how many each, each opening its page", async () => {
  const elsewhere: Project = { id: 'blog', name: 'Blog', settings: {}, conversations: {}, createdAt: 1, updatedAt: 5, paths: ['/dev/blog'] }
  const blog = (id: string) => testThread({ id, title: id, cwd: '/dev/blog', project: { root: '/dev/blog', name: 'blog', id: 'blog' }, profile: null })
  const m = fakeMachine({
    extensions: ['project-pages'], threads: [inside('a', 'Lane A'), inside('b', 'Lane B'), blog('c'), testThread({ id: 'loose', title: 'Loose', profile: null })], features: [...FEATURES],
    values: { projects: [site, elsewhere] as never, 'quiz.cards': {
      a: [{ key: 'q1', at: 1, kind: 'Question', waits: true, options: true }, { key: 'proof', at: 2, kind: 'Proof' }],
      c: [{ key: 'q2', at: 3, kind: 'Question', waits: true }, { key: 'q3', at: 4, kind: 'Question', waits: true }],
      loose: [{ key: 'q4', at: 5, kind: 'Question', waits: true }],
    } as never },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, quiz] })
  const group = () => $$('.psb-deck .psb-deck-row').map((r) => `${r.dataset.deck} ${r.querySelector('.psb-deck-row__count')?.textContent}`)
  await ui.until(() => group().length === 2, 'the group')
  // The most waiting first; the proof doesn't wait, the loose thread's card is Home's.
  expect($('.psb-deck')?.getAttribute('aria-label')).toBe('Cards')
  expect($('.psb-deck__name')?.textContent).toBe('Cards')
  expect(group()).toEqual(['blog 2', 'site 1'])
  expect($('.psb-deck__total')?.textContent).toBe('3')
  // Above the projects.
  const deckAt = [...document.querySelectorAll('.psb__body > *')].findIndex((el) => el.classList.contains('psb-deck'))
  const listAt = [...document.querySelectorAll('.psb__body > *')].findIndex((el) => el.classList.contains('psb-list'))
  expect(deckAt).toBeGreaterThanOrEqual(0)
  expect(deckAt).toBeLessThan(listAt)

  $('.psb-deck-row[data-deck="site"]')!.click()
  await ui.until(() => $('.project-page')?.dataset.project === 'site', "site's page")
  await ui.until(() => Boolean(whole()), 'its cards')
  expect(deck()?.getAttribute('aria-label')).toBe('Cards')
  expect($('.on-deck__head > span')?.textContent).toBe('Cards')
  expect($('.psb-deck-row[data-deck="site"]')!.classList.contains('is-selected') || $('.psb-deck-row[data-deck="site"]')!.getAttribute('aria-selected') === 'true').toBe(true)
  // Answered (it waits: no Dismiss): gone from the group.
  expect(whole()!.querySelector('.deck-card__dismiss')).toBeNull()
  whole()!.querySelector<HTMLButtonElement>('.ask-option')!.click()
  await ui.until(() => group().length === 1, 'site gone')
  expect(group()).toEqual(['blog 2'])
  m.setValue('quiz.cards', [] as never, 'c')
  await ui.until(() => !$('.psb-deck'), 'none waiting: no group')
})

it("never shows a card its machine's deck ended, even before the deck is heard", async () => {
  const m = fakeMachine({
    extensions: ['project-pages'], threads: [inside('a', 'Lane A')], features: [...FEATURES],
    values: {
      projects: [site] as never, 'quiz.cards': { a: [{ key: 'gone', at: 1, kind: 'Proof' }, { key: 'here', at: 2, kind: 'Proof' }] } as never,
      deck: { site: { later: {}, ended: { 'a/quiz/gone': { version: '1', how: 'done', at: 1 } } } } as never,
    },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  // The deck heard last, a while after the cards.
  const answer = m.call.bind(m)
  m.call = async (method: string, params?: any) => {
    if (method === 'value.watch' && params?.key === 'deck') await new Promise((r) => setTimeout(r, 30))
    return answer(method, params)
  }
  const seen = new Set<string>()
  const watching = new MutationObserver(() => { for (const el of $$('[data-card]')) seen.add(el.dataset.card!) })
  watching.observe(document.body, { subtree: true, childList: true, attributes: true })
  await open(m)
  await ui!.until(() => Boolean($('[data-card="a/quiz/here"]')), 'the one not ended')
  await new Promise((r) => setTimeout(r, 50))
  await ui!.settle()
  watching.disconnect()
  expect([...seen]).toEqual(['a/quiz/here'])
})

it('offers a card that waits no Done or Dismiss, and the deck refuses ending one so; an action that ends it answers it', async () => {
  said.length = 0
  const m = machine({ a: [{ key: 'q', at: now - 1000, kind: 'Question', waits: true, options: true, ship: true }] })
  await open(m)
  await ui!.until(() => whole()?.dataset.card === 'a/quiz/q', 'the question')
  expect(button('Dismiss', whole()!)).toBeUndefined()
  expect(button('Done', whole()!)).toBeUndefined()
  expect(button('Later', whole()!)).toBeDefined()
  const card = { key: 'a/quiz/q', version: '1', at: 1, kind: 'Question', title: 'q?', face: [], thread: 'a', extension: 'quiz', waits: true }
  for (const how of ['dismissed', 'done']) {
    await expect(m.call('deck.end', { project: 'site', key: card.key, how, card })).rejects.toThrow(/waits on an answer: answer it, or put it off for Later/)
  }
  expect(m.deck('site').history).toEqual([])
  // Its action that ends it: answered, not done.
  button('Ship it', whole()!)!.click()
  await ui!.until(() => m.deck('site').history.length === 1, 'shipped')
  expect(m.deck('site').history[0]).toMatchObject({ key: 'a/quiz/q', how: 'answered', waits: true, answer: { label: 'Ship it' } })
})

it("offers no Later, Done or Dismiss where the card's machine keeps no deck, and says so if they're called", async () => {
  const failures: string[] = []
  const pressing = defineUiExtension({
    name: 'presser',
    setup(superego) {
      superego.slot('project.section', ({ project }) => {
        const [card] = useProjectCards(project.id).open
        if (!card) return null
        const press = (what: string, fn: () => Promise<void>) => () => void fn().catch((error: Error) => { failures.push(`${what}: ${error.message}`) })
        return createElement('div', { className: 'presser' },
          createElement('button', { onClick: press('later', () => card.putOff()) }, 'P-later'),
          createElement('button', { onClick: press('done', () => card.done()) }, 'P-done'),
          createElement('button', { onClick: press('dismiss', () => card.dismiss()) }, 'P-dismiss'))
      })
    },
  })
  const m = fakeMachine({
    extensions: ['project-pages'], threads: [inside('a', 'Lane A')], features: FEATURES.filter((f) => f !== 'deck'),
    values: { projects: [site] as never, 'quiz.cards': { a: [{ key: 'proof', at: now - 1000, kind: 'Proof', tone: 'proof' }] } as never },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, quiz, pressing] })
  await ui.select({ project: 'site' })
  await ui.until(() => whole()?.dataset.card === 'a/quiz/proof', 'the card')
  expect(button('Later', whole()!)).toBeUndefined()
  expect(button('Dismiss', whole()!)).toBeUndefined()
  expect(button('Done', whole()!)).toBeUndefined()
  for (const label of ['P-later', 'P-done', 'P-dismiss']) button(label)!.click()
  await ui.until(() => failures.length === 3, 'each refused')
  const name = m.entry.label
  expect(failures.sort()).toEqual([`dismiss: Update ${name} to keep cards`, `done: Update ${name} to keep cards`, `later: Update ${name} to keep cards`])
})

it("forgets a card's Later once its version moves on, or once it's gone", async () => {
  const m = machine({ a: [{ key: 'proof', at: now - 1000, kind: 'Proof' }, { key: 'art', at: now - 2000, kind: 'Artifact' }] })
  await open(m)
  await ui!.until(() => rows().length === 1, 'two cards')
  button('Later', whole()!)!.click()
  await ui!.until(() => Boolean(m.deck('site').later['a/quiz/proof']), 'proof put off')
  await ui!.until(() => whole()?.dataset.card === 'a/quiz/art', 'the artifact')
  button('Later', whole()!)!.click()
  await ui!.until(() => Boolean(m.deck('site').later['a/quiz/art']), 'art put off')
  // The proof at a new version: back, its Later forgotten.
  m.setValue('quiz.cards', [{ key: 'proof', at: now - 1000, kind: 'Proof', version: '2' }, { key: 'art', at: now - 2000, kind: 'Artifact' }] as never, 'a')
  await ui!.until(() => !m.deck('site').later['a/quiz/proof'], "proof's Later forgotten")
  expect(m.deck('site').later['a/quiz/art']).toMatchObject({ version: '1' })
  // The artifact gone: its Later forgotten.
  m.setValue('quiz.cards', [{ key: 'proof', at: now - 1000, kind: 'Proof', version: '2' }] as never, 'a')
  await ui!.until(() => !m.deck('site').later['a/quiz/art'], "art's Later forgotten")
})
