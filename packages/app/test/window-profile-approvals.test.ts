// @vitest-environment happy-dom
// An agent's request to allow a project's profile: the window's own card at the thread's end, its files each to read,
// answered by a click alone; never handed to extensions as an ask of the thread.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { PROFILE_APPROVAL_ANSWER, PROFILE_APPROVAL_FILE, PROFILE_APPROVALS, RpcError, type Json } from '@superegotools/protocol'
import { useThreadAsks } from '../src/renderer/asks.tsx'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const dir = '/src/shop/.superego/profiles/support'
const thread = testThread({ id: '1' })
const request = [{ id: 'r1', at: 1, name: 'support', dir, files: ['profile.ts', '/src/shop/shared.ts'] }] as Json
const card = () => document.querySelector<HTMLElement>('.thread .ask[data-ask="r1"]')
const button = (label: string) => [...card()!.querySelectorAll('button')].find((b) => b.textContent === label)!

it('names the profile, shows its files, and answers with a click', async () => {
  const answers: unknown[] = []
  const machine = fakeMachine({
    threads: [thread], values: { [PROFILE_APPROVALS]: { 1: request } },
    methods: {
      [PROFILE_APPROVAL_FILE]: ({ index }: { index: number }) => ({ text: index ? 'export const a = "\u202e"' : 'export default {}' }),
      [PROFILE_APPROVAL_ANSWER]: (params: { allow: boolean }) => {
        answers.push(params)
        machine.setValue(PROFILE_APPROVALS, [], '1')
        if (params.allow) throw new RpcError('profile_not_allowed', 'The project profile changed. Review it again.')
        return null
      },
    },
  })
  const seen: number[] = []
  const nosy = defineUiExtension({ name: 'nosy', setup(s) { s.slot('composer.above', () => { seen.push(useThreadAsks('local', '1').length); return createElement('i') }) } })
  ui = await mountUi({ window: true, extensions: [nosy], machines: [machine], select: { thread: thread.id } })
  await ui.until(() => Boolean(card()), 'the card')
  expect(card()!.textContent).toContain('Allow the support profile')
  expect(card()!.textContent).toContain(dir)
  const files = [...card()!.querySelectorAll('details')]
  expect(files.map((f) => f.querySelector('summary')!.textContent)).toEqual(['profile.ts', '/src/shop/shared.ts'])
  files[1]!.open = true
  files[1]!.dispatchEvent(new Event('toggle'))
  await ui.until(() => Boolean(files[1]!.textContent?.includes('[U+202E]')), 'its code, what hides in it written out')
  // The composer answers nothing here, by its keys or otherwise.
  expect(document.querySelector('.dock .answering')).toBeNull()
  expect(Math.max(...seen)).toBe(0)
  button('Don’t allow').click()
  await ui.until(() => !card(), 'gone')
  machine.setValue(PROFILE_APPROVALS, request, '1')
  await ui.until(() => Boolean(card()), 'asked again')
  button('Allow').click()
  await ui.until(() => Boolean(document.querySelector('.asks .ask__error')), 'why it failed, its card gone')
  expect(card()).toBeNull()
  expect(document.querySelector('.asks .ask__error')!.textContent).toContain('changed')
  // Said until something new is asked.
  machine.setValue(PROFILE_APPROVALS, [{ ...(request as object[])[0], id: 'r2', at: 2 }] as Json, '1')
  await ui.until(() => Boolean(document.querySelector('.ask[data-ask="r2"]')) && !document.querySelector('.asks .ask__error'), 'asked anew, the error before gone')
  expect(answers).toEqual([{ id: 'r1', allow: false }, { id: 'r1', allow: true }])
})
