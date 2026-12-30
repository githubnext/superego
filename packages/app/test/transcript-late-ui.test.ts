// @vitest-environment happy-dom
// A profile's UI that loads after its thread's transcript is drawn (the window reloaded on it): what's drawn already
// is drawn again as the profile draws it, folded rows and calls alike, and as before once it's gone.
import { act, createElement as h, useEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { defineApp, MESSAGE_ENTRY, type ThreadInfo } from '@superegotools/protocol'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry, RegistryProvider } from '../src/renderer/registry.tsx'
import { registerToolRows } from '../src/renderer/tool-rows.tsx'
import { ToolSteps, Transcript } from '../src/renderer/transcript.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const profile = { scope: 'app' as const, name: 'lead', dir: '/profiles/lead' }
const machine = { id: 'local', label: 'This Mac', state: 'connected' } as never
const thread = { id: '1', title: '', status: { state: 'done' }, profile } as unknown as ThreadInfo

let id = 0
const entry = (kind: string, more: object) => ({ id: ++id, kind, ...more }) as unknown as EntryRecord
const user = (text: string) => entry(MESSAGE_ENTRY, { model: [{ role: 'user', content: [{ type: 'text', text }], timestamp: 0 }] })
const call = (callId: string, name: string) => ({ type: 'toolCall', id: callId, name, arguments: { title: callId } })
const calls = (...content: object[]) => [
  entry('pi.assistant', { model: [{ role: 'assistant', content }] }),
  ...content.map((c) => entry('pi.toolResult', { model: [{ role: 'toolResult', toolCallId: (c as { id: string }).id, content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 0 }] })),
]

const lead = defineUiExtension({
  name: 'lead',
  setup(superego) {
    superego.tool('lane_start', { verbs: ['Started lane', 'Starting lane', 'Start lane failed'], subject: (c) => String(c.call.arguments.title), phrase: (n) => `started ${n} lanes` })
    superego.tool('board_ask', () => h('div', { className: 'board-ask' }), { fold: false })
    superego.entry('lead.receipt', () => h('div', { className: 'receipt' }))
  },
})

let mounts = 0
const Form = () => { useEffect(() => { mounts++ }, []); return h('div', { className: 'form' }) }
const forms = defineUiExtension({ name: 'forms', setup(superego) { superego.tool('form', Form, { fold: false }) } })

let root: Root | undefined
let container: HTMLElement
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove() })

async function draw(children: ReactNode) {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  mounts = 0
  const registry = createRegistry(defineApp({ name: 'test', id: 'lateuitest' }), [forms], registerToolRows)
  await act(async () => { root!.render(h(RegistryProvider, { registry, children })) })
  return (list = [lead]) => act(async () => { registry.installProfile('local', profile, list) })
}
const labels = () => [...container.querySelectorAll('.row__label')].map((el) => el.textContent)

it('draws the calls and entries already there as the profile does, once its UI has loaded', async () => {
  const entries = [
    user('three lanes'), ...calls(call('a', 'lane_start'), call('b', 'lane_start')),
    user('one more'), ...calls(call('c', 'lane_start')),
    user('and ask'), ...calls(call('d', 'board_ask'), call('e', 'form')),
    entry('lead.receipt', { data: {} }),
  ]
  const load = await draw(h(Transcript, { machine, thread, view: { entries } as never, live: undefined }))
  expect(labels().slice(0, 2)).toEqual(['Used lane_start 2×', 'lane_start'])
  expect(container.querySelector('.board-ask, .receipt')).toBeNull()
  // A fold the user opened, and another extension's own view, are left as they are.
  await act(async () => { container.querySelector<HTMLElement>('.steps--run > summary')!.click() })
  await load()
  expect(labels()).toEqual(['Started 2 lanes', 'Started lane', 'Started lane', 'Started lane'])
  expect(container.querySelector<HTMLDetailsElement>('.steps--run')!.open).toBe(true)
  expect(container.querySelectorAll('.board-ask, .receipt')).toHaveLength(2)
  expect(mounts).toBe(1)
  await load([])
  expect(labels()[0]).toBe('Used lane_start 2×')
  expect(container.querySelector('.board-ask, .receipt')).toBeNull()
})

it("draws a subagent's steps under its call again too", async () => {
  const steps = [call('a', 'lane_start')] as never
  const results = { a: { text: 'ok', isError: false } }
  const load = await draw(h(ToolSteps, { machine, thread, steps, results }))
  expect(labels()).toEqual(['lane_start'])
  await load()
  expect(labels()).toEqual(['Started lane'])
})
