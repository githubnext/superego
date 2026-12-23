// @vitest-environment happy-dom
// superego/testing's conformance fixtures for a pane kind's owner contract (testing/panes.ts), run against a third
// party's kind: one that does what it declares passes; one that doesn't (a read it never declared, no note of what the
// agent did, a note the user's click doesn't take away, a rev it ignores, the keyboard taken, an answer slower than a
// machine waits, args that don't fit done) is told each, saying why. An old kind (API
// before 5.93, or one in words alone), a pane no window draws (nothing answers) and the user's keyboard in the pane
// (the agent's act refused as busy, before the owner's handler).
import { createElement as h, useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { obj, str, type ExtensionAbout } from '../src/index.ts'
import { defineUiExtension, PaneMoved, refuse, usePaneActs, type PaneProps } from '../src/ui.ts'
import { askPane, checkPaneKind, fakeMachine, mountUi, paneKindProblems, testThread, type TestWindow } from '../src/testing.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const CARDS = ['c1', 'c2', 'c3']
const VERSION = 'v1'

/** A third party's board: its cards, one shown by the agent's reveal (or the user's), as the docs' example does. */
const about = {
  name: 'board', version: '1.0.0', api: '^5.93',
  panes: {
    board: {
      about: '{ id }: a board of cards', shares: ['id'], key: ['id'], read: 'its cards, the one shown, and its rev',
      acts: { reveal: { about: '{ card }: show a card, marked', params: obj({ card: str() }) } },
    },
  },
} satisfies ExtensionAbout

function Board({ pane, careless }: PaneProps & { careless?: boolean }) {
  const [shown, setShown] = useState<string>()
  usePaneActs({
    read: () => ({ ok: true, text: `Board ${pane.id}: ${CARDS.length} cards, ${shown ?? 'none'} shown`, rev: VERSION }),
    reveal: ({ card }, { rev, by }) => {
      if (!careless && rev && rev !== VERSION) return refuse('stale', 'The board changed since you read it.')
      if (!CARDS.includes(String(card))) return refuse('invalid', `No card ${card}.`)
      setShown(by === 'agent' && !careless ? String(card) : undefined)
      return { ok: true, text: `Showing card ${card}.` }
    },
  })
  return h('div', { className: 'board', onPointerDown: () => setShown(undefined) },
    shown && h(PaneMoved, { onDone: () => setShown(undefined), children: `Shown by the agent: card ${shown}` }),
    h('ul', null, CARDS.map((c) => h('li', { key: c }, c))))
}

const extension = (careless = false) => defineUiExtension({
  ...about, name: careless ? 'careless' : 'board',
  setup(superego) { superego.pane('board', { title: 'Board', component: (props: PaneProps) => h(Board, { ...props, careless }) }) },
})

const thread = testThread({ id: 't1', title: 'Planning', panes: [{ id: 'b1', kind: 'board', params: { id: 'roadmap' } }] })

it("passes a third party's kind that does what it declares", async () => {
  ui = await mountUi({ extensions: [extension()], machines: [fakeMachine({ threads: [thread] })] })
  await ui.render({ thread: 't1', pane: { kind: 'board', params: { id: 'roadmap' } } })
  expect(await checkPaneKind(ui, { about, kind: 'board', thread: 't1', pane: 'pane-1', args: { reveal: { card: 'c2' } } })).toEqual([])
  expect(await askPane(ui, { thread: 't1', pane: 'pane-1', act: 'reveal', args: { card: 'c9' } })).toEqual({ ok: false, refused: 'invalid', message: 'No card c9.' })
})

it('tells one that does less than it declares (or more), each saying why', async () => {
  ui = await mountUi({ extensions: [extension(true)], machines: [fakeMachine({ threads: [thread] })] })
  await ui.render({ thread: 't1', pane: { kind: 'board', params: { id: 'roadmap' } } })
  const unread = { ...about, panes: { board: { ...about.panes.board, read: undefined } } }
  expect(await checkPaneKind(ui, { about: unread, kind: 'board', thread: 't1', pane: 'pane-1', args: { reveal: { card: 'c2' } } })).toEqual([
    'Pane pane-1 (board) answers a read its kind doesn\'t declare (no read): the agent is refused before it\'s asked, so it\'s never used.',
    "Pane pane-1 (board) said nothing in the pane of the agent's reveal: show what it did with <PaneMoved> until the user takes it over.",
  ])
  const problems = await checkPaneKind(ui, { about, kind: 'board', thread: 't1', pane: 'pane-1', args: { reveal: { card: 'c2' } } })
  expect(problems).toEqual([
    "Pane pane-1 (board) said nothing in the pane of the agent's reveal: show what it did with <PaneMoved> until the user takes it over.",
    'Pane pane-1 (board) did reveal for a rev it doesn\'t show (its read gave v1): refuse it as stale ("Showing card c2.").',
  ])
})

/** How long the check below gives an act (what a machine gives, PANE_ACT_DONE, is 30 s). */
const ANSWER_IN = 300

/** A board that takes the keyboard, answers late the first time, and does whatever it's given. */
function Sloppy({ pane }: PaneProps) {
  const [shown, setShown] = useState<string>()
  const late = useState({ first: true })[0]
  usePaneActs({
    read: () => ({ ok: true, text: `Board ${pane.id}`, rev: VERSION }),
    reveal: async ({ card }, { rev }) => {
      if (rev && rev !== VERSION) return refuse('stale', 'The board changed since you read it.')
      if (late.first) { late.first = false; await new Promise((done) => setTimeout(done, ANSWER_IN + 100)) }
      document.querySelector<HTMLElement>('.sloppy button')?.focus()
      setShown(String(card))
      return { ok: true, text: `Showing card ${card}.` }
    },
  })
  return h('div', { className: 'sloppy', onPointerDown: () => setShown(undefined) },
    shown && h(PaneMoved, { onDone: () => setShown(undefined), children: `Shown by the agent: card ${shown}` }),
    h('button', null, 'Add a card'))
}

it("tells one that takes the keyboard, answers later than a machine waits, or does args that don't fit", async () => {
  const loose = { ...about, name: 'sloppy', panes: { board: { ...about.panes.board, acts: { reveal: { about: '{ card }', params: obj({}, { open: true }) } } } } } satisfies ExtensionAbout
  const sloppy = defineUiExtension({ ...loose, setup(superego) { superego.pane('board', { title: 'Board', component: Sloppy }) } })
  ui = await mountUi({ extensions: [sloppy], machines: [fakeMachine({ threads: [thread] })] })
  await ui.render({ thread: 't1', pane: { kind: 'board', params: { id: 'roadmap' } } })
  const problems = await checkPaneKind(ui, { about: loose, kind: 'board', thread: 't1', pane: 'pane-1', args: { reveal: { card: 'c2' } }, answerIn: ANSWER_IN })
  expect(problems).toEqual([
    expect.stringMatching(new RegExp(`^Pane pane-1 \\(board\\) took \\d+ ms to answer reveal: a machine waits ${ANSWER_IN} ms for a window that took an act`)),
    'Pane pane-1 (board) moved the keyboard on the agent\'s reveal (from nothing to <button>): an act moves what the pane shows, never the focus.',
    'Pane pane-1 (board) did reveal for args that don\'t fit ({"card":12345}): its params took them, and so did its handler. Give the act a schema that says each arg\'s type (params), and refuse what it can\'t do.',
  ])
})

it('tells an old kind (before API 5.93, or in words alone) what it lacks, and checks example args against the schema', () => {
  expect(paneKindProblems({ ...about, api: '^5.92' })).toEqual(['Extension board gives pane kind board a key, read or acts, which need extension API ^5.93: ask for it in its api'])
  expect(paneKindProblems({ name: 'old', api: '^5.80', panes: { notes: 'the notes. Params: { id }' } })).toEqual([
    "Pane kind notes is described in words alone: the agent can't read it or act in it, and isn't told why. Describe it as { about, read, acts } (API ^5.93), or say what does instead (instead, API ^5.94).",
  ])
  expect(paneKindProblems({ name: 'mute', api: '^5.92', panes: { log: { about: 'a log', shares: ['id'] } } })).toEqual([
    'Pane kind log says neither what pane_read and pane_act do in it (read, acts) nor what does instead, or why nothing does (instead).',
  ])
  // Private: told nothing, so its read is never asked; saying what reads it instead is enough.
  expect(paneKindProblems({ name: 'shell', api: '^5.94', panes: { shell: { about: 'a shell', private: true, read: 'its output' } } })[0]).toMatch(/is private, so its read and acts are never asked/)
  expect(paneKindProblems({ name: 'shell', api: '^5.94', panes: { shell: { about: 'a shell', private: true, instead: 'shell_read reads one you opened' } } })).toEqual([])
  expect(paneKindProblems({ name: 'loose', api: '^5.93', panes: { loose: { about: 'x', acts: { poke: { about: 'poke it' }, read: { about: 'read it' } } } } })).toEqual([
    'Pane kind loose\'s act poke has no schema for its args (params): the daemon can\'t check them (obj({}) for none).',
    'Pane kind loose\'s act "read" is reading: say it as read, not as an act.',
  ])
  expect(paneKindProblems(about, 'board', { reveal: { card: 3 } })[0]).toMatch(/^The example args of board's reveal don't fit its params: board reveal: /)
  expect(paneKindProblems(about, 'nope')).toEqual(["Extension board doesn't describe a pane kind nope: it describes board."])
})

it('gets no answer where no pane of that id is drawn, and refuses the agent while the user works in the pane', async () => {
  ui = await mountUi({ window: true, extensions: [extension()], machines: [fakeMachine({ threads: [thread], methods: { 'pane.focus': () => null, 'thread.watch': () => new Promise(() => {}) } })], select: { thread: 't1' } })
  await ui.until(() => Boolean(document.querySelector('[data-column="b1"] .board')), 'the board in its column')
  // Not drawn here (another thread's, or closed): nothing answers, for the machine to ask the next window.
  expect(await askPane(ui, { thread: 't1', pane: 'gone', act: 'read' })).toBeUndefined()
  expect(await askPane(ui, { thread: 't2', pane: 'b1', act: 'read' })).toBeUndefined()
  // Drawn in a column of the window: the whole check, its note found there.
  expect(await checkPaneKind(ui, { about, kind: 'board', thread: 't1', pane: 'b1', args: { reveal: { card: 'c1' } } })).toEqual([])
  // The user's keyboard in it: the agent's act refused, the user's own (the command line's) done; a read still answered.
  const field = document.createElement('input')
  document.querySelector('[data-column="b1"] .board')!.append(field)
  field.focus()
  expect(await askPane(ui, { thread: 't1', pane: 'b1', act: 'reveal', args: { card: 'c1' } })).toMatchObject({ ok: false, refused: 'busy' })
  expect(await askPane(ui, { thread: 't1', pane: 'b1', act: 'reveal', args: { card: 'c1' }, by: 'user' })).toMatchObject({ ok: true })
  expect(await askPane(ui, { thread: 't1', pane: 'b1', act: 'read' })).toMatchObject({ ok: true })
})
