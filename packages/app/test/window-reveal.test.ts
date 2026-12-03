// @vitest-environment happy-dom
// Showing a thread at a place in it (`thread.select`'s `call` and `ask`), in the window drawn whole over a real daemon:
// the thread is selected, the run a call is folded in opens, the call is scrolled to and lit; a question it asks too.
// A call it doesn't have is said as a failure.
import { afterEach, expect, it } from 'vitest'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close() })

it('shows a thread at a tool call folded in a run: selected, the run opened, the call lit', async () => {
  daemon = await testDaemon({
    model: [
      callTool('bash', { command: 'echo one' }), callTool('bash', { command: 'echo two' }), callTool('bash', { command: 'echo three' }),
      say('Ran three.'),
      say('Elsewhere.'),
    ],
  })
  const work = await daemon.thread('Run three', { title: 'Work' })
  const other = await daemon.thread('Something else', { title: 'Other' })
  const calls = await daemon.toolCalls(work)
  expect(calls).toHaveLength(3)

  ui = await mountUi({ window: true, machines: [daemon], select: { thread: other.id } })
  await ui.until(() => $('.thread__title')?.textContent === 'Other', 'the other thread shown')
  // Settled once it's shown: the thread selected, the run of three opened, the second call's row lit (a moment).
  await ui.dispatch('thread.select', { machine: 'local', thread: work.id, call: calls[1]!.id })
  expect($('.thread__title')?.textContent).toBe('Work')
  expect($('.is-revealed')!.textContent).toContain('echo two')
  expect($('.is-revealed')!.closest('.steps--run')?.hasAttribute('open')).toBe(true)
  // Its mark goes once it's shown; the run stays open.
  expect($('.reveal-mark')).toBeNull()
  expect($('.steps--run')?.hasAttribute('open')).toBe(true)
}, 20_000)

it('says so when the thread has no such call', async () => {
  daemon = await testDaemon({ model: [say('Hello.'), say('Elsewhere.')] })
  const work = await daemon.thread('Hi', { title: 'Work' })
  const other = await daemon.thread('Something else', { title: 'Other' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: other.id } })
  await ui.until(() => $('.thread__title')?.textContent === 'Other', 'the other thread shown')
  await expect(ui.dispatch('thread.select', { machine: 'local', thread: work.id, call: 'nope' })).rejects.toThrow("That call isn't in Work any more")
  expect($('.thread__title')?.textContent).toBe('Work')
}, 20_000)
