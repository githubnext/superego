// @vitest-environment happy-dom
// An extension installed on another machine with a UI half (INSTALLED_UIS) runs in this window only once allowed here.
// Until then the window says so wherever it's missed, with Allow right there: over the composer of the machine's
// threads (one notice for all that wait), in a pane of a kind it would add, and on the machine's row in Settings.
// Allowed, it runs: its pane draws.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { INSTALLED_UIS, PROFILES_ALLOWED, RpcError, type Json } from '@superegotools/protocol'
import type { AllowedUi } from '@superegotools/client/profile-ui'
import type { SuperegoEvent } from '../src/shared/bridge.ts'
import { defineWindowAction } from '../src/renderer/actions.tsx'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { resetProfileUi, setLoader } from '../src/renderer/profile-ui.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const button = (within: HTMLElement | null, text: string) => [...within?.querySelectorAll('button') ?? []].find((b) => b.textContent === text)

const board = { scope: 'user' as const, name: 'board', dir: '/box/extensions/board', extension: true as const }
const clock = { scope: 'user' as const, name: 'clock', dir: '/box/extensions/clock', extension: true as const }

let ui: TestWindow
afterEach(async () => { await ui?.unmount(); resetProfileUi() })

/** A machine with two installed extensions whose UI waits, its thread shown; what the app was told to allow or decline. */
async function setup() {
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
  const declined: AllowedUi[] = []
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
    if (target === 'app' && method === 'profile.declineUi') { declined.push({ ...params, at: Date.now() }); return null }
    return call(target, method, params)
  }
  open()
  return { allowed, declined }
}

it("asks to allow a remote installed extension's UI where it's missed, and runs it once allowed", async () => {
  const { allowed } = await setup()

  // Over the composer: one notice for both.
  await ui.until(() => Boolean($('.profile-ui-notice')?.textContent?.includes('clock')), 'a notice for both')
  expect($$('.profile-ui-notice').map((n) => n.firstElementChild?.textContent)).toEqual([
    'Box’s extensions board and clock have UI code. Allow them to run in this window? They would have the window’s full access, to every machine.',
  ])
  // Its pane: not there, as it waits; Allow in the pane.
  await ui.until(() => Boolean($('.missing-pane')), 'the pane waiting')
  expect($('.missing-pane')?.textContent).toContain('No pane of kind “board” here yet. It may come from UI waiting to be allowed:')
  expect($$('.missing-pane__ui').map((r) => r.querySelector('span')?.textContent)).toEqual(['Box’s extension board', 'Box’s extension clock'])
  button($$('.missing-pane__ui')[0]!, 'Allow')!.click()
  await ui.until(() => Boolean($('.board-pane')), 'the board pane drawn')
  expect(allowed.map((a) => [a.machine, a.profile])).toEqual([['box', board]])
  // Asked no more for it: still for the other, as one.
  await ui.until(() => !$('.profile-ui-notice')?.textContent?.includes('board'), 'board no longer asked about')
  expect($('.profile-ui-notice')?.firstElementChild?.textContent).toBe('Box’s extension clock has UI code. Allow it to run in this window? It would have the window’s full access, to every machine.')

  // Settings → Manage machines…: the one waiting, to allow there too.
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

it('allows every UI waiting from the one notice, or puts them all off', async () => {
  const { allowed, declined } = await setup()
  await ui.until(() => Boolean($('.profile-ui-notice')?.textContent?.includes('clock')), 'a notice for both')
  // What they are: each one's files, by whose.
  button($('.profile-ui-notice'), '2 files, 64 B')!.click()
  await ui.until(() => Boolean($('.profile-ui-notice__files')), 'their files listed')
  expect($$('.profile-ui-notice__files li').map((li) => li.textContent)).toEqual(['board: ui.ts 32 B', 'clock: ui.ts 32 B'])

  // Not now: both put off, the header says so.
  button($('.profile-ui-notice'), 'Not now')!.click()
  await ui.until(() => !$('.profile-ui-notice') && Boolean($('.profile-ui-marker')), 'put off: the marker')
  expect(declined.map((d) => d.profile.name)).toEqual(['board', 'clock'])
  expect(allowed).toEqual([])

  // Asked again (the marker): Allow allows both.
  $('.profile-ui-marker')!.click()
  await ui.until(() => Boolean($('.profile-ui-notice')?.textContent?.includes('clock')), 'asked again about both')
  button($('.profile-ui-notice'), 'Allow')!.click()
  await ui.until(() => Boolean($('.board-pane')) && !$('.profile-ui-notice'), 'both run')
  expect(allowed.map((a) => [a.machine, a.profile.name])).toEqual([['box', 'board'], ['box', 'clock']])
})

it('recovers a cold project pane, then follows reloads and approval changes without a send', async () => {
  const profile = { scope: 'project' as const, name: 'default', dir: '/work/.superego/profiles/default' }
  let allowed = false
  let hash = 'one'
  const machine = fakeMachine({
    id: 'local', label: 'This Mac',
    threads: [testThread({ id: 't1', profile, panes: [{ id: 'p1', kind: 'scratches' }] })],
    values: { [PROFILES_ALLOWED]: [] },
    methods: {
      'thread.watch': () => new Promise(() => {}),
      'pane.focus': () => null,
      'profile.allow': () => { allowed = true },
      'profile.reload': () => null,
      'profile.ui': () => {
        if (!allowed) throw new RpcError('profile_not_allowed', 'Allow the project first')
        return { hash, entries: [{ dir: profile.dir, path: './ui.tsx' }] }
      },
      'profile.module': () => {
        if (hash === 'broken') throw new RpcError('invalid', 'ui.tsx: Unexpected token (12:5)')
        return { path: 'ui.tsx', code: hash }
      },
    },
  })
  setLoader(async (_profile, sources) => {
    const code = [...sources.modules.values()][0]!.code
    return [defineUiExtension({
      name: 'scratches',
      setup(api) { api.pane('scratches', { title: 'Scratches', component: () => createElement('div', { className: 'scratches' }, code) }) },
    })]
  })
  ui = await mountUi({ window: true, machines: [machine], select: { machine: 'local', thread: 't1' } })
  await ui.until(() => !!button($('.missing-pane'), 'Allow profile'), 'approval in the missing pane')
  button($('.missing-pane'), 'Allow profile')!.click()
  await ui.until(() => $('.scratches')?.textContent === 'one', 'the pane opens')
  expect(machine.calls.find(c => c.params?.id === 'profile.allow')?.params.params).toEqual({ cwd: '/work', name: 'default' })
  hash = 'broken'
  await ui.dispatch('profile.reload')
  await ui.until(() => !!$('.pane-issue')?.textContent?.includes('Unexpected token'), 'compile error in the open pane')
  expect($('.scratches')?.textContent).toBe('one')
  hash = 'two'
  button($('.pane-issue'), 'Retry')!.click()
  await ui.until(() => $('.scratches')?.textContent === 'two' && !$('.pane-issue'), 'fixed pane')
  allowed = false
  await ui.dispatch('profile.reload')
  await ui.until(() => !!button($('.missing-pane'), 'Allow profile'), 'approval needed again')
  expect($('.scratches')).toBeNull()
  allowed = true
  hash = 'three'
  machine.setValue(PROFILES_ALLOWED, [{ dir: profile.dir, hash }])
  await ui.until(() => $('.scratches')?.textContent === 'three', 'allowed elsewhere')
  expect(machine.calls.some(c => c.params?.id === 'thread.send')).toBe(false)
})
