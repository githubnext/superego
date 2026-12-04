// @vitest-environment happy-dom
// What the window last heard of each machine, kept across reloads (heard.ts): a machine offline since the window loaded
// still has its projects (`useAllProjects({ offline })`), the threads they name as its own (its leads, in
// `useAllThreads`) and who it is (`useMachines()`' `machine`), though it never said hello this time.
import { afterEach, expect, it, vi } from 'vitest'
import { defineUiExtension, h, useAllProjects, useAllThreads, useMachines } from '@superego/app/ui'
import { FEATURES, type Project } from '@superego/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'
import { heardNow, namedThreads } from '../src/renderer/heard.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const site: Project = { id: 'site', name: 'Site', settings: {}, paths: ['/box/site'], createdAt: 1, updatedAt: 1, conversations: { 'box-daemon': 'site-lead' }, machineSettings: { 'box-daemon': { tone: 3 } } }
const lead = testThread({ id: 'site-lead', title: 'Lead Site', cwd: '/box/site', project: { root: '/box/site', name: 'Site', id: 'site' }, profile: null })
const other = testThread({ id: 'other', cwd: '/box/site', project: { root: '/box/site', name: 'Site', id: 'site' }, profile: null })

/** What the window has of box, drawn as JSON. */
const probe = defineUiExtension({
  name: 'probe',
  setup(superego) {
    superego.view('probe.list', {
      title: 'Probe', context: 'window', fits: ['sidebar'], default: 'sidebar',
      component: function Probe() {
        const projects = useAllProjects({ offline: true }).box
        const threads = useAllThreads().box
        const box = useMachines().find((m) => m.id === 'box')
        return h('pre', { className: 'probe' }, JSON.stringify({ projects: projects?.map((p) => p.id), threads: threads?.map((t) => t.id), daemon: box?.machine?.id }))
      },
    })
  },
})
const said = () => JSON.parse(document.querySelector('.probe')?.textContent ?? 'null') as { projects?: string[]; threads?: string[]; daemon?: string } | null

it('names the threads a machine\'s projects name as its own', () => {
  expect(namedThreads([site], 'box-daemon', [lead, other]).map((t) => t.id)).toEqual(['site-lead'])
  expect(namedThreads([site], 'elsewhere', [lead, other])).toEqual([])
  const box = fakeMachine({ id: 'box' }).entry
  expect(heardNow([box], { box: [site] }, { box: [lead, other] })).toEqual({ box: { machine: { id: 'box-daemon', hostname: 'box' }, projects: [site], threads: [lead] } })
  expect(heardNow([{ ...box, state: 'disconnected' }], { box: [site] }, { box: [lead, other] })).toEqual({})
})

it('keeps a machine offline since the window loaded as it was last heard', async () => {
  const box = fakeMachine({ id: 'box', features: [...FEATURES], threads: [lead, other], values: { projects: [site] as never } })
  ui = await mountUi({ window: true, machines: [fakeMachine(), box], extensions: [probe] })
  await ui.registry.router.dispatch('section.show', { id: 'probe.list' })
  await ui.until(() => said()?.threads?.length === 2 && said()?.projects?.length === 1, 'box heard')
  await ui.unmount()

  // Reloaded, box offline: no hello, so no features nor daemon id of its own.
  const gone = fakeMachine({ id: 'box', state: 'disconnected', features: [] })
  const { machine: _machine, ...entry } = gone.entry
  // The window's storage as a reload leaves it (a mount starts it afresh).
  const kept = localStorage.getItem('superego.machines.heard')!
  const spy = vi.spyOn(localStorage, 'clear').mockImplementation(() => {
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key)
    localStorage.setItem('superego.machines.heard', kept)
  })
  try {
    ui = await mountUi({ window: true, machines: [fakeMachine(), { ...gone, entry }], extensions: [probe] })
  } finally {
    spy.mockRestore()
  }
  await ui.registry.router.dispatch('section.show', { id: 'probe.list' })
  await ui.until(() => Boolean(said()?.daemon), 'box, as last heard')
  expect(said()).toEqual({ projects: ['site'], threads: ['site-lead'], daemon: 'box-daemon' })
})
