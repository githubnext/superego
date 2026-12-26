// @vitest-environment happy-dom
// What extensions say in a thread and on its title bar, in the window drawn whole over a real daemon: a notice
// (`threads.notice`) as a card naming the extension, drawn by its entry component or as text, its buttons sending the
// agent a message or dispatching an action (one that fails says so on the card); a message an extension or another
// thread sent, folded to a line saying whose; and a header chip with a menu, a menu on the desktop and rows of the phone's sheet.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { obj, num, RpcError } from '@superegotools/protocol'
import { defineAction, defineDaemonExtension, type DaemonApi } from '@superegotools/daemon'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension, type EntryProps, type SlotProps } from '../src/renderer/extension-api.ts'
import { HeaderChip } from '../src/renderer/marks.tsx'
import { ThreadMenuItem } from '../src/renderer/thread-menu.tsx'
import { keyLabel } from '../src/renderer/keys.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

/** An extension of CI checks: it tells the thread when they fail, offers to rerun them, and shows them as a chip. */
const reruns: number[] = []
let api: DaemonApi
let run: DaemonApi
const runExtension = defineDaemonExtension({ name: 'run', title: 'Run', setup(api) { run = api } })
const checks = defineDaemonExtension({
  name: 'checks', title: 'Checks',
  setup(superego) {
    api = superego
    superego.action(defineAction({
      id: 'checks.rerun', title: 'Rerun checks', runs: 'machine', expose: ['ui'], params: obj({ pr: num() }), keys: 'alt+shift+r',
      run({ pr }) {
        if (pr === 0) throw new RpcError('invalid', 'No such pull request')
        reruns.push(pr)
        return null
      },
    }))
  },
})
const Failed = ({ entry }: EntryProps) => createElement('div', { className: 'checks-failed' }, `PR #${(entry.data as { pr: number }).pr}: red (${entry.kind})`)
const Chip = ({ thread }: SlotProps['header.chips']) => createElement(HeaderChip, {
  title: 'Checks', children: '● 2 failing',
  menu: [
    createElement(ThreadMenuItem, { key: 'rerun', keys: 'checks.rerun', onClick: () => { void api.threads.notice(thread.id, { text: 'Rerun from the chip.' }) }, children: 'Rerun checks' }),
    createElement(ThreadMenuItem, { key: 'open', onClick: () => {}, children: 'Open on GitHub' }),
  ],
})
// No title of its own: the window has its daemon half's, from the machine.
const checksUi = defineUiExtension({
  name: 'checks',
  setup(superego) {
    superego.entry('checks.failed', Failed)
    superego.slot('header.chips', Chip)
  },
})

let daemon: TestDaemon
let ui: TestWindow | undefined
beforeEach(async () => { reruns.length = 0; daemon = await testDaemon({ model: 'echo', extensions: [checks, runExtension] }) })
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close() })

const answers = () => $$('.msg__text').map((m) => m.textContent)

it('draws a notice as a card naming its extension, drawn by it or as text, and its buttons act', async () => {
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => answers().some((a) => a?.includes('echo: hello')), 'the first answer')

  await api.threads.notice(thread.id, {
    text: 'Checks failed on #12.', kind: 'checks.failed', data: { pr: 12 },
    actions: [{ label: 'Fix it', send: 'Fix the failing checks.', style: 'primary' }, { label: 'Rerun', action: 'checks.rerun', params: { pr: 12 } }, { label: 'Broken', action: 'checks.rerun', params: { pr: 0 } }],
  })
  await ui.until(() => Boolean($('.notice .checks-failed')), 'the notice, drawn by the extension')
  const card = $('.notice.superego-callout')!
  expect(card.querySelector('.msg__by')!.textContent).toBe('Checks')
  expect(card.querySelector('.checks-failed')!.textContent).toBe('PR #12: red (checks.failed)')
  expect([...card.querySelectorAll('.notice__actions button')].map((b) => b.textContent)).toEqual(['Fix it', 'Rerun', 'Broken'])
  expect(card.querySelector('.notice__actions button')!.className).toContain('superego-button--primary')

  // An action: dispatched on the thread's machine.
  await ui.window!.click('Rerun')
  await ui.until(() => reruns.join() === '12', 'the checks rerun')
  // One that fails says why, on the card.
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  await ui.window!.click('Broken')
  await ui.until(() => $('.notice__problem[role=alert]')?.textContent === 'Broken failed: No such pull request', 'the failure said')
  expect(logged.mock.calls.some(([said]) => String(said).startsWith('Notice from checks: Broken failed'))).toBe(true)
  logged.mockRestore()
  // A message: sent as the user's, and answered.
  await ui.window!.click('Fix it')
  await ui.until(() => answers().some((a) => a?.includes('echo: Fix the failing checks.')), 'the agent asked')
  const sent = $$('.msg--user').at(-1)!
  expect(sent.querySelector('.msg__by')).toBeNull()

  // Without a component of its own for it: its text, as Markdown.
  await api.threads.notice(thread.id, { text: 'Deploy **done**.' })
  await ui.until(() => $$('.notice').length === 2, 'the second notice')
  expect($$('.notice')[1]!.querySelector('strong')!.textContent).toBe('done')
})

