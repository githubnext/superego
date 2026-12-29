// @vitest-environment happy-dom
// A decision where it's made, in the thread that started that one, and in a message that points at it: a real daemon and
// a whole window.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Decision, ThreadInfo } from '@superegotools/protocol'
import { callTool, callTools, fakeMachine, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import agentUi from '../../agent-ui/src/daemon.ts'
import agentUiWindow from '../../agent-ui/src/ui.tsx'
import mentions from '../../mentions/src/ui.tsx'
import tasks from '../../tasks/src/daemon.ts'
import tasksUi from '../../tasks/src/ui.tsx'
import decisions from '../src/daemon.ts'
import ui from '../src/ui.tsx'
import { RECORDS } from '../src/shared.ts'

let daemon: TestDaemon | undefined, w: TestWindow | undefined
afterEach(async () => { await w?.unmount(); await daemon?.close(); w = daemon = undefined })
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((e) => e.textContent)

const BOT = { choice: 'Pull requests come from the bot', instead: 'you', why: 'Narrower.' }

it('draws one between the tasks it was made in, as it stands now, and in the thread that started that one', async () => {
  daemon = await testDaemon({ extensions: [tasks, decisions], model: [
    callTools({ name: 'task_start', args: { title: 'Setting up' } }, { name: 'decide', args: BOT }), callTool('task_start', { title: 'Testing' }), say('Done.'), say('Ok.'), say('Ok.'),
  ] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  await daemon.dispatch('project.create', { path: cwd })
  const lead = await daemon.thread(undefined, { cwd, title: 'Lead' })
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.idle(lane)
  w = await mountUi({ window: true, machines: [daemon], extensions: [tasksUi, ui], select: { thread: lane.id } })
  await w.until(() => Boolean($('.transcript .decision__name')), 'the row')
  expect($('.transcript .decision summary.superego-callout')!.textContent).toBe('Pull requests come from the botinstead of youD1')
  // Not folded into the task's steps.
  expect($('.transcript details:not([open]) .decision')).toBeNull()

  // In the thread that started it: the same row, under whose it is.
  await w.select({ thread: lead.id })
  await w.until(() => Boolean($('.transcript .notice .decision__name')), 'the notice’s row')
  expect(texts('.transcript .notice .decision__name')).toEqual(['D1'])

  // Pointed at and changed: chips on the message, the words without the reference; the old crossed out everywhere.
  await w.type('.composer textarea', '@decision:D1 Do this instead: they come from me')
  await w.key('enter')
  await w.until(() => Boolean($('.msg--user .superego-chip, .msg--user .msg__files')), 'the message')
  await w.until(() => texts('.msg--user').some((t) => t?.includes('Do this instead: they come from me')), 'its words')
  expect(texts('.msg--user').join()).not.toContain('@decision')
  expect(texts('.msg--user .msg__files').join()).toContain('D1 Pull requests come from the bot')
  await w.until(() => $('.transcript .notice .decision')!.className.includes('is-changed'), 'crossed out')
  expect($('.transcript .notice .decision__aside')!.textContent).toBe('now D2')
}, 30_000)

it('goes to the thread it was made in when a link to it is followed, and keeps a local decision previewable after a click', async () => {
  daemon = await testDaemon({ extensions: [decisions], model: [callTool('decide', BOT), say('See [D1](decision:D1).')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  await daemon.dispatch('project.create', { path: cwd })
  const lead = await daemon.thread(undefined, { cwd, title: 'Lead' })
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.idle(lane)
  w = await mountUi({ window: true, machines: [daemon], extensions: [ui], select: { thread: lead.id } })
  const follow = (from: ThreadInfo) => w!.linkHandler('decision:D1', 'link', { thread: from })!.open('decision:D1', { machine: 'local', thread: from, beside: false, kind: 'link' } as never)
  expect(await follow(lead)).toBeUndefined()
  await w.until(() => $('.app__titlebar .thread__title')?.textContent === 'GitHub', 'the lane shown')
  const selector = '.transcript a[href="decision:D1"]'
  await w.until(() => !!$(selector), 'the decision link')
  const link = $(selector)!
  link.focus()
  link.click()
  await w.until(() => !!$('[role=dialog]')?.textContent?.includes(BOT.choice), 'decision shown')
  $('[role=dialog] [aria-label=Close]')!.click()
  await w.until(() => !$('[role=dialog]'), 'closed')
  expect($(selector)).toBe(link)
  link.blur()
  link.focus()
  await w.until(() => !!$('[role=tooltip]')?.textContent?.includes(BOT.why), 'preview on refocus')
  expect($('.decisions-pane')).toBeNull()
}, 20_000)

it('completes @ with a decision’s id, its number to pick it by', async () => {
  daemon = await testDaemon({ extensions: [decisions], model: [callTool('decide', BOT), say('Done.')] })
  const thread = await daemon.thread('Go')
  w = await mountUi({ window: true, machines: [daemon], extensions: [ui, mentions], select: { thread: thread.id } })
  await w.type('.composer textarea', '@decision:')
  await w.until(() => document.body.textContent?.includes(BOT.choice + 'D1') || texts('[role=option]').some((t) => t?.includes('D1')), 'offered')
  await w.key('enter')
  await w.until(() => /@decision:[\w-]{8,}/.test(($('.composer textarea') as HTMLTextAreaElement).value), 'its id')
}, 20_000)

it('shows a transcript read from a copy in its own words: what it names is no record here, whatever its id, and nothing’s to press', async () => {
  daemon = await testDaemon({ extensions: [decisions], model: [callTool('decide', BOT), say('Done.')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  await daemon.dispatch('project.create', { path: cwd })
  const lead = await daemon.thread(undefined, { cwd, title: 'Lead' })
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.idle(lane)
  await daemon.waitFor(lead, async () => (await daemon!.transcript(lead)).includes('decided'), 'the notice')
  const scope = lane.project.id!
  const [d] = (await daemon.watch<Decision[]>(RECORDS, { scope })).value
  // The same threads as a machine that's gone left them here, and an open question of this one's under the very id they name.
  const read = new Map<string, unknown>()
  for (const { id } of [lead, lane]) read.set(id, (await daemon.call<{ value: unknown }>('thread.watch', { thread: id })).value)
  const copies = await Promise.all([lead, lane].map(async ({ id }) => ({ ...await daemon!.info(id), copy: { at: Date.now() } })))
  const machine = fakeMachine({
    threads: copies as ThreadInfo[], extensions: [{ name: 'decisions', version: '1.0.0' }], values: { [RECORDS]: { [scope]: [{ ...d!, state: 'asked', question: 'Push?', choice: 'Push?', options: [{ label: 'Yes' }] }] } as never },
    methods: { 'thread.watch': ({ thread }) => ({ sub: `s${String(thread)}`, value: read.get(String(thread)) }) },
  })
  w = await mountUi({ window: true, machines: [machine], extensions: [ui], select: { thread: lane.id } })
  for (const { id } of [lane, lead]) {
    await w.select({ thread: id })
    await w.until(() => Boolean($('.transcript .decision')), 'its words')
    expect(texts('.transcript .decision')).toEqual(['Pull requests come from the botinstead of you'])
    expect($('.transcript .decision button, .transcript .decision summary')).toBeNull()
  }
  expect(await w.linkHandler('decision:D1', 'link', { thread: copies[0]! })!.open('decision:D1', { thread: copies[0]!, machine: 'local', beside: false, kind: 'link' } as never)).toContain('own machine')
}, 30_000)

it('says beside an agent’s question what its answer replaces, before it can be answered', async () => {
  daemon = await testDaemon({ extensions: [decisions, agentUi], model: [callTool('decide', BOT), callTool('ask_user', { question: 'From you after all?', options: ['Yes', 'No'], decision: true, replaces: 'D1' }), say('Ok.')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  await daemon.dispatch('project.create', { path: cwd })
  const thread = await daemon.call<ThreadInfo>('thread.start', { cwd, title: 'Lane', prompt: 'Go' })
  w = await mountUi({ window: true, machines: [daemon], extensions: [agentUiWindow, ui], select: { thread: thread.id } })
  const seen: string[] = []
  await w.until(() => { const text = $('[data-ask]')?.textContent; if (text) seen.push(text); return Boolean(text?.includes('Your answer replaces D1: Pull requests come from the bot')) }, 'what it replaces')
}, 20_000)
