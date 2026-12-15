// @vitest-environment happy-dom
// The window drawn whole (superego/testing's mountUi) over a real daemon, driven by its keys: ⌘K for commands only,
// placing a view and resetting the layout from it; ⌘L to go to a thread; the action log of what ran and from where; back
// and forward through the threads shown.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const titled = () => $('.thread__title')?.textContent

/** A view of the window's that fits beside a thread and in a pane, put nowhere until asked. */
const notes = defineUiExtension({
  name: 'notes',
  setup(superego) {
    superego.view('notes.view', { title: 'Notes', context: 'thread', fits: ['beside', 'pane'], component: () => 'the notes' })
  },
})

let daemon: TestDaemon
let ui: TestWindow
beforeEach(async () => { daemon = await testDaemon({ model: 'echo' }) })
afterEach(async () => { await ui?.unmount(); await daemon.close() })

it('keeps ⌘K to commands, and ⌘L finds a thread by name and opens it', async () => {
  await daemon.thread('hello from a test', { title: 'hello there' })
  await daemon.thread(undefined, { title: 'another' })
  ui = await mountUi({ window: true, machines: [daemon] })
  await ui.key('mod+k')
  await ui.until(() => Boolean($('.palette__input')), 'the palette')
  expect($$('.palette__list li').length).toBeGreaterThan(0)
  expect($$('.palette__list li').some((li) => li.textContent?.includes('hello there'))).toBe(false)
  await ui.key('escape')
  await ui.until(() => !$('.palette__input'), 'the palette closed')

  await ui.key('mod+l')
  await ui.until(() => Boolean($('.navigator .palette__input')), 'All threads')
  await ui.type('.navigator .palette__input', 'hello')
  await ui.until(() => Boolean($('.palette__list li.is-active')?.textContent?.includes('hello there')), 'the thread found')
  await ui.key('enter')
  await ui.until(() => !$('.palette__input') && titled() === 'hello there', 'the thread opened')
})

