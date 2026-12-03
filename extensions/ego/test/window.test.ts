// @vitest-environment happy-dom
// Ego in the window, over a real daemon: its word on first-run setup (what to ask it for, where it is, a way in), the
// rail's button breathing meanwhile; gone when Ego is switched off there.
import { afterEach, expect, it } from 'vitest'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superego/sdk/testing'
import { defineUiExtension, h, HomeRow, HomeSection, useAllThreads, useHomeAsk, useSelection, type SlotProps } from '@superego/app/ui'
import { ego } from '../src/daemon.ts'
import egoUi from '../src/ui.tsx'
import { ONBOARDED, type SettingsSnapshot } from '@superego/protocol'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await daemon?.close()
  daemon = undefined
})

it('says on setup what to ask Ego for and where it is, beckons from the rail, and opens it', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [ego()] })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [egoUi] })
  await ui.registry.router.dispatch('app.setup')
  // On the model that works, with the welcome and the extensions' switches after it (there while it looks, too).
  await ui.until(() => Boolean($('.setup__bubble')) && Boolean($('.ego__welcome')), 'the model saying hi, and the welcome')
  expect($('.ego__welcome p')!.textContent).toBe('Tell Superego test what you want — a tool, a pane, a board — and it builds it for you. It lives at the top of the rail.')
  expect($('.setup__extensions')).not.toBeNull()
  expect($('.ego__button')!.classList.contains('ego__button--beckon')).toBe(true)

  $$('.ego__welcome button').find((b) => b.textContent === 'Open Superego test')!.click()
  await ui.until(() => !$('.setup'), 'setup put away for Ego')
  expect($('.ego__button')!.classList).toContain('is-on')
  expect($('.ego__button')!.classList.contains('ego__button--beckon')).toBe(false)
})

it('goes from setup when Ego is switched off there', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [ego()] })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [egoUi] })
  await ui.registry.router.dispatch('app.setup')
  await ui.until(() => Boolean($('.ego__welcome')), 'the welcome')
  // The extensions' list comes after the welcome, once their settings are listed: wait for its link, not the welcome.
  const showAll = () => $$('.setup__extensions .setup__link').find((b) => b.textContent?.startsWith('Show all'))
  await ui.until(() => Boolean(showAll()), 'Show all')
  showAll()!.click()
  await ui.until(() => Boolean($('[data-extension="ego"] [role="switch"]')), 'the switches')
  $('[data-extension="ego"] [role="switch"]')!.click()
  await ui.until(() => !$('.ego__welcome'), 'the welcome gone')
  expect((await daemon.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.values['extensions.ego']).toBe(false)
  expect($('[data-extension="ego"] [role="switch"]')!.getAttribute('aria-checked')).toBe('false')
})

/** A Home section of every listed thread, each row's button asking Ego to look at it. */
const listing = defineUiExtension({
  name: 'listing',
  setup(superego) {
    superego.slot('home.section', ({ machines }: SlotProps['home.section']) => {
      const threads = useAllThreads()
      const { select } = useSelection()
      const ask = useHomeAsk()
      const all = machines.flatMap((m) => (threads[m.id] ?? []).map((t) => ({ m, t })))
      if (!all.length) return null
      return h(HomeSection, {
        title: 'Listed', chip: 'listed', count: all.length,
        children: all.map(({ m, t }) => h(HomeRow, {
          key: t.id, title: t.title, onClick: () => select({ machine: m.id, thread: t.id }),
          ...(ask ? { action: { label: 'Look', onClick: () => ask.ask(`Look at ${ask.ref(m.id, t.id)}`) } } : {}),
        })),
      })
    })
  },
})

const prompt = () => $<HTMLTextAreaElement>('.dock .composer textarea')

it("is Home: the briefing while its conversation is empty, a row's ask in its composer, and a row going to its thread", async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [ego()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  const other = await daemon.thread(undefined, { title: 'Other work' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [egoUi, listing] })
  await ui.until(() => Boolean($('.ego__button')), "Ego's button")
  $('.ego__button')!.click()
  await ui.until(() => Boolean($('.thread .home .home-section')), 'Home on its page')
  expect($$('.thread .home-row__title').map((r) => r.textContent)).toEqual(['Other work'])
  expect($$('[role="progressbar"], [aria-busy="true"]')).toEqual([])
  expect($$('.ego-modes .superego-segmented__item').map((b) => b.textContent)).toEqual(['Ask Superego test', 'New thread'])

  $('.thread .home-row__action')!.click()
  await ui.until(() => prompt()?.value === `Look at @thread:${other.id}`, "the row's ask in the composer")
  $('.thread .home-row__button')!.click()
  await ui.until(() => $('.thread__title')?.textContent === 'Other work', 'the row went to its thread')
})

it('folds Home into a strip once you talk to it, and starts a thread of its own in New thread', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [ego()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  await daemon.thread(undefined, { title: 'Other work' })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [egoUi, listing] })
  await ui.until(() => Boolean($('.ego__button')), "Ego's button")
  $('.ego__button')!.click()
  await ui.until(() => Boolean($('.thread .home')), 'the briefing')
  await ui.type('.dock .composer textarea', 'Hello')
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread .home-strip .home-chip')) && !$('.thread .home'), 'the strip, once talking')
  expect($('.home-chip')!.textContent).toBe('1listed')

  $$('.ego-modes .superego-segmented__item').find((b) => b.textContent === 'New thread')!.click()
  await ui.until(() => prompt()?.placeholder === 'What should a new thread work on?', 'New thread mode')
  await ui.type('.dock .composer textarea', 'Tidy the changelog')
  await ui.key('enter')
  await ui.until(() => Boolean($('.thread__title')) && $('.thread__title')!.textContent !== 'Ego' && !$('.ego-modes'), 'the new thread shown')
  const threads = await daemon.call<{ title: string }[]>('thread.list', {})
  expect(threads.map((t) => t.title)).toHaveLength(2)
})

it('starts a thread of its own with ⌘⏎ from Ask, leaving Ego its conversation', async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [ego()] })
  await daemon.call('settings.set', { key: ONBOARDED, value: true })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [egoUi] })
  await ui.until(() => Boolean($('.ego__button')), "Ego's button")
  $('.ego__button')!.click()
  await ui.until(() => Boolean($('.ego-modes')), "Ego's composer")
  await ui.type('.dock .composer textarea', 'Write the release notes')
  await ui.key('mod+enter')
  await ui.until(() => Boolean($('.thread__title')) && !$('.ego-modes'), 'the new thread shown')
  const threads = await daemon.call<{ title: string }[]>('thread.list', {})
  expect(threads).toHaveLength(1)
})
