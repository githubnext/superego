// @vitest-environment happy-dom
// A pane's header short of room (overflow.tsx, pane-header.tsx): narrowed, its buttons shrink to their icons, then go
// to its ··· in their order, then its tabs, then its @ and maximize; its close and title stay. The ··· lists what's gone
// in the header's order and runs it; widened, everything's back. Laid out by a stand-in for the browser's flex layout
// (happy-dom lays nothing out): each thing as wide as its words and glyphs, the title squeezed before anything spills.
import { act, createElement as h, useState } from 'react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { ArrowClockwiseIcon, ArrowSquareOutIcon, GitMergeIcon } from '@superegotools/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension, PaneAction, PaneHeader, PaneItem, PaneNote, PaneTabs, usePaneMention, type PaneProps } from '../src/renderer/sdk-ui.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

// ── A stand-in layout: the tab `width` wide, no gaps. ──
let width = 1000
const words = (el: Element) => (el.textContent ?? '').length * 7
/** What it'd take, shown: its words, 14 a glyph, 16 a button's padding; shrunk, without its words that go. */
const natural = (el: Element): number => {
  if (el.matches('.panes__label, .panes__label-text')) return words(el)
  if (el.hasAttribute('data-keep')) return 0
  const parts = el.matches('[data-compact]:not([data-out])') ? [...el.querySelectorAll('.overflow-part')].reduce((sum, part) => sum + words(part), 0) : 0
  const buttons = el.matches('button, [role="group"]') ? 1 : el.querySelectorAll(':scope > button, :scope > [role="group"]').length
  return words(el) - parts + el.querySelectorAll('svg').length * 14 + buttons * 16
}
const boxesOf = (el: Element): Element[] => [...el.children].flatMap((c) => c.matches('.panes__tools, .profile-scope') ? boxesOf(c) : [c])
/** The tab laid out: each box's width, and how far it spills. */
const layout = (tab: Element) => {
  const boxes = boxesOf(tab)
  const label = tab.querySelector('.panes__label')!
  const shown = boxes.filter((b) => !b.matches('[data-out]'))
  const fixed = shown.filter((b) => b !== label && !b.hasAttribute('data-keep')).reduce((sum, b) => sum + natural(b), 0)
  const fills = shown.filter((b) => b !== label && b.hasAttribute('data-keep'))
  const title = Math.max(0, Math.min(natural(label), width - fixed))
  const left = Math.max(0, width - fixed - title)
  const widths = new Map<Element, number>(boxes.map((b) => [b, natural(b)]))
  widths.set(label, title)
  for (const fill of fills) widths.set(fill, left / fills.length)
  return { widths, spill: Math.max(0, fixed - width) }
}
const tabOf = (el: Element) => el.closest('.panes__tab')

/** The getter an element's `name` has, wherever along its prototypes it is. */
const getter = (name: string) => {
  for (let proto: object | null = HTMLElement.prototype; proto; proto = Object.getPrototypeOf(proto)) {
    const get = Object.getOwnPropertyDescriptor(proto, name)?.get
    if (get) return get
  }
  return () => 0
}

let observers: ((entries: unknown[]) => void)[] = []
beforeEach(() => {
  width = 1000
  observers = []
  vi.stubGlobal('ResizeObserver', class { constructor(callback: (entries: unknown[]) => void) { observers.push(callback) } observe() {} unobserve() {} disconnect() {} })
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const tab = tabOf(this)
    if (!tab) return rect.call(this)
    const at = this.matches('.panes__label-text') ? this.parentElement! : this
    const w = this === tab ? width : this.matches('.overflow-part') ? words(this) : layout(tab).widths.get(at) ?? natural(this)
    return { x: 0, y: 0, left: 0, top: 0, right: w, bottom: 20, width: w, height: 20, toJSON: () => ({}) } as DOMRect
  })
  const scroll = getter('scrollWidth')
  const client = getter('clientWidth')
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.panes__tab')) return width + layout(this).spill
    if (this.matches('.panes__label-text')) return natural(this)
    return scroll.call(this)
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.panes__tab')) return width
    if (this.matches('.panes__label-text')) return Math.floor(layout(tabOf(this)!).widths.get(this.parentElement!)!)
    return client.call(this)
  })
})

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const done: string[] = []
/** A pull request's pane, its header as the GitHub pane's. */
function PrPane(_: PaneProps) {
  usePaneMention({ kind: 'pr', id: 'acme/app#7' })
  return h(PaneHeader, null,
    h(PaneTabs, { label: 'Show', options: [{ value: 'overview', label: 'Overview' }, { value: 'files', label: 'Files' }], value: 'overview', onChange: (tab: string) => done.push(tab), priority: 60 }),
    h(PaneNote, null, 'acme/app'),
    h(PaneAction, { label: 'Ask to merge', icon: GitMergeIcon, priority: 40, onClick: () => done.push('merge') }),
    h(PaneAction, { label: 'Refresh', icon: ArrowClockwiseIcon, priority: 30, shrink: 10, onClick: () => done.push('refresh') }),
    h(PaneAction, { label: 'Open on GitHub', icon: ArrowSquareOutIcon, priority: 20, shrink: 10, onClick: () => done.push('open') }))
}
const prs = defineUiExtension({ name: 'prs', setup: (superego) => { superego.pane('pr', { title: 'PR', component: PrPane }) } })

