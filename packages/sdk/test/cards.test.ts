// @vitest-environment happy-dom
// superego/testing with an extension's cards, as its author would test them: the thread shown draws one that waits at
// its end, its face as blocks; a fake machine keeps the deck, so what ended it is there to check.
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, useValue, type Card } from '../src/ui.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../src/testing.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const shipped: string[] = []
const deploys = defineUiExtension({
  name: 'deploys',
  setup(superego) {
    superego.cards(({ machine, thread }) => (useValue<{ target: string }[]>(machine, 'deploys.waiting', { scope: thread.id }) ?? []).map((d): Card => ({
      key: d.target, version: '1', at: 1, kind: 'Deploy', tone: 'decision', title: `Deploy to ${d.target}?`, waits: true,
      face: [{ type: 'kv', items: [{ label: 'Target', value: d.target }] }],
      actions: [{ id: 'ship', label: 'Ship it', primary: true, ends: true, run: async () => { shipped.push(d.target) } }],
    })))
  },
})

it("draws a waiting card at the thread's end, and keeps how it ended on the fake machine's deck", async () => {
  const thread = testThread({ id: 't1' })
  const machine = fakeMachine({ threads: [thread], values: { 'deploys.waiting': { t1: [{ target: 'prod' }] } } })
  ui = await mountUi({ window: true, extensions: [deploys], machines: [machine], select: { thread: 't1' } })
  await ui.until(() => Boolean(document.querySelector('.thread .ask[data-card="t1/deploys/prod"]')), 'the card')
  const card = document.querySelector<HTMLElement>('.thread .ask[data-card="t1/deploys/prod"]')!
  expect(card.textContent).toContain('Deploy to prod?')
  expect(card.querySelector('.ask__face')!.textContent).toContain('Target')
  ;[...card.querySelectorAll('button')].find((b) => b.textContent === 'Ship it')!.click()
  await ui.until(() => machine.deck('thread-t1').history.length === 1, 'ended')
  expect(shipped).toEqual(['prod'])
  expect(machine.deck('thread-t1').history[0]).toMatchObject({ key: 't1/deploys/prod', how: 'answered', answer: { label: 'Ship it' }, title: 'Deploy to prod?' })
})
