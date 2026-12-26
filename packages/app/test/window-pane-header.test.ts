// @vitest-environment happy-dom
// A file's header: in a pane, in its tab beside its title (one head, not a bar under the tab), saying only the folder
// the tab's file name is in; drawn outside a pane, a bar of its own with the whole path. On a phone, the tabs'
// thumb follows the row of columns as it scrolls.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  localStorage.clear()
})

const files = { 'file.read': () => ({ content: '# Check-up\n' }), 'file.watch': () => ({ sub: 'w1', content: '# Check-up\n' }), 'image.read': () => { throw new Error('no image here') } }
const paned = (panes: { id: string; kind: string; params: { path: string } }[]) =>
  fakeMachine({ threads: [testThread({ id: 'paned', title: 'paned', cwd: '/work', panes })], methods: files })

it('puts an editor pane’s path, modes and save note in its tab, the folder only', async () => {
  ui = await mountUi({ window: true, machines: [paned([{ id: 'e1', kind: 'editor', params: { path: 'docs/CHECKUP.md' } }])], select: { thread: 'paned' } })
  await ui.until(() => Boolean($('[data-column="e1"] .panes__tab .file-editor__mode')), 'the modes in the tab')
  const tab = $('[data-column="e1"] .panes__tab')!
  expect(tab.querySelector('.panes__label')?.textContent).toBe('CHECKUP.md')
  expect(tab.querySelector('.pane-header__note')?.textContent).toBe('docs/')
  expect($('[data-column="e1"] .panes__body .pane-bar')).toBeNull()
})

it('says nothing of a folder for a file in the thread’s own, and puts an image’s header in its tab too', async () => {
  ui = await mountUi({ window: true, machines: [paned([{ id: 'e1', kind: 'editor', params: { path: 'CHECKUP.md' } }, { id: 'i1', kind: 'editor', params: { path: 'shots/wide.png' } }])], select: { thread: 'paned' } })
  await ui.until(() => Boolean($('[data-column="e1"] .panes__tab .file-editor__mode') && $('[data-column="i1"] .panes__tab .image-file__size')), 'both headers in their tabs')
  expect($('[data-column="e1"] .panes__tab .pane-header__note')?.textContent).toBe('')
  expect($('[data-column="i1"] .panes__tab .pane-header__note')?.textContent).toBe('shots/')
  expect($('.panes__body .pane-bar')).toBeNull()
})

it('draws a bar with the whole path outside a pane', async () => {
  ui = await mountUi({ machines: [paned([])] })
  const editor = await ui.render({ thread: 'paned', pane: { kind: 'editor', params: { path: 'docs/CHECKUP.md' } } })
  await ui.until(() => Boolean(editor.find('.pane-bar .file-editor__mode')), 'the bar')
  expect(editor.find('.pane-bar .pane-header__note')?.textContent).toBe('docs/CHECKUP.md')
  const image = await ui.render({ thread: 'paned', pane: { kind: 'editor', params: { path: 'shots/wide.png' } } })
  await ui.until(() => Boolean(image.find('.image-file .pane-bar .image-file__size')), 'the image’s bar')
  expect(image.find('.image-file .pane-bar .pane-header__note')?.textContent).toBe('shots/wide.png')
})

it('glides the phone’s tabs’ thumb with the row as it scrolls, each tab’s width as it gets there', async () => {
  // Laid out as a phone would: three cards in a 400 row, 1100 long (pane-layout.ts's phoneWidths), resting at 0, 350
  // (the middle one centred) and 700 (the row's end); a tab 10px a letter, the track's 2px padding before the first.
  const tabWidth = (el: HTMLElement) => (el.textContent ?? '').length * 10
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? 400 : 0 })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.panes') ? 1100 : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('.strip__tab') ? tabWidth(this) : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.matches('.strip__tab')) return 0
    const before = [...this.parentElement!.querySelectorAll<HTMLElement>(':scope > .strip__tab')]
    return 2 + before.slice(0, before.indexOf(this)).reduce((sum, tab) => sum + tabWidth(tab), 0)
  })
  ui = await mountUi({ window: true, narrow: true, select: { thread: 'paned' },
    machines: [paned([{ id: 'a', kind: 'editor', params: { path: 'a.md' } }, { id: 'b', kind: 'editor', params: { path: 'longer-name.md' } }])] })
  await ui.until(() => Boolean($('.strip--narrow .strip__thumb')) && $('.panes')!.clientWidth === 400, 'the tabs')
  const thumb = () => ({ left: Number(/translate3d\(([-\d.]+)px/.exec($('.strip__thumb')!.style.transform)?.[1]), width: parseFloat($('.strip__thumb')!.style.width) })
  const row = $('.panes--narrow')!
  let left = 0
  Object.defineProperty(row, 'scrollLeft', { configurable: true, get: () => left, set: (to: number) => { left = to } })
  const scrollTo = async (to: number) => { left = to; row.dispatchEvent(new Event('scroll')); await ui!.settle() }

  // Thread (60 wide, at 2), a.md (40, at 62), longer-name.md (140, at 102): on each as the row rests on its card,
  // halfway between two halfway between their rests.
  await scrollTo(0)
  expect(thumb()).toEqual({ left: 2, width: 60 })
  await scrollTo(175)
  expect(thumb()).toEqual({ left: 32, width: 50 })
  await scrollTo(350)
  expect(thumb()).toEqual({ left: 62, width: 40 })
  await scrollTo(525)
  expect(thumb()).toEqual({ left: 82, width: 90 })
  await scrollTo(700)
  expect(thumb()).toEqual({ left: 102, width: 140 })
  // A rubber band past either end: it stays in the track.
  await scrollTo(950)
  expect(thumb()).toEqual({ left: 102, width: 140 })
  await scrollTo(-60)
  expect(thumb()).toEqual({ left: 2, width: 60 })
})
