// @vitest-environment happy-dom
// superego/testing with an extension's asks, as its author would test them: the thread shown draws one at its end,
// its face as blocks, answered by its options, and gone once the extension stops giving it.
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, useValue, type Ask } from '../src/ui.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../src/testing.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const shipped: string[] = []
const deploys = defineUiExtension({
  name: 'deploys',
  setup(superego) {
    superego.asks(({ machine, thread }) => (useValue<{ target: string }[]>(machine, 'deploys.waiting', { scope: thread.id }) ?? []).map((d): Ask => ({
      key: d.target, at: 1, kind: 'Deploy', tone: 'decision', title: `Deploy to ${d.target}?`,
      face: [{ type: 'kv', items: [{ label: 'Target', value: d.target }] }],
      options: [{ label: 'Ship it' }, { label: 'Not now' }],
      pick: async (index) => { if (index === 0) shipped.push(d.target) },
    })))
  },
})

it("draws an ask at the thread's end, answered by its options, gone once its extension stops giving it", async () => {
  const thread = testThread({ id: 't1' })
  const machine = fakeMachine({ threads: [thread], values: { 'deploys.waiting': { t1: [{ target: 'prod' }] } } })
  ui = await mountUi({ window: true, extensions: [deploys], machines: [machine], select: { thread: 't1' } })
  await ui.until(() => Boolean(document.querySelector('.thread .ask[data-ask="prod"]')), 'the ask')
  const ask = document.querySelector<HTMLElement>('.thread .ask[data-ask="prod"]')!
  expect(ask.textContent).toContain('Deploy to prod?')
  expect(ask.querySelector('.ask__face')!.textContent).toContain('Target')
  ;[...ask.querySelectorAll('.ask-option')].find((b) => b.textContent?.includes('Ship it'))!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await ui.until(() => shipped.length === 1, 'shipped')
  expect(shipped).toEqual(['prod'])
  machine.setValue('deploys.waiting', [], 't1')
  await ui.until(() => !document.querySelector('.thread .ask'), 'gone')
})
