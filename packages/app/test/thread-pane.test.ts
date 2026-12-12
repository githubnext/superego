// @vitest-environment happy-dom
// A thread shown in a pane beside another: read-only (no composer; what it asks still shows, its options answerable
// there, without the ⌃1–⌃9 only the composer takes), and a bar saying so, with how many panes it has and Open thread,
// which shows it in full.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineApp, type ThreadInfo } from '@superegotools/protocol'
import { createRegistry, RegistryProvider, type Registry } from '../src/renderer/registry.tsx'
import { ThreadPaneBar } from '../src/renderer/panes.tsx'
import { ThreadBody } from '../src/renderer/thread-body.tsx'
import type { MachineEntry } from '../src/shared/bridge.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = defineApp({ name: 'superego', id: 'superego' })
const thread: ThreadInfo = { id: 't2', title: 'Other', cwd: '/home/me/work', createdAt: 0, activeAt: 0, project: { root: '/home/me/work', name: 'work' }, status: { state: 'idle' } }
// Not connected: nothing to watch, so the test needs no daemon; what it draws around the transcript is the same.
const machine: MachineEntry = { id: 'local', label: 'This computer', state: 'disconnected' }

let dispatched: { id: string; params: unknown; options: unknown }[]
let picked: number[]
beforeEach(() => {
  dispatched = []
  picked = []
  window.superego = { call: async () => { throw new Error('offline') }, onEvent: () => () => {} } as never
})

function registry(): Registry {
  const r = createRegistry(app, [], (core) => {
    core.cards(() => [{
      key: 'q', version: '1', at: 1, kind: 'Question', waits: true, title: 'Which colour?', face: [], options: [{ label: 'red' }, { label: 'blue' }],
      pick: async (index) => { picked.push(index) }, reply: { placeholder: 'Or say', send: async () => {} },
    }])
  })
  vi.spyOn(r.router, 'dispatch').mockImplementation(async (id, params, options) => { dispatched.push({ id, params, options }); return undefined })
  return r
}

let element: HTMLElement
let unmount: (() => Promise<void>) | undefined
afterEach(async () => { await unmount?.(); unmount = undefined })
async function mount(node: ReturnType<typeof h>) {
  element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  await act(() => root.render(h(RegistryProvider, { registry: registry(), children: node })))
  unmount = async () => { await act(async () => root.unmount()); element.remove() }
}
const text = (selector: string) => element.querySelector(selector)?.textContent

it('says the thread is shown read-only, and Open thread shows it in full', async () => {
  await mount(h(ThreadPaneBar, { machine: 'wb', thread }))
  expect(text('.thread-pane__bar')).toBe('Shown here, read-onlyOpen thread')
  await act(async () => element.querySelector<HTMLButtonElement>('.thread-pane__open')!.click())
  expect(dispatched).toEqual([{ id: 'thread.select', params: { machine: 'wb', thread: 't2' }, options: { source: 'thread pane' } }])
})

it('says its panes show once it is opened, with how many', async () => {
  const pane = (id: string) => ({ id, kind: 'editor' })
  await mount(h(ThreadPaneBar, { machine: 'local', thread: { ...thread, panes: [pane('a')] } }))
  expect(text('.thread-pane__panes')).toBe('Its pane shows when opened')
  await unmount!()
  await mount(h(ThreadPaneBar, { machine: 'local', thread: { ...thread, panes: [pane('a'), pane('b')] } }))
  expect(text('.thread-pane__panes')).toBe('Its 2 panes show when opened')
})

it('read-only, draws no composer; what it asks is answered by its options, without the composer’s keys', async () => {
  await mount(h(ThreadBody, { machine, thread, readOnly: true }))
  expect(element.querySelector('.thread--read-only')).not.toBeNull()
  expect(element.querySelector('.dock, .composer, .answering')).toBeNull()
  const options = [...element.querySelectorAll<HTMLButtonElement>('.ask-option')]
  expect(options.map((o) => [o.disabled, o.querySelector('.ask-option__key')!.textContent])).toEqual([[false, ''], [false, '']])
  await act(async () => options[1]!.click())
  expect(picked).toEqual([1])
})
