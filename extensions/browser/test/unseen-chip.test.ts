// @vitest-environment happy-dom
// The thread's header while its agent uses a page no window shows: the chip says so, its menu shows the page, and a
// failure to show it is said in the chip.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import browser from '../src/ui.tsx'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

it("says in the header that the agent uses a page out of sight, and in the chip when showing it fails", async () => {
  const thread = testThread({ id: 't1', title: 'Fix the login', facts: { browser: { driving: { pane: 'p1', host: 'local', unseen: true } } } })
  const machine = fakeMachine({ threads: [thread], methods: { 'action.run': () => { throw new Error('No pane p1 here') } } })
  // In the app (web views), on the computer whose app has the page: Show is offered.
  let bridge: Record<string, unknown> | undefined
  Object.defineProperty(window, 'superego', { configurable: true, get: () => bridge, set: (value) => { bridge = value; if (value) value.webView = () => ({}) } })
  ui = await mountUi({ window: true, extensions: [browser], machines: [machine], select: { thread: 't1' } })
  await ui.until(() => $('.header__chip--menu')?.textContent === 'Using a page out of sight', 'the chip')
  await ui.window!.click('.header__chip--menu')
  await ui.until(() => [...document.querySelectorAll('.superego-menu__item')].some((i) => i.textContent?.includes('Show the page')), 'its menu')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await ui.window!.click('Show the page')
  await ui.until(() => $('.header__chip--menu')?.textContent === "Couldn't show the page", 'the failure in the chip')
  expect(error).toHaveBeenCalled()
  error.mockRestore()
})
