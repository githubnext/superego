// worktrees, UI half, in a window: the mark on a thread's row in the sidebar (the `thread.badge` slot), a branch icon
// named by its branch while the thread has a worktree, nothing without one or once archiving removed it.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import worktrees from '../src/ui.tsx'
import type { Worktree } from '../src/shared.ts'

let ui: TestWindow
beforeEach(async () => { ui = await mountUi({ extensions: [worktrees] }) })
afterEach(async () => { await ui.unmount() })

const thread = (tree?: Worktree) => testThread(tree ? { facts: { worktrees: tree } } : {})
/** What the slot draws for a thread, as markup. */
const badge = async (tree?: Worktree) => {
  const drawn = await ui.render({ slot: 'thread.badge', thread: thread(tree) })
  const html = drawn.container.innerHTML
  await drawn.unmount()
  return html
}

it("marks a thread's row with its branch while it has a worktree of its own", async () => {
  const tree = { path: '/w/fix-it', branch: 'superego/fix-it', root: '/repo' }
  const marked = await badge(tree)
  expect(marked).toContain('class="thread-badge"')
  expect(marked).toContain('title="superego/fix-it"')
  expect(marked).toContain('aria-label="on branch superego/fix-it"')
  expect(marked).toContain('<svg')
  expect(await badge()).toBe('')
  expect(await badge({ ...tree, removed: true })).toBe('')
})

it('shows on Home the worktrees with uncommitted changes, the latest first; nothing when all are clean', async () => {
  await ui.unmount()
  const at = (id: string, activeAt: number, tree: Worktree) => testThread({ id, title: `Thread ${id}`, activeAt, facts: { worktrees: tree } })
  const threads = [
    at('a', 1, { path: '/w/a', branch: 'superego/a', root: '/repo', dirty: 1 }),
    at('b', 2, { path: '/w/b', branch: 'superego/b', root: '/repo', dirty: 4 }),
    at('c', 3, { path: '/w/c', branch: 'superego/c', root: '/repo' }),
    at('d', 4, { path: '/w/d', branch: 'superego/d', root: '/repo', removed: true, dirty: 2 }),
  ]
  ui = await mountUi({ extensions: [worktrees], machines: [fakeMachine({ threads })] })
  const home = await ui.render({ slot: 'home.section' })
  expect(home.find('.home-section__title')?.textContent).toBe('Uncommitted worktrees2')
  expect([...home.container.querySelectorAll('.home-row')].map((r) => r.textContent)).toEqual(['superego/bThread b4 files', 'superego/aThread a1 file'])
  await home.unmount()
  await ui.unmount()
  ui = await mountUi({ extensions: [worktrees], machines: [fakeMachine({ threads: [threads[2]!] })] })
  expect((await ui.render({ slot: 'home.section' })).container.innerHTML).toBe('')
})

it("says on a project's page how many of its worktrees have changes left uncommitted, on any of its machines", async () => {
  await ui.unmount()
  const at = (id: string, project: string, tree: Worktree) => testThread({ id, project: { root: `/${project}`, name: project, id: project }, facts: { worktrees: tree } })
  const here = [at('a', 'acme', { path: '/w/a', branch: 'superego/a', root: '/acme', dirty: 1 }), at('b', 'other', { path: '/w/b', branch: 'superego/b', root: '/other', dirty: 3 })]
  const there = [at('c', 'acme', { path: '/w/c', branch: 'superego/c', root: '/acme', dirty: 2 }), at('d', 'acme', { path: '/w/d', branch: 'superego/d', root: '/acme' })]
  ui = await mountUi({ extensions: [worktrees], machines: [fakeMachine({ threads: here }), fakeMachine({ id: 'box', threads: there })] })
  const project = { id: 'acme', name: 'Acme', settings: {}, createdAt: 1, updatedAt: 1, paths: ['/acme'] }
  const facts = await ui.render({ slot: 'project.facts', props: { project } })
  expect(facts.find('.project-fact--warn')?.textContent).toBe('± 2 uncommitted')
  await facts.unmount()
  expect((await ui.render({ slot: 'project.facts', props: { project: { ...project, id: 'none' } } })).container.innerHTML).toBe('')
})
