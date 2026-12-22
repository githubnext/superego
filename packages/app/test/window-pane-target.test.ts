// @vitest-environment happy-dom
// The composer's target, in the window drawn whole over a real daemon: lines selected in an editor beside the thread
// show as a chip in the composer, go with the message sent (pinned in what the agent is given, the chip under it) and
// come off the composer; a selection whose pane closed says it's stale; one taken off goes with nothing. Selecting wakes
// nothing: no call to the machine until the message is sent.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { reportSelection, resetPaneTargets } from '../src/renderer/pane-target.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon
let ui: TestWindow | undefined
beforeEach(async () => { daemon = await testDaemon({ model: 'echo' }) })
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close(); resetPaneTargets() })

it('sends the lines selected beside the thread with the message, as a chip to take off, stale once their pane closes', async () => {
  const thread = await daemon.thread('hello', { title: 'Here' })
  mkdirSync(thread.cwd, { recursive: true })
  writeFileSync(join(thread.cwd, 'a.ts'), 'export const a = 1\nexport const b = 2\n')
  const editor = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'editor', params: { path: 'a.ts' } })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => $('.thread__title')?.textContent === thread.title, 'the thread shown')
  const machine = ui.machines[0]!.id
  const here = { machine, thread: thread.id }

  const calls = ui.calls.length
  reportSelection(here, editor.id, { path: 'a.ts', lines: [2, 2], text: 'export const b = 2' })
  await ui.until(() => $('.composer-target')?.textContent?.includes('a.ts:2') ?? false, 'the chip')
  expect(ui.calls.slice(calls).filter((c) => c.method === 'action.run')).toEqual([])

  await ui.type('.composer textarea', 'why this?')
  await ui.key('enter')
  await ui.until(() => !$('.composer-target'), 'the chip off the composer')
  const sent = ui.calls.find((c) => c.method === 'action.run' && c.params.id === 'thread.send')
  expect((sent?.params.params as { view?: unknown }).view).toEqual({ visible: expect.any(Array), selection: { pane: editor.id, path: 'a.ts', lines: [2, 2], text: 'export const b = 2' } })
  await daemon.idle(thread.id)
  const told = await daemon.transcript(thread.id)
  expect(told).toContain(`<selection pane=${editor.id} kind=editor path=a.ts lines=2-2>`)
  expect(told).toContain('export const b = 2')
  await ui.until(() => [...document.querySelectorAll('.msg .attachment--chip')].some((c) => c.textContent?.includes('a.ts:2')), 'the chip under the message')

  // Another selection; its pane closed: still there, stale. Taken off: gone.
  reportSelection(here, editor.id, { path: 'a.ts', lines: [1, 1], text: 'export const a = 1' })
  await ui.until(() => $('.composer-target')?.textContent?.includes('a.ts:1') ?? false, 'the next chip')
  await daemon.call('pane.close', { thread: thread.id, pane: editor.id })
  await ui.until(() => Boolean($('.composer-target.is-stale')), 'the chip stale')
  expect($('.composer-target')?.textContent).toContain('Stale')
  $('.composer-target .attachment__remove')!.click()
  await ui.until(() => !$('.composer-target'), 'the chip taken off')
  await ui.type('.composer textarea', 'and now?')
  await ui.key('enter')
  await ui.until(() => ui!.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.send').length === 2, 'sent again')
  const again = ui.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.send')[1]
  expect((again?.params.params as { view?: { selection?: unknown } }).view?.selection).toBeUndefined()
})

