// @vitest-environment happy-dom
// A pane comes back where it was left, on another window (pane-resume.tsx), with two windows on one thread: the desk's
// place, written as the user's scrolling settles, is where the phone (a new page) lands; said in the pane when it
// moved. A live window never takes another's: not its place (written meanwhile), nor its focus (the thread's
// `pane`, moved by the phone). A place made while the machine was away goes when it's back, over the version known, and
// gives way to a newer one. The agent's scrolling isn't the user's. What the window shows is told as it settles
// (window-lease.ts), not as it scrolls. And an editor's line found again by its text (lineAgain).
import { createElement as h, useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Json, PaneCheckpoint, ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testDaemon, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension, usePaneResume } from '../src/renderer/sdk-ui.ts'
import { resetPaneResume } from '../src/renderer/pane-resume.tsx'
import { localFocus, noteLocalFocus, resetLocalFocus } from '../src/renderer/pane-focus.ts'
import { resetWindowView } from '../src/renderer/window-lease.ts'
import { lineAgain } from '../src/renderer/file-editor.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
/** A new page: what the last one kept in memory is gone (what it kept in its storage isn't). */
const newPage = () => { resetPaneResume(); resetLocalFocus(); resetWindowView() }
beforeEach(() => { localStorage.clear(); newPage() })
afterEach(async () => { await ui?.unmount(); ui = undefined })

/** Where a board was gone back to, by each mount, and what it says to say there. */
let restored: Json[] = []
let outcome: { ok: true } | { moved: string } = { ok: true }

/** A board pane: its card on screen is where it is; scrolled by the user (a wheel, then a scroll) or by itself. */
function Board() {
  const box = useRef<HTMLDivElement>(null)
  const [card, setCard] = useState('c1')
  const shown = useRef(card)
  shown.current = card
  const resume = usePaneResume<{ card: string }>({
    version: 1, ready: true, scroller: () => box.current,
    capture: () => ({ card: shown.current }),
    restore: (at) => { restored.push(at); setCard(at.card); shown.current = at.card; return outcome },
  })
  return h('div', { className: 'board' }, resume.note,
    h('div', { ref: box, className: 'board__scroll', 'data-card': card, tabIndex: 0, onKeyDown: (e: { key: string }) => { if (e.key.startsWith('c')) setCard(e.key) } }, card))
}
const board = defineUiExtension({ name: 'board', setup: (s) => { s.pane('board', { title: 'Board', component: Board }) } })

/** The machine's side, shared by both windows: its checkpoints, kept as the daemon keeps them (pane-resume.ts). */
function machineWith(panes = [{ id: 'b1', kind: 'board' }, { id: 'b2', kind: 'board' }], pane?: string) {
  const kept: Record<string, PaneCheckpoint & { seqs: Record<string, number> }> = {}
  let threads: ThreadInfo[] = [testThread({ id: 't1', title: 'One', cwd: '/w', panes, ...(pane ? { pane } : {}) })]
  let away = false
  const m = fakeMachine({
    features: ['pane-resume', 'client-view'],
    threads,
    methods: {
      'pane.focus': ({ pane }: { pane?: string }) => { threads = [{ ...threads[0]!, ...(pane ? { pane } : {}) }]; m.setThreads(threads); return null },
      'pane.resume': () => Object.fromEntries(Object.entries(kept).map(([id, { anchor, version, at }]) => [id, { anchor, version, at }])),
      'pane.checkpoint': ({ pane, anchor, view, seq, base }: { pane: string; anchor: Json; view: string; seq: number; base?: number }) => {
        if (away) throw new Error('disconnected')
        const was = kept[pane]
        if (was && (was.seqs[view] ?? -1) >= seq) return { taken: false, why: 'older' }
        if (base !== undefined && was && was.version !== base) return { taken: false, why: 'newer', current: { anchor: was.anchor, version: was.version, at: was.at } }
        kept[pane] = { anchor, version: (was?.version ?? 0) + 1, at: Date.now(), seqs: { ...was?.seqs, [view]: seq } }
        return { taken: true, version: kept[pane]!.version }
      },
      'client.view': () => null,
      'thread.watch': () => new Promise(() => {}),
    },
  })
  return { m, kept, away: (on: boolean) => { away = on }, setThread: (next: Partial<ThreadInfo>) => { threads = [{ ...threads[0]!, ...next }]; m.setThreads(threads) } }
}

/** The user scrolls the board to `card`: their input, then the scroll. */
function userScrolls(pane: string, card: string) {
  const el = $(`[data-column="${pane}"] .board__scroll`)!
  el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
  el.dataset.card = card
  el.dispatchEvent(new KeyboardEvent('keydown', { key: card, bubbles: true }))
  el.dispatchEvent(new Event('scroll'))
}
const checkpoints = (w: TestWindow) => w.calls.filter((c) => c.method === 'pane.checkpoint').map((c) => c.params)

