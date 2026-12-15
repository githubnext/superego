// @vitest-environment happy-dom
// Threads held in the sidebar, in a window: ⌘-click holds the thread shown and the one clicked, the rows looking
// selected (the last one ringed), the bundle in the thread's place with a card each, the last on top, and "2 threads"
// in the title bar; ⇧-click adds the rows between, across projects; a plain click or Esc lets go. Archive all archives
// each, says so with Undo (which unarchives them and holds them again), and says which failed; Snooze all, from the
// threads' own snooze choices (Pick a time… too), the same.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { FEATURES, type Project, type ThreadInfo } from '@superegotools/protocol'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const project = (id: string, name: string, createdAt: number): Project =>
  ({ id, name, settings: {}, conversationProfile: 'lead', createdAt, updatedAt: createdAt, paths: [`/dev/${id}`], icon: '🧾' })
const inside = (id: string, where: string, rest: Partial<ThreadInfo> = {}) => testThread({
  id, title: `${id} title`, cwd: `/dev/${where}`, project: { root: `/dev/${where}`, name: where, id: where }, createdAt: now - 60_000, activeAt: now - 60_000, profile: null, ...rest,
})
const THREADS = [
  inside('a', 'site', { createdAt: now - 3_000 }), inside('b', 'site', { createdAt: now - 2_000, status: { state: 'done', msg: 'Shipped the fix.' } }),
  inside('c', 'tuna', { createdAt: now - 1_000 }),
]
/** The fake's threads as it lists them, archiving, unarchiving, and refusing `refuse`. */
let refuse: string | undefined
/** What the window asked the machine to run, as `<action>:<thread>`. */
const ran = (m: ReturnType<typeof machine>, id: string) => m.calls.filter((c) => c.method === 'action.run' && c.params.id === id).map((c) => String(c.params.params.thread)).sort()
const machine = () => {
  let threads = THREADS
  const m = fakeMachine({
    threads, features: [...FEATURES],
    values: { projects: [project('site', 'Site', 2), project('tuna', 'Tuna', 1)] as never },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'profile.ui': () => ({ hash: 'none', entries: [] }),
      'thread.archive': ({ thread }: { thread: string }) => {
        if (thread === refuse) throw new Error('it’s busy')
        threads = threads.filter((t) => t.id !== thread)
        m.setThreads(threads)
        return null
      },
      'thread.snooze': ({ thread }: { thread: string }) => {
        if (thread === refuse) throw new Error('it’s busy')
        threads = threads.filter((t) => t.id !== thread)
        m.setThreads(threads)
        return null
      },
      'thread.unsnooze': ({ thread }: { thread: string }) => {
        if (thread === refuse) throw new Error('it’s busy')
        threads = [...threads, THREADS.find((t) => t.id === thread)!]
        m.setThreads(threads)
        return null
      },
      'thread.unarchive': ({ thread }: { thread: string }) => {
        threads = [...threads, THREADS.find((t) => t.id === thread)!]
        m.setThreads(threads)
        return null
      },
    },
  })
  return m
}
const line = (id: string) => $(`.psb [data-hold="local/${id}"]`)!
const click = (el: HTMLElement, mods: MouseEventInit = {}) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...mods }))
const cards = () => $$('.bundle__slot:not(.is-leaving) .bundle__name').map((el) => el.textContent)
const crumb = () => $('.app__titlebar .titlebar__title')?.textContent

