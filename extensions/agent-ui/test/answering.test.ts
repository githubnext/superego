// @vitest-environment happy-dom
// Answers as the window sends them: one typed above the composer that fails says why, under it; and what an older
// machine is sent.
import { afterEach, expect, it } from 'vitest'
import { RpcError } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import agentUi from '../src/ui.tsx'
import { ANSWER, WAITING, type Waiting } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const thread = testThread({ id: '1' })

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

it("says why a form's answer in words failed", async () => {
  const form: Waiting = { id: 'f1', thread: thread.id, at: 1, tool: 'ask_ui', title: 'Pick a layout', blocks: [{ type: 'text', id: 'name', label: 'Name' }] }
  const machine = fakeMachine({
    extensions: ['agent-ui'], threads: [thread], values: { [WAITING]: { [thread.id]: [form] } } as never,
    methods: { [ANSWER]: () => { throw new RpcError('not_found', 'It was answered elsewhere.') } },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.dock .answering') && $('.composer textarea')), 'the form holding the composer')
  await ui.type('.composer textarea', 'a grid, please')
  await ui.key('enter')
  await ui.until(() => Boolean($('.answering__error')), 'the error')
  expect($('.answering__error')!.textContent).toContain('It was answered elsewhere.')
})

it.each([['1.5.0', {}], ['1.6.0', { thread: '1' }]])('says whose question it answers only to a machine that takes it: Agent UI %s', async (version, said) => {
  const question: Waiting = { id: 'q1', thread: thread.id, at: 1, tool: 'ask_user', question: 'Which?', options: [{ label: 'Left' }] }
  const answered: unknown[] = []
  const machine = fakeMachine({
    extensions: [{ name: 'agent-ui', version }], threads: [thread], values: { [WAITING]: { [thread.id]: [question] } } as never,
    methods: { [ANSWER]: (params) => { answered.push(params); return null } },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [agentUi], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.ask-option')), 'the question')
  $('.ask-option')!.click()
  await ui.until(() => answered.length === 1, 'the answer')
  expect(answered).toEqual([{ id: 'q1', text: 'Left', ...said }])
})
