// @vitest-environment happy-dom
// The window over plain http from another computer: a page there is no secure context, so it has no
// `crypto.randomUUID` (nor locks). It loads, sends, and an extension's UI that asks for one gets it.
import { afterEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const real = globalThis.crypto
  vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) })
})
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { asked, box, home, inFarm } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

it('loads and sends without crypto.randomUUID', async () => {
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => ({ submission: 's' }) } })
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  for (const words of ['One', 'Two']) { await ui.type('.dock .composer textarea', words); await ui.key('enter') }
  await ui.until(() => asked(here.calls, 'thread.send').length === 2, 'both sent')
  const ids = asked(here.calls, 'thread.send').map((p) => p.requestId as string)
  for (const id of [...ids, crypto.randomUUID()]) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(new Set(ids).size).toBe(2)
})