it('holds threads by ⌘- and ⇧-click, shows them as a bundle, and lets go', async () => {
  const m = machine()
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'a' } })
  await ui.until(() => Boolean($('.psb [data-hold="local/c"]')), 'the threads in the sidebar')

  click(line('b'), { metaKey: true })
  await ui.until(() => Boolean($('.bundle')), 'the bundle')
  // The last one picked on top, its row ringed; the thread shown held with it.
  expect(cards()).toEqual(['b title', 'a title'])
  expect(crumb()).toBe('2 threads')
  expect($('.bundle__count')?.textContent).toBe('2 threads')
  expect(line('a').classList.contains('is-held')).toBe(true)
  expect(line('b').classList.contains('is-top')).toBe(true)
  // A card says what ThreadInfo has: project, word, its recap.
  expect($('.bundle__slot[data-held="local/b"] .bundle__where')?.textContent).toContain('Done')
  expect($('.bundle__slot[data-held="local/b"] .bundle__said')?.textContent).toBe('Shipped the fix.')
  expect($('.thread')).toBeNull()

  // ⇧-click: the rows between, into the next project.
  click(line('c'), { shiftKey: true })
  await ui.until(() => cards().length === 3, 'three held')
  // (Site's threads newest first: b, then a.)
  expect(cards()).toEqual(['c title', 'a title', 'b title'])

  // Dropped by ⌘-click; Esc lets go of the rest.
  click(line('b'), { metaKey: true })
  await ui.until(() => cards().join() === 'c title,a title', 'b dropped')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await ui.until(() => !$('.bundle') && !$('.psb .is-held'), 'let go')
  expect(crumb()).not.toBe('2 threads')

  // A plain click lets go too, and opens the row as ever.
  click(line('b'), { metaKey: true })
  await ui.until(() => Boolean($('.bundle')), 'held again')
  click(line('c'))
  await ui.until(() => !$('.bundle') && Boolean($('.psb [data-hold="local/c"].is-selected')), 'c shown')
})

it('leaves out the thread shown when it isn’t a row: one snoozed, opened by its id', async () => {
  const m = fakeMachine({
    threads: THREADS, snoozed: [inside('z', 'site', { snoozed: { at: now } })], features: [...FEATURES],
    values: { projects: [project('site', 'Site', 2), project('tuna', 'Tuna', 1)] as never },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }) },
  })
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'z' } })
  await ui.until(() => Boolean($('.psb [data-hold="local/c"]')) && Boolean($('.titlebar__snoozed')), 'the snoozed thread shown')
  // ⌘-click one row: one held is no bundle, so it's shown, as a click would.
  click(line('b'), { metaKey: true })
  await ui.until(() => Boolean($('.psb [data-hold="local/b"].is-selected')), 'b shown')
  expect($('.bundle')).toBeNull()
  // Two rows: a bundle of those two.
  click(line('c'), { metaKey: true })
  await ui.until(() => cards().length === 2, 'two held')
  expect(cards()).toEqual(['c title', 'b title'])
})

it('archives them all, with Undo, saying which failed', async () => {
  refuse = 'c'
  const m = machine()
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'b' } })
  await ui.until(() => Boolean($('.psb [data-hold="local/c"]')), 'the threads in the sidebar')
  click(line('c'), { shiftKey: true })
  await ui.until(() => cards().length === 3, 'three held')

  $('.bundle__act[data-act="archive"]')!.click()
  await ui.until(() => !$('.bundle') && Boolean($('.bundle-notice')), 'archived, and said')
  expect(ran(m, 'thread.archive')).toEqual(['a', 'b', 'c'])
  expect($('.bundle-notice__line')?.textContent).toBe('Archived 2 threadsUndo')
  expect($('.bundle-notice__failed')?.textContent).toBe('c title Couldn’t archive: it’s busy')

  $('.bundle-notice__line button')!.click()
  await ui.until(() => cards().length === 2, 'unarchived, and held again')
  expect(ran(m, 'thread.unarchive')).toEqual(['a', 'b'])
  refuse = undefined
})

