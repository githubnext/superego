// @vitest-environment happy-dom
// The line above the composer, for what the agent waits on: an answer typed there that fails says why, under it.
import { afterEach, expect, it } from 'vitest'
import { RpcError } from '@superego/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superego/sdk/testing'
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
  await ui.until(() => Boolean($('.dock .agent-ui-answering') && $('.composer textarea')), 'the form holding the composer')
  await ui.type('.composer textarea', 'a grid, please')
  await ui.key('enter')
  await ui.until(() => Boolean($('.agent-ui-answering__error')), 'the error')
  expect($('.agent-ui-answering__error')!.textContent).toContain('It was answered elsewhere.')
})
