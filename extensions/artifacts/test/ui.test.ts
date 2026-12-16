// @vitest-environment happy-dom
// Artifacts in a thread's header: each artifact it published, the latest first, opened beside the thread (Browser for a
// page, the editor for Markdown) on the machine that published it.
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import artifacts, { paneFor } from '../src/ui.tsx'
import { ARTIFACTS, type Artifact } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const audit: Artifact = { key: 'k1', type: 'html', path: 'out/audit.html', title: 'Accessibility audit', summary: 'Three **contrast** problems.', version: 2, at: now - 60_000, updated: now - 30_000 }
const notes: Artifact = { key: 'k2', type: 'markdown', path: 'notes.md', title: 'Findings', summary: 'What I found.', version: 1, at: now - 90_000, updated: now - 90_000, excerpt: '# Findings\n\nAll good.' }
const thread = testThread({ id: 't1', title: 'Audit the site', cwd: '/dev/site', project: { root: '/dev/site', name: 'site', id: 'site' }, profile: null })
const ran = (m: ReturnType<typeof fakeMachine>) => m.calls.filter((c) => c.method === 'action.run').map((c) => c.params as { id: string; params: Record<string, unknown> })

it('opens Markdown, images and PDFs where the thread opens such a file, and a web address in Browser', () => {
  const kinds = { file: (path: string) => path.endsWith('.md') ? 'editor' : undefined, url: () => undefined }
  expect(paneFor(notes, kinds)).toEqual({ kind: 'editor', params: { path: 'notes.md' } })
  expect(paneFor({ ...notes, type: 'pdf', path: 'spec.pdf' }, kinds)).toBeUndefined()
  expect(paneFor({ ...notes, type: 'page', path: undefined, url: 'https://example.com/r' }, kinds)).toEqual({ kind: 'browser', title: 'example.com', params: { url: 'https://example.com/r' } })
})

it('lists only this thread’s artifacts, follows republishes and opens on the publishing machine', async () => {
  const local = fakeMachine({ threads: [thread], extensions: ['artifacts'] })
  const remote = fakeMachine({
    id: 'remote', threads: [thread], features: [...FEATURES], extensions: ['artifacts', 'browser'],
    values: { [ARTIFACTS]: { t1: [] } },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }), 'pane.open': () => ({ id: 'p2' }), 'pane.focus': () => null },
  })
  ui = await mountUi({ window: true, machines: [local, remote], extensions: [artifacts] })
  await ui.select({ machine: 'remote', thread: 't1' })
  const chip = () => $('.header__chip--menu')
  expect(chip()).toBeNull()
  const report: Artifact = { ...audit, key: 'k3', title: 'Since 0.18.0', path: 'report.html', updated: now }
  remote.setValue(ARTIFACTS, [notes, audit, report], thread.id)
  await ui.until(() => chip()?.textContent === 'Artifacts 3', 'three artifacts')
  chip()!.click()
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  await ui.until(() => rows().length === 3, 'artifact menu')
  expect(rows().map((r) => r.textContent)).toEqual(['Since 0.18.0HTML page · v2', 'Accessibility auditHTML page · v2', 'FindingsMarkdown · v1'])
  remote.setValue(ARTIFACTS, [audit, report, { ...notes, updated: now + 1, title: 'Archive FAQ', version: 2 }], thread.id)
  await ui.until(() => rows()[0]?.textContent === 'Archive FAQMarkdown · v2', 'republished first')
  expect(chip()!.textContent).toBe('Artifacts 3')
  rows()[1]!.click()
  await ui.until(() => ran(remote).some((r) => r.id === 'pane.focus'), 'opened and focused')
  expect(ran(remote)).toContainEqual({ id: 'pane.open', params: { thread: 't1', kind: 'browser', params: { path: 'report.html' } } })
  expect(ran(local)).toEqual([])
})

it('reports a failed open after the menu closes', async () => {
  const machine = fakeMachine({
    threads: [thread], features: [...FEATURES], extensions: ['artifacts', 'browser'],
    values: { [ARTIFACTS]: { t1: [audit] } },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }), 'pane.open': () => { throw new Error('Browser unavailable') } },
  })
  ui = await mountUi({ window: true, machines: [machine], extensions: [artifacts] })
  await ui.select({ thread: 't1' })
  await ui.until(() => Boolean($('.header__chip--menu')), 'artifact chip')
  $('.header__chip--menu')!.click()
  await ui.until(() => Boolean($('[role="menuitem"]')), 'menu')
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    $('[role="menuitem"]')!.click()
    await ui.until(() => Boolean($('[role="dialog"] [role="alert"]')), 'open failure')
    expect($('[role="dialog"] [role="alert"]')!.textContent).toContain('Browser unavailable')
    expect(logged).toHaveBeenCalledWith('Opening artifact', audit.title, expect.anything())
  } finally { logged.mockRestore() }
})