it('snoozes them all from the snooze choices, Pick a time too, with Undo, saying which failed', async () => {
  refuse = 'c'
  const m = machine()
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'b' } })
  await ui.until(() => Boolean($('.psb [data-hold="local/c"]')), 'the threads in the sidebar')
  click(line('c'), { shiftKey: true })
  await ui.until(() => cards().length === 3, 'three held')

  $('.bundle__act[data-act="snooze"]')!.click()
  await ui.until(() => Boolean($('[data-snooze="tomorrow"]')), 'the snooze choices')
  expect($$('[data-snooze]').map((el) => el.dataset.snooze)).toContain('pick')
  $('[data-snooze="tomorrow"]')!.click()
  await ui.until(() => !$('.bundle') && Boolean($('.bundle-notice')), 'snoozed, and said')
  const snoozed = m.calls.filter((c) => c.method === 'action.run' && c.params.id === 'thread.snooze')
  expect(snoozed.map((c) => c.params.params.thread).sort()).toEqual(['a', 'b', 'c'])
  expect(new Set(snoozed.map((c) => c.params.params.until)).size).toBe(1)
  expect($('.bundle-notice__line')?.textContent).toBe('Snoozed 2 threadsUndo')
  expect($('.bundle-notice__failed')?.textContent).toBe('c title Couldn’t snooze: it’s busy')
  $('.bundle-notice__line button')!.click()
  await ui.until(() => cards().length === 2, 'woken, and held again')
  expect(ran(m, 'thread.unsnooze')).toEqual(['a', 'b'])

  // Pick a time…: the same, told through the field.
  refuse = undefined
  $('.bundle__act[data-act="snooze"]')!.click()
  await ui.until(() => Boolean($('[data-snooze="pick"]')), 'the snooze choices again')
  $('[data-snooze="pick"]')!.click()
  await ui.until(() => Boolean($('.snooze-time__field')), 'the time field')
  $$('.snooze-time button').find((b) => b.textContent === 'Snooze')!.click()
  await ui.until(() => !$('.bundle') && $('.bundle-notice__line')?.textContent === 'Snoozed 2 threadsUndo', 'snoozed at the time picked, and said')
})

it('says which failed to unsnooze on Undo, as the window says it anywhere', async () => {
  const m = machine()
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'b' } })
  await ui.until(() => Boolean($('.psb [data-hold="local/c"]')), 'the threads in the sidebar')
  click(line('c'), { shiftKey: true })
  await ui.until(() => cards().length === 3, 'three held')
  $('.bundle__act[data-act="snooze"]')!.click()
  await ui.until(() => Boolean($('[data-snooze="tomorrow"]')), 'the snooze choices')
  $('[data-snooze="tomorrow"]')!.click()
  await ui.until(() => $('.bundle-notice__line')?.textContent === 'Snoozed 3 threadsUndo', 'snoozed, and said')
  refuse = 'b'
  $('.bundle-notice__line button')!.click()
  await ui.until(() => $('.bundle-notice__failed')?.textContent === 'b title Couldn’t unsnooze: it’s busy', 'which failed, said')
  expect(ran(m, 'thread.unsnooze')).toEqual(['a', 'b', 'c'])
  await ui.until(() => cards().length === 2, 'the rest back, and held again')
  refuse = undefined
})

it('snoozes the threads held from ⌘⇧S, not the one shown alone', async () => {
  const m = machine()
  ui = await mountUi({ window: true, machines: [m], select: { thread: 'c' } })
  await ui.until(() => Boolean($('.psb [data-hold="local/a"]')), 'the threads in the sidebar')
  click(line('a'), { metaKey: true })
  await ui.until(() => cards().length === 2, 'two held')
  await ui.key('mod+shift+s')
  await ui.until(() => ($('.snooze-picker .palette__input') as HTMLInputElement | null)?.placeholder === 'Snooze 2 threads until…', 'the choices, for both')
  await ui.type('.snooze-picker .palette__input', 'tomorrow')
  await ui.key('enter')
  await ui.until(() => !$('.bundle') && $('.bundle-notice__line')?.textContent === 'Snoozed 2 threadsUndo', 'both snoozed, and said')
  expect(ran(m, 'thread.snooze')).toEqual(['a', 'c'])
})
