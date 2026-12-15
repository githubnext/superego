// @vitest-environment happy-dom
// The transcript's folds (a task, a run of steps, a step): each row starts at the text's edge with its icon, its chevron
// after its title on the same line, never hung in the gutter a narrow thread hasn't got. The whole row folds it.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { defineApp, MESSAGE_ENTRY, NOTE_ENTRY, type ThreadInfo } from '@superegotools/protocol'
import type { ThreadDetail } from '../src/shared/app-settings.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, RegistryProvider } from '../src/renderer/registry.tsx'
import { registerToolRows } from '../src/renderer/tool-rows.tsx'
import tasksUi from '../../../extensions/tasks/src/ui.tsx'
import { RevealCall } from '../src/renderer/reveal.ts'
import { Transcript } from '../src/renderer/transcript.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = defineApp({ name: 'test', id: 'workfoldstest' })
const machine = { id: 'local', label: 'This Mac', state: 'connected' } as never
const thread = { id: '1', title: '', status: { state: 'done' } } as unknown as ThreadInfo

let id = 0
const entry = (kind: string, model: unknown[]) => ({ id: ++id, kind, model }) as unknown as EntryRecord
const user = (text: string) => entry(MESSAGE_ENTRY, [{ role: 'user', content: [{ type: 'text', text }], timestamp: 0 }])
const bash = (callId: string, command: string) => ({ type: 'toolCall', id: callId, name: 'bash', arguments: { command } })
const assistant = (...content: unknown[]) => entry('pi.assistant', [{ role: 'assistant', content }])
const result = (callId: string, text: string) => entry('pi.toolResult', [{ role: 'toolResult', toolCallId: callId, toolName: 'bash', content: [{ type: 'text', text }], isError: false, timestamp: 0 }])

// A stand-in for the tasks extension: a run that starts with `begin` is one task, titled by it. Whether each run it
// divided was answered, in `answered`.
const answered: boolean[] = []
const tasks = defineUiExtension({
  name: 'tasks',
  setup(superego) {
    superego.work(({ blocks, answered: said }) => (answered.push(Boolean(said)), blocks[0]?.type === 'toolCall') && blocks[0].name === 'begin'
      ? [{ title: 'Pushing main', status: 'success', blocks: blocks.slice(1) }]
      : undefined)
  },
})

let root: Root | undefined
let container: HTMLElement
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove() })

async function draw(entries: EntryRecord[], divider: typeof tasks | (typeof tasks)[] = tasks, detail?: ThreadDetail) {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  const registry = createRegistry(app, [divider].flat(), registerToolRows)
  const render = (history: EntryRecord[], content?: unknown[], call?: string, tools?: unknown[]) => act(async () => {
    const live = (content || tools) && { run: {}, tools, generation: content && { message: { role: 'assistant', content } } }
    root!.render(h(RegistryProvider, { registry, children: h(RevealCall.Provider, { value: call, children: h(Transcript, {
      machine, thread: live ? { ...thread, status: { state: 'working' } } : thread, view: { entries: history } as never, live: live as never, detail,
    }) }) }))
  })
  await render(entries)
  return render
}

const entries = () => [
  user('push it'),
  assistant({ type: 'toolCall', id: 'b', name: 'begin', arguments: {} }, { type: 'thinking', thinking: 'Pushing.' }, bash('c1', 'git push origin main'), bash('c2', 'just release')),
  result('c1', 'pushed'), result('c2', 'released'),
  user('and again'),
  assistant(bash('c3', 'ls'), bash('c4', 'pwd')),
  result('c3', 'a'), result('c4', '/'),
]

const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

it("puts each fold's chevron after its title, on its line, never before its icon", async () => {
  await draw(entries())
  const task = container.querySelector<HTMLDetailsElement>('details.task')!
  const summary = task.querySelector(':scope > summary')!
  const chevron = summary.querySelector('.row__chevron')!
  const title = summary.querySelector('.task__title')!
  // In the title's line, right after it; the icon first.
  expect(chevron.parentElement).toBe(title.parentElement)
  expect(title.nextElementSibling).toBe(chevron)
  expect(summary.firstElementChild!.classList.contains('task__icon')).toBe(true)
  // The run of steps folded to a line: after its words.
  const run = [...container.querySelectorAll<HTMLDetailsElement>('details.steps--run')].find((d) => !d.classList.contains('task'))!
  const label = run.querySelector(':scope > summary > .row__label')!
  expect(label.nextElementSibling!.classList.contains('row__chevron')).toBe(true)
  // Every row: never the chevron first; one per fold; not focusable of its own (the row is).
  for (const row of container.querySelectorAll('summary.row')) {
    expect(row.firstElementChild!.classList.contains('row__chevron')).toBe(false)
    expect(row.querySelectorAll('.row__chevron')).toHaveLength(1)
    expect(row.querySelector('.row__chevron')!.getAttribute('aria-hidden')).toBe('true')
    expect(row.querySelector('[tabindex]')).toBeNull()
  }
})

