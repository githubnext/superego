// @vitest-environment happy-dom
// The rail's buttons in one column, the rail's views and the sidebars' together: in the order first seen, kept in the
// app setting app.rail; reordered (the setting changed, or dragged); ⌘1–⌘9 going to them as they stand.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { h, defineUiExtension, RailButton, useSpace, type ViewProps } from '@superego/app/ui'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superego/sdk/testing'
import threads from '../src/ui.tsx'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const order = () => $$('.app__rail [data-rail-item]').map((el) => el.dataset.railItem)
const item = (id: string) => $(`.app__rail [data-rail-item="${id}"]`)!
const sidebar = () => $('.app__sidebar')?.getAttribute('data-sidebar')
const kept = async () => (((await window.superego.call('app', 'settings.watch', {})) as { value: { values: Record<string, string[] | undefined> } }).value.values['app.rail'] ?? []).join()

const notes = defineUiExtension({
  name: 'notes',
  setup(superego) {
    superego.view('notes.list', { title: 'Notes', context: 'window', fits: ['sidebar'], default: 'sidebar', component: () => h('p', null, 'the notes') })
  },
})
const vault = defineUiExtension({
  name: 'vault',
  setup(superego) {
    superego.space('vault.space', { title: 'Vault', component: () => h('p', { className: 'vault' }, 'the vault') })
    superego.view('vault.rail', {
      title: 'Vault', context: 'window', fits: ['rail'], default: 'rail',
      component: function VaultButton(_props: ViewProps<'window'>) {
        const { space } = useSpace()
        return h(RailButton, { label: 'Vault', on: space?.kind === 'vault.space', onClick: () => void superego.dispatch('space.open', { kind: 'vault.space' }) }, 'V')
      },
    })
  },
})

let daemon: TestDaemon
let ui: TestWindow
beforeEach(async () => { daemon = await testDaemon({ model: 'echo' }) })
afterEach(async () => { await ui?.unmount(); await daemon.close() })

const drag = async (from: string, to: string) => {
  const data = new DataTransfer()
  // happy-dom's drag events carry no data: given as Chromium's would.
  const fire = (el: HTMLElement, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: 0 })
    Object.defineProperty(event, 'dataTransfer', { value: data })
    el.dispatchEvent(event)
  }
  // A frame between each, as a pointer's drag has: each step drawn before the next.
  const frame = () => new Promise((resolve) => setTimeout(resolve, 20))
  for (const [el, type] of [[item(from), 'dragstart'], [item(to), 'dragover'], [item(to), 'drop'], [item(from), 'dragend']] as const) {
    fire(el, type)
    await frame()
  }
}

it('keeps the rail in the order first seen, reorders it, and numbers the buttons as they stand', async () => {
  await daemon.thread('hello', { title: 'thread a' })
  ui = await mountUi({ window: true, extensions: [threads, notes, vault], machines: [daemon] })
  await ui.until(() => order().length === 3, 'the rail drawn')
  expect(order()).toEqual(['vault.rail', 'threads.list', 'notes.list'])
  await ui.until(async () => await kept() === 'vault.rail,threads.list,notes.list', 'the order kept as first seen')

  await window.superego.call('app', 'app.settings.set', { key: 'app.rail', value: ['notes.list', 'vault.rail', 'threads.list'] })
  await ui.until(() => order().join() === 'notes.list,vault.rail,threads.list', 'reordered')
  // ⌘1: Notes, now first; ⌘2: Vault's button, which has no action of its own, pressed.
  await ui.key('mod+1')
  await ui.until(() => sidebar() === 'notes.list', 'Notes from ⌘1')
  await ui.key('mod+2')
  await ui.until(() => Boolean($('.vault')), 'Vault from ⌘2')
  await ui.key('mod+3')
  await ui.until(() => sidebar() === 'threads.list', 'Threads from ⌘3')

  // Dragged: Threads above Notes.
  await drag('threads.list', 'notes.list')
  await ui.until(async () => order().join() === 'threads.list,notes.list,vault.rail' && await kept() === 'threads.list,notes.list,vault.rail', 'Threads dragged to the top')
})
