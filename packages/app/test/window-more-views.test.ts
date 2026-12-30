// @vitest-environment happy-dom
// Views placed nowhere, found from the menus that open panes: More views opens one that can be a pane, shows another
// beside the thread, and says nothing of one the user's layout places or hides, or of an extension the thread goes
// without; Files is in the pane menu by default. On a phone, the bar's menu has only panes, the sheet the rest too.
import { afterEach, expect, it } from 'vitest'
import type { Layout } from '../src/shared/layout.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import files from '../../../extensions/files/src/ui.tsx'
import { ENTRIES } from '../../../extensions/files/src/shared.ts'
import { $, $$, asked, box, home, inFarm } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const views = defineUiExtension({
  name: 'views',
  setup(superego) {
    superego.view('views.details', { title: 'Details', context: 'thread', fits: ['beside', 'pane'], component: () => 'the details' })
    superego.view('views.skills', { title: 'Skills', context: 'window', fits: ['beside'], component: () => 'the skills' })
    superego.view('views.badge', { title: 'Badge', context: 'thread', fits: ['header'], component: () => 'the badge' })
  },
})

async function open({ layout, narrow = false, without }: { layout?: Layout; narrow?: boolean; without?: string[] } = {}) {
  const machine = home({
    threads: [inFarm('1', 'Here', without ? { without } : {})],
    methods: { 'pane.open': ({ kind }: { kind: string }) => ({ id: 'p1', kind }), [ENTRIES]: () => ({ entries: [] }) },
  })
  ui = await mountUi({ window: true, narrow, extensions: [files, views], machines: [machine], select: { machine: 'local', thread: '1' }, ...(layout ? { layout } : {}) })
  await ui.until(() => Boolean(box()), 'the thread')
  return machine
}
/** What the menu lists, and what its More views does (undefined: it has none). */
async function menu(button = '.thread__panes') {
  $(button)!.click()
  await ui!.until(() => $$('.pane-open-menu .superego-menu__item').length > 0, 'the menu')
  const listed = $$('.pane-open-menu .superego-menu__item').map((i) => i.textContent)
  const trigger = $$('.pane-open-menu .superego-menu__item').find((i) => i.textContent === 'More views')
  if (!trigger) return { listed }
  trigger.click()
  await ui!.until(() => $$('.pane-open-menu').length === 2, 'More views open')
  return { listed, more: [...$$('.pane-open-menu')[1]!.querySelectorAll('.superego-menu__item')].map((i) => i.textContent) }
}

it('has Files in the menu, and what is placed nowhere under More views: one opened as a pane, placing nothing', async () => {
  const machine = await open()
  expect(await menu()).toEqual({ listed: ['Files', 'More views'], more: ['Details', 'Skills'] })
  $('[data-view="views.details"]')!.click()
  await ui!.until(() => asked(machine.calls, 'pane.open').length === 1, 'opened')
  expect(asked(machine.calls, 'pane.open')).toEqual([{ thread: '1', kind: 'views.details' }])
  await ui!.settle()
  expect((await menu()).more).toEqual(['Details', 'Skills'])
})

it('shows one that is no pane beside the thread, and offers it no more while it is there', async () => {
  await open()
  await menu()
  $('[data-view="views.skills"]')!.click()
  await ui!.until(() => $('.app__beside')?.textContent?.includes('the skills') === true, 'beside the thread')
  expect((await menu()).more).toEqual(['Details'])
})

it("keeps to the user's layout: Files where it was put, nothing it hides, no More views with nothing in it", async () => {
  await open({ layout: { place: { 'files.folder': 'beside', 'views.details': 'pane', 'views.skills': null } } })
  expect(await menu()).toEqual({ listed: ['Details'] })
})

it('offers nothing of an extension the thread goes without', async () => {
  await open({ without: ['views'] })
  expect(await menu()).toEqual({ listed: ['Files'] })
})

it("on a phone, has only panes in the bar's menu, and all in the sheet, where one that is no pane shows", async () => {
  await open({ narrow: true })
  expect((await menu('.app__barbutton[aria-label="Open pane"]')).more).toEqual(['Details'])
  await ui!.key('escape')
  await ui!.key('escape')
  $('.app__mobiletitle')!.click()
  await ui!.until(() => Boolean($('.thread-sheet [data-item="view:views.skills"]')), 'its row')
  expect($('.thread-sheet [data-item="pane:files.folder"]')).not.toBeNull()
  expect($('.thread-sheet [data-item="view:views.details"]')).not.toBeNull()
  $('.thread-sheet [data-item="view:views.skills"]')!.click()
  await ui!.until(() => $('.thread-sheet__beside')?.textContent?.includes('the skills') === true, 'shown in the sheet')
  expect($('.thread-sheet [data-item="view:views.skills"]')).toBeNull()
})
