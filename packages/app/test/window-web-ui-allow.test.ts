// @vitest-environment happy-dom
// A browser's window (Web access, the iPhone app) lets another machine's UI run as the desktop's does: asked where it's
// missed (a pane of a kind it would add, over the composer, on the machine's row in Settings), allowed with the user's
// press, kept by the daemon serving the page for this browser's device (web-ui-allow.ts, the daemon's web-ui.ts) and so
// still allowed once the page loads again.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { INSTALLED_UIS, type Json } from '@superegotools/protocol'
import { WebUiAllowed } from '../../daemon/src/web-ui.ts'
import type { SuperegoEvent } from '../src/shared/bridge.ts'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { resetProfileUi, setLoader } from '../src/renderer/profile-ui.ts'
import { webUiAllow } from '../src/renderer/web-ui-allow.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const button = (within: Element | null | undefined, text: string) => [...within?.querySelectorAll('button') ?? []].find((b) => b.textContent === text)

const board = { scope: 'user' as const, name: 'board', dir: '/box/extensions/board', extension: true as const }
const DEVICE = 'phone'

let dir: string
let ui: TestWindow | undefined
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-web-ui-')) })
afterEach(async () => { await ui?.unmount(); ui = undefined; resetProfileUi(); await rm(dir, { recursive: true, force: true }) })

/**
 * A browser's window on a machine "box" with an installed extension whose UI has a pane: its thread shown, that pane
 * open. Its app endpoint as web-bridge.ts makes it, the daemon's store under it, for this browser's device.
 */
async function browser() {
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  const machine = fakeMachine({
    id: 'box', label: 'Box', extensions: ['board'],
    threads: [testThread({ id: 't1', title: 'on the box', profile: null, panes: [{ id: 'p1', kind: 'board' }] })],
    values: { [INSTALLED_UIS]: [board] as Json },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'pane.focus': () => null,
      'profile.ui': async ({ dir }: { dir: string }) => { await gate; return { hash: 'h1', entries: [{ dir, path: './ui.ts' }] } },
      'profile.module': () => ({ path: 'ui.ts', code: `export default { name: 'board' }` }),
    },
  })
  setLoader(async (profile) => [defineUiExtension({
    name: profile.name,
    setup(superego) { superego.pane('board', { title: 'Board', component: () => createElement('div', { className: 'board-pane' }, 'the board') }) },
  })])
  ui = await mountUi({ window: true, narrow: true, machines: [machine], select: { machine: 'box', thread: 't1' } })

  // What the serving daemon keeps (web-ui.json), and tells this device's windows as it changes.
  const store = new WebUiAllowed(dir)
  const bridge = window.superego
  const listeners = new Set<(event: SuperegoEvent) => void>()
  const { call, onEvent } = bridge
  const emit = (event: SuperegoEvent) => { for (const listener of listeners) listener(event) }
  const daemon = async (method: string, params: any) => {
    if (method === 'web.ui') return store.lists(DEVICE)
    if (method === 'web.allowUi') await store.set(DEVICE, params, 'allowed')
    else if (method === 'web.declineUi') await store.set(DEVICE, params, 'declined')
    else if (method === 'web.revokeUi') await store.revoke(DEVICE, params.machine, params.dir)
    else throw new Error(`Unexpected ${method}`)
    return null
  }
  const page = webUiAllow(daemon, emit)
  store.onChange((device, lists) => { if (device === DEVICE) page.heard('web.uiChanged', lists) })
  bridge.web = true
  bridge.onEvent = (listener) => { listeners.add(listener); const off = onEvent(listener); return () => { listeners.delete(listener); off() } }
  bridge.call = async (target, method, params: any) => {
    if (target === 'app') {
      const answer = (page.answers as Record<string, (p: unknown) => Promise<unknown>>)[method] ?? (page.actions as Record<string, { run(p: never): Promise<unknown> }>)[method]?.run
      if (answer) return answer(params as never)
    }
    return call(target, method, params)
  }
  open()
  return { store }
}

it('says in a pane of a waiting kind why it’s empty, allows from there, and keeps it for this browser', async () => {
  const { store } = await browser()

  // The pane: what it waits on, and Allow.
  await ui!.until(() => Boolean($('.missing-pane .missing-pane__ui')), 'the pane says what it waits on')
  expect($('.missing-pane')?.textContent).toContain('No pane of kind “board” here yet. It may come from UI waiting to be allowed:')
  expect($('.missing-pane__ui span')?.textContent).toBe('Box’s extension board')
  // Over the composer, too.
  expect($('.profile-ui-notice')?.firstElementChild?.textContent).toBe('Box’s extension board has UI code. Allow it to run in this window? It would have the window’s full access, to every machine.')

  button($('.missing-pane__ui'), 'Allow')!.click()
  await ui!.until(() => Boolean($('.board-pane')) && !$('.profile-ui-notice'), 'the board pane drawn, nothing asked')
  // Kept by the daemon for this device: read back as the page would load it again.
  expect(new WebUiAllowed(dir).lists(DEVICE).allowed.map((a) => [a.machine, a.profile, a.hash])).toEqual([['box', board, expect.any(String)]])
  expect(store.lists('laptop')).toEqual({ allowed: [], declined: [] })

  // The page loaded again: it runs at once, nothing asked.
  await ui!.unmount()
  resetProfileUi()
  await browser()
  await ui!.until(() => Boolean($('.board-pane')), 'the board pane drawn again')
  expect($('.missing-pane')).toBeNull()
  expect($('.profile-ui-notice')).toBeNull()
})

it("allows on the machine's row in Settings, at phone width, and revokes there", async () => {
  const { store } = await browser()
  await ui!.until(() => Boolean($('.missing-pane .missing-pane__ui')), 'waiting')
  ui!.registry.router.register(defineWindowAction({ id: 'test.machines', title: 'Machines', run: (_p, c) => c.openSettings('$machines') }))
  await ui!.dispatch('test.machines')
  const row = () => $('.machine-row[data-machine="box"]')
  await ui!.until(() => Boolean(row()?.querySelector('.machine-row__ui-summary')), 'its UI on its row')
  expect(row()!.querySelector('.machine-row__ui-summary')?.textContent).toBe('UI from 1 extension waiting')
  ;(row()!.querySelector('.machine-row__ui-summary') as HTMLElement).click()
  await ui!.until(() => Boolean(button(row()?.querySelector('.machine-row__ui'), 'Allow')), 'Allow on it')
  button(row()!.querySelector('.machine-row__ui'), 'Allow')!.click()
  await ui!.until(() => row()?.querySelector('.machine-row__ui-summary')?.textContent === 'UI from 1 extension runs here', 'allowed')
  expect(row()!.querySelector('.setting__error')).toBeNull()
  expect(store.lists(DEVICE).allowed.map((a) => a.profile.name)).toEqual(['board'])

  button(row()!.querySelector('.machine-row__ui'), 'Revoke')!.click()
  await ui!.until(() => store.lists(DEVICE).allowed.length === 0, 'revoked')
  await ui!.until(() => Boolean($$('.revoked-ui-notice, .machine-row__revoked').length), 'a reload offered')
})