it('folds Run’s config error but leaves other Run notices alone', async () => {
  const thread = await daemon.thread('hello')
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  const text = 'The dev command’s config is broken: run (p_92056506) is running already: restart it (process_restart), or give another name.'
  await run.threads.notice(thread.id, { text })
  await run.threads.notice(thread.id, { text: 'Something else.' })
  await ui.until(() => Boolean($('.step--failed summary') && $('.notice')), 'both notices')
  expect($('.notice')!.textContent).toBe('RunSomething else.')
  expect($('.step--failed .msg-from__who')!.textContent).toBe('Run')
  expect($('.step--failed .msg-from__line')!.textContent).toMatch(/^Config error: run/)
  $('.step--failed summary')!.click()
  await ui.until(() => $('.msg-from__said')?.textContent === text, 'the full error')
})

it('folds a quiet notice to a line saying whose, opened to the whole; a quiet one with buttons stays a card', async () => {
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => answers().some((a) => a?.includes('echo: hello')), 'the first answer')
  await api.threads.notice(thread.id, { text: 'Started **Docs** from the queue.\n\nOne still queued.', quiet: true })
  await ui.until(() => Boolean($('.msg-from')), 'the line')
  expect($('.notice')).toBeNull()
  const folded = $('.msg-from')!
  expect(folded.querySelector('.msg-from__who')!.textContent).toBe('Checks')
  expect(folded.querySelector('.msg-from__line')!.textContent).toBe('Started Docs from the queue.')
  folded.querySelector('summary')!.click()
  await ui.until(() => Boolean(folded.querySelector('.msg-from__said strong')), 'opened')
  expect(folded.querySelector('.msg-from__said')!.textContent).toContain('One still queued.')
  // Buttons are for pressing: a card.
  await api.threads.notice(thread.id, { text: 'Rerun?', quiet: true, actions: [{ label: 'Rerun', action: 'checks.rerun', params: { pr: 1 } }] })
  await ui.until(() => Boolean($('.notice')), 'the card')
  // Neither makes the thread unread.
  expect((await daemon.info(thread.id)).status.state).not.toBe('done')
})