it('folds a task by a click anywhere on its title row, the chevron too', async () => {
  await draw(entries())
  const task = container.querySelector<HTMLDetailsElement>('details.task')!
  const steps = () => task.querySelectorAll('.run__steps .step').length
  expect(task.open).toBe(false)
  expect(steps()).toBe(0)
  await click(task.querySelector('.task__title')!)
  expect(task.open).toBe(true)
  // Its steps drawn under it, each with its chevron after its title.
  expect(steps()).toBe(3)
  const thinking = task.querySelector('details.step--thinking > summary')!
  expect(thinking.querySelector('.row__label')!.nextElementSibling!.classList.contains('row__chevron')).toBe(true)
  await click(task.querySelector(':scope > summary .row__chevron')!)
  expect(task.open).toBe(false)
  expect(steps()).toBe(0)
  await click(task.querySelector('.task__icon')!)
  expect(task.open).toBe(true)
})

it('tells an extension dividing a run whether the agent answered after it', async () => {
  answered.length = 0
  await draw([...entries().slice(0, 4), assistant({ type: 'text', text: 'Pushed.' }), ...entries().slice(4)])
  // The first run, answered; the second, the transcript's last, ended without a word (and each turn's end line, divided
  // too, is no run of its own).
  expect(answered[0]).toBe(true)
  expect(answered.filter(Boolean)).toHaveLength(1)
})

it('draws no chevron on a task with nothing to open', async () => {
  await draw([user('hi'), assistant({ type: 'toolCall', id: 'b', name: 'begin', arguments: {} })])
  const task = container.querySelector('.task')!
  expect(task.tagName).toBe('DIV')
  expect(task.querySelector('.row__chevron')).toBeNull()
})

it('streams background work into one stable line, not unknown prose or a blocked turn', async () => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  const registry = createRegistry(app, [tasks], registerToolRows)
  const entries = [user('go'), { ...user('report'), data: { by: 'thread-reports' } }, assistant(bash('one', 'ls'))]
  const stream = (content: unknown[], state: 'working' | 'blocked' = 'working') => act(async () => {
    const live = { run: {}, generation: { message: { role: 'assistant', content } } } as never
    root!.render(h(RegistryProvider, { registry, children: h(Transcript, {
      machine, thread: { ...thread, status: { state } }, view: { entries } as never, live,
    }) }))
  })
  await stream([bash('two', 'pwd')])
  const line = container.querySelector('.transcript__activity')!
  expect(line.textContent).toBe('Working · 2 steps')
  expect(container.querySelector('.transcript__working, .step--tool')).toBeNull()
  const divisions = answered.length
  await stream([{ type: 'text', text: 'A' }])
  await stream([{ type: 'text', text: 'A reply.' }])
  expect(answered).toHaveLength(divisions)
  expect(container.querySelector('.transcript__activity')).toBe(line)
  expect(line.textContent).toBe('Working · 1 step')
  expect(container.querySelector('.transcript > .msg__text')?.textContent).toBe('A reply.')
  await stream([], 'blocked')
  expect(container.querySelector('.transcript__batch')).toBeNull()
  expect(container.querySelector('.msg-from__line')?.textContent).toBe('report')
})

