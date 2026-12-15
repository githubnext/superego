// @vitest-environment happy-dom
// The transcript's folds (a task, a run of steps, a step): each row starts at the text's edge with its icon, its chevron
// after its title on the same line, never hung in the gutter a narrow thread hasn't got. The whole row folds it.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { defineApp, MESSAGE_ENTRY, type ThreadInfo } from '@superegotools/protocol'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, RegistryProvider } from '../src/renderer/registry.tsx'
import { registerToolRows } from '../src/renderer/tool-rows.tsx'
import tasksUi from '../../../extensions/tasks/src/ui.tsx'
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

async function draw(entries: EntryRecord[], divider = tasks) {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  const registry = createRegistry(app, [divider], registerToolRows)
  await act(async () => root!.render(h(RegistryProvider, { registry, children: h(Transcript, { machine, thread, view: { entries } as never, live: undefined }) })))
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