it("folds a message an extension or another thread sent to a line saying whose, opened to the whole; a thread's first message whole", async () => {
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => answers().some((a) => a?.includes('echo: hello')), 'the first answer')
  await api.threads.send(thread.id, 'Checks finished: **2 failing**.\n\nSee [the run](https://ci.test/1).')
  await ui.until(() => answers().some((a) => a?.includes('echo: Checks finished')), 'the agent woken')
  // Yours stays a bubble; the extension's is a line: its name, then its first line as plain words.
  const [mine] = $$('.msg--user')
  expect(mine!.querySelector('.msg__by')).toBeNull()
  expect($$('.msg--user').some((m) => m.textContent?.includes('Checks finished'))).toBe(false)
  const folded = $('.msg-from')!
  expect(folded.querySelector('.msg-from__who')!.textContent).toBe('Checks')
  expect(folded.querySelector('.msg-from__line')!.textContent).toBe('Checks finished: 2 failing.')
  expect(folded.querySelector('.msg-from__said')).toBeNull()
  // Opened: the whole of it, as Markdown.
  folded.querySelector('summary')!.click()
  await ui.until(() => Boolean(folded.querySelector('.msg-from__said')), 'opened')
  expect(folded.querySelector('.msg-from__said strong')!.textContent).toBe('2 failing')
  expect(folded.querySelector('.msg-from__said a')!.textContent).toBe('the run')

  // From another thread, signed for the agent by send's `from`: "From" and the thread, its first line without the signature.
  const lead = await daemon.thread('lead', { title: 'Lead' })
  await api.threads.send(thread.id, 'Rebase onto main, then land it.', { from: lead.id })
  await ui.until(() => $$('.msg-from').length === 2, 'the second line')
  const from = $$('.msg-from')[1]!
  expect(from.querySelector('.msg-from__who')!.textContent).toBe('From Lead')
  expect(from.querySelector('.msg-from__who .thread-ref')!.getAttribute('href')).toBe(`thread:${lead.id}`)
  expect(from.querySelector('.msg-from__line')!.textContent).toBe('Rebase onto main, then land it.')
  from.querySelector('summary')!.click()
  await ui.until(() => Boolean(from.querySelector('.msg-from__said')), 'opened')
  expect(from.querySelector('.msg-from__said')!.textContent).toBe('Rebase onto main, then land it.')

  // With what the agent alone is told (`context`): not in the message as it's drawn.
  await api.threads.send(thread.id, 'Rerun them.', { context: 'Run 3 of 5; the last two failed on lint.' })
  await ui.until(() => $$('.msg-from').length === 3, 'the third line')
  const told = $$('.msg-from')[2]!
  told.querySelector('summary')!.click()
  await ui.until(() => Boolean(told.querySelector('.msg-from__said')), 'opened')
  expect(told.querySelector('.msg-from__said')!.textContent).toBe('Rerun them.')

  // A thread started by another: the message it was started with shows whole, whose over it.
  const child = await api.threads.start({ cwd: thread.cwd, parent: lead.id, prompt: 'Fix the flaky test.' })
  await ui.select({ thread: child.id })
  await ui.until(() => Boolean($('.msg--by .msg__bubble')), 'the brief')
  expect($('.msg--by > .msg__by')!.textContent).toBe('From Lead')
  expect($('.msg--by .msg__bubble')!.textContent).toBe('Fix the flaky test.')
  expect($('.msg-from')).toBeNull()

  // An extension's own thread (an agent of its own, as the Superego agent's): what it sends there, someone's question relayed, whole.
  const own = await api.threads.start({ cwd: thread.cwd, hidden: true, title: 'Checks agent' })
  await api.threads.send(own.id, 'Why did the checks fail?')
  await ui.select({ thread: own.id })
  await ui.until(() => $('.msg--by .msg__bubble')?.textContent === 'Why did the checks fail?', 'the question, whole')
  expect($('.msg-from')).toBeNull()
})

it("gives a sent message's readers how it came; one that takes its words whole draws it unfolded", async () => {
  const seen: unknown[] = []
  const reader = defineUiExtension({
    name: 'tally',
    setup(superego) {
      superego.composer.sentWith({
        read(blocks, origin) {
          seen.push(origin)
          if (!origin.by || !blocks[0]?.text?.startsWith('Tally:')) return undefined
          return { items: [blocks[0].text.slice(6).trim()], blocks: [0] }
        },
        component: ({ items }) => createElement('span', { className: 'tally' }, `${items.join()} counted`),
      })
    },
  })
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi, reader], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => answers().some((a) => a?.includes('echo: hello')), 'the first answer')
  await api.threads.send(thread.id, 'Tally: 3')
  await ui.until(() => Boolean($('.tally')), 'drawn by the reader')
  expect($('.tally')!.textContent).toBe('3 counted')
  expect($('.tally')!.closest('.msg--by')!.querySelector('.msg__by')!.textContent).toBe('Checks')
  expect($('.tally')!.closest('.msg-from')).toBeNull()
  expect(seen).toContainEqual({})
  expect(seen).toContainEqual({ by: 'checks' })
})

it("gives a sent message's readers what the agent alone was told with it, never drawn as its words", async () => {
  // As schedules' firing chip reads its run off the context (`threads.send`'s `context`).
  const reader = defineUiExtension({
    name: 'runs',
    setup(superego) {
      superego.composer.sentWith({
        read(blocks) {
          const at = blocks.findIndex((b) => b.text?.startsWith('Run '))
          return at >= 0 ? { items: [blocks[at]!.text!.split(';')[0]], blocks: [at] } : undefined
        },
        component: ({ items }) => createElement('span', { className: 'run-chip' }, items.join()),
      })
    },
  })
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi, reader], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => answers().some((a) => a?.includes('echo: hello')), 'the first answer')
  await api.threads.send(thread.id, 'Rerun them.', { context: 'Run 3 of 5; the last two failed on lint.' })
  await ui.until(() => $$('.msg-from').length === 1, 'its line')
  $('.msg-from summary')!.click()
  await ui.until(() => Boolean($('.msg-from .run-chip')), 'its chip, from the context')
  expect($('.msg-from .run-chip')!.textContent).toBe('Run 3 of 5')
  expect($('.msg-from .md')!.textContent).toBe('Rerun them.')
})