const machine = () => fakeMachine({ threads: [testThread({ id: 't', title: 't', cwd: '/work', panes: [{ id: 'p1', kind: 'pr', params: {} }] })], methods: { 'pane.focus': () => ({}) } })

/** The tab `to` wide, measured again as a resize would. */
async function resize(to: number) {
  width = to
  for (const observer of observers) observer([])
  await ui!.settle()
}
const tab = () => $('[data-column="p1"] .panes__tab')!
/** What's shown in the header, by name, shrunk ones marked. */
const shown = () => [...tab().querySelectorAll<HTMLElement>('.pane-action, .pane-item, .panes__maximize')].filter((el) => !el.hasAttribute('data-out'))
  .map((el) => `${el.getAttribute('aria-label') ?? el.querySelector('[aria-label]')?.getAttribute('aria-label') ?? el.textContent}${el.hasAttribute('data-compact') ? ' (icon)' : ''}`)
const more = () => tab().querySelector<HTMLElement>('.panes__more')!
async function openMore() {
  await ui!.window!.click('[data-column="p1"] .panes__more button')
  await ui!.until(() => $$('.overflow-menu .superego-menu__item, .overflow-menu [role="menuitemradio"]').length > 0, 'the ···')
  // Each row's words: not its check or its keys.
  return $$('.overflow-menu [role^="menuitem"]').map(rowText)
}
const rowText = (row: HTMLElement) => (row.querySelector('.overflow-row__label') ?? row.querySelector('.superego-menu__text') ?? row).textContent
/** Choose the ···'s row that says `text` (not the item itself, hidden in the header), and let the menu close. */
async function choose(text: string) {
  const row = $$('.overflow-menu [role^="menuitem"]').find((r) => rowText(r) === text)
  if (!row) throw new Error(`No row ${text} in the ···`)
  row.setAttribute('data-chosen', '')
  await ui!.window!.click('.overflow-menu [data-chosen]')
  await ui!.until(() => !$('.overflow-menu'), 'the ··· closed')
}

it('gives a pane’s header way in order to its ···, which runs what’s gone; widened, all’s back', async () => {
  ui = await mountUi({ window: true, extensions: [prs], select: { thread: 't' },
    machines: [machine()] })
  await ui.until(() => Boolean(tab()?.querySelector('.pane-action')), 'the header')
  await resize(1000)
  const all = ['Show', 'Ask to merge', 'Refresh', 'Open on GitHub', 'Add PR to message', 'Maximize PR']
  expect(shown()).toEqual(all)
  expect(more().hasAttribute('data-out')).toBe(true)

  // A little short: Refresh and Open on GitHub to their icons, nothing gone.
  await resize(500)
  expect(shown()).toEqual(['Show', 'Ask to merge', 'Refresh (icon)', 'Open on GitHub (icon)', 'Add PR to message', 'Maximize PR'])
  expect(more().hasAttribute('data-out')).toBe(true)
  // Shorter: they go, Open on GitHub first; the ··· has them in the header's order, and runs them.
  await resize(360)
  expect(shown()).toEqual(['Show', 'Ask to merge', 'Add PR to message', 'Maximize PR'])
  expect(more().hasAttribute('data-out')).toBe(false)
  expect(await openMore()).toEqual(['Refresh', 'Open on GitHub'])
  await choose('Refresh')
  await ui.until(() => done.includes('refresh'), 'Refresh run from the ···')

  // Then Ask to merge (the icons back in its room, then going again in turn); then the tabs, their choices radio rows in the ···, and what's gone before them that fits again
  // comes back (Refresh and Open on GitHub, as icons, in the room the tabs left).
  await resize(340)
  expect(shown()).toEqual(['Show', 'Refresh (icon)', 'Open on GitHub (icon)', 'Add PR to message', 'Maximize PR'])
  await resize(300)
  expect(shown()).toEqual(['Show', 'Refresh (icon)', 'Add PR to message', 'Maximize PR'])
  await resize(250)
  expect(shown()).toEqual(['Show', 'Add PR to message', 'Maximize PR'])
  await resize(200)
  expect(shown()).toEqual(['Refresh (icon)', 'Open on GitHub (icon)', 'Add PR to message', 'Maximize PR'])
  expect(await openMore()).toEqual(['Overview', 'Files', 'Ask to merge'])
  await choose('Files')
  await ui.until(() => done.includes('files'), 'Files chosen from the ···')

  // Last, the @ and maximize; the close and the title stay.
  await resize(100)
  expect(shown()).toEqual([])
  expect(tab().querySelector('.panes__close')).not.toBeNull()
  expect(tab().querySelector('.panes__label')!.getBoundingClientRect().width).toBe(14)
  expect(await openMore()).toEqual(['Overview', 'Files', 'Ask to merge', 'Refresh', 'Open on GitHub', 'Add to message', 'Maximize'])
  await choose('Ask to merge')
  await ui.until(() => done.includes('merge'), 'Ask to merge run from the ···')

  // Widened: everything back, the ··· gone.
  await resize(1000)
  expect(shown()).toEqual(all)
  expect(more().hasAttribute('data-out')).toBe(true)
})

