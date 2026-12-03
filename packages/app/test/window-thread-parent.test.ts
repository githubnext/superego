// @vitest-environment happy-dom
// The thread that started the one shown, in its title bar and a phone's thread sheet (thread-ref.tsx's ParentRef): its
// own machine's (`parent`), or one on another machine (`parentAt`, a lead's lane there), named by that machine and
// opening that thread there; one on a machine the window doesn't reach, said in words.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const title = () => $('.app__titlebar .thread__title')?.textContent

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

/** This computer (its daemon `local-daemon`) with a lead and a lane of it; workbox with lanes of that lead, and one of a machine not here. */
const machines = () => [
  fakeMachine({ label: 'Mac', methods: { 'thread.watch': () => new Promise(() => {}) }, threads: [
    testThread({ id: 'lead', title: 'Superego' }),
    testThread({ id: 'near', title: 'Near lane', parent: 'lead' }),
  ] }),
  fakeMachine({ id: 'workbox', methods: { 'thread.watch': () => new Promise(() => {}) }, threads: [
    testThread({ id: 'far', title: 'Far lane', parentAt: { machine: 'local-daemon', thread: 'lead' }, quiet: true, status: { state: 'working' } }),
    testThread({ id: 'stray', title: 'Stray', parentAt: { machine: 'gone-daemon', thread: 'lead' } }),
  ] }),
]

it("names a lane's lead on another machine in the title bar, and opens it there", async () => {
  ui = await mountUi({ window: true, machines: machines(), select: { machine: 'workbox', thread: 'far' } })
  await ui.until(() => title() === 'Far lane', 'the lane shown')
  await ui.until(() => $('.thread__parent')?.textContent === 'from Superego on Mac', 'its lead, on its machine')
  $('.thread__parent a')!.click()
  await ui.until(() => title() === 'Superego', 'its lead shown, on this computer')
  // A lane here names its lead alone; a thread none started, nothing.
  await ui.select({ machine: 'local', thread: 'near' })
  await ui.until(() => $('.thread__parent')?.textContent === 'from Superego', 'a lane here')
  await ui.select({ machine: 'local', thread: 'lead' })
  await ui.until(() => title() === 'Superego' && !$('.thread__parent'), 'no parent')
  // A machine the window doesn't reach: said, not linked.
  await ui.select({ machine: 'workbox', thread: 'stray' })
  await ui.until(() => $('.thread__parent')?.textContent === 'from a thread on another machine', 'a parent out of reach')
  expect($('.thread__parent a')).toBeNull()
})

it("lists a lane's lead on another machine in a phone's thread sheet, opening it there", async () => {
  ui = await mountUi({ window: true, machines: machines(), select: { machine: 'workbox', thread: 'far' }, narrow: true })
  await ui.until(() => $('.app.is-narrow .app__mobiletitle-text')?.textContent === 'Far lane', 'the narrow layout')
  $('.app__mobiletitle')!.click()
  const item = () => $('.app__sheet .thread-sheet [data-item="parent"]')
  await ui.until(() => item()?.textContent === 'FromSuperego on Mac', 'its lead in the sheet')
  item()!.click()
  await ui.until(() => $('.app.is-narrow .app__mobiletitle-text')?.textContent === 'Superego', 'its lead shown')
})