it('shows a silent stop as done and a task cut off after tool use as interrupted in the same disclosure', async () => {
  const report = (title: string) => [
    { ...user(title), data: { by: 'thread-reports' } },
    entry('pi.assistant', [{ role: 'assistant', stopReason: 'toolUse', content: [
      { type: 'toolCall', name: 'task_start', id: title, arguments: { title } }, bash(`${title}-step`, 'pwd'),
    ] }]),
    result(`${title}-step`, '/'),
  ]
  const stop = (...content: unknown[]) => entry('pi.assistant', [{ role: 'assistant', stopReason: 'stop', content }])
  await draw([
    user('go'),
    ...report('Empty'), stop(),
    ...report('Thinking only'), stop({ type: 'thinking', thinking: 'private marker' }),
    ...report('Redacted'), stop({ type: 'thinking', thinking: '', redacted: true }),
    ...report('Whitespace'), stop({ type: 'text', text: '  \n' }),
    ...report('Calling'), stop(bash('another', 'pwd')),
    ...report('Cut off'),
  ], tasksUi)
  await click(container.querySelector('.transcript__activity')!)
  const rows = container.querySelectorAll('.transcript__batch-items .task__row')
  expect([...rows].map((row) => row.getAttribute('aria-label'))).toEqual([
    'Empty — Done', 'Thinking only — Done', 'Redacted — Done', 'Whitespace — Done',
    'Calling — Interrupted', 'Cut off — Interrupted',
  ])
  await click(rows[1]!)
  expect(container.querySelector('.run__steps')).not.toBeNull()
  expect(container.textContent).not.toContain('private marker')
  expect(container.querySelector('.msg__text')).toBeNull()
})

const report = (failed: boolean) => ({ ...entry(NOTE_ENTRY, []), data: {
  by: 'processes', kind: 'processes.report', text: failed ? 'Build failed' : 'Build passed', data: { failed },
} }) as EntryRecord

it('quiet joins tasks, calls, reports and background turns, but not across answers or instructions', async () => {
  const history = [...entries().slice(0, 4), report(false), { ...user('Done'), data: { by: 'thread-reports' } },
    assistant(bash('check', 'pwd')), assistant({ type: 'text', text: 'Released.' }), ...entries().slice(4)]
  const render = await draw(history, tasks, 'quiet')
  expect([...container.querySelectorAll('.transcript__activity')].map((el) => el.textContent)).toEqual(['2 updates · 3 steps', 'Work · 2 steps'])
  expect(container.querySelector('.turn-end, .task, .step--tool, .notice')).toBeNull()
  expect(container.querySelector('.msg__text')?.textContent).toBe('Released.')
  expect(container.querySelectorAll('.msg--user')).toHaveLength(2)
  await render(history, undefined, 'c2')
  expect(container.querySelector('.transcript__batch-items .task[open] .reveal-mark[data-call="c2"]')).not.toBeNull()
  expect(container.querySelector('.notice')?.textContent).toContain('Build passed')
})

it('quiet keeps questions and failed reports outside the fold, and a failed call inside it, counted', async () => {
  const ask = defineUiExtension({ name: 'question', setup(api) {
    api.tool('ask', () => h('div', { className: 'question' }, 'Deploy?'), { fold: false })
  } })
  await draw([user('release'), assistant(bash('ok', 'pwd'), bash('bad', 'build'), { ...bash('ask', ''), name: 'ask' }),
    entry('pi.toolResult', [{ role: 'toolResult', toolCallId: 'bad', isError: true, content: 'Oops' }]), report(true)], ask, 'quiet')
  expect(container.querySelector('.question')?.textContent).toBe('Deploy?')
  expect(container.querySelector('.notice')?.textContent).toContain('Build failed')
  expect(container.textContent).not.toContain('Command failed')
  expect(container.textContent).not.toContain('pwd')
  expect(container.querySelector('.step--error')).toBeNull()
  expect(container.querySelector('.transcript__activity')?.textContent).toBe('Work · 2 steps · 1 failed')
})

it('quiet keeps a disclosure open from the first streaming step through the committed answer', async () => {
  const start = [user('go')]
  const render = await draw(start, tasks, 'quiet')
  await render(start, [bash('one', 'pwd')])
  const line = container.querySelector('.transcript__activity')!
  expect(line.textContent).toBe('Working · 1 step')
  await click(line)
  const history = [...start, assistant(bash('one', 'pwd'))]
  await render(history, [bash('two', 'ls')])
  expect(line.textContent).toBe('Working · 2 steps')
  expect(container.querySelector('.transcript__working')).toBeNull()
  await render([...history, assistant({ type: 'text', text: 'Done.' })])
  expect(container.querySelector('.transcript__activity')).toBe(line)
  expect(container.querySelector('.transcript__batch-items')).not.toBeNull()
})

it('detailed opens tasks and runs including background work, respecting a manual close', async () => {
  const history = [...entries(), { ...user('Done'), data: { by: 'thread-reports' } }, assistant(bash('a', 'pwd'), bash('b2', 'ls'))]
  const render = await draw(history, tasks, 'detailed')
  expect(container.querySelector('.transcript__batch')).toBeNull()
  expect(container.querySelectorAll('.steps--run[open]')).toHaveLength(3)
  await click(container.querySelector('.task__title')!)
  await render([...history, result('a', '/')])
  expect(container.querySelector('.task[open]')).toBeNull()
  expect(container.querySelectorAll('.steps--run[open]')).toHaveLength(2)
})

