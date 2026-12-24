// @vitest-environment happy-dom
// A machine that sleeps, in the window: readable (its lists, transcripts, projects and models, from this computer's
// copies; what's written to it) but not live (its panes, extensions' slots and actions wait for it). A machine that
// belongs to one thread: under its project with a cloud or a moon, never a place another thread may go. And the two
// predicates themselves.
import { afterEach, expect, it } from 'vitest'
import { createElement } from 'react'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { atHand, canStart, isLive, isReadable, named, sharedOf } from '../src/renderer/machine-state.ts'
import { mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { $, $$, asked, box, home, inFarm, kept, vm } from './away-fakes.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

it('reads a machine at rest, and asks one that is up', () => {
  const states = ['connected', 'asleep', 'waking', 'connecting', 'disconnected', 'needs-login', 'host-key', 'disabled'] as const
  expect(states.filter((state) => isReadable({ state }))).toEqual(['connected', 'asleep', 'waking'])
  expect(states.filter((state) => isLive({ state }))).toEqual(['connected'])
  expect([isReadable(undefined), isLive(undefined)]).toEqual([false, false])
  // A thread can be out of reach by itself: a copy of it, one being made, one kept here alone.
  expect([{ id: '12' }, { id: '12', copy: { at: 1 } }, { id: 'start.7' }, { id: 'kept.d.12' }].map(atHand)).toEqual([true, false, false, false])
  expect(isLive({ state: 'connected' }, { id: 'start.7' })).toBe(false)
})

it('reads one out of reach while this computer answers for it, and asks it for nothing', () => {
  expect(isReadable({ state: 'disconnected', copied: true })).toBe(true)
  expect(isReadable({ state: 'connecting', copied: true })).toBe(true)
  expect(isLive({ state: 'disconnected', copied: true })).toBe(false)
  expect([canStart({ state: 'disconnected', copied: true }), canStart({ state: 'asleep' }), canStart({ state: 'connected' }), canStart({ state: 'disconnected' })]).toEqual([false, true, true, false])
})

it('shows a thread whose machine is out of reach from the copy here, saying so, and takes what is written to it', async () => {
  const machine = vm({ state: 'disconnected', entry: { copied: true, error: '503', sleep: undefined }, texts: ['Two bugs in the wheel'] })
  const here = home({ methods: { 'machine.wake': () => null } })
  ui = await mountUi({ window: true, extensions: [extension], machines: [here, machine], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean($('.transcript')?.textContent?.includes('Two bugs in the wheel')), 'its transcript')
  expect($('.thread__connection')).toBeNull()
  expect($('.job-row')?.textContent).toContain('The VM is offline')
  expect($('.job-row')?.textContent).toContain('As of')
  expect(box().disabled).toBe(false)
  expect($('.chip-of-theirs')).toBeNull()
  await ui.window!.click('Retry')
  expect(asked(here.calls, 'machine.wake')).toEqual([{ id: 'vm' }])
  // Not answered for: as any out of reach.
  await ui.setMachine('vm', { copied: undefined })
  await ui.until(() => Boolean($('.thread__connection')), 'it out of reach')
})

it("calls a thread's own machine what the thread is, a start's too", () => {
  const machines = [{ id: 'local', label: 'Mac', state: 'connected' as const }, { id: 'a', label: 'x', state: 'connected' as const, thread: '12' }, { id: 'b', label: 'y', state: 'connected' as const, thread: 'start.7' }]
  const titles: Record<string, string> = { 'a/12': 'Fix it', 'local/start.7': 'Make it' }
  expect(named(machines, (m, t) => titles[`${m}/${t}`]).map((m) => m.label)).toEqual(['Mac', 'Fix it', 'Make it'])
  expect(sharedOf(machines).map((m) => m.id)).toEqual(['local'])
})

/** An extension with something in each place a thread has: a chip, a badge, a pane. */
const extension = defineUiExtension({
  name: 'chips', version: '0.0.0', api: '^5.75',
  setup(superego) {
    superego.slot('header.chips', () => createElement('span', { className: 'chip-of-theirs' }, 'chip'))
    superego.pane('notes', { title: 'Notes', component: () => createElement('span', { className: 'pane-of-theirs' }, 'notes') })
  },
})

it('shows a thread asleep as any other, readable and to be written to, what needs its machine waiting for it', async () => {
  const machine = vm({
    texts: ['Two bugs in the wheel'],
    threads: [inFarm('12', 'Fix the offline earnings', { copy: { at: 1 }, panes: [{ id: 'p1', kind: 'notes' }] }, '/home/me/farm')],
  })
  const here = home({ methods: { 'machine.wake': () => null } })
  ui = await mountUi({ window: true, extensions: [extension], machines: [here, machine], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean($('.transcript')?.textContent?.includes('Two bugs in the wheel')), 'its transcript')

  // In the sidebar under its project, at full strength, a moon at its end.
  const row = $('[data-thread="vm/12"]')!
  expect(row.closest('[data-of="farm"]')).not.toBeNull()
  expect(row.classList.contains('is-stale')).toBe(false)
  expect(row.querySelector('.own-mark')?.getAttribute('aria-label')).toBe('Cubicle, asleep')
  // Never the project's conversation, nor a machine it runs on.
  expect($('.psb-row')?.textContent).toContain('Not started')
  // Over it, whose it is; not a machine's name.
  expect($('.titlebar__crumb')?.textContent).toContain('Cubicle, asleep')
  expect($('.titlebar__crumb')?.textContent).not.toContain('cubicle-7f3')
  // Written to as ever.
  expect(box().disabled).toBe(false)
  expect(box().placeholder).toBe('Reply…')
  // No extension's part in it; its pane says why, and wakes it.
  expect($('.chip-of-theirs')).toBeNull()
  expect($('.pane-of-theirs')).toBeNull()
  expect($('.pane-asleep')?.textContent).toContain('Asleep')
  await ui.window!.click('Wake')
  expect(asked(here.calls, 'machine.wake')).toEqual([{ id: 'vm' }])

  await ui.setMachine('vm', { state: 'waking' })
  await ui.until(() => $('.pane-asleep')?.textContent === 'Waking…', 'on its way up')
})

it('draws it all once the machine is up', async () => {
  const machine = vm({ state: 'connected', threads: [inFarm('12', 'Fix the offline earnings', { panes: [{ id: 'p1', kind: 'notes' }] }, '/home/me/farm')] })
  ui = await mountUi({ window: true, extensions: [extension], machines: [home(), machine], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean($('.pane-of-theirs') && $('.chip-of-theirs')), 'its pane and chip')
  expect($('[data-thread="vm/12"] .own-mark')?.getAttribute('aria-label')).toBe('Cubicle')
})

it("offers a thread's own machine to no other thread; a kept one everywhere, a moon by it asleep", async () => {
  ui = await mountUi({ window: true, machines: [home({ threads: [inFarm('1', 'Here')] }), vm(), kept()], select: { thread: '1' } })
  await ui.until(() => Boolean($('[data-thread="vm/12"]')), 'the threads')
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread__machines')), 'New thread')
  expect($$('.new-thread__machines .superego-machine').map((el) => el.textContent)).toEqual(['This computer', 'hetzner'])
  expect($('.new-thread__machines .superego-machine [aria-label="Asleep"]')).not.toBeNull()
  await ui.key('escape')
  await ui.key('mod+,')
  await ui.until(() => Boolean($('.settings__nav')), 'Settings')
  await ui.window!.click('Manage machines…')
  await ui.until(() => $$('.machine-row').length > 0, 'the machines')
  expect($$('.machine-row').map((el) => el.dataset.machine)).toEqual(['local', 'kept'])
})

it('wakes the machine for what a thread there is asked to do, then does it: started over, compacted, handed off', async () => {
  const order: string[] = []
  const machine = vm({ methods: {
    'thread.replace': () => { order.push('replace'); return { created: inFarm('13', 'New thread', {}, '/home/me/farm') } },
    'thread.compact': () => { order.push('compact'); return null },
    'thread.handoffDraft': () => { order.push('handoff'); return { cwd: '/home/me/farm', title: 'Fix it (handoff)', prompt: 'Go on', source: { thread: '12', title: 'Fix it', runtime: 'Superego' }, omitted: { attachments: 0, images: 0, truncated: false } } },
  } })
  let refuse = false
  const here = home({ methods: { 'machine.wake': async () => {
    if (refuse) throw new Error('Cubicle says no')
    order.push('wake')
    return null
  } } })
  ui = await mountUi({ window: true, machines: [here, machine], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean(box()), 'the composer')
  await ui.type('.dock .composer textarea', '/compact')
  await ui.key('escape')
  await ui.dispatch('thread.handoffSibling', { machine: 'vm', thread: '12' })
  await ui.until(() => ($('.thread-draft textarea') as HTMLTextAreaElement | null)?.value === 'Go on', 'the handoff')
  expect(order.splice(0)).toEqual(['wake', 'handoff'])

  await ui.select({ machine: 'vm', thread: '12' })
  await ui.until(() => Boolean(box()), 'the composer again')
  await ui.type('.dock .composer textarea', '/compact keep the tests')
  await ui.key('enter')
  await ui.until(() => order.length === 2, 'compacted')
  expect(order.splice(0)).toEqual(['wake', 'compact'])

  refuse = true
  await ui.type('.dock .composer textarea', '/clear try again')
  await ui.key('enter')
  await ui.until(() => Boolean($('.composer__error')?.textContent?.includes('Cubicle says no')), 'why not')
  expect([box().value, order]).toEqual(['/clear try again', []])
  refuse = false
  await ui.key('enter')
  await ui.until(() => order.length === 2, 'started over')
  expect(order).toEqual(['wake', 'replace'])
  expect(asked(machine.calls, 'thread.replace')[0]).toMatchObject({ thread: '12', prompt: 'try again' })
})

it('offers to hand off a thread asleep, as one that is up', async () => {
  ui = await mountUi({ window: true, machines: [home(), vm()], select: { machine: 'vm', thread: '12' } })
  await ui.until(() => Boolean(box()), 'the thread')
  expect(ui.registry.router.offered('thread.handoffSibling')).toBe(true)
})

it('draws an extension’s UI in the thread of a machine it owns, though the machine hasn’t got it', async () => {
  const line = (name: string) => defineUiExtension({
    name, version: '1.0.0', api: '^5.96',
    setup(superego) { superego.slot('composer.above', ({ machine }) => createElement('p', { className: `line-of-${name}` }, `${machine.kind?.noun}: .agents/setup exited 1`)) },
  })
  ui = await mountUi({ window: true, machines: [home(), vm({ state: 'connected' })], select: { machine: 'vm', thread: '12' } })
  // Installed on this computer, as the app has them.
  for (const name of ['cloud-machines', 'another']) ui.registry.installProfile('local', { scope: 'user', name, dir: `/x/${name}`, extension: true }, [line(name)], { installed: true })
  await ui.until(() => Boolean($('.line-of-cloud-machines')), 'its owner’s line')
  expect($('.line-of-cloud-machines')?.textContent).toBe('VM: .agents/setup exited 1')
  expect($('.line-of-another')).toBeNull()
})
