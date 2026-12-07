// @vitest-environment happy-dom
// An extension installed on another machine with a UI half (INSTALLED_UIS) runs in this window only once allowed here.
// Until then the window says so wherever it's missed, with Allow right there: over the composer of the machine's
// threads, in a pane of a kind it would add, and on the machine's row in Settings. Allowed, it runs: its pane draws.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { INSTALLED_UIS, type Json } from '@superego/protocol'
import type { AllowedUi } from '@superego/client/profile-ui'
import type { SuperegoEvent } from '../src/shared/bridge.ts'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { setLoader } from '../src/renderer/profile-ui.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const button = (within: HTMLElement | null, text: string) => [...within?.querySelectorAll('button') ?? []].find((b) => b.textContent === text)

const board = { scope: 'user' as const, name: 'board', dir: '/box/extensions/board', extension: true as const }
const clock = { scope: 'user' as const, name: 'clock', dir: '/box/extensions/clock', extension: true as const }

let ui: TestWindow
afterEach(async () => { await ui?.unmount() })

it("asks to allow a remote installed extension's UI where it's missed, and runs it once allowed", async () => {
  // Fetched only once the test listens as the app would (below).
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  const machine = fakeMachine({
    id: 'box', label: 'Box', extensions: ['board', 'clock'],
    threads: [testThread({ id: 't1', title: 'on the box', profile: null, panes: [{ id: 'p1', kind: 'board' }] })],
    values: { [INSTALLED_UIS]: [board, clock] as Json },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'pane.focus': () => null,
      'profile.ui': async ({ dir }: { dir: string }) => { await gate; return { hash: 'h1', entries: [{ dir, path: './ui.ts' }] } },
      'profile.module': ({ dir }: { dir: string }) => ({ path: 'ui.ts', code: `export default { name: '${dir.split('/').at(-1)}' }` }),
    },
  })
  // No DOM to load modules from blob URLs: each one's UI half, as its module would give it.
  setLoader(async (profile) => [defineUiExtension({
    name: profile.name,
    setup(superego) {
      if (profile.name === 'board') superego.pane('board', { title: 'Board', component: () => createElement('div', { className: 'board-pane' }, 'the board') })
    },
  })])
  ui = await mountUi({ window: true, machines: [machine], select: { machine: 'box', thread: 't1' } })

  // The app keeps what's allowed (ui-allowed.json) and tells every window: here, the test does.
  const allowed: AllowedUi[] = []
  const listeners = new Set<(event: SuperegoEvent) => void>()
  const bridge = window.superego
  const { call, onEvent } = bridge
  bridge.onEvent = (listener) => { listeners.add(listener); const off = onEvent(listener); return () => { listeners.delete(listener); off() } }
  bridge.call = async (target, method, params: any) => {
    if (target === 'app' && method === 'profileUi.allowed') return allowed
    if (target === 'app' && method === 'profile.allowUi') {
      allowed.push({ ...params, at: Date.now() })
      for (const listener of listeners) listener({ machine: 'app', method: 'profileUi.allowed', params: [...allowed] })
      return null
    }
    return call(target, method, params)
  }
  open()

  // Over the composer: one notice each.
  await ui.until(() => $$('.profile-ui-notice').length === 2, 'a notice for each')
  expect($$('.profile-ui-notice').map((n) => n.firstElementChild?.textContent)).toEqual([
    'Box’s extension board has UI code. Allow it to run in this window? It would have the window’s full access, to every machine.',
    'Box’s extension clock has UI code. Allow it to run in this window? It would have the window’s full access, to every machine.',
  ])
  // Its pane: not there, as it waits; Allow in the pane.
  await ui.until(() => Boolean($('.missing-pane')), 'the pane waiting')
  expect($('.missing-pane')?.textContent).toContain('No pane of kind “board” here yet. It may come from UI waiting to be allowed:')
  expect($$('.missing-pane__ui').map((r) => r.querySelector('span')?.textContent)).toEqual(['Box’s extension board', 'Box’s extension clock'])
  button($$('.missing-pane__ui')[0]!, 'Allow')!.click()
  await ui.until(() => Boolean($('.board-pane')), 'the board pane drawn')
  expect(allowed.map((a) => [a.machine, a.profile])).toEqual([['box', board]])
  // Asked no more for it: still for the other.
  await ui.until(() => $$('.profile-ui-notice').length === 1, 'the board notice gone')
  expect($('.profile-ui-notice')?.textContent).toContain('extension clock')

  // Settings → Machines: the one waiting, to allow there too.
  ui.registry.router.register(defineWindowAction({ id: 'test.machines', title: 'Machines', run: (_p, c) => c.openSettings('$machines') }))
  await ui.dispatch('test.machines')
  await ui.until(() => Boolean($('.machine-row[data-machine="box"] .machine-row__ui-summary')), 'its UIs on its row')
  const row = $('.machine-row[data-machine="box"]')
  expect(row?.querySelector('.machine-row__ui-summary')?.textContent).toBe('UI from 1 extension runs here · 1 waiting')
  ;(row!.querySelector('.machine-row__ui-summary') as HTMLElement).click()
  await ui.until(() => row!.querySelectorAll('.machine-row__ui').length === 2, 'each listed')
  expect([...row!.querySelectorAll('.machine-row__ui > span')].map((s) => s.textContent)).toEqual(['board extension · 1 file, 32 B', 'clock extension · waiting · 1 file, 32 B'])
  button(row!.querySelectorAll<HTMLElement>('.machine-row__ui')[1]!, 'Allow')!.click()
  await ui.until(() => row!.querySelector('.machine-row__ui-summary')?.textContent === 'UI from 2 extensions runs here', 'both allowed')
  expect(allowed.map((a) => a.profile.name)).toEqual(['board', 'clock'])
  expect($$('.profile-ui-notice')).toEqual([])
})
