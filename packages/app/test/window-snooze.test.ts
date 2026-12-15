// @vitest-environment happy-dom
// Snoozing in the window (superego/testing's mountUi over a real daemon): from the title bar's Snooze, the window going
// on to the next thread; ⌘⇧S's choices; a time picked; All threads' Snoozed (⌥S) listing them, until when, with
// Unsnooze; a snoozed thread opened by its id no longer snoozed, one snoozed while shown saying so, with Unsnooze; and
// one back by itself marked on its line until it's looked at, or seen as it comes back while shown.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { localInput, snoozeChoices } from '../src/renderer/snooze.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const titled = () => $('.thread__title')?.textContent
const menuItem = (snooze: string) => $(`.superego-menu [data-snooze="${snooze}"]`)
const options = () => $$('.navigator [role=option]').map((li) => li.textContent ?? '')

let daemon: TestDaemon
let ui: TestWindow
beforeEach(async () => { daemon = await testDaemon({ model: 'echo' }) })
afterEach(async () => { await ui?.unmount(); await daemon.close() })

it('snoozes the thread shown from its title bar, going on to the next, and lists it in All threads’ Snoozed', async () => {
  const first = await daemon.thread(undefined, { title: 'first' })
  await daemon.thread(undefined, { title: 'second' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: first.id } })
  await ui.until(() => titled() === 'first' && Boolean($('.thread__snooze')), 'the thread, its Snooze')

  $('.thread__snooze')!.click()
  await ui.until(() => Boolean(menuItem('tomorrow')), 'the choices')
  expect($$('.superego-menu .superego-menu__text').map((el) => el.textContent)).toEqual([...snoozeChoices().map((c) => c.label), 'Pick a time…'])
  menuItem('tomorrow')!.click()
  await ui.until(() => titled() === 'second', 'on to the next thread')
  const tomorrow = snoozeChoices().find((c) => c.id === 'tomorrow')!.until
  expect((await daemon.info(first)).snoozed?.until).toBe(tomorrow)
  expect((await daemon.call<{ id: string }[]>('thread.list', {})).some((t) => t.id === first.id)).toBe(false)

  // ⌥S in All threads: the snoozed alone, until when; Unsnooze brings it back, and it leaves the list.
  await ui.key('mod+l')
  await ui.until(() => options().some((o) => o.includes('second')), 'All threads')
  expect(options().some((o) => o.includes('first'))).toBe(false)
  await ui.key('alt+s')
  await ui.until(() => options().length === 1 && options()[0]!.includes('first'), 'the snoozed thread alone')
  expect($('.navigator .is-snoozed .all-threads__ago')?.textContent).toMatch(/^until /)
  expect($('.navigator__chip[aria-pressed=true]')?.textContent).toContain('Snoozed')
  $('.all-threads__unsnooze')!.click()
  await ui.until(() => options().length === 0 && $('.palette__none')?.textContent === 'Nothing snoozed', 'unsnoozed, gone from Snoozed')
  expect((await daemon.info(first)).snoozed).toBeUndefined()
  await ui.key('alt+s')
  await ui.until(() => options().some((o) => o.includes('first')) && options().some((o) => o.includes('second')), 'back with the rest')
})

it('snoozes from ⌘⇧S until needed; one opened is no longer snoozed; one snoozed while shown says so, with Unsnooze', async () => {
  const first = await daemon.thread(undefined, { title: 'first' })
  const second = await daemon.thread(undefined, { title: 'second' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: second.id } })
  await ui.until(() => titled() === 'second', 'the thread')

  await ui.key('mod+shift+s')
  await ui.until(() => Boolean($('.snooze-picker')), 'the choices')
  await ui.type('.snooze-picker .palette__input', 'needed')
  await ui.key('enter')
  await ui.until(() => !$('.snooze-picker') && titled() === 'first', 'snoozed, on to the next')
  const snoozed = (await daemon.info(second)).snoozed
  expect(snoozed).toBeDefined()
  expect(snoozed!.until).toBeUndefined()

  // The palette: the window's Snooze…, not the daemon's (which doesn't go on to the next); no Unsnooze on one not snoozed.
  const commands = () => $$('.palette__list li').map((li) => li.textContent ?? '')
  await ui.key('mod+k')
  await ui.until(() => commands().some((c) => c.startsWith('Snooze…')), 'the palette')
  expect(commands().filter((c) => /snooze/i.test(c) && !c.startsWith('Snooze…'))).toEqual([])
  await ui.key('escape')
  await ui.until(() => !$('.palette__input'), 'the palette closed')

  // Opened by its id, idle as it is: attended to, so no longer snoozed, nor marked.
  await ui.select({ thread: second.id })
  await ui.until(() => titled() === 'second', 'shown')
  await daemon.until(async () => { const info = await daemon.info(second); return !info.snoozed && !info.unsnoozed }, 'unsnoozed by opening it')
  await ui.until(() => !$('.titlebar__snoozed') && Boolean($('.thread__snooze')), 'its Snooze back')

  // Snoozed from elsewhere while it's shown: it says so, with the palette's Unsnooze and no Snooze….
  await daemon.call('thread.snooze', { thread: second.id })
  await ui.until(() => $('.titlebar__snoozed')?.textContent === 'Snoozed until needed', 'shown, snoozed')
  expect($('.thread__snooze')).toBeNull()
  await ui.key('mod+k')
  await ui.until(() => commands().some((c) => c.startsWith('Unsnooze')), 'Unsnooze in the palette')
  expect(commands().filter((c) => /snooze/i.test(c))).toEqual([commands().find((c) => c.startsWith('Unsnooze'))])
  await ui.key('escape')
  await ui.until(() => !$('.palette__input'), 'the palette closed')
  $('.thread__unsnooze')!.click()
  await ui.until(() => !$('.titlebar__snoozed') && Boolean($('.thread__snooze')), 'unsnoozed, its Snooze back')
  expect((await daemon.info(second)).snoozed).toBeUndefined()
  expect(first.id).not.toBe(second.id)
})