it('lands the phone where the desk left it, said when it moved; a live desk takes neither the phone’s place nor its focus', async () => {
  const { m, kept, setThread } = machineWith(undefined, 'b1')
  // The desk: the board at its top, the user scrolls to c7; kept once it settles.
  ui = await mountUi({ window: true, extensions: [board], machines: [m], select: { thread: 't1' } })
  await ui.until(() => Boolean($('[data-column="b1"] .board__scroll')), 'the board')
  expect(restored).toEqual([])
  userScrolls('b1', 'c7')
  await ui.until(() => kept.b1?.version === 1, 'the desk’s place kept', 4_000)
  expect(kept.b1!.anchor).toEqual({ v: 1, card: 'c7' })

  // The phone, a page of its own on the same thread: lands at c7.
  const desk = ui
  ui = undefined
  await desk.unmount()
  newPage()
  ui = await mountUi({ window: true, extensions: [board], machines: [m], select: { thread: 't1' } })
  await ui.until(() => restored.length > 0, 'the phone’s board gone back')
  // The other board had no place kept: as it opens.
  expect(restored).toEqual([{ card: 'c7' }])
  expect($('[data-column="b1"] .board__scroll')!.dataset.card).toBe('c7')
  // It moves on, and focuses the other board (a swipe): the thread's focus moves.
  userScrolls('b1', 'c9')
  await ui.until(() => kept.b1?.version === 2, 'the phone’s place kept', 4_000)
  await ui.registry.router.dispatch('pane.focus', { thread: 't1', pane: 'b2' }, { machine: 'local' })
  const phone = ui
  ui = undefined
  await phone.unmount()

  // The desk again, a new page: the phone's place and its focus (where the user last was).
  newPage()
  restored = []
  outcome = { moved: 'The board changed since: back at its column.' }
  ui = await mountUi({ window: true, extensions: [board], machines: [m], select: { thread: 't1' } })
  await ui.until(() => restored.some((r) => JSON.stringify(r) === JSON.stringify({ card: 'c9' })), 'the desk back at c9')
  await ui.until(() => $('[data-column="b1"] .pane-moved')?.textContent?.includes('The board changed since') === true, 'said it moved')
  await ui.until(() => $('.panes__tab.is-active') === $('[data-column="b2"] .panes__tab'), 'the desk on the board the phone focused')
  outcome = { ok: true }

  // Live now: another device writes, and moves the thread's focus; the desk stays as it is.
  restored = []
  kept.b1 = { anchor: { v: 1, card: 'c2' }, version: 9, at: 0, seqs: {} }
  setThread({ pane: 'b1' })
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(restored).toEqual([])
  expect($('[data-column="b1"] .board__scroll')!.dataset.card).toBe('c9')
  expect($('.panes__tab.is-active')).toBe($('[data-column="b2"] .panes__tab'))
  // Another thread and back (this window's own place, not the machine's): where this window had it.
  await ui.select({ thread: 't1' })
  expect($('[data-column="b1"] .board__scroll')!.dataset.card).toBe('c9')
}, 20_000)

it("keeps a place made while the machine was away, and gives it up to one written since; the window's own scrolling isn't kept", async () => {
  const { m, kept, away } = machineWith([{ id: 'b1', kind: 'board' }])
  ui = await mountUi({ window: true, extensions: [board], machines: [m], select: { thread: 't1' } })
  await ui.until(() => Boolean($('[data-column="b1"] .board__scroll')), 'the board')
  // Scrolled by itself (an agent's reveal, content loading): not the user's, not kept.
  const el = $('[data-column="b1"] .board__scroll')!
  el.dataset.card = 'c3'
  el.dispatchEvent(new Event('scroll'))
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  expect(checkpoints(ui)).toEqual([])
  // The machine away as the user scrolls: kept in the window, over the version it knew (none).
  away(true)
  userScrolls('b1', 'c5')
  await ui.until(() => checkpoints(ui!).length === 1, 'tried', 4_000)
  expect(kept.b1).toBeUndefined()
  expect(JSON.parse(localStorage.getItem('superego.pane.resume.pending') ?? '{}')).toEqual({ 'local/t1/b1': { anchor: { v: 1, card: 'c5' } } })
  // Meanwhile another device wrote; the window, reloaded and back, lands there and drops its own.
  away(false)
  kept.b1 = { anchor: { v: 1, card: 'c8' }, version: 1, at: 0, seqs: { phone: 1 } }
  const before = ui
  ui = undefined
  await before.unmount()
  newPage()
  restored = []
  ui = await mountUi({ window: true, extensions: [board], machines: [m], select: { thread: 't1' } })
  await ui.until(() => restored.length > 0, 'gone back')
  expect(restored).toEqual([{ card: 'c8' }])
  expect(kept.b1.anchor).toEqual({ v: 1, card: 'c8' })
  expect(JSON.parse(localStorage.getItem('superego.pane.resume.pending') ?? '{}')).toEqual({})
}, 20_000)

