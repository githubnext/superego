// @vitest-environment happy-dom
// Scrolled up a little, a message sent from this window's composer takes the thread back to its end once it's taken
// (keep-end.ts); one refused, or not answered yet, leaves it where it was put.
import { afterEach, expect, it, vi } from 'vitest'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, box, home, inFarm } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear(); vi.restoreAllMocks() })

it('follows again once a message sent from its composer is taken, not when it is refused', async () => {
  let answer!: { taken(): void; refused(): void }
  const here = home({ threads: [inFarm('1', 'One')], methods: { 'thread.send': () => new Promise((resolve, reject) => {
    answer = { taken: () => resolve({ submission: 's' }), refused: () => reject(Object.assign(new Error('No model is signed in'), { kind: 'no_model' })) }
  }) } })
  // 600 of a thread 3000 high.
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(3_000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  ui = await mountUi({ window: true, machines: [here], select: { thread: '1' } })
  await ui.until(() => Boolean(box()), 'the composer')
  const scroller = $('.thread__scroll')!
  const scrollTo = (top: number) => { scroller.scrollTop = top; scroller.dispatchEvent(new Event('scroll')) }
  scrollTo(2_400)
  scrollTo(2_370)
  const send = async (how: 'taken' | 'refused') => {
    await ui!.type('.dock .composer textarea', 'Mine')
    await ui!.key('enter')
    await ui!.until(() => box().value === '' && Boolean(answer), 'on its way')
    expect(scroller.scrollTop).toBe(2_370)
    answer[how]()
  }
  await send('refused')
  await ui.until(() => Boolean($('.composer__error')), 'why')
  expect(scroller.scrollTop).toBe(2_370)
  await send('taken')
  await ui.until(() => scroller.scrollTop === 2_400, 'back at its end')
})