it('snoozes till a time picked, refusing one past', async () => {
  const thread = await daemon.thread(undefined, { title: 'later' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.thread__snooze')), 'its Snooze')
  $('.thread__snooze')!.click()
  await ui.until(() => Boolean(menuItem('pick')), 'the choices')
  menuItem('pick')!.click()
  await ui.until(() => Boolean($('.snooze-time__field')), 'the field')
  const field = $('.snooze-time__field') as HTMLInputElement
  const set = async (value: string) => {
    await ui.type('.snooze-time__field', value)
    await ui.until(() => field.value === value, `the field at ${value}`)
  }
  const snooze = () => $$('.snooze-time button').find((b) => b.textContent === 'Snooze')!.click()
  await set(localInput(Date.now() - 60 * 60_000))
  snooze()
  await ui.until(() => $('.snooze-time__problem')?.textContent === 'That time has passed', 'a time past refused')
  const when = new Date(Date.now() + 2 * 24 * 60 * 60_000)
  when.setSeconds(0, 0)
  await set(localInput(when.getTime()))
  snooze()
  await ui.until(() => !$('.snooze-time'), 'closed')
  await daemon.until(async () => (await daemon.info(thread)).snoozed?.until === when.getTime(), 'snoozed till then')
})

it('marks a thread back by itself until it’s looked at', async () => {
  const back = await daemon.thread(undefined, { title: 'back' })
  const other = await daemon.thread(undefined, { title: 'other' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: other.id } })
  await daemon.call('thread.snooze', { thread: back.id, until: Date.now() + 600 })
  await daemon.until(async () => (await daemon.info(back)).unsnoozed?.woke === 'time', 'back at its time')
  // Its line, at the sidebar's foot (outside any project), unfolded.
  await ui.until(() => Boolean($('.psb-foot__head')), 'the foot’s threads')
  if ($('.psb-foot__head')!.getAttribute('aria-expanded') !== 'true') $('.psb-foot__head')!.click()
  const line = () => $$('.psb-foot .psb-other').find((el) => el.querySelector('.psb-other__title')?.textContent === 'back')
  await ui.until(() => Boolean(line()?.querySelector('.snooze-back[data-woke="time"]')), 'marked')
  expect(line()!.querySelector('.snooze-back')!.getAttribute('aria-label')).toMatch(/^Back from snooze at /)
  // Looked at: the mark goes.
  line()!.click()
  await ui.until(() => titled() === 'back', 'shown')
  await daemon.until(async () => !(await daemon.info(back)).unsnoozed, 'seen')
  await ui.until(() => !line()?.querySelector('.snooze-back'), 'no longer marked')
})

it('marks one seen that comes back by itself while it’s shown', async () => {
  const shown = await daemon.thread(undefined, { title: 'shown' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: shown.id } })
  await ui.until(() => titled() === 'shown', 'shown')
  // Snoozed from elsewhere while it's shown: it stays shown, saying so.
  await daemon.call('thread.snooze', { thread: shown.id, until: Date.now() + 600 })
  await ui.until(() => Boolean($('.titlebar__snoozed')), 'saying it’s snoozed')
  await daemon.until(async () => !(await daemon.info(shown)).snoozed, 'back at its time')
  await daemon.until(async () => !(await daemon.info(shown)).unsnoozed, 'seen, as it’s shown')
  await ui.until(() => !$('.titlebar__snoozed'), 'no longer saying so')
})