it('shows a view where it fits and isn’t from ⌘K, and resets the layout from it', async () => {
  const thread = await daemon.thread(undefined, { title: 'placed' })
  ui = await mountUi({ window: true, extensions: [notes], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => titled() === 'placed', 'the thread shown')
  const pick = async (query: string, title: string) => {
    await ui.key('mod+k')
    await ui.until(() => Boolean($('.palette__input')), 'the palette')
    await ui.type('.palette__input', query)
    await ui.until(() => Boolean($('.palette__list li.is-active')?.textContent?.includes(title)), title)
    await ui.key('enter')
  }
  await pick('show notes beside', 'Show Notes beside the thread')
  await ui.until(() => $('.app__beside')?.textContent?.includes('the notes') === true, 'the notes beside the thread')
  expect(ui.placed('beside', { thread: thread.id })).toContain('notes.view')
  await pick('reset layout', 'Reset layout')
  await ui.until(() => !$('.app__beside'), 'the layout reset')
  expect(ui.placed('beside', { thread: thread.id })).not.toContain('notes.view')
})

it('moves a view from its menu: beside the thread to a pane, and back', async () => {
  const thread = await daemon.thread(undefined, { title: 'moved' })
  ui = await mountUi({ window: true, extensions: [notes], machines: [daemon], select: { thread: thread.id }, layout: { place: { 'notes.view': 'beside' } } })
  await ui.until(() => Boolean($('.app__beside .placed-view[data-view="notes.view"]')), 'the notes beside the thread')
  const moveTo = async (button: string, place: string) => {
    $(button)!.click()
    await ui.until(() => $$('.view-menu .superego-menu__item').some((i) => i.textContent === 'Move to'), 'the view menu')
    $$('.view-menu .superego-menu__item').find((i) => i.textContent === 'Move to')!.click()
    await ui.until(() => Boolean($(`.view-menu__places [data-place="${place}"]`)), `Move to ${place}`)
    $(`.view-menu__places [data-place="${place}"]`)!.click()
    await ui.settle()
  }
  await moveTo('.placed-view[data-view="notes.view"] .view-menu__button', 'pane')
  await ui.until(() => $('.panes__column:not(.panes__column--thread)')?.textContent?.includes('the notes') === true && !$('.app__beside'), 'the notes in a pane')
  expect(ui.placed('pane', { thread: thread.id })).toContain('notes.view')
  await moveTo('.panes__tab .view-menu__button', 'beside')
  await ui.until(() => Boolean($('.app__beside')?.textContent?.includes('the notes')) && !$('.panes__column:not(.panes__column--thread)'), 'the notes beside the thread again')
  expect(ui.placed('beside', { thread: thread.id })).toContain('notes.view')
})

/** Two more views that open as panes, for ⌘⇧P to pick between. */
const boards = defineUiExtension({
  name: 'boards',
  setup(superego) {
    superego.view('boards.todo', { title: 'Todos', context: 'thread', fits: ['pane'], component: () => 'the todos' })
    superego.view('boards.timeline', { title: 'Timeline', context: 'thread', fits: ['pane'], component: () => 'the timeline' })
  },
})

it('picks a pane to open with ⌘⇧P, from those the pane menu has, and only with a thread shown', async () => {
  const thread = await daemon.thread(undefined, { title: 'paned' })
  ui = await mountUi({ window: true, extensions: [notes, boards], machines: [daemon], layout: { place: { 'notes.view': 'pane', 'boards.todo': 'pane', 'boards.timeline': 'pane' } } })
  // No thread shown: nothing to open a pane beside.
  await ui.key('mod+shift+p')
  await ui.settle()
  expect($('.pane-picker')).toBeNull()

  await ui.select({ thread: thread.id })
  await ui.until(() => titled() === 'paned', 'the thread shown')
  await ui.key('mod+shift+p')
  await ui.until(() => Boolean($('.pane-picker .palette__input')), 'the pane picker')
  const listed = () => $$('.pane-picker .palette__list li').map((li) => li.textContent)
  expect(listed()).toEqual(expect.arrayContaining(['Notes', 'Todos', 'Timeline']))
  // Every row in the picker has an icon (its own, or the fallback when a kind declares none).
  expect($$('.pane-picker .palette__list li .palette__glyph svg').length).toBe(listed().length)
  await ui.type('.pane-picker .palette__input', 'tim')
  await ui.until(() => listed().join() === 'Timeline', 'narrowed to Timeline')
  await ui.key('enter')
  await ui.until(() => !$('.pane-picker') && $('.panes__column:not(.panes__column--thread)')?.textContent?.includes('the timeline') === true, 'Timeline open beside the thread')

  // Its key is the user's to change.
  await ui.dispatch('app.settings.set', { key: 'app.keys', value: { 'pane.pick': 'mod+shift+o' } })
  await ui.key('mod+shift+o')
  await ui.until(() => Boolean($('.pane-picker')), 'the pane picker on its new key')
  await ui.key('escape')
  await ui.until(() => !$('.pane-picker'), 'the pane picker closed')

  // The header's Open in pane menu shows an icon on every item too.
  $('.thread__panes')!.click()
  await ui.until(() => $$('.pane-open-menu .superego-menu__item').length >= 3, 'the pane menu')
  expect($$('.pane-open-menu .superego-menu__item .superego-menu__text > svg').length).toBe($$('.pane-open-menu .superego-menu__item').length)
})

it('logs what ran through the router, with where it came from', async () => {
  await daemon.thread(undefined, { title: 'logged' })
  ui = await mountUi({ window: true, machines: [daemon] })
  await ui.key('mod+/')
  await ui.key('mod+/')
  await ui.key('mod+l')
  await ui.until(() => Boolean($('.navigator .palette__input')), 'All threads')
  await ui.type('.navigator .palette__input', 'logged')
  await ui.until(() => Boolean($('.palette__list li.is-active')?.textContent?.includes('logged')), 'the thread found')
  await ui.key('enter')
  await ui.until(() => titled() === 'logged', 'the thread opened')
  await ui.key('mod+k')
  await ui.type('.palette__input', 'action log')
  await ui.until(() => Boolean($('.palette__list li.is-active')), 'the log found')
  await ui.key('enter')
  const rows = () => $$('.action-log__table tr').map((tr) => tr.textContent ?? '')
  await ui.until(() => rows().some((r) => r.includes('app.sidebar') && r.includes('keys')), 'the key press logged')
  expect(rows().some((r) => r.includes('thread.select') && r.includes('all threads'))).toBe(true)
  await ui.key('escape')
  await ui.until(() => !$('.action-log'), 'the log closed')
})

it('goes back and forward through the threads shown, by key and by its buttons', async () => {
  const [first, second] = [await daemon.thread(undefined, { title: 'first' }), await daemon.thread(undefined, { title: 'second' })]
  ui = await mountUi({ window: true, machines: [daemon] })
  await ui.select({ thread: first.id })
  await ui.select({ thread: second.id })
  await ui.until(() => titled() === 'second', 'the second shown')
  const back = () => $('.app__back') as HTMLButtonElement
  const forward = () => $('.app__forward') as HTMLButtonElement
  expect([back().disabled, forward().disabled]).toEqual([false, true])
  await ui.key('mod+[')
  await ui.until(() => titled() === 'first' && !forward().disabled, 'back to the first')
  await ui.key('mod+]')
  await ui.until(() => titled() === 'second' && forward().disabled, 'forward again')
  back().click()
  await ui.until(() => titled() === 'first', 'the back button')
  forward().click()
  await ui.until(() => titled() === 'second', 'the forward button')
})

it("adds the archived threads to ⌘L's All threads on ⌥A, after the rest, and opens one picked", async () => {
  await daemon.thread(undefined, { title: 'live reconcile' })
  const old = await daemon.thread(undefined, { title: 'old reconcile' })
  await daemon.call('thread.archive', { thread: old.id })
  ui = await mountUi({ window: true, machines: [daemon] })
  const options = () => $$('.navigator [role=option]').map((li) => li.textContent ?? '')
  await ui.key('mod+l')
  await ui.until(() => options().some((o) => o.includes('live reconcile')), 'All threads')
  expect(options().some((o) => o.includes('old reconcile'))).toBe(false)
  expect($('.navigator__chip[aria-pressed=true]')).toBeNull()
  // ⌃T there is All threads' (threads only), not the window's.
  await ui.key('ctrl+t')
  expect($('.navigator .palette__input')?.getAttribute('placeholder')).toBe('Threads')
  expect($('.navigator__chip[aria-pressed=true]')?.textContent).toContain('Threads')
  await ui.key('ctrl+t')
  expect($('.navigator__chip[aria-pressed=true]')).toBeNull()

  // ⌥A from the field: in, muted, under its heading, after the live ones; again: out.
  await ui.key('alt+a')
  await ui.until(() => options().some((o) => o.includes('old reconcile')), 'the archived thread listed')
  expect($$('.navigator [role=option]').at(-1)?.classList.contains('is-archived')).toBe(true)
  expect($$('.navigator .palette__group').map((h) => h.textContent)).toContain('Archived')
  expect($('.navigator__chip[aria-pressed=true]')?.textContent).toContain('Archived')
  expect(document.activeElement).toBe($('.navigator .palette__input'))
  await ui.key('alt+a')
  await ui.until(() => !options().some((o) => o.includes('old reconcile')), 'the archived thread left out again')

  // Its chip does as its key; searched, the archived match comes after the live one.
  await ui.window!.click('.navigator__foot > .navigator__chip:last-child')
  await ui.type('.navigator .palette__input', 'reconcile')
  await ui.until(() => options().length === 2, 'both found')
  expect(options()[0]).toContain('live reconcile')
  expect(options()[1]).toContain('old reconcile')
  await ui.key('down')
  await ui.key('enter')
  await ui.until(() => !$('.navigator') && titled() === 'old reconcile', 'the archived thread opened')

  // Each opening starts without them.
  await ui.key('mod+l')
  await ui.until(() => options().some((o) => o.includes('live reconcile')), 'All threads again')
  expect(options().some((o) => o.includes('old reconcile'))).toBe(false)
})

it('takes a key in ⌘L once: the field’s own there, the window’s where its mod shortcut has the key (off macOS)', async () => {
  for (const title of ['one', 'two', 'three']) await daemon.thread(undefined, { title })
  ui = await mountUi({ window: true, machines: [daemon] })
  const mac = navigator.platform.startsWith('Mac')
  const lit = () => $$('.navigator [role=option]').findIndex((li) => li.classList.contains('is-active'))
  const keyed = (id: string) => ui.registry.router.router.log().filter((e) => e.id === id && e.source === 'keys').length
  await ui.key('mod+l')
  await ui.until(() => lit() === 0, 'the navigator')
  // ⌃J moves: no mod shortcut has J.
  await ui.key('ctrl+j')
  expect(lit()).toBe(1)
  // ⌃D moves ten (to the last), and isn't the window's ⌃D (scroll down) too: what has the focus took it.
  await ui.key('ctrl+d')
  expect(lit()).toBe($$('.navigator [role=option]').length - 1)
  expect(keyed('scroll.down')).toBe(0)
  if (mac) {
    // ⌃K is the navigator's; ⌘K the palette.
    await ui.key('ctrl+k')
    expect(lit()).toBe($$('.navigator [role=option]').length - 2)
    expect(keyed('app.palette')).toBe(0)
  } else {
    // Ctrl+K is mod+K, the palette's: the navigator doesn't move on it.
    const before = lit()
    await ui.key('ctrl+k')
    await ui.until(() => keyed('app.palette') === 1, 'the palette from Ctrl+K')
    expect($('.navigator') ? lit() : before).toBe(before)
  }
})

it('groups ⌘K by what its commands act on while browsing, one list searched', async () => {
  const thread = await daemon.thread(undefined, { title: 'grouped' })
  ui = await mountUi({ window: true, extensions: [notes], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => titled() === 'grouped', 'the thread shown')
  await ui.key('mod+k')
  await ui.until(() => Boolean($('.palette__input')), 'the palette')
  const headings = () => $$('.palette__group').map((h) => h.textContent)
  expect(headings()).toEqual(['This thread', 'Views'])
  // The rows under a heading come after it, and the keys go through them in the order shown.
  const rows = $$('.palette__list li')
  const firstThread = rows.findIndex((li) => li.textContent === 'This thread') + 1
  expect(rows[firstThread]?.getAttribute('role')).toBe('option')
  await ui.type('.palette__input', 'show notes')
  await ui.until(() => headings().length === 0, 'one list, searched')
  expect($('.palette__list li.is-active')?.textContent).toContain('Show Notes')
})

it('says in the window what a command run from ⌘K failed on', async () => {
  const broken = defineUiExtension({
    name: 'broken',
    setup(superego) { superego.action(defineWindowAction({ id: 'broken.run', title: 'Break things', run: () => { throw new Error('it broke') } })) },
  })
  ui = await mountUi({ window: true, machines: [daemon], extensions: [broken] })
  await ui.key('mod+k')
  await ui.until(() => Boolean($('.palette__input')), 'the palette')
  await ui.type('.palette__input', 'Break things')
  await ui.until(() => $$('.palette__list li').some((li) => li.textContent?.startsWith('Break things')), 'the command')
  await ui.key('enter')
  await ui.until(() => Boolean($$('.superego-dialog, [role=dialog]').find((d) => d.textContent?.includes('Couldn’t run “Break things”: it broke'))), 'said')
})
