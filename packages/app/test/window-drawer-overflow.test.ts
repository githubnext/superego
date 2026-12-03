// @vitest-environment happy-dom
// A phone's drawer's foot short of room (overflow.tsx, Shell.tsx): what the layout puts in the drawer goes to a ··· beside
// Commands first (the last first), then the other sidebars; the sidebar shown, Commands and Settings stay. The ··· runs
// what's gone; widened, everything's back. Laid out by a stand-in for the browser's flex layout (happy-dom lays nothing
// out): each button 44 wide, no gaps, the room left the spacer's; its capsules as wide as what they show.
import { createElement as h } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

// ── A stand-in layout: the foot `width` wide. ──
let width = 340
const bar = () => $('.app__drawer .app__drawer-bar')
/** The foot's capsules: as wide as what they hold, but what's gone. */
const CAPSULE = '.app__drawer-group, .app__drawer-end'
/** What a box of the foot takes: a button's 44 each (none, if it holds none); a capsule, what it shows; the spacer, what's left. */
const natural = (el: Element): number => el.matches('button') ? 44
  : el.matches(CAPSULE) ? [...el.children].filter((c) => !c.matches('[data-out]')).reduce((sum, c) => sum + natural(c), 0)
  : el.querySelectorAll('button').length * 44
const layout = (foot: Element) => {
  const shown = [...foot.children].filter((c) => !c.matches('[data-out], .app__drawer-space'))
  const fixed = shown.reduce((sum, c) => sum + natural(c), 0)
  return { left: Math.max(0, width - fixed), spill: Math.max(0, fixed - width) }
}

let observers: ((entries: unknown[]) => void)[] = []
beforeEach(() => {
  width = 340
  observers = []
  vi.stubGlobal('ResizeObserver', class { constructor(callback: (entries: unknown[]) => void) { observers.push(callback) } observe() {} unobserve() {} disconnect() {} })
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const foot = this.closest('.app__drawer-bar')
    if (!foot) return rect.call(this)
    const w = this === foot ? width : this.matches('.app__drawer-space') ? layout(foot).left : natural(this)
    return { x: 0, y: 0, left: 0, top: 0, right: w, bottom: 44, width: w, height: 44, toJSON: () => ({}) } as DOMRect
  })
  const scroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')?.get ?? (() => 0)
  const client = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')?.get ?? (() => 0)
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.app__drawer-bar')) return width + layout(this).spill
    if (this.matches('.app__drawer-space')) return 0
    return scroll.call(this)
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.app__drawer-bar')) return width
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
/** Three sidebars, and two views the drawer holds: a bell that says how many, an inbox. */
const views = defineUiExtension({
  name: 'views',
  setup(superego) {
    for (const [id, title] of [['one', 'One'], ['two', 'Two'], ['three', 'Three']] as const) {
      superego.view(`views.${id}`, { title, context: 'window', fits: ['sidebar'], default: 'sidebar', component: () => h('p', null, `the ${id} list`) })
    }
    superego.view('views.bell', { title: 'Bell', context: 'window', fits: ['rail', 'drawer'], narrow: 'drawer',
      component: () => h('button', { type: 'button', 'aria-label': 'Bell', onClick: () => done.push('bell') }, '3') })
    superego.view('views.inbox', { title: 'Inbox', context: 'window', fits: ['rail', 'drawer'], narrow: 'drawer',
      component: () => h('button', { type: 'button', 'aria-label': 'Inbox', onClick: () => done.push('inbox') }) })
  },
})

/** The drawer's foot laid out again, as the drawer resizing would. */
async function resize(to: number) {
  width = to
  for (const observer of observers) observer([])
  await ui!.settle()
}
/** What the foot shows, by label: its items, then the ··· and Commands and Settings. */
const shown = () => [...bar()!.querySelectorAll<HTMLElement>('.titlebar__item, .app__drawer-more, .app__drawer-end > button')]
  .filter((el) => !el.hasAttribute('data-out'))
  .map((el) => el.matches('button') ? el.getAttribute('aria-label') : el.matches('.app__drawer-more') ? '···' : el.querySelector('button')!.getAttribute('aria-label'))
async function openMore() {
  await ui!.window!.click('.app__drawer-more button')
  await ui!.until(() => $$('.overflow-menu [role^="menuitem"]').length > 0, 'the ···')
  return $$('.overflow-menu [role^="menuitem"]').map(rowText)
}
const rowText = (row: HTMLElement) => (row.querySelector('.overflow-row__label') ?? row).textContent
async function choose(text: string) {
  const row = $$('.overflow-menu [role^="menuitem"]').find((r) => rowText(r) === text)
  if (!row) throw new Error(`No row ${text} in the ···`)
  row.setAttribute('data-chosen', '')
  await ui!.window!.click('.overflow-menu [data-chosen]')
  await ui!.until(() => !$('.overflow-menu'), 'the ··· closed')
}

it("gives a phone's drawer foot way to its ···, views first, the sidebar shown last; Commands and Settings stay", async () => {
  ui = await mountUi({ window: true, narrow: true, extensions: [views], machines: [fakeMachine({ threads: [testThread({ id: 't', title: 't', cwd: '/work' })] })] })
  await ui.until(() => Boolean($('.app.is-narrow .app__mobilebar')), 'the narrow layout')
  $('.app__mobilebar button')!.click()
  await ui.until(() => Boolean(bar()?.querySelector('[aria-label="Inbox"]')), "the drawer, its foot's views in it")
  const all = ['One', 'Two', 'Three', 'Bell', 'Inbox', 'Commands', 'Settings']
  await resize(340)
  expect(shown()).toEqual(all)

  // Short of 44 (and the ···'s 44): the views go, the last first, both to make room for the ···.
  await resize(300)
  expect(shown()).toEqual(['One', 'Two', 'Three', '···', 'Commands', 'Settings'])
  expect(await openMore()).toEqual(['Bell: 3', 'Inbox'])
  await choose('Bell: 3')
  await ui.until(() => done.includes('bell'), 'the bell run from the ···')

  // Shorter: the other sidebars, the last first; the one shown stays.
  await resize(200)
  expect(shown()).toEqual(['One', '···', 'Commands', 'Settings'])
  expect(await openMore()).toEqual(['Two', 'Three', 'Bell: 3', 'Inbox'])
  await choose('Three')
  await ui.until(() => $('.app__drawer .app__sidebar')?.getAttribute('data-sidebar') === 'views.three', 'Three shown, from the ···')
  // Now Three's the one that stays.
  await ui.settle()
  expect(shown()).toEqual(['Three', '···', 'Commands', 'Settings'])

  // Widened: everything's back, the ··· gone.
  await resize(340)
  expect(shown()).toEqual(all)
})
