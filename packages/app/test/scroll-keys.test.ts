// @vitest-environment happy-dom
// ⌃D / ⌃U scroll the column the user is in, as the window drawn whole (mountUi) over a real daemon: a pane pressed on
// (even where nothing takes the focus) scrolls what's under the press there; the thread, its transcript; its prompt,
// the transcript too. No layout here: what scrolls is said so (its heights, overflow-y: auto).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

/** A pane of two scrolling lists, a short one and a long one, neither taking the focus. */
const lists = defineUiExtension({
  name: 'lists',
  setup(superego) {
    superego.view('lists.view', {
      title: 'Lists', context: 'thread', fits: ['pane'],
      component: () => h('div', { className: 'lists' },
        h('div', { className: 'lists__short' }, h('p', { className: 'lists__item' }, 'a short list')),
        h('div', { className: 'lists__long' }, h('p', null, 'a long list'))),
    })
  },
})

/** `el` scrolls: `height` of it shown, `content` in all. */
function scrollable(el: HTMLElement, height: number, content: number) {
  el.style.overflowY = 'auto'
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => height })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => content })
}

/** A press where the browser moves the focus off what had it, as on what doesn't take it. */
function press(el: HTMLElement, { blurs = true } = {}) {
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  if (blurs) (document.activeElement as HTMLElement | null)?.blur()
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
}

let daemon: TestDaemon
let ui: TestWindow
beforeEach(async () => { daemon = await testDaemon({ model: 'echo' }) })
afterEach(async () => { await ui?.unmount(); await daemon.close() })

it('scrolls the pane pressed on, under the press, and the transcript from the thread and its prompt', async () => {
  const thread = await daemon.thread(undefined, { title: 'scrolled' })
  await daemon.dispatch('pane.open', { thread: thread.id, kind: 'lists.view' })
  ui = await mountUi({ window: true, extensions: [lists], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.lists__short') && $('.thread__scroll') && $('.composer textarea')), 'the thread and its pane')
  const short = $('.lists__short')!, long = $('.lists__long')!, transcript = $('.thread__scroll')!
  scrollable(short, 100, 1000)
  scrollable(long, 400, 4000)
  scrollable(transcript, 600, 6000)
  const tops = () => [short.scrollTop, long.scrollTop, transcript.scrollTop]
  const keyed = (id: string) => ui.registry.router.router.log().filter((e) => e.id === id && e.source === 'keys').length

  // The prompt has the keyboard; a press in the pane's short list (which takes no focus) puts the user there.
  $('.composer textarea')!.focus()
  press($('.lists__item')!)
  await ui.key('ctrl+d')
  await ui.until(() => short.scrollTop === 50, 'the short list scrolled half its height')
  expect(tops()).toEqual([50, 0, 0])
  await ui.key('ctrl+u')
  await ui.until(() => short.scrollTop === 0, 'and back')

  // A press on the pane's own parts, the focus kept where it was (a control that keeps it): still the pane, its biggest.
  $('.composer textarea')!.focus()
  press($('[data-column]:not([data-column="thread"]) .panes__fill')!, { blurs: false })
  await ui.key('ctrl+d')
  await ui.until(() => long.scrollTop === 200, 'the long list scrolled')
  expect(tops()).toEqual([0, 200, 0])

  // Back in the thread: a press in its transcript scrolls that.
  press(transcript)
  await ui.key('ctrl+d')
  await ui.until(() => transcript.scrollTop === 300, 'the transcript scrolled')
  expect(tops()).toEqual([0, 200, 300])

  // The prompt focused from the keyboard, after a press in the pane: the transcript, as it was.
  press($('.lists__item')!)
  $('.composer textarea')!.focus()
  await ui.key('ctrl+d')
  await ui.until(() => transcript.scrollTop === 600, 'the transcript, from the prompt')
  expect(tops()).toEqual([0, 200, 600])
  expect(keyed('scroll.down')).toBe(4)
})

it('scrolls nothing for a pane with nothing to scroll in it (a web page), not the transcript', async () => {
  const thread = await daemon.thread(undefined, { title: 'still' })
  await daemon.dispatch('pane.open', { thread: thread.id, kind: 'lists.view' })
  ui = await mountUi({ window: true, extensions: [lists], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.lists__short') && $('.thread__scroll')), 'the thread and its pane')
  const transcript = $('.thread__scroll')!
  scrollable(transcript, 600, 6000)
  press($('.lists__item')!)
  await ui.key('ctrl+d')
  await ui.settle()
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(transcript.scrollTop).toBe(0)
})