it('quiet surfaces task failures and held notices independently of routine steps', async () => {
  const notice = (data: object) => ({ ...entry(NOTE_ENTRY, []), data: { by: 'checks', text: 'Review', quiet: true, ...data } }) as EntryRecord
  await draw([user('check'), assistant(
    { type: 'toolCall', name: 'task_start', id: 'start', arguments: { title: 'Testing' } }, bash('check', 'pnpm test'),
    { type: 'toolCall', name: 'task_finish', id: 'end', arguments: { status: 'failure', outcome: 'Tests failed' } },
  ), notice({ held: 'Too many wakes' })], tasksUi, 'quiet')
  expect(container.querySelector('.transcript__error')?.textContent).toBe('Tests failed')
  expect(container.querySelector('.notice__held')?.textContent).toBe('Too many wakes')
  expect(container.textContent).not.toContain('pnpm test')
})

const progress = defineUiExtension({ name: 'progress', setup(api) {
  for (const name of ['ask', 'job']) api.tool(name, ({ call, live }) => h('span', { className: name }, `${call.id}:${live?.output ?? '-'}`), { fold: name !== 'ask' })
} })
const tool = (name: string, id: string) => ({ ...bash(id, ''), name })

it('quiet folds only adjacent routine steps around questions, a failed call among them', async () => {
  const calls = [bash('a', 'pwd'), tool('ask', 'q'), bash('b', 'ls'), bash('bad', 'build'), bash('c', 'date')]
  const start = [user('go')]
  const render = await draw(start, progress, 'quiet')
  await render(start, calls)
  const question = container.querySelector('.ask')
  const second = container.querySelectorAll('.transcript__activity')[1]!
  await render([...start, assistant(...calls), entry('pi.toolResult', [{ role: 'toolResult', toolCallId: 'bad', isError: true, content: 'Oops' }])])
  const rows = container.querySelectorAll('.transcript__activity, .ask, .step--error')
  expect([...rows].map(row => row.textContent)).toEqual(['Work · 1 step', 'q:-', 'Work · 3 steps · 1 failed'])
  expect(rows[1]).toBe(question)
  expect(rows[2]).toBe(second)
})

it('quiet keeps live output on every piece of a split run, including open disclosures', async () => {
  const calls = [tool('job', 'a'), tool('ask', 'b'), tool('job', 'c'), tool('ask', 'd')]
  const start = [user('go')]
  const render = await draw(start, progress, 'quiet')
  const slots = calls.map(({ id }) => ({ callId: id, status: 'running', output: 'live' }))
  await render(start, calls, undefined, slots)
  for (const line of container.querySelectorAll('.transcript__activity')) await click(line)
  const output = () => [...container.querySelectorAll('.ask, .job')].map(row => row.textContent)
  expect(output()).toEqual(['a:live', 'b:live', 'c:live', 'd:live'])
  await render([...start, assistant(...calls)], undefined, undefined, slots)
  expect(output()).toEqual(['a:live', 'b:live', 'c:live', 'd:live'])
})

it('quiet keeps one task verdict across a split, before later work', async () => {
  const start = [user('check'), assistant(
    { type: 'toolCall', name: 'task_start', id: 'start', arguments: { title: 'Testing' } },
    bash('a', 'pwd'), tool('ask', 'q'), bash('bad', 'build'), bash('b', 'ls'),
  ), entry('pi.toolResult', [{ role: 'toolResult', toolCallId: 'bad', isError: true, content: 'Oops' }])]
  const finish = [{ type: 'toolCall', name: 'task_finish', id: 'end', arguments: { status: 'failure', outcome: 'Tests failed' } }, bash('c', 'date')]
  const render = await draw(start, [tasksUi, progress], 'quiet')
  await render(start, finish)
  await click(container.querySelector('.transcript__activity')!)
  const verdict = () => [...container.querySelectorAll('.task__row')].map(row => row.getAttribute('aria-label'))
  expect(verdict()).toEqual(['Testing — Failed'])
  await render([...start, assistant(...finish)])
  expect(verdict()).toEqual(['Testing — Failed'])
  expect([...container.querySelectorAll('.transcript__activity, .transcript__error')].map(row => row.textContent))
    .toEqual(['Work · 1 step', 'Work · 2 steps · 1 failed', 'Tests failed', 'Work · 1 step'])
})