it('keeps the title’s readable width before anything goes', async () => {
  const Long = defineUiExtension({ name: 'long', setup: (superego) => { superego.pane('pr', { title: 'A pull request with a very long title indeed, to be cut', component: PrPane }) } })
  ui = await mountUi({ window: true, extensions: [Long], select: { thread: 't' },
    machines: [machine()] })
  await ui.until(() => Boolean(tab()?.querySelector('.pane-action')), 'the header')
  // Its title (385 wide) cut to 140 before Refresh and Open on GitHub shrink: 504 for the rest, so 644 wide.
  await resize(644)
  expect(shown().slice(0, 4)).toEqual(['Show', 'Ask to merge', 'Refresh', 'Open on GitHub'])
  expect(tab().querySelector('.panes__label')!.getBoundingClientRect().width).toBe(140)
  await resize(640)
  expect(shown().slice(0, 4)).toEqual(['Show', 'Ask to merge', 'Refresh (icon)', 'Open on GitHub (icon)'])
})

it('gives way the same on a phone, with no maximize to go', async () => {
  ui = await mountUi({ window: true, narrow: true, extensions: [prs], select: { thread: 't' }, machines: [machine()] })
  await ui.until(() => Boolean(tab()?.querySelector('.pane-action')), 'the header')
  await resize(402)
  expect(shown()).toEqual(['Show', 'Ask to merge', 'Refresh (icon)', 'Open on GitHub (icon)', 'Add PR to message'])
  await resize(250)
  expect(shown()).toEqual(['Show', 'Refresh (icon)', 'Add PR to message'])
  expect(await openMore()).toEqual(['Ask to merge', 'Open on GitHub'])
})

it('stops listening for fonts once a header is gone: a pane closed leaves nothing behind', async () => {
  // The window's fonts, counting who listens.
  const listening = new Set<unknown>()
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      addEventListener: (_: string, listener: unknown) => { listening.add(listener) },
      removeEventListener: (_: string, listener: unknown) => { listening.delete(listener) },
    },
  })
  onTestFinished(() => { delete (document as { fonts?: unknown }).fonts })
  // A machine that can say its thread's pane closed: to the window's watch of its threads.
  const opened = machine()
  const subs: string[] = []
  const heard = new Set<(method: string, params: unknown) => void>()
  const call = opened.call.bind(opened)
  opened.call = async (method: string, params: any) => {
    const answer = await call(method, params)
    if (method === 'threads.watch' && !params?.hidden) subs.push((answer as { sub: string }).sub)
    return answer
  }
  const listen = opened.listen.bind(opened)
  opened.listen = (listener) => { heard.add(listener); const off = listen(listener); return () => { heard.delete(listener); off() } }
  ui = await mountUi({ window: true, extensions: [prs], select: { thread: 't' }, machines: [opened] })
  await ui.until(() => Boolean(tab()?.querySelector('.pane-action')), 'the header')
  // The title bar's and the pane's header.
  const withPane = listening.size
  expect(withPane).toBeGreaterThanOrEqual(2)
  const closed = [testThread({ id: 't', title: 't', cwd: '/work', panes: [] })]
  for (const listener of heard) for (const sub of subs) listener('threads.changed', { sub, value: closed })
  await ui.until(() => !tab(), 'the pane closed')
  expect(listening.size).toBe(withPane - 1)
  await ui.unmount()
  ui = undefined
  expect(listening.size).toBe(0)
})

it('keeps the ···’s rows as their items are while it’s open: one that comes on there is chosen', async () => {
  // A button that comes on by itself (its own state), drawn inside an item: the item isn't drawn again.
  let turnOn = () => {}
  function Deploy() {
    const [on, setOn] = useState(false)
    turnOn = () => setOn(true)
    return h('button', { type: 'button', disabled: !on, onClick: () => done.push('deploy') }, 'Deploy')
  }
  function DeployPane(_: PaneProps) {
    return h(PaneHeader, null, h(PaneItem, { label: 'Deploy', priority: 10, children: h(Deploy) }))
  }
  const deploys = defineUiExtension({ name: 'deploys', setup: (superego) => { superego.pane('pr', { title: 'PR', component: DeployPane }) } })
  ui = await mountUi({ window: true, extensions: [deploys], select: { thread: 't' }, machines: [machine()] })
  await ui.until(() => Boolean(tab()?.querySelector('.pane-item')), 'the header')
  await resize(60)
  expect(await openMore()).toContain('Deploy')
  const row = () => $$('.overflow-menu [role^="menuitem"]').find((r) => rowText(r) === 'Deploy')!
  expect(row().hasAttribute('data-disabled')).toBe(true)
  await act(async () => turnOn())
  await ui.until(() => !row().hasAttribute('data-disabled'), 'the row on, the menu still open')
  await choose('Deploy')
  await ui.until(() => done.includes('deploy'), 'Deploy run from the ···')
})
