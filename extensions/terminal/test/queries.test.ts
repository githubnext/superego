// @vitest-environment happy-dom
// A program that asks the terminal what it is as it starts (fish waits ten seconds for it) is answered, and only once:
// a window that attaches later is replayed the question, and what it would answer isn't typed into the shell.
import { afterEach, beforeAll, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import terminal from '../src/ui.tsx'
import { stubCanvas } from './canvas.ts'

beforeAll(stubCanvas)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

/** Asks in two writes, shows the answer, then shows whatever else is typed. */
const ASKS = `
stty -echo -icanon
printf '\\033['; sleep 0.05; printf 'c'
IFS= read -r -t 5 -d c answer && printf 'answered %q\\n' "$answer" || echo 'no answer'
cat -v
`

it('answers a program asking for its Device Attributes as it starts, and not again when replayed', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile', '-c', ASKS] }) })] })
  const thread = await daemon.thread(undefined, { title: 'Terminal', cwd: daemon.dataDir })
  const pane = await daemon.dispatch<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
  await daemon.dispatch('pane.focus', { thread: thread.id, pane: pane.id })
  const text = () => document.querySelector<HTMLElement & { text?: () => string }>('.terminal-pane__screen')?.text?.() ?? ''
  const open = () => mountUi({ window: true, extensions: [terminal], machines: [daemon!], select: { thread: thread.id } })
  const answered = String.raw`answered $'\E[?62;22'`

  ui = await open()
  await ui.until(() => /answer/.test(text()), 'the answer, or none')
  expect(text()).toBe(answered)

  await ui.unmount()
  ui = await open()
  await ui.until(() => text() === answered && document.activeElement?.tagName === 'TEXTAREA', 'replayed')
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', bubbles: true, cancelable: true }))
  await ui.until(() => text() !== answered, 'the key typed')
  expect(text()).toBe(`${answered}\nx`)
})
