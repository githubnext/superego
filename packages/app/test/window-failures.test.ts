// @vitest-environment happy-dom
// What fails where nothing is left to say it is said in the window (sidebar/state.ts's `sayFailure`): opening Superego
// from the collapsed column, renaming from the title bar once the field's gone.
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { FEATURES } from '@superegotools/protocol'
import { defineAction, defineUiExtension } from '../src/renderer/sdk-ui.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const said = () => $('.superego-dialog')?.textContent ?? ''

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

/** Superego's agent, its conversation failing to open. */
const agent = defineUiExtension({
  name: 'superego-agent', version: '0.0.0', api: '^5.75',
  setup(superego) {
    superego.action(defineAction({ id: 'superego-agent.open', title: 'Open Superego', keys: 'mod+0', run: () => { throw new Error('Its machine is asleep') } }))
  },
})

const mount = async (methods: Record<string, (params: any) => unknown> = {}) => {
  const m = fakeMachine({
    threads: [testThread({ id: 'loose', title: 'Loose', cwd: '/scratch', project: { root: '/scratch', name: 'scratch' }, profile: null })], features: [...FEATURES],
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }), ...methods },
  })
  ui = await mountUi({ window: true, extensions: [agent], machines: [m], select: { thread: 'loose' } })
  await ui.until(() => Boolean($('.app__titlebar .titlebar__title')), 'the window')
}

it('says opening Superego from the collapsed column failed', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await mount()
  await ui!.press('mod+/')
  await ui!.until(() => Boolean($('.psb-col__superego .psb-col__project')), 'collapsed')
  $('.psb-col__superego .psb-col__project')!.click()
  await ui!.until(() => said().includes('Its machine is asleep'), 'the failure said')
  expect(said()).toContain('Couldn’t open Superego test: Its machine is asleep')
  error.mockRestore()
})

it('says a rename from the title bar failed', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await mount({ 'thread.rename': () => { throw new Error('Not yours to rename') } })
  $('.app__titlebar [aria-label="Rename"]')!.click()
  await ui!.until(() => Boolean($('.titlebar__field')), 'the title editable')
  await ui!.type('.titlebar__field', 'Tidy')
  await ui!.key('enter')
  await ui!.until(() => said().includes('Not yours to rename'), 'the failure said')
  expect(said()).toContain('Couldn’t rename Loose to Tidy: Not yours to rename')
  error.mockRestore()
})
