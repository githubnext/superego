// @vitest-environment happy-dom
// A Browser pane's control in a window (use-control.ts): from what its machine says of the thread, what the app says of
// the page, and handing it back there, failures told to whoever asked.
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, type PaneProps } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { HAND_BACK, KEPT, LIVE, TAKEN, type BrowserControl, type HandedBack, type PageHere } from '../src/control.ts'
import { useBrowserControl } from '../src/use-control.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

it("says who has the pane's page, and hands it back on its machine", async () => {
  let shown!: { control: BrowserControl; handBack(): Promise<HandedBack> }
  let page: PageHere | undefined
  const Probe = ({ machine, thread, pane }: PaneProps) => {
    shown = useBrowserControl({ machine, thread, pane, page })
    return createElement('p', null, shown.control.mode)
  }
  const probe = defineUiExtension({ name: 'probe', setup(superego) { superego.pane('probe', { title: 'Probe', component: Probe }) } })
  let fails = false
  const thread = testThread({ id: 't1' })
  const m = fakeMachine({
    threads: [thread], values: { [LIVE]: { t1: { p1: { host: 'mini', unseen: false } } }, [KEPT]: { t1: {} } },
    methods: { 'action.run': () => { if (fails) throw new Error("The app didn't answer in time."); return { next: 'question' } } },
  })
  ui = await mountUi({ extensions: [probe], machines: [m] })
  const pane = await ui.render({ thread: 't1', pane: { id: 'p1', kind: 'probe', params: { url: 'https://github.com/' } } })
  await ui.until(() => shown.control.mode === 'driving', 'driven')
  expect(shown.control).toMatchObject({ by: 'agent', here: false, host: 'mini', site: 'github.com' })
  m.setValue(LIVE, {}, 't1')
  m.setValue(KEPT, { holds: { p1: { state: 'taken', host: 'mini' } } }, 't1')
  await ui.until(() => shown.control.unknown === true, 'not known')
  m.setValue(TAKEN, { p1: 'mini' }, 't1')
  await ui.until(() => pane.text() === 'taken', 'taken')
  expect(await shown.handBack()).toEqual({ next: 'question' })
  expect(m.calls.filter((c) => c.method === 'action.run').map((c) => c.params)).toMatchObject([{ id: HAND_BACK, params: { thread: 't1', pane: 'p1' } }])
  fails = true
  await expect(shown.handBack()).rejects.toThrow("The app didn't answer in time.")
})