it('tells the machine what it shows as that settles, not as the user scrolls', async () => {
  const { m } = machineWith()
  ui = await mountUi({ window: true, extensions: [board], machines: [m], select: { thread: 't1' } })
  await ui.until(() => ui!.calls.some((c) => c.method === 'client.view' && c.params.thread === 't1'), 'told')
  const views = () => ui!.calls.filter((c) => c.method === 'client.view')
  expect(views().at(-1)!.params).toMatchObject({ thread: 't1', drawn: ['b1', 'b2'] })
  const told = views().length
  for (let i = 0; i < 5; i++) userScrolls('b1', `c${i}`)
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(views().length).toBe(told)
})

it('brings a thread pane back to the message it was left at, and says when that message is gone', async () => {
  const daemon = await testDaemon({ model: 'echo' })
  try {
    const shown = await daemon.thread('first words', { title: 'Shown' })
    await daemon.dispatch('thread.send', { thread: shown.id, text: 'second words' })
    const beside = await daemon.thread(undefined, { title: 'Beside' })
    const pane = await daemon.dispatch<{ id: string }>('pane.open', { thread: beside.id, kind: 'thread', params: { thread: shown.id } })
    // Its messages, as the transcript marks them: the user's by their entry's id.
    const history = await daemon.call<{ entries: { id: number; model?: { role?: string }[] }[] }>('thread.history', { thread: shown.id, before: 1e9, limit: 50 })
    const ids = history.entries.filter((e) => e.model?.[0]?.role === 'user').map((e) => e.id).sort((a, b) => a - b)
    // Left at its first message, on another device.
    await daemon.call('pane.checkpoint', { thread: beside.id, pane: pane.id, anchor: { v: 1, item: String(ids[0]) }, view: 'phone', seq: 1 })
    ui = await mountUi({ window: true, machines: [daemon], select: { thread: beside.id } })
    const P = `[data-column="${pane.id}"]`
    await ui.until(() => Boolean($(`${P} [data-item="${ids[0]}"]`)), 'its first message drawn')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect($(`${P} .pane-moved`)).toBeNull()
    await ui.unmount()
    ui = undefined
    // Left at a message no longer in it (cleared, say): said, at its end.
    await daemon.call('pane.checkpoint', { thread: beside.id, pane: pane.id, anchor: { v: 1, item: '99999' }, view: 'phone', seq: 2 })
    ui = await mountUi({ window: true, machines: [daemon], select: { thread: beside.id } })
    await ui.until(() => $(`${P} .pane-moved`)?.textContent?.includes("The message you left it at isn't in this thread any more") === true, 'said it’s gone')
  } finally {
    await ui?.unmount()
    ui = undefined
    await daemon.close()
  }
}, 20_000)

it("keeps a window's focus its own: seeded from the thread's once, moved only here or on purpose, left of a pane that closes", () => {
  const panes = (...ids: string[]) => ids.map((id) => ({ id, kind: 'board' }))
  // First shown: where the user last was, on any device.
  expect(localFocus('m', { id: 't', pane: 'b2', panes: panes('b1', 'b2', 'b3') })).toBe('b2')
  // Another device moves the thread's: not this window's.
  expect(localFocus('m', { id: 't', pane: 'b3', panes: panes('b1', 'b2', 'b3') })).toBe('b2')
  noteLocalFocus({ machine: 'm', thread: 't' }, 'b3')
  expect(localFocus('m', { id: 't', pane: 'b1', panes: panes('b1', 'b2', 'b3') })).toBe('b3')
  // Its pane closed: the one before it, then the thread.
  expect(localFocus('m', { id: 't', panes: panes('b1', 'b2') })).toBe('b2')
  expect(localFocus('m', { id: 't', panes: panes('b1') })).toBe('b1')
  expect(localFocus('m', { id: 't', panes: [] })).toBeUndefined()
  // Brought forward on purpose (a command's `pane.focus`, not a window's own): followed.
  expect(localFocus('m', { id: 't', pane: 'b1', paneAsked: 1, panes: panes('b1') })).toBe('b1')
})

it('finds an editor’s line again by its text, the file changed', () => {
  const file = ['a', 'b', 'export function wheel() {', 'c'].join('\n')
  expect(lineAgain(file, { line: 3, text: 'export function wheel() {' })).toEqual({ line: 3, outcome: { ok: true } })
  expect(lineAgain(`x\ny\n${file}`, { line: 3, text: 'export function wheel() {' })).toEqual({ line: 5, outcome: { moved: expect.stringContaining('back at line 5 (it was 3)') } })
  expect(lineAgain('a\nb\n', { line: 40, text: 'gone' })).toEqual({ line: 2, outcome: { gone: expect.stringContaining("line 40's text is gone") } })
  expect(lineAgain('a\nb\n', { line: 2 })).toEqual({ line: 2, outcome: { ok: true } })
})