it("puts a sent message's chips (what a reader drew, its files) on a row of their own, its images on the next", async () => {
  // As a skill's badge beside a screenshot: on one row, the badge stood as tall as the image.
  const reader = defineUiExtension({
    name: 'skills',
    setup(superego) {
      superego.composer.sentWith({
        read: (blocks) => blocks[0]?.text?.includes('$unslop') ? { items: ['unslop'], blocks: [] } : undefined,
        component: ({ items }) => createElement('span', { className: 'skill-chip' }, items.join()),
      })
    },
  })
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi, reader], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => answers().some((a) => a?.includes('echo: hello')), 'the first answer')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await daemon.call('thread.send', { thread: thread.id, text: '$unslop the site', attachments: [{ name: 'shot.png', mimeType: 'image/png', data: png }, { name: 'plan.md', mimeType: 'text/markdown', data: btoa('# plan\n') }] })
  await ui.until(() => Boolean($('.skill-chip')) && Boolean($('.image-frame--attachment')), 'the badge and the image')
  const rows = $$('.msg__files').filter((row) => row.closest('.msg') === $('.skill-chip')!.closest('.msg'))
  expect(rows).toHaveLength(2)
  expect(rows[0]!.querySelector('.skill-chip')).not.toBeNull()
  expect(rows[0]!.querySelector('.attachment__name')!.textContent).toBe('plan.md')
  expect(rows[0]!.querySelector('.image-frame--attachment')).toBeNull()
  expect(rows[1]!.className).toContain('msg__files--images')
  expect([...rows[1]!.children].every((child) => child.classList.contains('image-frame--attachment'))).toBe(true)
})

it('opens a header chip with a menu as a menu', async () => {
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.header__chip--menu')), 'the chip')
  expect($('.header__chip--menu')!.textContent).toBe('● 2 failing')
  await ui.window!.click('.header__chip--menu')
  await ui.until(() => $$('.superego-menu__item').some((i) => i.textContent?.startsWith('Rerun checks')), 'its menu')
  expect($$('.superego-menu .superego-menu__item').map((i) => i.querySelector('.superego-menu__text')?.textContent ?? i.textContent)).toEqual(['Rerun checks', 'Open on GitHub'])
  // An item's keys, of an action of the thread's machine.
  expect($$('.superego-menu__item')[0]!.querySelector('.superego-menu__hint')?.textContent).toBe(keyLabel('alt+shift+r'))
  await ui.window!.click('Rerun checks')
  await ui.until(() => $$('.notice').some((n) => n.textContent?.includes('Rerun from the chip.')), 'the item chosen')
})

it("puts a header chip's menu on a page of the phone's sheet, which the chip's row opens", async () => {
  const thread = await daemon.thread('hello', { title: 'PR' })
  ui = await mountUi({ window: true, extensions: [checksUi], machines: [daemon], select: { thread: thread.id }, narrow: true })
  await ui.until(() => $('.app.is-narrow .app__mobiletitle-text')?.textContent === 'PR', 'the narrow layout')
  $('.app__mobiletitle')!.click()
  const sheet = () => $('.app__sheet .thread-sheet')
  const row = () => [...sheet()?.querySelectorAll<HTMLElement>('[role="group"][aria-label="Thread"] .thread-sheet__item') ?? []].find((r) => r.textContent === '● 2 failing')
  await ui.until(() => Boolean(row()?.matches(':not(:disabled)')), "the chip's row, opening its page")
  expect(row()!.querySelector('.thread-sheet__chevron')).not.toBeNull()
  row()!.click()
  const page = () => sheet()!.querySelector<HTMLElement>(`.thread-sheet__page[data-page="${row()!.dataset.item}"]`)!
  await ui.until(() => !page().hidden, 'its page')
  expect([...page().querySelectorAll('.thread-sheet__item')].map((r) => r.textContent)).toEqual(['Rerun checks', 'Open on GitHub'])
  page().querySelector<HTMLElement>('[data-item="checks.rerun"]')!.click()
  await ui.until(() => !sheet(), 'the sheet closed')
  await ui.until(() => $$('.notice').some((n) => n.textContent?.includes('Rerun from the chip.')), 'the item chosen')
})
