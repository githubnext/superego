// @vitest-environment happy-dom
// A terminal pane in a window over a real daemon: its header's @ puts it in the composer, as `@terminal:<pane>`.
import { afterEach, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import terminal from '../src/ui.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

it("puts the pane's terminal in the composer from its header's @", async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile'] }) })] })
  const thread = await daemon.thread(undefined, { title: 'Terminals', cwd: daemon.dataDir })
  const pane = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: 'terminal', params: { n: 2 } })
  ui = await mountUi({ window: true, extensions: [terminal], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.panes__mention')), "the pane's @")
  expect($('.panes__mention')!.getAttribute('aria-label')).toBe('Add Terminal 2 to message')

  const box = () => $('.composer textarea') as HTMLTextAreaElement
  await ui.type('.composer textarea', 'What failed in ?')
  box().setSelectionRange(15, 15)
  await ui.window!.click('.panes__mention')
  await ui.until(() => box().value === `What failed in @terminal:${pane.id} ?`, 'the mention put in')
})
