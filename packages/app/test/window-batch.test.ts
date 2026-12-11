// @vitest-environment happy-dom
// Routine folded away, in the window drawn whole over a real daemon: a stretch of turns something else started (another
// thread's report, an extension's message) that ended without a word, with the quiet notices among them, is one line
// saying what it did (its tools' `done`: "Landed Docs, Icons"; else its run's words), what came and when; opened, the
// turns themselves, and how many of its steps failed. A turn that says something, the user's own, one a failure started
// (a lane errored, checks failed), and a notice that isn't quiet stand as they are.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { defineDaemonExtension, type DaemonApi } from '@superegotools/daemon'
import { obj, str } from '@superegotools/protocol'
import { callTool, mountUi, say, silent, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** What's drawn at the transcript's top level: each item's class, its batch's line for one. */
const top = () => [...$('.transcript')!.children].map((el) => el.classList.contains('transcript__batch') ? `batch: ${el.querySelector('summary')!.textContent}` : el.className.split(' ')[0])

let daemon: TestDaemon
let ui: TestWindow | undefined
let api: DaemonApi
// A lane-landing extension: its agent's `land` lands one by name; its row says so on a batch's line.
const lanes = defineDaemonExtension({
  name: 'lanes', title: 'Lanes',
  setup(superego) {
    api = superego
    superego.agent(defineExtension({
      name: 'lanes',
      tools: [defineTool({
        name: 'land', description: 'Land a lane.', parameters: obj({ name: str() }), replay: 'safe',
        async execute({ name }) {
          if (name === 'Broken') throw new Error('Not landed: its checks fail.')
          return { output: [{ type: 'text' as const, text: `Landed ${name}.` }] }
        },
      }), defineTool({
        name: 'show', description: 'Show the user something.', parameters: obj({}), replay: 'safe',
        async execute() { return { output: [{ type: 'text' as const, text: 'Shown.' }] } },
      })],
    }))
  },
})
const lanesUi = defineUiExtension({
  name: 'lanes',
  setup(superego) {
    // Drawn unfolded, for the user to see: a turn with one stands.
    superego.tool('show', () => createElement('div', { className: 'shown' }, 'A chart'), { fold: false })
    superego.tool('land', {
      verbs: ['Landed', 'Landing', 'Land failed'],
      done: { verb: 'Landed', what: (c) => c.result?.text.startsWith('Landed ') ? createElement('a', { href: '#', className: 'landed' }, String(c.call.arguments.name)) : undefined },
    })
  },
})

beforeEach(async () => {
  daemon = await testDaemon({
    extensions: [lanes],
    model: [
      say('Hello.'),
      // Two reports, each landed without a word; a quiet notice between them.
      callTool('land', { name: 'Docs' }), silent(),
      callTool('land', { name: 'Icons' }), callTool('land', { name: 'Broken' }), silent(),
      // One that speaks.
      say('Tests failed on the importer: retry or drop?'),
      // A report handled with no tool of a row that names it.
      callTool('land', { name: 'Broken' }), silent(),
      // One that shows the user something, without a word.
      callTool('show'), silent(),
    ],
  })
})
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close() })

it('folds a stretch of routine turns to a line saying what it did, what came and when, opened to the turns; one that speaks stands', async () => {
  const thread = await daemon.thread('hi', { title: 'Lead' })
  ui = await mountUi({ window: true, extensions: [lanesUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => $$('.msg__text').length === 1, 'the answer')

  await api.threads.send(thread.id, 'Docs finished.')
  await daemon.idle(thread.id)
  await api.threads.notice(thread.id, { text: 'Started Tests from the queue.', quiet: true })
  await api.threads.send(thread.id, 'Icons finished.')
  await daemon.idle(thread.id)
  await ui.until(() => $$('.transcript__batch').length === 1 && $('.transcript__batch')!.textContent!.includes('Icons'), 'one line for the stretch')
  // Not what it folds away: the reports, the notice, the work.
  expect(top()).toEqual(['msg', 'msg', `batch: Landed Docs, Icons2 messages, 1 notice · 1 failed${$('.transcript__batch-when')!.textContent}`])
  expect($('.transcript__batch-done')!.textContent).toBe('Landed Docs, Icons')
  // What came, and the step that failed (Broken's land): said on the line, not folded out of sight.
  expect($('.transcript__batch-came')!.textContent).toBe('2 messages, 1 notice · 1 failed')
  expect($('.transcript__batch-when')!.textContent).toMatch(/\d:\d\d/)
  expect($$('.transcript__batch .landed').map((a) => a.textContent)).toEqual(['Docs', 'Icons'])

  // Opened: the turns, as they'd show.
  $('.transcript__batch summary')!.click()
  await ui.until(() => Boolean($('.transcript__batch-items')), 'opened')
  expect($$('.transcript__batch-items > .msg-from .msg-from__line').map((l) => l.textContent)).toEqual(['Docs finished.', 'Started Tests from the queue.', 'Icons finished.'])

  // A report the agent answers stands as it is, after the line.
  await api.threads.send(thread.id, 'Tests failed.')
  await ui.until(() => $$('.msg__text').length === 2, 'the answer')
  expect(top().slice(-2)).toEqual(['steps', 'msg'])
  // A new stretch: its own line, its run's words when no row names what it did.
  await api.threads.send(thread.id, 'Broken finished.')
  await daemon.idle(thread.id)
  await ui.until(() => $$('.transcript__batch').length === 2, 'a second line')
  expect($$('.transcript__batch-came')[1]!.textContent).toBe('1 message · 1 failed')

  // One that shows the user something stands too, though it says nothing.
  await api.threads.send(thread.id, 'Charts ready.')
  await daemon.idle(thread.id)
  await ui.until(() => Boolean($('.shown')), 'what it shows')
  expect($$('.transcript__batch')).toHaveLength(2)
  expect($('.shown')!.closest('.transcript__batch')).toBeNull()
})

it('keeps a failure standing, though the turn it started says nothing: a failed report or notice is never folded as routine', async () => {
  const thread = await daemon.thread('hi', { title: 'Lead' })
  ui = await mountUi({ window: true, extensions: [lanesUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => $$('.msg__text').length === 1, 'the answer')
  await api.threads.send(thread.id, 'Docs finished.')
  await daemon.idle(thread.id)
  // A lane that errored, handled without a word: it stands, its turn with it.
  await api.threads.send(thread.id, 'Icons errored.', { failed: true })
  await daemon.idle(thread.id)
  await ui.until(() => $$('.msg-from__line').some((l) => l.textContent === 'Icons errored.'), 'the failure')
  expect($$('.transcript__batch')).toHaveLength(1)
  expect($$('.msg-from__line').find((l) => l.textContent === 'Icons errored.')!.closest('.transcript__batch')).toBeNull()
  // A quiet notice that's a failure stands too.
  await api.threads.notice(thread.id, { text: 'Checks failed on main.', quiet: true, failed: true })
  await ui.until(() => $$('.msg-from__line').some((l) => l.textContent === 'Checks failed on main.'), 'the notice')
  expect($$('.msg-from__line').find((l) => l.textContent === 'Checks failed on main.')!.closest('.transcript__batch')).toBeNull()
})
