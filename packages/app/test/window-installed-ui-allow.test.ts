// @vitest-environment happy-dom
// An extension installed on another machine with a UI half (INSTALLED_UIS) runs in this window only once allowed here.
// Until then the window says so wherever it's missed, with Allow right there: over the composer of the machine's
// threads (one notice for all that wait), in a pane of a kind it would add, and on the machine's row in Settings.
// Allowed, it runs: its pane draws.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { INSTALLED_UIS, PROFILE_CHANGED, PROFILE_DEVELOPMENT, PROFILES_ALLOWED, RpcError, type Json } from '@superegotools/protocol'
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
async function setup(entry: object = {}) {
  // Fetched only once the test listens as the app would (below).
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  const machine = fakeMachine({
    id: 'box', label: 'Box', entry, extensions: ['board', 'clock'],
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

it('says whose UI it is by what the machine is, where it’s a thread’s own', async () => {
  await setup({ owner: 'cloud-machines', kind: { icon: 'cloud', noun: 'VM' }, thread: 't1' })
  await ui.until(() => Boolean($('.profile-ui-notice')?.textContent?.includes('clock')), 'the notice')
  expect($('.profile-ui-notice')?.firstElementChild?.textContent).toMatch(/^The VM’s extensions board and clock have UI code/)
  expect($('.missing-pane__ui span')?.textContent).toBe('The VM’s extension board')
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
      'profile.allow': ({ expectedDir, expectedHash }: { expectedDir: string; expectedHash: string }) => {
        if (expectedDir !== profile.dir || expectedHash !== hash) throw new RpcError('profile_not_allowed', 'Review it again')
        allowed = true
      },
      'profile.ui': () => {
        if (!allowed) throw new RpcError('profile_not_allowed', 'Allow the project first', { data: { dir: profile.dir, hash } })
        if (hash === 'broken') return { hash, entries: [], failed: [{ dir: profile.dir, path: './ui.tsx', error: `ui.tsx doesn't compile: Unexpected token` }] }
        return { hash, entries: [{ dir: profile.dir, path: './ui.tsx' }] }
      },
      'profile.module': () => {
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
  expect(machine.calls.find(c => c.params?.id === 'profile.allow')?.params.params).toEqual({ cwd: '/work', name: 'default', expectedDir: profile.dir, expectedHash: 'one' })
  // A CLI reload has no window dispatch, focus change, thread activity or approval update.
  hash = 'updated'
  machine.setValue(PROFILE_CHANGED, { dir: profile.dir, revision: 1 })
  await ui.until(() => $('.scratches')?.textContent === 'updated', 'focused pane refreshed')
  hash = 'broken'
  machine.setValue(PROFILE_CHANGED, { dir: profile.dir, revision: 2 })
  await ui.until(() => !!$('.pane-issue')?.textContent?.includes('Unexpected token'), 'compile error in the open pane')
  expect($('.scratches')?.textContent).toBe('updated')
  hash = 'two'
  button($('.pane-issue'), 'Retry')!.click()
  await ui.until(() => $('.scratches')?.textContent === 'two' && !$('.pane-issue'), 'fixed pane')
  allowed = false
  machine.setValue(PROFILE_CHANGED, { dir: profile.dir, revision: 3, error: 'Allow the project first' })
  await ui.until(() => !!button($('.missing-pane'), 'Allow profile'), 'approval needed again')
  expect($('.scratches')).toBeNull()
  hash = 'three'
  button($('.missing-pane'), 'Allow profile')!.click()
  await ui.until(() => !!$('.missing-pane')?.textContent?.includes('Review it again'), 'stale approval rejected')
  expect(allowed).toBe(false)
  expect(machine.calls.filter(c => c.params?.id === 'profile.allow').at(-1)?.params.params.expectedHash).toBe('two')
  allowed = true
  machine.setValue(PROFILES_ALLOWED, [{ dir: profile.dir, hash }])
  await ui.until(() => $('.scratches')?.textContent === 'three', 'allowed elsewhere')
  expect(machine.calls.some(c => c.params?.id === 'thread.send')).toBe(false)
})

it('develops only an approved local project and stops at its latest verified hash', async () => {
  const dir = '/work/.superego/profiles/notes'
  const profile = { scope: 'project', name: 'notes', dir, allowed: true, hash: 'original' }
  const settings = { values: {}, sections: [{ id: 'profiles', ui: 'profiles', title: 'Profiles', order: 1, settings: [], data: [
    profile, { ...profile, dir: `${dir}4`, hash: 'stale' }, { ...profile, dir: `${dir}2`, allowed: false }, { ...profile, dir: `${dir}3`, scope: 'user' },
  ] }] }
  let decline = true
  function desktop(id: string) {
    const fake = fakeMachine({ id,
      actions: [{ id: 'profile.develop', title: 'Develop', runs: 'machine', expose: ['ui'] }],
      values: { [PROFILE_DEVELOPMENT]: null, [PROFILES_ALLOWED]: settings.sections[0]!.data.map(p => ({ dir: p.dir, hash: 'original' })) },
      methods: { 'profile.develop': () => { if (decline) throw new RpcError('consent', 'Request declined'); return null } },
    })
    const call = fake.call
    fake.call = (method, params) => method === 'settings.watch' ? Promise.resolve({ sub: 'settings', value: settings }) : call(method, params)
    return fake
  }
  const local = desktop('local')
  const box = desktop('box')
  ui = await mountUi({ window: true, machines: [local, box] })
  $('.app__settings')!.click()
  const agents = () => $$('.settings__nav [role="tab"]').find(t => t.textContent === 'Agents & Profiles')
  await ui.until(() => !!agents(), 'settings')
  agents()!.click()
  const start = () => button($('.profiles'), 'Develop for 1 hour…')
  await ui.until(() => !!start(), 'eligible project')
  expect($$('.profiles button')).toHaveLength(1)
  const picker = $('.settings__machine select')!
  const pick = (id: string) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(picker, id)
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  }
  pick('box')
  await ui.until(() => !!$('.profiles') && !$('.profiles button'), 'no remote development')
  pick('local')
  await ui.until(() => !!start(), 'back on this computer')
  start()!.click()
  await ui.until(() => $('.profiles [role="alert"]')?.textContent === 'Request declined', 'confirmation declined')
  expect($('.profile-development')).toBeNull()
  decline = false
  start()!.click()
  await ui.until(() => local.calls.filter(c => c.params?.id === 'profile.develop').length === 2, 'requested again')
  const active = { dir, name: 'notes', hash: 'edited', expiresAt: Date.now() + 3600000 }
  local.setValue(PROFILE_DEVELOPMENT, active)
  await ui.until(() => !!$('.profile-development') && !!$('.profiles')?.textContent?.includes('Development until'), 'session live')
  expect(start()).toBeUndefined()
  button($('.profile-development'), 'Stop development…')!.click()
  await ui.until(() => local.calls.filter(c => c.params?.id === 'profile.develop').length === 3, 'stop requested')
  expect(local.calls.filter(c => c.params?.id === 'profile.develop').map(c => c.params.params)).toEqual([
    { dir, hash: 'original', start: true }, { dir, hash: 'original', start: true }, { dir, hash: 'edited', start: false },
  ])
  local.setValue(PROFILE_DEVELOPMENT, null)
  await ui.until(() => !!start() && !$('.profile-development'), 'session ended')
})
