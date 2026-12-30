// @vitest-environment happy-dom
import tasks from '../../../extensions/tasks/src/daemon.ts'
import tasksUi from '../../../extensions/tasks/src/ui.tsx'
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

let finish: (() => void) | undefined
let daemon: TestDaemon
let ui: TestWindow | undefined
let api: DaemonApi
// A lane-landing extension: its agent's `land` lands one by name; its row says so in the update.
const lanes = defineDaemonExtension({
  name: 'thread-reports', title: 'Thread reports',
  setup(superego) {
    api = superego
    superego.agent(defineExtension({
      name: 'lanes',
      tools: [defineTool({
        name: 'land', description: 'Land a lane.', parameters: obj({ name: str() }), replay: 'safe',
        async execute({ name }) {
          if (name === 'Wait') await new Promise<void>((resolve) => { finish = resolve })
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
  name: 'thread-reports',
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
    extensions: [lanes, tasks],
    model: [
      say('Hello.'),
      // Two reports, each landed without a word; a quiet notice between them.
      callTool('task_start', { title: 'Landing Docs' }), callTool('land', { name: 'Docs' }), silent(),
      callTool('land', { name: 'Icons' }), silent(),
      // One that speaks.
      callTool('task_start', { title: 'Checking tests' }),
      callTool('land', { name: 'Wait' }),
      callTool('task_finish', { status: 'success', outcome: 'Checked tests.' }),
      say('Tests failed on the importer: retry or drop?'),
      // A failed step.
      callTool('land', { name: 'Broken' }), silent(),
      // One that shows the user something, without a word.
      callTool('show'), silent(),
      callTool('task_start', { title: 'Releasing' }),
      callTool('task_finish', { status: 'failure', outcome: 'Release failed.' }), silent(),
    ],
  })
})
afterEach(async () => { finish?.(); finish = undefined; await ui?.unmount(); ui = undefined; await daemon.close() })

it('keeps one disclosure through live work and the answer, but not across failures or unfolded calls', async () => {
  const thread = await daemon.thread('hi', { title: 'Lead' })
  ui = await mountUi({ window: true, extensions: [lanesUi, tasksUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => $$('.msg__text').length === 1, 'the answer')

  await api.threads.send(thread.id, 'Docs finished.')
  await daemon.idle(thread.id)
  await api.threads.notice(thread.id, { text: 'Started Tests from the queue.', quiet: true })
  await api.threads.send(thread.id, 'Icons finished.')
  await daemon.idle(thread.id)
  await ui.until(() => $('.transcript__activity')?.textContent === '2 updates · 2 steps', 'one line for the stretch')
  expect(top()).toEqual(['msg', 'msg', 'batch: 2 updates · 2 steps'])
  const line = $('.transcript__activity')!
  line.click()
  await ui.until(() => Boolean($('.transcript__batch-items')), 'opened')
  expect($$('.transcript__batch-items > .msg-from .msg-from__line').map((l) => l.textContent)).toEqual(['Docs finished.', 'Started Tests from the queue.', 'Icons finished.'])
  expect($('.transcript__batch-items .task--success .task__title')?.textContent).toBe('Landing Docs')
  expect($$('.landed').map((a) => a.textContent)).toEqual(['Docs', 'Icons'])

  await api.threads.send(thread.id, 'Tests finished.')
  await ui.until(() => Boolean(finish) && line.textContent === 'Checking tests · 3 steps', 'live task')
  expect($('.transcript__working')).toBeNull()
  expect($('.transcript__batch-items .task--running .task__title')?.textContent).toBe('Checking tests')
  finish!()
  await ui.until(() => line.textContent === '3 updates · 3 steps' && $$('.msg__text').length === 2, 'the answer')
  expect(top().slice(-2)).toEqual(['batch: 3 updates · 3 steps', 'msg'])
  expect($('.transcript__activity')).toBe(line)
  expect($('.transcript__batch-items .task__outcome')?.textContent).toBe('Checked tests.')
  expect($('.transcript__batch-items .msg__text')).toBeNull()
  expect($$('.transcript__batch-items .turn-end')).toHaveLength(3)

  await api.threads.send(thread.id, 'Broken finished.')
  await daemon.idle(thread.id)
  await ui.until(() => $$('.msg-from__line').some((l) => l.textContent === 'Broken finished.'), 'the failed turn')
  expect($$('.msg-from__line').find((l) => l.textContent === 'Broken finished.')!.closest('.transcript__batch')).toBeNull()
  expect($('.transcript > .transcript__error')).toBeNull()
  await api.threads.send(thread.id, 'Charts ready.')
  await daemon.idle(thread.id)
  await ui.until(() => Boolean($('.shown')), 'what it shows')
  expect($('.shown')!.closest('.transcript__batch')).toBeNull()
  await api.threads.send(thread.id, 'Release ready.')
  await daemon.idle(thread.id)
  await ui.until(() => $('.task--failure .task__outcome')?.textContent === 'Release failed.', 'the failed task')
  expect($('.task--failure')!.closest('.transcript__batch')).toBeNull()
  expect($$('.transcript__batch')).toHaveLength(1)
})

it('keeps a failure standing, though the turn it started says nothing: a failed report or notice is never folded as routine', async () => {
  const thread = await daemon.thread('hi', { title: 'Lead' })
  ui = await mountUi({ window: true, extensions: [lanesUi, tasksUi], machines: [daemon], select: { thread: thread.id } })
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

it('requires explicit quiet even for waking notices without a failure flag', async () => {
  const thread = await daemon.thread('hi', { title: 'Lead' })
  ui = await mountUi({ window: true, extensions: [lanesUi, tasksUi], machines: [daemon], select: { thread: thread.id } })
  await api.threads.notice(thread.id, { text: 'Lane ready.', wake: true, quiet: true })
  await daemon.idle(thread.id)
  await api.threads.notice(thread.id, { text: 'Could not deliver the held note.', wake: true })
  await daemon.idle(thread.id)
  await ui.until(() => Boolean($('.transcript > .turn-end')), 'the non-quiet turn')
  expect($('.transcript > .notice')?.textContent).toContain('Could not deliver the held note.')
  expect($('.transcript__activity')?.textContent).toBe('1 update · 1 step')
})
