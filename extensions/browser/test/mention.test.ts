// @vitest-environment happy-dom
// A Browser pane as a mention, over a real daemon in a window: its header's @ puts it in the composer as
// `@browser:<pane>`, and the agent's told which page it is and to use it with its tools, by that pane.
import { afterEach, expect, it } from 'vitest'
import { defineDaemonExtension } from '@superegotools/daemon'
import type { Pane } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import browserDaemon from '../src/daemon.ts'
import browser from '../src/ui.tsx'
import { BROWSER } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

/** What a thread's resolver of `@browser:` calls one, and says of a mention (the Mentions extension asks it so as a message is sent). */
const asker = defineDaemonExtension({
  name: 'asker',
  setup(superego) {
    superego.method('asker.browser', async ({ thread, id }) => {
      const resolve = superego.mentionResolver('browser', await superego.threads.get(String(thread)))
      return resolve ? `${resolve.noun}: ${(await resolve({ ref: `@browser:${String(id)}`, id: String(id) })) ?? 'nothing'}` : 'no resolver'
    })
  },
})

it("puts the pane's page in the composer from its header's @, and names a @browser mention to the agent", async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [browserDaemon, asker] })
  const thread = await daemon.thread(undefined, { title: 'Pages', cwd: daemon.dataDir })
  const page = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: BROWSER, params: { url: 'http://localhost:5173/settings' } })
  const file = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: BROWSER, params: { path: 'out/report.html' } })
  await daemon.dispatch('pane.focus', { thread: thread.id, pane: page.id })

  const said = (id: string) => daemon!.call<string>('asker.browser', { thread: thread.id, id })
  expect(await said(page.id)).toBe(`Browser pane: the page at "http://localhost:5173/settings", beside this thread. Use it with the browser_ tools (pane: "${page.id}"): browser_snapshot reads it.`)
  expect(await said(file.id)).toBe(`Browser pane: the HTML file "out/report.html", beside this thread. Use it with the browser_ tools (pane: "${file.id}"): browser_snapshot reads it.`)
  expect(await said('nope')).toBe('Browser pane: nothing')

  ui = await mountUi({ window: true, extensions: [browser], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.panes__mention')), "the pane's @")
  expect($('.panes__mention')!.getAttribute('aria-label')).toBe('Add localhost:5173 to message')
  const box = () => $('.composer textarea') as HTMLTextAreaElement
  await ui.type('.composer textarea', 'Fix ')
  await ui.window!.click('.panes__mention')
  await ui.until(() => box().value === `Fix @browser:${page.id} `, 'the mention put in')
})
