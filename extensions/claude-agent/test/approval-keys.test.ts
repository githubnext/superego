// @vitest-environment happy-dom
// Claude Agent's approvals from the keyboard, in the window: ↑ from an empty composer highlights Allow, never "Always
// allow …", which only ⌃3 or a click picks.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import claudeAgent from '../src/ui.tsx'
import { ANSWER, SESSION_RECOVERY_KIND, WAITING, type Approval } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const box = () => $('.composer textarea') as HTMLTextAreaElement
const active = () => $('.ask .ask-option.is-active .ask-option__label')?.textContent

const thread = testThread({ id: '1', agent: { kind: 'claude-agent', title: 'Claude Agent' } })
const bash: Approval = {
  id: 'toolu_1', thread: thread.id, at: 1, tool: 'Bash', title: 'Bash: npm test', preview: 'npm test', always: 'Always allow Bash(npm test:*)',
}

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

it('↑ from an empty composer lands on Allow, ↑/↓ never reach Always, and ⏎ allows once', async () => {
  const machine = fakeMachine({ extensions: ['claude-agent'], threads: [thread], values: { [WAITING]: { [thread.id]: [bash] } } as never, methods: { [ANSWER]: () => null } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [claudeAgent], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.dock .answering')) && Boolean(box()), 'the approval holding the composer')
  box().focus()
  await ui.key('up')
  expect(active()).toBe('Allow')
  await ui.key('up')
  expect(active()).toBe('Allow')
  await ui.key('down')
  expect(active()).toBe('Deny')
  // Past Deny, back to the box: Always isn't on the way.
  await ui.key('down')
  expect(active()).toBeUndefined()
  await ui.key('up')
  await ui.key('enter')
  await ui.until(() => machine.calls.some((c) => c.method === 'action.run' && c.params.id === ANSWER), 'the answer')
  expect(machine.calls.filter((c) => c.method === 'action.run' && c.params.id === ANSWER).map((c) => c.params.params)).toEqual([{ id: 'toolu_1', choice: 'allow' }])
})

it('⌃3 picks Always allow, deliberately', async () => {
  const machine = fakeMachine({ extensions: ['claude-agent'], threads: [thread], values: { [WAITING]: { [thread.id]: [bash] } } as never, methods: { [ANSWER]: () => null } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [claudeAgent], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.dock .answering')) && Boolean(box()), 'the approval holding the composer')
  box().focus()
  await ui.key('choice+3')
  await ui.until(() => machine.calls.some((c) => c.method === 'action.run' && c.params.id === ANSWER), 'the answer')
  expect(machine.calls.find((c) => c.method === 'action.run' && c.params.id === ANSWER)!.params.params).toEqual({ id: 'toolu_1', choice: 'always' })
})

it('recovery card: ↑ lands on Retry, never reaches Start fresh, and ⌃2 picks Start fresh deliberately', async () => {
  const recovery: Approval = {
    id: 'session-recovery:s1:1:10', thread: thread.id, at: 10, tool: 'session/resume', kind: SESSION_RECOVERY_KIND,
    title: "Couldn't resume Claude session", preview: 'No conversation found with session ID: s1',
  }
  const machine = fakeMachine({ extensions: ['claude-agent'], threads: [thread], values: { [WAITING]: { [thread.id]: [recovery] } } as never, methods: { [ANSWER]: () => null } })
  ui = await mountUi({ window: true, machines: [machine], extensions: [claudeAgent], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.dock .answering')) && Boolean(box()), 'the recovery holding the composer')
  box().focus()
  await ui.key('up')
  expect(active()).toBe('Retry')
  await ui.key('down')
  // Past Retry, back to the box: Start fresh is deliberate and never on ↑/↓.
  expect(active()).toBeUndefined()
  await ui.key('choice+2')
  await ui.until(() => machine.calls.some((c) => c.method === 'action.run' && c.params.id === ANSWER), 'Start fresh picked')
  expect(machine.calls.find((c) => c.method === 'action.run' && c.params.id === ANSWER)!.params.params).toEqual({ id: recovery.id, choice: 'deny' })
})
