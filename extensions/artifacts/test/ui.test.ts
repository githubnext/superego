// @vitest-environment happy-dom
// Artifacts on a project's deck: a card per artifact a thread published, its summary, preview and where it is; Open
// shows it beside its thread (Browser for a page, the editor for Markdown), Done ends it, a reply goes to the thread.
import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES, type Json, type Project } from '@superegotools/protocol'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import projectPages from '@superegotools/project-pages/ui'
import artifacts, { faceOf, paneFor } from '../src/ui.tsx'
import { ARTIFACTS, type Artifact } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const whole = () => $('.on-deck .deck-card')
const button = (label: string) => [...whole()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const now = Date.now()
const audit: Artifact = { key: 'k1', type: 'html', path: 'out/audit.html', title: 'Accessibility audit', summary: 'Three **contrast** problems.', version: 2, at: now - 60_000, updated: now - 30_000 }
const notes: Artifact = { key: 'k2', type: 'markdown', path: 'notes.md', title: 'Findings', summary: 'What I found.', version: 1, at: now - 90_000, updated: now - 90_000, excerpt: '# Findings\n\nAll good.' }
const site: Project = { id: 'site', name: 'Site', settings: {}, conversations: {}, createdAt: 1, updatedAt: 5, paths: ['/dev/site'] }
const thread = testThread({ id: 't1', title: 'Audit the site', cwd: '/dev/site', project: { root: '/dev/site', name: 'site', id: 'site' }, profile: null })

async function deck(list: Artifact[]) {
  const m = fakeMachine({
    threads: [thread], features: [...FEATURES], extensions: ['artifacts', 'browser', 'project-pages'],
    values: { projects: [site] as never, [ARTIFACTS]: { t1: list } as unknown as Json },
    methods: { 'thread.watch': () => new Promise(() => {}), 'profile.ui': () => ({ hash: 'none', entries: [] }), 'pane.open': () => ({ id: 'p1' }), 'pane.focus': () => null, 'thread.send': () => null },
  })
  // The deck as Project pages shows it, on the project's page.
  ui = await mountUi({ window: true, machines: [m], extensions: [projectPages, artifacts] })
  await ui.select({ project: 'site' })
  await ui.until(() => Boolean(whole()), 'a card on deck')
  return m
}
const ran = (m: ReturnType<typeof fakeMachine>) => m.calls.filter((c) => c.method === 'action.run').map((c) => c.params as { id: string; params: Record<string, unknown> })

it('shows an artifact on its project’s deck, and opens it in Browser beside its thread', async () => {
  const m = await deck([audit])
  const card = whole()!
  expect(card.dataset.card).toBe('t1/artifacts/k1')
  expect(card.querySelector('.deck-kind')!.textContent).toBe('Artifact')
  expect(card.dataset.tone).toBe('artifact')
  expect(card.dataset.waits).toBeUndefined()
  expect(card.querySelector('.deck-card__title')!.textContent).toBe('Accessibility audit')
  expect(card.querySelector('.deck-card__face')!.textContent).toContain('Three contrast problems.')
  expect(card.querySelector('.deck-card__face')!.textContent).toContain('out/audit.html')
  // Open, then its own Done (no second from the deck).
  expect([...card.querySelectorAll('.deck-card__answer button[data-action]')].map((b) => b.textContent)).toEqual(['Open', 'Done'])

  button('Open')!.click()
  await ui!.until(() => ran(m).some((r) => r.id === 'pane.focus'), 'the pane opened and focused')
  expect(ran(m).filter((r) => r.id.startsWith('pane.'))).toEqual([
    { id: 'pane.open', params: { thread: 't1', kind: 'browser', params: { path: 'out/audit.html' } } },
    { id: 'pane.focus', params: { thread: 't1', pane: 'p1' } },
  ])
  // Its thread is shown; opening it ended nothing.
  await ui!.until(() => !$('.project-page'), 'the thread shown')
  expect(m.deck('site').history).toEqual([])
})

it('sends a reply to the thread, and Done ends it on the deck', async () => {
  const m = await deck([audit])
  await ui!.type('.deck-reply input', 'Fix the second one first')
  await ui!.key('enter')
  await ui!.until(() => ran(m).some((r) => r.id === 'thread.send'), 'the reply')
  expect(ran(m).find((r) => r.id === 'thread.send')!.params).toEqual({ thread: 't1', text: 'About “Accessibility audit” (out/audit.html): Fix the second one first' })
  expect(m.deck('site').history).toEqual([])

  button('Done')!.click()
  await ui!.until(() => m.deck('site').history.length === 1, 'ended')
  expect(m.deck('site').history[0]).toMatchObject({ key: 't1/artifacts/k1', how: 'done', version: '2', kind: 'Artifact', tone: 'artifact', title: 'Accessibility audit' })
  await ui!.until(() => !whole() || whole()!.classList.contains('is-ended'), 'gone from the deck')
})

it('draws a face of summary, preview or opening, and where it is', () => {
  expect(faceOf(notes)).toEqual([
    { type: 'markdown', text: 'What I found.' },
    { type: 'callout', text: '# Findings\n\nAll good.' },
    { type: 'kv', items: [{ label: 'Markdown', value: 'notes.md' }] },
  ])
  const shot: Artifact = { ...audit, type: 'page', path: undefined, url: 'http://localhost:5173/', preview: { path: '/data/attachments/t1/artifacts/k1-v2.png', width: 1280, height: 800 } }
  expect(faceOf(shot)[1]).toEqual({ type: 'image', src: '/data/attachments/t1/artifacts/k1-v2.png', alt: 'Accessibility audit: a preview' })
  expect(faceOf(shot)[2]).toEqual({ type: 'kv', items: [{ label: 'Web page', value: 'http://localhost:5173/' }] })
})

it('opens Markdown, images and PDFs where the thread opens such a file, and a web address in Browser', () => {
  const kinds = { file: (path: string) => path.endsWith('.md') ? 'editor' : undefined, url: () => undefined }
  expect(paneFor(notes, kinds)).toEqual({ kind: 'editor', params: { path: 'notes.md' } })
  expect(paneFor({ ...notes, type: 'pdf', path: 'spec.pdf' }, kinds)).toBeUndefined()
  expect(paneFor({ ...notes, type: 'page', path: undefined, url: 'https://example.com/r' }, kinds)).toEqual({ kind: 'browser', title: 'example.com', params: { url: 'https://example.com/r' } })
})

it('lists only this thread’s artifacts without Project pages, follows republishes and opens on the publishing machine', async () => {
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
