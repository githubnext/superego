// @vitest-environment happy-dom
// What went from the UI extension API with the one sidebar (5.73, 5.75) and with cards (5.83), kept as stubs: a profile's UI importing one
// still links, and what it calls, draws or reads refuses with a word on what to do instead, never undefined.
import { afterEach, expect, it, vi } from 'vitest'
import { defineAction, defineUiExtension, h, useProjects } from '@superegotools/app/ui'
import { fakeMachine, mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import * as stable from '../src/renderer/sdk-ui.ts'
import * as unstable from '../src/renderer/sdk-unstable.ts'
import { GONE_EXPORTS, goneExports, withGone } from '../src/renderer/gone.ts'
import { profileScope, uiProblemsOf } from '../src/renderer/registry.tsx'
import { RELEASED } from '@superegotools/protocol'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

it('stubs every export that went, none that is still there', () => {
  expect(Object.keys(goneExports('superego/ui'))).toEqual(['RailButton', 'useRailShortcut', 'useSpaceTitle', 'useThreadAsks'])
  expect(Object.keys(goneExports('superego/unstable'))).toEqual([
    'useSpace', 'useProjectSpaces', 'SORT', 'GROUP_BY_NAME', 'sortOf', 'useFold', 'fold', 'shownRows', 'NarrowedFooter', 'showProject', 'groupProjects', 'unreadList',
  ])
  expect(() => goneExports('superego/ui').RailButton!()).toThrow('RailButton is gone in 5.73: make it a pane')
  expect(() => goneExports('superego/unstable').useSpace!()).toThrow('useSpace is gone in 5.73: make it a pane')
  expect(() => goneExports('superego/unstable').useFold!()).toThrow('useFold is gone in 5.75: the sidebar folds its own projects')
  expect(() => goneExports('superego/ui').useThreadAsks!()).toThrow('useThreadAsks is gone in 5.83: use useThreadCards')
  expect(() => goneExports('superego/unstable').showProject!()).toThrow('showProject is gone in 5.75: a window action\'s openProject(id) opens a project as its row does')
  for (const name of Object.keys(GONE_EXPORTS['superego/ui'])) expect(stable).not.toHaveProperty(name)
  for (const name of Object.keys(GONE_EXPORTS['superego/unstable'])) expect(unstable).not.toHaveProperty(name)
})

it('refuses a field that went when it is read, but never as the object is spread or listed', () => {
  const kept = withGone({ projects: [] }, { lastThread: { in: '5.75', instead: 'open it' } }, 'useProjects()')
  expect(() => (kept as { lastThread?: unknown }).lastThread).toThrow('useProjects().lastThread is gone in 5.75: open it')
  expect(Object.keys(kept)).toEqual(['projects'])
  expect({ ...kept }).toEqual({ projects: [] })
  expect(JSON.stringify(kept)).toBe('{"projects":[]}')
})

it("refuses useProjects()' and a window action's context's fields that went, with the word", async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const reader = defineUiExtension({
    name: 'reader',
    setup(superego) {
      superego.slot('overlay', function Reader() {
        const projects = useProjects() as ReturnType<typeof useProjects> & { lastThread?: Record<string, string> }
        let said: string
        try { said = String(projects.lastThread) } catch (refused) { said = (refused as Error).message }
        return h('pre', { className: 'reader' }, said)
      })
      superego.action(defineAction({ id: 'reader.last', title: 'Last thread', run: (_params, c) => (c as unknown as { lastThread: Record<string, string> }).lastThread.x ?? null }))
      superego.action(defineAction({ id: 'reader.fold', title: 'Fold', run: (_params, c) => { (c as unknown as { fold(keys: string[], on: boolean): void }).fold(['x'], true); return null } }))
    },
  })
  ui = await mountUi({ window: true, machines: [fakeMachine()], extensions: [reader] })
  await ui.until(() => Boolean(document.querySelector('.reader')), 'the reader drawn')
  expect(document.querySelector('.reader')?.textContent).toBe('useProjects().lastThread is gone in 5.75: a window action\'s openProject(id) opens a project as its row does')
  await expect(ui.registry.router.dispatch('reader.last')).rejects.toThrow('context.lastThread is gone in 5.75')
  await expect(ui.registry.router.dispatch('reader.fold')).rejects.toThrow('context.fold is gone in 5.75: the sidebar folds its own projects')
  error.mockRestore()
})

it("refuses superego.asks, and tells each machine what's wrong with its extensions' UI here, for superego extensions", async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const asker = defineUiExtension({
    name: 'asker',
    setup(superego) {
      try { (superego as unknown as { asks(use: () => unknown[]): void }).asks(() => []) } catch { /* the test's: it goes on to cards */ }
      superego.cards(() => [])
    },
  })
  const said = 'superego.asks is gone in 5.83: use cards'
  const machine = fakeMachine({ features: [...RELEASED.features, 'deck', 'ui-problems'], extensions: ['asker'], methods: { 'extension.uiProblems': () => null } })
  // One that doesn't run it isn't told; one that's older than the method isn't asked.
  const other = fakeMachine({ id: 'other', features: [...RELEASED.features, 'deck', 'ui-problems'], methods: { 'extension.uiProblems': () => null } })
  const old = fakeMachine({ id: 'old', extensions: ['asker'] })
  ui = await mountUi({ machines: [machine, other, old], extensions: [asker] })
  expect(ui.registry.problems.asker).toEqual([said])
  await ui.until(() => machine.calls.some((c) => c.method === 'extension.uiProblems'), 'told')
  expect(machine.calls.find((c) => c.method === 'extension.uiProblems')!.params).toEqual({ extensions: { asker: [said] }, profiles: {} })
  await ui.until(() => other.calls.some((c) => c.method === 'extension.uiProblems'), 'the other told')
  expect(other.calls.find((c) => c.method === 'extension.uiProblems')!.params).toEqual({ extensions: {}, profiles: {} })
  expect(old.calls.some((c) => c.method === 'extension.uiProblems')).toBe(false)
  error.mockRestore()
})

it("gives a machine its own profiles' problems by folder", () => {
  const problems = { asker: ['a'], gone: ['b'] }
  const profileProblems = { [profileScope('box', { dir: '/p/shop' })]: ['asker didn’t start: x'], [profileScope('other', { dir: '/p/else' })]: ['y'] }
  expect(uiProblemsOf({ problems, profileProblems }, 'box', ['asker', 'tasks'])).toEqual({ extensions: { asker: ['a'] }, profiles: { '/p/shop': ['asker didn’t start: x'] } })
})
